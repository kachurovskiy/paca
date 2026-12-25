import { createChart, ColorType, CrosshairMode, TickMarkType, type Time } from 'lightweight-charts';
import { chartLabels } from './future-date';

/** Shared theme, date labels and canvas defaults for interactive and Explore charts. */
export function createChartCanvas(container: HTMLElement, interval: () => number, continuous: () => boolean, compact = false) {
  const style=getComputedStyle(container),color=(name:string)=>style.getPropertyValue(name).trim();
  const borderColor=color('--line'),crosshairLine={color:color('--muted'),labelBackgroundColor:color('--text')};
  const chart=createChart(container,{autoSize:true,
    layout:{background:{type:ColorType.Solid,color:color('--surface')},textColor:color('--secondary'),fontFamily:'DM Sans Variable, system-ui',fontSize:compact?10:12,
      panes:{separatorColor:borderColor,separatorHoverColor:color('--border'),enableResize:true}},
    grid:{vertLines:{color:color('--grid')},horzLines:{color:color('--grid')}},
    ...(compact?{}:{crosshair:{mode:CrosshairMode.Normal,vertLine:crosshairLine,horzLine:crosshairLine}}),
    leftPriceScale:{borderColor},rightPriceScale:{borderColor,...(compact?{scaleMargins:{top:.08,bottom:.23}}:{minimumWidth:62})},
    timeScale:{borderColor,timeVisible:compact?interval()<86400:true,secondsVisible:false,...(compact?{}:{rightOffset:5}),minBarSpacing:compact ? .01 : .001,
      enableConflation:true,lockVisibleTimeRangeOnResize:true,
      tickMarkFormatter:(time:Time,type:TickMarkType)=>{
        const intraday=interval()<86400;
        if(!compact&&!intraday&&(type===TickMarkType.Year||type===TickMarkType.Month))return null;
        const labels=chartLabels(continuous(),intraday);
        const format=type===TickMarkType.Year?labels.yearLabel:type===TickMarkType.Month?labels.monthLabel
          :type!==TickMarkType.DayOfMonth&&intraday?labels.timeLabel:labels.dateLabel;
        return format.format(Number(time)*1000);
      }},
    localization:{locale:'en-US',timeFormatter:(time:Time)=>chartLabels(continuous(),interval()<86400)[interval()<86400?'crosshairTime':'crosshairDate'].format(Number(time)*1000)},
    ...(compact?{handleScroll:{mouseWheel:false,pressedMouseMove:true,horzTouchDrag:true,vertTouchDrag:false},
      handleScale:{mouseWheel:false,pinch:true,axisPressedMouseMove:true}}:{}),
  });
  return {chart,accent:color('--accent')};
}
