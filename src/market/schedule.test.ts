import { describe,expect,it,vi } from 'vitest';
import { MarketSchedule } from './schedule';
import type { MarketSession } from '../core/types';

describe('market schedule lifecycle',()=>{
  it('shares a calendar request, caches it for an hour and rolls the date window forward',async()=>{
    let now=Date.parse('2026-12-24T18:00:00Z');
    const calendar=vi.fn(async()=>[]),schedule=new MarketSchedule(calendar,()=>now),changed=vi.fn();
    schedule.subscribe(changed);
    await Promise.all([schedule.refresh(),schedule.refresh()]);await schedule.refresh();
    expect(calendar).toHaveBeenCalledExactlyOnceWith('2026-12-23','2027-01-07',expect.any(AbortSignal));
    expect(changed).toHaveBeenCalledOnce();
    now=Date.parse('2026-12-25T02:00:00Z');await schedule.refresh();
    expect(calendar).toHaveBeenLastCalledWith('2026-12-24','2027-01-08',expect.any(AbortSignal));
    schedule.dispose();await schedule.refresh();expect(calendar).toHaveBeenCalledTimes(2);
  });
  it('clears unavailable schedules and retries failed requests without flooding the broker',async()=>{
    let now=Date.parse('2026-12-24T18:00:00Z');
    const calendar=vi.fn().mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('offline')).mockResolvedValue([]);
    const schedule=new MarketSchedule(calendar,()=>now);
    await schedule.refresh();expect(schedule.model.sessions).toEqual([]);
    now+=3600_000;await schedule.refresh();expect(schedule.model.sessions).toBeNull();
    await schedule.refresh();expect(calendar).toHaveBeenCalledTimes(2);
    now+=60_000;await schedule.refresh();expect(calendar).toHaveBeenCalledTimes(3);
  });
  it('aborts on disconnect and ignores a late response',async()=>{
    let resolve!:(sessions:MarketSession[])=>void;
    const calendar=vi.fn((_start:string,_end:string,_signal:AbortSignal)=>new Promise<MarketSession[]>(done=>{resolve=done;}));
    const schedule=new MarketSchedule(calendar),changed=vi.fn();schedule.subscribe(changed);
    const pending=schedule.refresh();schedule.dispose();resolve([]);await pending;
    expect(calendar.mock.calls[0][2].aborted).toBe(true);expect(changed).not.toHaveBeenCalled();expect(schedule.model.sessions).toBeNull();
  });
});
