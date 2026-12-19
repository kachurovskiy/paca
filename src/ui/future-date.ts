import type { IChartApi, Logical } from 'lightweight-charts';
import { tradingDate } from '../core/exchange-session';
import { estimatedDate, type Cadence } from '../charting/projection';

export const crosshairDate = new Intl.DateTimeFormat('en-US', {timeZone:'America/New_York',month:'short',day:'numeric',year:'numeric'});
export const crosshairTime = new Intl.DateTimeFormat('en-US', {timeZone:'America/New_York',month:'short',day:'numeric',year:'numeric',hour:'2-digit',minute:'2-digit'});

/** The chart paints its own date for known slots unless the cursor is hidden or a drawing owns the pointer. */
export function attachFutureDate(element: HTMLElement, chart: IChartApi, timeline: () => readonly number[],
  latest: () => number | undefined, interval: () => number) {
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
    let text: string;
    if (known !== undefined) text = crosshairDate.format(known * 1000);
    else {
      const steps = index - times.length + 1;
      // Beyond a daily projection on an intraday chart, continue in daily steps.
      const seconds = last > real ? Math.max(interval(), 86400) : interval();
      if (seconds < 86400) text = 'Est. ' + crosshairTime.format((last + steps * seconds) * 1000);
      else {
        const cadence: Cadence = seconds === 86400 ? 'daily' : seconds === 604800 ? 'weekly' : 'monthly';
        const date = estimatedDate(tradingDate(last * 1000), cadence, steps);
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
