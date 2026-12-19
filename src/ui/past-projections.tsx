import { useState } from 'preact/hooks';
import type { PastProjection } from '../charting/past-projections';
import { money } from './hooks';

const date = new Intl.DateTimeFormat('en-US', {timeZone:'America/New_York', month:'short', day:'numeric', year:'numeric'});

function returns(p: PastProjection) {
  const change = (price: number) => {
    const pct = (price / p.points[0].median - 1) * 100;
    return (pct > 0 ? '+' : '') + pct.toFixed(2) + '%';
  };
  return [change(p.points.at(-1)!.median), change(p.comparison.actual.at(-1)!.close)];
}

function ComparisonPlot({path}: {path: PastProjection}) {
  const {points, comparison} = path;
  const prices = [points[0].median, ...comparison.actual.map(b => b.close)];
  const low = Math.min(...prices, ...points.map(p => p.low)), high = Math.max(...prices, ...points.map(p => p.high));
  const xy = (value: number, i: number) => `${4 + 292 * i / (prices.length - 1)},${high === low ? 45 : 85 - 80 * (value - low) / (high - low)}`;
  const start = xy(prices[0], 0);
  const band = [...points.map((p,i) => xy(p.high,i)), ...points.map((p,i) => xy(p.low,i)).reverse()];
  return <svg viewBox="0 0 300 90" role="img" aria-label="Projected median and middle 50% compared with actual closes">
    <path d={`M${start} H296`} stroke="var(--line)"/>
    <polygon points={band.join(' ')} fill="#8551ed22"/>
    <polyline points={points.map((p,i) => xy(p.median,i)).join(' ')} stroke="#7043ca" stroke-dasharray="4 3"/>
    <polyline points={prices.map(xy).join(' ')} stroke="#2063ad"/>
  </svg>;
}

export function PastProjections({paths, inspect}: {paths: PastProjection[]; inspect: (time:number) => void}) {
  const [months, setMonths] = useState(6);
  const path = paths.find(p => p.months === months) ?? paths[0];
  const end = path.points.at(-1)!;
  const observed = path.comparison.actual;
  const [median, actual] = returns(path);
  return <section class="past-projections" aria-label="Past projections">
    <div>{date.format(path.anchor * 1000)} – {date.format(end.time * 1000)}</div>
    <div>{path.horizon} horizon · {observed.length}/{path.steps} {path.cadence} steps{observed.length < path.steps && ' · Partial'}</div>
    <ComparisonPlot path={path}/>
    <div class="past-values">
      <span>Median <b>{money(end.median)} ({median})</b></span>
      <span>Actual <b>{money(observed.at(-1)!.close)} ({actual})</b></span>
    </div>
    {path.onChart
      ? <button class="past-inspect" onClick={() => inspect(path.anchor)}>Show on chart</button>
      : <small>Daily closes shown here. This start is outside the loaded intraday candles.</small>}
    <div class="past-row"><span>Start</span><span>Horizon</span><span>Median</span><span>Actual</span></div>
    {paths.map(p => {
      const [predicted, realized] = returns(p);
      return <button class="past-row" aria-pressed={p === path} title={date.format(p.anchor * 1000)}
        key={p.anchor} onClick={event => {
          setMonths(p.months);
          event.currentTarget.closest('.projection-details')?.scrollTo(0, 0);
        }}>
        <span>{p.months} mo ago</span><span>{p.horizon}{p.comparison.actual.length < p.steps && '*'}</span><b>{predicted}</b><b>{realized}</b>
      </button>;
    })}
    {paths.some(p => p.comparison.actual.length < p.steps) && <small>* Partial horizon. Later closes are still pending.</small>}
    <small>Each forecast uses prices through its start. Returns stop at the last completed candle or the end of the forecast, whichever comes first.</small>
  </section>;
}
