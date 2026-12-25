import { expect, it, vi } from 'vitest';
import { MarketCalendar } from './calendar';
import type { MarketSession } from '../core/types';
import { CalendarStore } from './calendar-store';

const signal=()=>new AbortController().signal;
it('shares header, scan and projection coverage and fetches only uncovered days',async()=>{
  let now=1000;
  const read=vi.fn(async(start:string,end:string)=>['2026-09-16','2026-09-17','2026-09-18','2026-09-21']
    .filter(date=>date>=start&&date<=end).map(date=>({date,open:1,close:2})));
  const calendar=new MarketCalendar(read,()=>now);
  await calendar.get('2026-09-17','2026-09-20',signal());
  expect((await calendar.get('2026-09-16','2026-09-21',signal())).map(s=>s.date)).toEqual(['2026-09-16','2026-09-17','2026-09-18','2026-09-21']);
  expect(read.mock.calls.map(call=>call.slice(0,2))).toEqual([
    ['2026-09-17','2026-09-20'],['2026-09-16','2026-09-16'],['2026-09-21','2026-09-21']]);
  expect(await calendar.get('2026-09-19','2026-09-20',signal())).toEqual([]);expect(read).toHaveBeenCalledTimes(3);
  now+=3600_000;await calendar.get('2026-09-17','2026-09-20',signal());expect(read).toHaveBeenCalledTimes(4);
  calendar.dispose();
});

it('coalesces overlapping calendar requests and cancellation only releases its own consumer',async()=>{
  let release!:(values:MarketSession[])=>void;
  const read=vi.fn(()=>new Promise<MarketSession[]>(resolve=>{release=resolve;}));
  const calendar=new MarketCalendar(read),controller=new AbortController();
  const first=calendar.get('2026-09-01','2026-09-30',controller.signal),rejected=expect(first).rejects.toMatchObject({name:'AbortError'});
  const second=calendar.get('2026-09-17','2026-09-18',signal());controller.abort();await rejected;
  release([{date:'2026-09-17',open:1,close:2}]);
  expect(await second).toHaveLength(1);expect(read).toHaveBeenCalledOnce();calendar.dispose();
});

it('retries failures and rejects late responses after disposal',async()=>{
  const read=vi.fn(async()=>[] as MarketSession[]),calendar=new MarketCalendar(read);
  read.mockRejectedValueOnce(new Error('offline'));
  await expect(calendar.get('2026-09-01','2026-09-30',signal())).rejects.toThrow('offline');
  let release!:(values:MarketSession[])=>void;
  read.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
  const pending=calendar.get('2026-09-01','2026-09-30',signal()),rejected=expect(pending).rejects.toMatchObject({name:'AbortError'});
  calendar.dispose();release([]);await rejected;
  await expect(calendar.get('2026-09-01','2026-09-30',signal())).rejects.toMatchObject({name:'AbortError'});
});

it('restores persisted coverage before refresh, retains it on failure and isolates accounts',async()=>{
  const rows=new Map<string,unknown>(),db={get:async(_store:string,key:string)=>structuredClone(rows.get(key)),
    put:async(_store:string,value:unknown)=>{rows.set((value as {key:string}).key,structuredClone(value));}};
  const scope={broker:'alpaca',environment:'paper' as const,accountId:'one'};
  const store=new CalendarStore(db,scope);
  let now=Date.parse('2026-09-18T21:00Z');
  const sessions=[{date:'2026-09-18',open:Date.parse('2026-09-18T13:30Z'),close:Date.parse('2026-09-18T20:00Z')}];
  const first=new MarketCalendar(async()=>sessions,()=>now,store);
  await first.get('2026-09-18','2026-09-20',signal());first.dispose();now+=7200_000;
  const restored=new MarketCalendar(async()=>{throw new Error('Offline');},()=>now,store),cached=vi.fn();
  await expect(restored.get('2026-09-18','2026-09-20',signal(),()=>cached(restored.cached('2026-09-18','2026-09-20')))).rejects.toThrow('Offline');
  expect(cached).toHaveBeenCalledWith(sessions);expect(restored.cached('2026-09-19','2026-09-20')).toEqual([]);
  expect(restored.cached('2026-09-17','2026-09-20')).toBeUndefined();
  expect(await new CalendarStore(db,{...scope,accountId:'two'}).load()).toEqual([]);
  restored.dispose();
});

it('replaces previously open sessions with a corrected closed date and ignores damaged stored coverage',async()=>{
  let now=1000;
  const read=vi.fn().mockResolvedValueOnce([{date:'2026-09-18',open:1,close:2}]).mockResolvedValue([]);
  const calendar=new MarketCalendar(read,()=>now);
  await calendar.get('2026-09-17','2026-09-20',signal());now+=3600_000;
  await calendar.get('2026-09-18','2026-09-18',signal());expect(calendar.cached('2026-09-17','2026-09-20')).toEqual([]);
  calendar.dispose();
  let row:unknown;
  const store=new CalendarStore({get:async()=>row,put:async(_s,value)=>{row=value;}},{broker:'alpaca',environment:'paper',accountId:'one'});
  await store.save([{start:'2026-09-17',end:'2026-09-18',checkedAt:1,values:[{date:'2026-09-18',open:2,close:1}]}]);
  expect(await store.load()).toEqual([]);
});
