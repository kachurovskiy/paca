import { expect, it, vi } from 'vitest';
import { ChartHistory } from './chart-history';
import type { Bar } from '../core/types';

it('six panes share an in-flight request; canceling one pane leaves the others intact',async()=>{
  let resolve!:(bars:Bar[])=>void;const read=vi.fn(()=>new Promise<Bar[]>(r=>{resolve=r;})),history=new ChartHistory(read,()=>Date.parse('2026-09-17T16:00:00Z'));
  const controllers=Array.from({length:6},()=>new AbortController()),requests=controllers.map(c=>history.getBars('SPY','5Min',{signal:c.signal}));
  const result=Promise.allSettled(requests);controllers[0].abort();
  resolve([{t:'2026-09-17T15:00:00Z',o:100,h:102,l:99,c:101,v:1000}]);
  const values=await result;expect(read).toHaveBeenCalledOnce();expect(values[0].status).toBe('rejected');expect(values.slice(1).every(v=>v.status==='fulfilled')).toBe(true);history.dispose();
});
it('a feed reset invalidates an old response before it can populate the new cache',async()=>{
  let resolve!:(bars:Bar[])=>void;const read=vi.fn(()=>new Promise<Bar[]>(r=>{resolve=r;})),history=new ChartHistory(read);
  const request=history.getBars('SPY','1Min'),rejected=expect(request).rejects.toThrow('cancelled');history.clear();resolve([]);await rejected;history.dispose();
});
