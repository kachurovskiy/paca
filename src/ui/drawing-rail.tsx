import { useEffect, useState } from 'preact/hooks';
import { stamps, toolGroups, toolName, type DrawingTool } from '../charting/tools';
import { Icon, type IconName } from './icons';
import { PopupMenu, type MenuItem, type MenuSpec } from './popup-menu';

const icons: Partial<Record<DrawingTool,IconName>> = {
  'Fib spiral':'spiral','Fib wedge':'fan',Pitchfan:'fan','Gann square':'grid','Sine line':'wave',
  'Bars pattern':'bars','Ghost feed':'bars',Sector:'angle','Anchored volume profile':'profile',
  'Fixed range volume profile':'profile','Arrow marker':'arrow',Arc:'curve',Comment:'callout',Table:'grid',Pin:'pin',
  Cursor:'crosshair',Dot:'dot','Arrow cursor':'cursor',Eraser:'eraser',
  'Trend line':'segment',Ray:'ray','Info line':'trend','Extended line':'trend','Trend angle':'angle',
  Horizontal:'horizontal','Horizontal ray':'horizontal',Vertical:'vertical','Cross line':'crossline',
  'Parallel channel':'channel','Regression trend':'channel','Flat top/bottom':'channel','Disjoint channel':'channel',
  Pitchfork:'fork','Schiff pitchfork':'fork','Modified Schiff pitchfork':'fork','Inside pitchfork':'fork',
  Fibonacci:'fibLevels','Trend-based fib extension':'fibonacci','Fib channel':'channel','Fib time zone':'timeLines',
  'Fib speed resistance fan':'fan','Trend-based fib time':'timeLines','Fib circles':'circle',
  'Fib speed resistance arcs':'curve','Gann box':'grid','Gann fan':'fan',
  'Cyclic lines':'timeLines','Time cycles':'wave',
  'Long position':'long','Short position':'short',Forecast:'forecast','Anchored VWAP':'wave',
  'Date range':'range','Price range':'priceRange','Date and price range':'expand',
  Brush:'brush',Highlighter:'highlight',Arrow:'arrow','Arrow up':'up','Arrow down':'down',
  Rectangle:'rectangle','Rotated rectangle':'rectangle',Circle:'circle',Ellipse:'ellipse',
  Triangle:'triangle',Curve:'curve','Double curve':'curve',Path:'pattern',Polyline:'pattern',
  Text:'text',Note:'note',Callout:'callout','Price label':'tag','Price note':'tag',Signpost:'note',Flag:'flag',
  Measure:'measure','Zoom in':'zoomIn','Zoom out':'zoomOut'
};
export const toolIcon = (t:DrawingTool):IconName => icons[t]??(stamps[t]?'smile':'pattern');

export const initialControls = {
  magnet:false, keep:false, locked:false, hideDrawings:false, hideStudies:false, hideOrders:false, hideSetup:false
};
type Controls = typeof initialControls;
interface Props {
  tool:DrawingTool;
  select:(tool:DrawingTool)=>void;
  controls:Controls;
  setControls:(next:Controls)=>void;
  synced:boolean;
  sync:()=>void;
  objects:boolean;
  toggleObjects:()=>void;
  drawingCount:number;
  studyCount:number;
  remove:(drawings:boolean,studies:boolean)=>void;
}

export function DrawingRail({tool,select,controls,setControls,synced,sync,objects,toggleObjects,drawingCount,studyCount,remove}:Props) {
  const [picked,setPicked]=useState<Record<string,DrawingTool>>({});
  const [menu,setMenu]=useState<MenuSpec>();
  useEffect(()=>{
    const group=toolGroups.find(g=>(g.tools as readonly DrawingTool[]).includes(tool));
    if(group)setPicked(previous=>({...previous,[group.name]:tool}));
  },[tool]);
  const toggle=(key:keyof Controls)=>setControls({...controls,[key]:!controls[key]});
  const open=(anchor:HTMLElement,title:string,groups:MenuItem[][])=>{
    const rect=anchor.getBoundingClientRect();
    setMenu(menu?.title===title?undefined:{anchor,title,x:rect.right+6,y:rect.top-5,groups});
  };
  const button=(label:string,icon:IconName,pressed:boolean,run:()=>void)=>
    <button class="icon-button" aria-label={label} title={label==='Measure tool'?'Measure · Shift+click or Shift+drag for a temporary ruler':label} aria-pressed={pressed} onClick={run}><Icon name={icon} size={21}/></button>;
  const more=(title:string,groups:MenuItem[][])=>
    <button class="rail-more" title={title} aria-label={title} aria-haspopup="menu" aria-expanded={menu?.title===title}
      onClick={e=>open(e.currentTarget,title,groups)}><Icon name="right" size={13}/></button>;
  const hide=(label:string,key:keyof Controls):MenuItem=>({label,checked:controls[key],run:()=>toggle(key)});
  const all=controls.hideDrawings&&controls.hideStudies&&controls.hideOrders&&controls.hideSetup;
  return <div class="drawing-rail" role="toolbar" aria-label="Chart annotations" aria-orientation="vertical">
    {toolGroups.map(group=>{
      const primary=picked[group.name]??group.tools[0];
      const choices=group.tools.map((t):MenuItem=>({
        label:toolName(t),icon:toolIcon(t),stamp:stamps[t],checked:tool===t,
        shortcut:t==='Cursor'?'Esc':undefined,run:()=>select(t)
      }));
      return <div key={group.name} class={'rail-group'+(group.name==='Measure'?' rail-section':'')}>
        {button(primary+' tool',toolIcon(primary),tool===primary,()=>select(primary))}
        {choices.length>1&&more(group.name,group.name==='Trend tools'?[choices.slice(0,9),choices.slice(9,13),choices.slice(13)]:[choices])}
      </div>;
    })}
    <span class="rail-divider"/>
    {button('Magnet','magnet',controls.magnet,()=>toggle('magnet'))}
    {button('Stay in drawing mode','keep',controls.keep,()=>toggle('keep'))}
    {button('Lock all drawings',controls.locked?'lock':'unlock',controls.locked,()=>toggle('locked'))}
    <div class="rail-group">
      {button('Hide drawings',controls.hideDrawings?'eyeOff':'eye',controls.hideDrawings,()=>toggle('hideDrawings'))}
      {more('Hide options',[[hide('Hide drawings','hideDrawings'),hide('Hide indicators','hideStudies'),hide('Hide positions and orders','hideOrders'),hide('Hide trade setup','hideSetup')],
        [{label:'Hide all',checked:all,run:()=>setControls({...controls,hideDrawings:!all,hideStudies:!all,hideOrders:!all,hideSetup:!all})}]])}
    </div>
    {button('Sync drawings in layout','sync',synced,sync)}
    <span class="rail-divider"/>
    <button class="icon-button" title="Remove options" aria-label="Remove options" aria-haspopup="menu"
      aria-expanded={menu?.title==='Remove options'} onClick={e=>open(e.currentTarget,'Remove options',[[
        {label:'Remove drawings ('+drawingCount+')',icon:'trash',disabled:!drawingCount,run:()=>remove(true,false)},
        {label:'Remove indicators ('+studyCount+')',icon:'indicators',disabled:!studyCount,run:()=>remove(false,true)},
        {label:'Remove drawings and indicators',icon:'trash',danger:true,disabled:!drawingCount&&!studyCount,run:()=>remove(true,true)}
      ]])}><Icon name="trash" size={21}/></button>
    <div class="toolbar-spacer"/>
    {button('Object tree','layers',objects,toggleObjects)}
    {menu&&<PopupMenu menu={menu} close={()=>setMenu(undefined)}/>}
  </div>;
}
