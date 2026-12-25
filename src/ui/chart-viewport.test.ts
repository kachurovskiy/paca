import { afterEach,expect,test,vi } from 'vitest';
import { ChartViewport } from './chart-viewport';

afterEach(()=>vi.unstubAllGlobals());
function setup(){
  let notify!:(entries:IntersectionObserverEntry[])=>void,id=0;
  const frames=new Map<number,FrameRequestCallback>(),observe=vi.fn(),unobserve=vi.fn(),disconnect=vi.fn();
  vi.stubGlobal('IntersectionObserver',class {
    constructor(callback:typeof notify){notify=callback;}
    observe=observe;unobserve=unobserve;disconnect=disconnect;
  });
  vi.stubGlobal('requestAnimationFrame',(callback:FrameRequestCallback)=>{frames.set(++id,callback);return id;});
  vi.stubGlobal('cancelAnimationFrame',(id:number)=>frames.delete(id));
  const viewport=new ChartViewport();
  const visible=(elements:Element[],isIntersecting=true)=>notify(elements.map(target=>({target,isIntersecting}) as IntersectionObserverEntry));
  const tick=()=>{const pending=[...frames.values()];frames.clear();for(const callback of pending)callback(0);};
  return {viewport,visible,tick,frames,observe,unobserve,disconnect};
}

test('a large ready grid initializes only nearby charts, at most two per frame',()=>{
  const {viewport,visible,tick,frames,disconnect}=setup();
  const elements=Array.from({length:1000},()=>({} as Element)),stop=vi.fn(),start=vi.fn(()=>stop);
  elements.forEach(element=>viewport.observe(element,start));
  expect(start).not.toHaveBeenCalled();
  visible(elements.slice(0,7));visible(elements.slice(0,7));
  expect(frames.size).toBe(1);
  tick();expect(start).toHaveBeenCalledTimes(2);
  tick();expect(start).toHaveBeenCalledTimes(4);
  tick();expect(start).toHaveBeenCalledTimes(6);
  tick();expect(start).toHaveBeenCalledTimes(7);expect(frames.size).toBe(0);
  visible(elements.slice(0,7));tick();expect(start).toHaveBeenCalledTimes(7);
  visible(elements.slice(0,7),false);expect(stop).toHaveBeenCalledTimes(7);
  visible(elements.slice(-3));tick();expect(start).toHaveBeenCalledTimes(9);
  viewport.dispose();tick();expect(start).toHaveBeenCalledTimes(9);expect(stop).toHaveBeenCalledTimes(9);
  expect(disconnect).toHaveBeenCalledOnce();
});

test('fast scrolling and route changes cancel pending initialization and release charts exactly once',()=>{
  const {viewport,visible,tick,frames}=setup(),a={} as Element,b={} as Element,stop=vi.fn(),start=vi.fn(()=>stop);
  const removeA=viewport.observe(a,start),removeB=viewport.observe(b,start);
  visible([a,b]);visible([a],false);tick();expect(start).toHaveBeenCalledOnce();
  visible([a]);removeA();tick();expect(start).toHaveBeenCalledOnce();
  viewport.dispose();removeB();expect(stop).toHaveBeenCalledOnce();expect(frames.size).toBe(0);
  viewport.observe(a,start);visible([a]);tick();expect(start).toHaveBeenCalledOnce();
});
