import { expect, it } from 'vitest';
import { ReadScheduler, type ReadPriority } from './read-scheduler';
const flush=async()=>{for(let i=0;i<8;i++)await Promise.resolve();};
it('bounds concurrency and promotes visible charts ahead of alert and scan reads',async()=>{
  const queue=new ReadScheduler(2), started:string[]=[], finish:(()=>void)[]=[];
  const read=(name:string)=>()=>new Promise<void>(resolve=>{started.push(name);finish.push(resolve);});
  const a=queue.run(read('running-a')),b=queue.run(read('running-b')); await flush();
  let priority:ReadPriority='background';
  const scan=queue.run(read('scan')),alert=queue.run(read('alert'),'alert'),visible=queue.run(read('chart'),()=>priority);
  priority='visible'; await flush(); expect(started).toEqual(['running-a','running-b']);
  finish.shift()!();await flush();expect(started.at(-1)).toBe('chart');
  finish.shift()!();await flush();expect(started.at(-1)).toBe('alert');
  expect(queue.diagnostics()).toEqual({active:2,queued:1,concurrency:2});
  finish.shift()!();await flush();expect(started.at(-1)).toBe('scan');
  finish.splice(0).forEach(done=>done());await Promise.all([a,b,scan,alert,visible]);queue.dispose();
});
it('removes cancelled queued work and keeps a slot until an active read actually settles',async()=>{
  const queue=new ReadScheduler(1),controller=new AbortController();let release!:()=>void;let starts=0;
  const active=queue.run(()=>new Promise<void>(resolve=>{release=resolve;}),'visible',controller.signal);
  const rejected=expect(active).rejects.toMatchObject({name:'AbortError'});await flush();controller.abort();await rejected;
  const pending=new AbortController();const cancelled=queue.run(async()=>{starts++;},'background',pending.signal);
  const gone=expect(cancelled).rejects.toMatchObject({name:'AbortError'});pending.abort();await gone;
  const next=queue.run(async()=>{starts++;});await flush();expect(starts).toBe(0);
  release();await next;expect(starts).toBe(1);queue.dispose();
  await expect(queue.run(async()=>{})).rejects.toMatchObject({name:'AbortError'});
});
