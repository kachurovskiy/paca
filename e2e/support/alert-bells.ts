import { expect, type Page } from '@playwright/test';
import { chartLabels } from './chart-labels';

/** Observe and hover the last bell painted by the real chart primitive. */
export async function alertBells(page:Page,selector='.chart-canvas'){
  const marker=await page.evaluateHandle(selector=>{
    const observed={point:null as {x:number;y:number}|null},roundRect=CanvasRenderingContext2D.prototype.roundRect;
    CanvasRenderingContext2D.prototype.roundRect=function(x,y,w,h,r){
      if(w===20&&h===20&&this.strokeStyle==='#7950c7'&&this.canvas.closest(selector)){
        const box=this.canvas.getBoundingClientRect();
        observed.point={x:box.x+x+10,y:box.y+y+10};
      }
      roundRect.call(this,x,y,w,h,r);
    };
    return observed;
  },selector);
  const labels=await chartLabels(page,selector);
  return async(text:string)=>{
    await expect.poll(()=>marker.evaluate(m=>m.point)).not.toBeNull();
    await labels.evaluate(p=>p.clear());
    // Let pending viewport/history changes paint before using canvas coordinates.
    const point=await marker.evaluate(m=>new Promise<{x:number;y:number}>(resolve=>
      requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(m.point!)))));
    const box=(await page.locator(selector).boundingBox())!;
    await page.mouse.move(box.x+2,box.y+2);
    await page.mouse.move(point.x,point.y);
    await expect.poll(()=>labels.evaluate((p,text)=>[...p].some(label=>label.startsWith(text+' · Ext ')),text)).toBe(true);
    return point;
  };
}
