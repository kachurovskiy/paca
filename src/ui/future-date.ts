import type { IChartApi, Logical } from 'lightweight-charts';
import { nextDate, tradingDate } from '../core/exchange-session';
import { estimatedDate, type Cadence } from '../charting/projection';
import { localTimeZone } from './time-zone';

function labels(timeZone:string) {
  const date = {timeZone,month:'short',day:'numeric'} as const;
  return {
    yearLabel:new Intl.DateTimeFormat('en-US',{timeZone,year:'numeric'}),
    monthLabel:new Intl.DateTimeFormat('en-US',{timeZone,month:'short'}),
    dateLabel:new Intl.DateTimeFormat('en-US',date),
    timeLabel:new Intl.DateTimeFormat('en-US',{timeZone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}),
    crosshairDate:new Intl.DateTimeFormat('en-US',{...date,year:'numeric'}),
    crosshairTime:new Intl.DateTimeFormat('en-US',{...date,year:'numeric',hour:'2-digit',minute:'2-digit'}),
  };
}
const local = labels(localTimeZone), equity = labels('America/New_York'), utc = labels('UTC');
// Daily/weekly/monthly bars represent calendar periods, not local midnight instants.
export const chartLabels = (continuous:boolean, intraday = false) => intraday ? local : continuous ? utc : equity;

/** The chart paints its own date for known slots unless the cursor is hidden or a drawing owns the pointer. */
export function attachFutureDate(element: HTMLElement, chart: IChartApi, timeline: () => readonly number[],
  latest: () => number | undefined, interval: () => number, continuous: () => boolean) {
  const axis = chart.timeScale();
  const label = document.createElement('span');
  label.className = 'chart-future-date';
  label.hidden = true;
  element.appendChild(label);
  const hide = () => { if (!label.hidden) label.hidden = true; };
  const update = (index?: Logical, captured = false) => {
    const times = timeline(), last = times.at(-1), real = latest();
    if (index == null || real === undefined || last === undefined || index < 0) return hide();
    const known = times[index];
    const tool = element.dataset.tool;
    if (known !== undefined && (known <= real || (!captured && tool !== 'Arrow cursor' && tool !== 'Dot'))) return hide();
    const x = axis.logicalToCoordinate(index);
    if (x === null || x < 0 || x > axis.width()) return hide();
    const {crosshairDate,crosshairTime}=chartLabels(continuous(), interval() < 86400);
    let text: string;
    if (known !== undefined) text = (interval() < 86400 ? crosshairTime : crosshairDate).format(known * 1000);
    else {
      const steps = index - times.length + 1;
      const seconds = interval();
      if (seconds < 86400) text = 'Est. ' + crosshairTime.format((last + steps * seconds) * 1000);
      else {
        const cadence: Cadence = seconds === 86400 ? 'daily' : seconds === 604800 ? 'weekly' : 'monthly';
        const start = continuous() ? new Date(last*1000).toISOString().slice(0,10) : tradingDate(last * 1000);
        const date = continuous() && cadence==='daily' ? nextDate(start, steps) : estimatedDate(start, cadence, steps);
        text = 'Est. ' + crosshairDate.format(Date.parse(date + 'T12:00Z'));
      }
    }
    if (label.textContent !== text) label.textContent = text;
    label.hidden = false;
    const width = label.offsetWidth;
    const left = Math.max(0, Math.min(axis.width() - width, x - width / 2));
    label.style.left = chart.priceScale('left').width() + left + 'px';
  };
  const move = (event: PointerEvent) => {
    if (!element.hasPointerCapture(event.pointerId)) return;
    const x = event.clientX - element.getBoundingClientRect().left - chart.priceScale('left').width();
    update(axis.coordinateToLogical(x) ?? undefined, true);
  };
  element.addEventListener('pointermove', move, true);
  element.addEventListener('pointerleave', hide);
  element.addEventListener('lostpointercapture', hide);
  return {update, detach: () => {
    element.removeEventListener('pointermove', move, true);
    element.removeEventListener('pointerleave', hide);
    element.removeEventListener('lostpointercapture', hide);
    label.remove();
  }};
}
