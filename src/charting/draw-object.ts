import { chartPrecision } from '../core/chart-symbol';
import { translatePrice } from './bars-pattern';
import { measurement, priceChange } from './measurement';
import { volumeProfile } from '../analysis/volume-profile';
import type { Candle } from './types';
import type { Drawing } from './workspace';
import { drawingColor } from './drawing-colors';
import { autoTrendlineStyle } from './auto-trendlines';
import { drawPosition } from './draw-position';
import { freehand, patterns, pitchfork, positionTool, stamps } from './tools';

interface XY { x: number; y: number }
export type DrawingHit = { drawing: Drawing } & (
  { path: Path2D; points: XY[]; radius: number } | { positionHit: ReturnType<typeof drawPosition> }
);
interface DrawingSpace {
  logarithmic: boolean;
  width: number; height: number; bars: readonly Candle[]; times: readonly number[]; interval: number;
  index(time: number): number;
  priceY(price: number): number | null;
  timeX(time: number): number | null;
}
const fib = [0,.236,.382,.5,.618,.786,1];
const extensions = [0,.382,.618,1,1.272,1.618,2,2.618];
const periods = [0,1,2,3,5,8,13,21,34,55,89,144,233,377,610];
const tau = Math.PI*2;
const mix = (a:number,b:number,t:number) => a+(b-a)*t;

/** Share the painted path with the selection and eraser tools. Coordinates are CSS pixels. */
export function drawObject(ctx:CanvasRenderingContext2D, d:Drawing, p:XY[], space:DrawingSpace): DrawingHit {
  const {width:w, height:h, priceY, timeX, bars, index} = space;
  const [a,b=a,c=b,e=c] = p, {x,y}=a, {x:x2,y:y2}=b, dx=x2-x, dy=y2-y;
  const [start,end=start,third=end] = d.points, delta=end.price-start.price;
  const formatPrice = (value:number) => value.toFixed(chartPrecision(d.symbol,value));
  const left=Math.min(x,x2), right=Math.max(x,x2), top=Math.min(y,y2);
  const tool=d.tool, stamp=stamps[tool], labels=patterns[tool];
  if(positionTool(tool))return {drawing:d,positionHit:drawPosition(ctx,d,x,x2,w,priceY)};
  const path = new Path2D();
  const line = (x1:number,y1:number,x2:number,y2:number) => {
    path.moveTo(x1,y1);path.lineTo(x2,y2);
  };
  const chain = (points:XY[],close=false) => {
    path.moveTo(points[0].x,points[0].y);
    for(const point of points.slice(1))path.lineTo(point.x,point.y);
    if(close)path.closePath();
  };
  const ray = (a:XY,b:XY,both=false) => {
    const vx=b.x-a.x,vy=b.y-a.y,len=Math.hypot(vx,vy);
    if(!len)return;
    const k=(Math.hypot(w,h)+Math.hypot(a.x,a.y))/len;
    line(both?a.x-k*vx:a.x,both?a.y-k*vy:a.y,a.x+k*vx,a.y+k*vy);
  };
  const arrow = (a:XY,b:XY) => {
    line(a.x,a.y,b.x,b.y);
    const angle=Math.atan2(b.y-a.y,b.x-a.x);
    for(const sign of [-1,1])line(b.x,b.y,b.x-11*Math.cos(angle+sign*.45),b.y-11*Math.sin(angle+sign*.45));
  };
  const elapsed = Math.abs(index(end.time)-index(start.time));
  let fill=false, radius=8;
  ctx.save();
  ctx.strokeStyle=ctx.fillStyle=d.color;
  ctx.lineWidth=1.6;ctx.lineJoin='round';ctx.lineCap='round';
  ctx.font='12px system-ui';
  const textHit = new Path2D();
  const text = (value:string,x:number,y:number) => {
    ctx.fillText(value,x,y);
    textHit.rect(x,y-12,ctx.measureText(value).width,14);
  };
  if(stamp){
    ctx.font='24px "Segoe UI Emoji",sans-serif';
    text(stamp,x-12,y+8);radius=16;
  }else if(labels){
    chain(p);
    for(let i=0;i<p.length;i++){
      const point=p[i],above=point.y<=(p[i-1]??p[i+1]).y;
      text(labels[i],point.x-4,point.y+(above?-9:18));
    }
    if(tool==='XABCD pattern'||tool==='Cypher pattern'){
      for(const i of [0,2]){
        ctx.fillStyle=d.color+'28';ctx.beginPath();
        ctx.moveTo(p[i].x,p[i].y);ctx.lineTo(p[i+1].x,p[i+1].y);ctx.lineTo(p[i+2].x,p[i+2].y);ctx.fill();
      }
      ctx.fillStyle=d.color;
      for(let i=2;i<p.length;i++){
        const previous=d.points[i-1].price-d.points[i-2].price;
        if(previous)text(Math.abs((d.points[i].price-d.points[i-1].price)/previous).toFixed(3),
          (p[i].x+p[i-2].x)/2,(p[i].y+p[i-2].y)/2);
      }
    }
  }else if(pitchfork(tool)){
    const middle={x:(x2+c.x)/2,y:(y2+c.y)/2};
    const origin=tool==='Schiff pitchfork'?{x,y:(y+y2)/2}
      :tool==='Modified Schiff pitchfork'?{x:(x+x2)/2,y:(y+y2)/2}
      :tool==='Inside pitchfork'?{x:mix(x,middle.x,.5),y:mix(y,middle.y,.5)}:a;
    line(x2,y2,c.x,c.y);ray(origin,middle);
    for(const point of [b,c])ray(point,{x:point.x+middle.x-origin.x,y:point.y+middle.y-origin.y});
  }else switch(tool){
    case 'Horizontal': case 'Horizontal ray': case 'Cross line':
      line(tool==='Horizontal ray'?x:0,y,w,y);
      if(tool==='Cross line')line(x,0,x,h);
      text(formatPrice(start.price),tool==='Horizontal ray'?x+6:8,y-5);
      break;
    case 'Vertical': line(x,0,x,h);break;
    case 'Ray': case 'Extended line':
      if(d.autoTrendline){
        // Automatic lines show the observed structure and a modest forward guide,
        // not an unlimited price projection across empty future space.
        const last=bars.at(-1),latest=last?timeX(last.time):null;
        const forward=Math.max(4,Math.min(40,elapsed*.25));
        if(dx>0&&elapsed>0){
          const until=Math.max(x2,latest??x2)+dx/elapsed*forward;
          line(x,y,until,y+dy*(until-x)/dx);
        }else line(x,y,x2,y2);
      }else ray(a,b,tool==='Extended line');
      if(d.autoTrendline&&x2>=0&&x2<=w&&y2>=0&&y2<=h)text(autoTrendlineStyle[d.autoTrendline].short,Math.max(3,Math.min(w-32,x2+5)),Math.max(14,y2-6));
      break;
    case 'Measure': {
      if(right<0||left>w||Math.max(y,y2)<0||top>h)break;
      const {price,span}=measurement(start,end,space.times,space.interval,d.symbol);
      const color=drawingColor(d);
      const midX=x+dx/2, midY=y+dy/2;
      ctx.fillStyle=color+'30';ctx.fillRect(x,y,dx,dy);
      ctx.strokeStyle=color;ctx.lineWidth=1.5;
      if(Math.abs(dx)>16)arrow({x,y:midY},{x:x2,y:midY});
      else line(x,midY,x2,midY);
      if(Math.abs(dy)>16)arrow({x:midX,y},{x:midX,y:y2});
      else line(midX,y,midX,y2);
      ctx.font='600 12px "DM Sans Variable",system-ui';
      const width=Math.max(16,Math.min(w-6,Math.ceil(Math.max(ctx.measureText(price).width,ctx.measureText(span).width))+20));
      const height=44;
      const above=top-height-9,below=Math.max(y,y2)+9;
      const preferred=dy<=0 ? (above>=3?above:below) : (below+height<h?below:above);
      const bx=Math.max(3,Math.min(w-width-3,midX-width/2));
      const by=Math.max(3,Math.min(h-height-3,preferred));
      ctx.fillStyle=color;ctx.beginPath();ctx.roundRect(bx,by,width,height,5);ctx.fill();
      ctx.fillStyle='#fff';ctx.textAlign='center';
      ctx.fillText(price,bx+width/2,by+17,width-10);
      ctx.fillText(span,bx+width/2,by+33,width-10);
      ctx.fillStyle=color;
      textHit.rect(bx,by,width,height);
      break;
    }
    case 'Info line': case 'Date range': case 'Price range': case 'Date and price range': {
      if(tool!=='Info line'){ path.rect(x,y,dx,dy);fill=true; }
      if(tool==='Price range')arrow(a,{x,y:y2});
      else if(tool==='Date range')arrow(a,{x:x2,y});
      else arrow(a,b);
      const {price,span}=measurement(start,end,space.times,space.interval,d.symbol);
      const value=tool==='Date range'?span:tool==='Price range'?price:price+' · '+span;
      text(value,Math.max(4,Math.min(w-ctx.measureText(value).width-5,left+4)),Math.max(14,top-6));
      break;
    }
    case 'Trend angle': {
      const angle=Math.atan2(-dy,dx);
      line(x,y,x2,y2);line(x,y,x+42,y);
      path.moveTo(x+28,y);path.arc(x,y,28,0,-angle,angle>0);
      text((angle*180/Math.PI).toFixed(1)+'°',x+34,y-5);break;
    }
    case 'Parallel channel': case 'Flat top/bottom': case 'Disjoint channel': case 'Fib channel': {
      const offset=dx?c.y-y-dy*(c.x-x)/dx:c.y-y;
      const from=tool==='Disjoint channel'?c:{x,y:tool==='Flat top/bottom'?c.y:y+offset};
      const to=tool==='Disjoint channel'?e:{x:x2,y:tool==='Flat top/bottom'?c.y:y2+offset};
      for(const level of tool==='Fib channel'?fib:[0,.5,1]){
        const py=mix(y2,to.y,level);
        line(mix(x,from.x,level),mix(y,from.y,level),mix(x2,to.x,level),py);
        if(tool==='Fib channel')text(String(level),x2+5,py);
      }
      break;
    }
    case 'Regression trend': {
      const lo=Math.min(index(start.time),index(end.time)),count=elapsed+1;
      if(count<2)break;
      let sum=0,cov=0,variance=0;
      const mid=(count-1)/2;
      for(let i=0;i<count;i++){
        const close=bars[lo+i].close;
        sum+=close;cov+=(i-mid)*close;variance+=(i-mid)**2;
      }
      const slope=cov/variance,mean=sum/count;
      let squared=0;
      for(let i=0;i<count;i++)squared+=(bars[lo+i].close-mean-slope*(i-mid))**2;
      const dev=Math.sqrt(squared/count);
      for(const k of [-2,0,2]){
        const y0=priceY(mean-mid*slope+k*dev),y1=priceY(mean+mid*slope+k*dev);
        if(y0!==null&&y1!==null)line(left,y0,right,y1);
      }
      break;
    }
    case 'Fibonacci': case 'Trend-based fib extension': {
      const extension=tool!=='Fibonacci';
      if(extension)chain(p);
      for(const level of extension?extensions:fib){
        const price=(extension?third.price:start.price)+delta*level,py=priceY(price);
        if(py===null)continue;
        const edge=extension?w:right;
        line(extension?c.x:left,py,edge,py);
        text(level+'  '+formatPrice(price),extension?c.x+4:edge+4,py-3);
      }
      break;
    }
    case 'Fib time zone':case 'Trend-based fib time':
      for(const n of periods){const px=(tool==='Fib time zone'?x:c.x)+n*dx;line(px,0,px,h);text(String(n),px+3,14);}
      break;
    case 'Fib speed resistance fan':case 'Gann fan':
      for(const ratio of tool==='Gann fan'?[.125,.25,1/3,.5,1,2,3,4,8]:fib){
        ray(a,{x:x2,y:y+dy*ratio});text(String(+ratio.toFixed(3)),x2+3,y+dy*ratio-3);
      }
      break;
    case 'Fib circles':case 'Fib speed resistance arcs':
      for(const level of fib.slice(1)){
        const r=Math.hypot(dx,dy)*level,angle=tool==='Fib circles'?0:dy<0?Math.PI:0;
        path.moveTo(x+r*Math.cos(angle),y);path.arc(x,y,r,angle,tool==='Fib circles'?tau:angle+Math.PI);
      }
      break;
    case 'Fib spiral': {
      const r=Math.hypot(dx,dy),angle=Math.atan2(dy,dx);
      // A quarter rotation scales the radius by the golden ratio.
      for(let i=-240;i<=96;i++){
        const theta=i*Math.PI/96, radius=r*Math.pow((1+Math.sqrt(5))/2,theta*2/Math.PI);
        const px=x+radius*Math.cos(angle+theta),py=y+radius*Math.sin(angle+theta);
        if(i===-240)path.moveTo(px,py);else path.lineTo(px,py);
      }
      break;
    }
    case 'Fib wedge': case 'Pitchfan': case 'Sector': {
      const start=Math.atan2(dy,dx),end=Math.atan2(c.y-y,c.x-x);
      const angle=Math.atan2(Math.sin(end-start),Math.cos(end-start)),length=Math.hypot(dx,dy);
      if(tool==='Sector'){
        path.moveTo(x,y);path.arc(x,y,length,start,start+angle,angle<0);path.closePath();fill=true;
      }else if(tool==='Pitchfan'){
        const mid={x:(x2+c.x)/2,y:(y2+c.y)/2};
        line(x2,y2,c.x,c.y);
        for(const slope of [-2,-1,-.5,0,.5,1,2])ray(a,{x:mid.x+slope*(x2-mid.x),y:mid.y+slope*(y2-mid.y)});
      }else{
        ray(a,b);ray(a,c);
        for(const level of fib.slice(1)){
          path.moveTo(x+level*dx,y+level*dy);path.arc(x,y,length*level,start,start+angle,angle<0);
        }
      }
      break;
    }
    case 'Gann square': {
      const side=Math.max(Math.abs(dx),Math.abs(dy)),sx=dx<0?-side:side,sy=dy<0?-side:side;
      for(let n=0;n<=8;n++){
        const px=x+sx*n/8,py=y+sy*n/8;
        line(x,py,x+sx,py);line(px,y,px,y+sy);
        if(n===4||n===8){line(x,y,px,y+sy);line(x,y,x+sx,py);}
      }
      line(x,y+sy,x+sx,y);
      break;
    }
    case 'Gann box':
      for(const t of [0,.25,.5,.75,1]){
        const px=mix(x,x2,t),py=mix(y,y2,t);
        line(px,y,px,y2);line(x,py,x2,py);
      }
      line(x,y,x2,y2);line(x,y2,x2,y);break;
    case 'Sine line': {
      if(Math.abs(dx)<1)break;
      for(let i=0;i<=w;i++){
        const py=(y+y2)/2-dy/2*Math.cos(Math.PI*(i-x)/dx);
        if(i)path.lineTo(i,py);else path.moveTo(i,py);
      }
      break;
    }
    case 'Cyclic lines':case 'Time cycles': {
      const step=Math.abs(dx);
      if(step<1)break;
      for(let px=x%step-step;px<=w;px+=step){
        if(tool==='Cyclic lines')line(px,0,px,h);
        else {path.moveTo(px,h);path.arc(px+step/2,h,step/2,Math.PI,tau);}
      }
      break;
    }
    case 'Fixed range volume profile': case 'Anchored volume profile': {
      const latest=bars.at(-1)!;
      const to=tool==='Anchored volume profile'?latest.time:end.time;
      const fromIndex=index(start.time),toIndex=index(to);
      const bins=volumeProfile(bars,Math.min(fromIndex,toIndex),Math.max(fromIndex,toIndex));
      const peak=Math.max(...bins.map(bin=>bin.up+bin.down));
      const stopX=timeX(to)??x2,base=Math.min(x,stopX),span=Math.max(12,Math.abs(stopX-x)*.5);
      if(!peak)break;
      for(const row of bins){
        const high=priceY(row.high),low=priceY(row.low);if(low===null||high===null)continue;
        const upWidth=span*row.up/peak,downWidth=span*row.down/peak;
        ctx.fillStyle='#22ab9488';ctx.fillRect(base,high,upWidth,low-high);
        ctx.fillStyle='#f7525f88';ctx.fillRect(base+upWidth,high,downWidth,low-high);
        if(row.up+row.down===peak)line(base,(low+high)/2,Math.max(x,stopX),(low+high)/2);
      }
      ctx.fillStyle=d.color;
      const top=priceY(bins.at(-1)!.high),bottom=priceY(bins[0].low);
      if(top!==null&&bottom!==null){
        line(base,top,base,bottom);text('Est. volume',base+3,top-5);
      }
      break;
    }
    case 'Bars pattern': {
      const lo=Math.min(index(start.time),index(end.time)),hi=Math.max(index(start.time),index(end.time));
      const first=timeX(bars[lo].time);if(first===null)break;
      // The first source open sits at the destination, including in the drag preview.
      const copyY=(price:number)=>priceY(translatePrice(price,bars[lo].open,third.price,space.logarithmic));
      for(let i=lo;i<=hi;i++){
        const bar=bars[i],px=timeX(bar.time);if(px===null)continue;
        const high=copyY(bar.high),low=copyY(bar.low),open=copyY(bar.open),close=copyY(bar.close);
        if(high===null||low===null||open===null||close===null)continue;
        const at=c.x+px-first;
        line(at,high,at,low);line(at-3,open,at,open);line(at,close,at+3,close);
      }
      break;
    }
    case 'Ghost feed':
      ctx.globalAlpha=.7;
      for(let i=1;i<p.length;i++){
        const u=p[i-1],v=p[i],n=Math.max(1,Math.min(w,Math.abs(index(d.points[i-1].time)-index(d.points[i].time))));
        const width=Math.max(1,Math.abs(v.x-u.x)/n*.65);
        for(let j=1;j<=n;j++){
          const px=mix(u.x,v.x,j/n),py=mix(u.y,v.y,(j-1)/n),close=mix(u.y,v.y,j/n);
          path.rect(px-width/2,py,width,close-py);line(px,Math.min(py,close)-3,px,Math.max(py,close)+3);
        }
      }
      break;
    case 'Anchored VWAP': {
      let sum=0,volume=0,started=false;
      for(let i=index(start.time);i<bars.length;i++){
        const bar=bars[i];sum+=(bar.high+bar.low+bar.close)/3*bar.volume;volume+=bar.volume;
        const px=timeX(bar.time),py=volume?priceY(sum/volume):null;
        if(px===null||py===null)continue;
        if(started)path.lineTo(px,py);else {path.moveTo(px,py);started=true;}
      }
      break;
    }
    case 'Arrow marker': {
      const angle=Math.atan2(dy,dx);
      const at=(u:number,v:number)=>({x:x2-u*Math.cos(angle)+v*Math.sin(angle),y:y2-u*Math.sin(angle)-v*Math.cos(angle)});
      const size=Math.hypot(dx,dy);
      chain([b,at(15,9),at(15,4),at(size,4),at(size,-4),at(15,-4),at(15,-9)],true);
      ctx.fill(path);break;
    }
    case 'Forecast': case 'Arrow':
      arrow(a,b);
      if(tool==='Forecast')text(formatPrice(end.price)+' · '+priceChange(start.price,end.price,d.symbol),x2+5,y2-5);
      break;
    case 'Arrow up': case 'Arrow down':
      ctx.lineWidth=3;arrow({x,y:y+(tool==='Arrow up'?24:-24)},a);break;
    case 'Rectangle':path.rect(x,y,dx,dy);fill=true;break;
    case 'Rotated rectangle': {
      const k=((c.y-y)*dx-(c.x-x)*dy)/(dx*dx+dy*dy||1);
      chain([a,b,{x:x2-dy*k,y:y2+dx*k},{x:x-dy*k,y:y+dx*k}],true);fill=true;break;
    }
    case 'Triangle':chain(p,true);fill=true;break;
    case 'Circle':path.arc(x,y,Math.hypot(dx,dy),0,tau);fill=true;break;
    case 'Ellipse':path.ellipse(x+dx/2,y+dy/2,Math.abs(dx/2),Math.abs(dy/2),0,0,tau);fill=true;break;
    case 'Arc': {
      const cx=c.x-x,cy=c.y-y,det=2*(dx*cy-dy*cx);
      if(Math.abs(det)<.01){chain(p);break;}
      const u=((dx*dx+dy*dy)*cy-(cx*cx+cy*cy)*dy)/det;
      const v=((cx*cx+cy*cy)*dx-(dx*dx+dy*dy)*cx)/det;
      path.arc(x+u,y+v,Math.hypot(u,v),Math.atan2(-v,-u),Math.atan2(cy-v,cx-u),det<0);break;
    }
    case 'Curve':path.moveTo(x,y);path.quadraticCurveTo(x2,y2,c.x,c.y);break;
    case 'Double curve':path.moveTo(x,y);path.bezierCurveTo(x2,y2,c.x,c.y,e.x,e.y);break;
    case 'Highlighter':ctx.globalAlpha=.35;ctx.lineWidth=16;radius=12;chain(p);break;
    case 'Brush':ctx.lineWidth=3;chain(p);break;
    case 'Polyline':chain(p,true);fill=true;break;
    case 'Path':chain(p);arrow(p[p.length-2],p[p.length-1]);break;
    case 'Table': {
      const rows=(d.text||'A,B | C,D').split('|').map(row=>row.split(',').map(cell=>cell.trim()));
      const columns=Math.max(...rows.map(row=>row.length));
      const widths=Array.from({length:columns},(_,i)=>Math.max(...rows.map(row=>ctx.measureText(row[i]??'').width))+18);
      for(let r=0;r<rows.length;r++){
        let at=x;
        for(let col=0;col<columns;col++){
          path.rect(at,y+r*22,widths[col],22);text(rows[r][col]??'',at+9,y+r*22+15);at+=widths[col];
        }
      }
      fill=true;break;
    }
    case 'Pin':
      path.moveTo(x,y);path.arc(x,y-18,9,Math.PI*.82,Math.PI*.18);path.closePath();fill=true;
      path.moveTo(x+3,y-18);path.arc(x,y-18,3,0,tau);break;
    case 'Comment': {
      const value=d.text||'Comment';
      path.roundRect(x+4,y-34,ctx.measureText(value).width+18,24,7);
      line(x,y,x+11,y-10);text(value,x+13,y-18);fill=true;break;
    }
    case 'Text':text(d.text||'Text',x+4,y-4);break;
    case 'Price label':case 'Note':case 'Callout':case 'Signpost':case 'Price note': {
      const value=tool.startsWith('Price')?formatPrice(start.price):d.text||'Note';
      const px=x2+6,py=y2-(tool==='Signpost'?40:12);
      line(x,y,px,py);
      path.rect(px,py-16,ctx.measureText(value).width+14,22);fill=true;
      text(value,px+7,py);break;
    }
    case 'Flag':line(x,y,x,y-36);chain([{x,y:y-36},{x:x+23,y:y-29},{x,y:y-22}],true);fill=true;break;
    default:chain(p);
  }
  if(fill){ctx.globalAlpha=.12;ctx.fill(path);ctx.globalAlpha=1;}
  ctx.stroke(path);
  if(!freehand(tool)&&!stamp){
    for(const point of p){ctx.beginPath();ctx.arc(point.x,point.y,3,0,tau);ctx.fill();}
  }
  ctx.restore();
  path.addPath(textHit);
  return {drawing:d,path,points:p,radius};
}
