import { useEffect, useMemo, useState } from 'preact/hooks';
import type { Session } from '../app/session';
import { tradingDate } from '../core/exchange-session';
import { candles } from '../charting/data';
import type { ChartConfig } from '../charting/workspace';
import type { Candle } from '../charting/types';
import { horizons, projectionSpec, projectionDates, projectPrices, requiredBars, type Horizon, type Projection } from '../charting/projection';
import { money } from './hooks';
import { Icon } from './icons';
import './chart-projection.css';

function horizonFor(chart: ChartConfig) {
  return chart.timeframe === '1Month' && chart.projection === '5D' ? '1M' : chart.projection;
}

export function ProjectionControl({chart, change}: {chart: ChartConfig; change: (horizon?: Horizon) => void}) {
  const horizon = horizonFor(chart);
  return <div class="projection-control">
    <button aria-label="Projection" title="Project historical price patterns" aria-pressed={!!horizon}
      onClick={() => change(horizon ? undefined : '1M')}><Icon name="forecast" size={17}/><span>Projection</span></button>
    {horizon && <select aria-label="Projection horizon" value={horizon}
      onChange={event => change(event.currentTarget.value as Horizon)}>
      {Object.entries(horizons).filter(([id]) => id !== '5D' || chart.timeframe !== '1Month')
        .map(([id,label]) => <option value={id}>{label}</option>)}
    </select>}
  </div>;
}

interface Inputs { key: string; days: string[]; daily?: Candle[]; error?: string }
interface State { projection?: Projection; message?: string }

export function useProjection(session: Session, config: ChartConfig, bars: Candle[], ready: boolean, replaying: boolean): State {
  const horizon = horizonFor(config);
  const {cadence, steps} = projectionSpec(config.timeframe, horizon ?? '1M');
  const last = bars.at(-1);
  const date = horizon && ready && !replaying && last ? tradingDate(last.time * 1000) : '';
  const intraday = cadence === 'daily' && config.timeframe !== '1Day';
  const key = date && cadence === 'daily' ? `${config.symbol}/${date}/${intraday}` : '';
  const [inputs, setInputs] = useState<Inputs>();
  useEffect(() => {
    setInputs(undefined);
    if (!key) return;
    const controller = new AbortController();
    const {signal} = controller;
    // Load daily history once per trading date for an intraday projection.
    // Always use the price on this chart for the live, partial day.
    const daily = intraday ? session.market.bars(config.symbol, '1Day', signal)
      .then(rows => candles(rows).filter(b => b.time < Date.parse(date) / 1000)) : undefined;
    Promise.all([session.market.futureSessions(date, signal).catch(() => []), daily]).then(([days, daily]) => {
      if (!signal.aborted) setInputs({key, days, daily});
    }).catch(() => {
      if (!signal.aborted) setInputs({key, days: [], error: 'Daily history unavailable. Toggle Projection to retry.'});
    });
    return () => controller.abort();
  }, [session, key]);
  const dates = useMemo(() => date && (!key || inputs?.key === key)
    ? projectionDates(date, cadence, steps, inputs?.days ?? []) : null, [date, key, inputs, cadence, steps]);
  return useMemo(() => {
    if (!horizon) return {};
    if (replaying) return {message:'Paused during replay'};
    if (ready && !last) return {message:'No candles available'};
    if (!ready || !dates || !last) return {message:'Loading history…'};
    if (key && inputs?.error) return {message:inputs.error};
    const history = intraday ? [...(inputs?.daily ?? []), last] : bars;
    if (history.length < requiredBars(steps))
      return {message:`Need ${requiredBars(steps)} ${cadence} bars · ${history.length} available`};
    const result = projectPrices(history, dates.times);
    if (!result) return {message:'Too few separate patterns. Try a shorter horizon.'};
    return {projection:{...result, cadence, estimated:dates.estimated}};
  }, [horizon, replaying, ready, dates, last, key, inputs, intraday, bars, steps, cadence]);
}

const dateLabel = new Intl.DateTimeFormat('en-US', {timeZone:'America/New_York', month:'short', day:'numeric', year:'numeric'});

export function projectedPrice(projection: Projection, value: number) {
  const change = (value / projection.points[0].median - 1) * 100;
  const price = value < 1 ? '$' + value.toFixed(4) : money(value);
  return `${price} (${change > 0 ? '+' : ''}${change.toFixed(2)}%)`;
}

export function ProjectionLegend({state, remove}: {state: State; remove: () => void}) {
  const {projection: p, message} = state;
  const [expanded, setExpanded] = useState(false);
  if (!p && !message) return null;
  const end = p?.points.at(-1);
  const label = p && end ? `${p.cadence} · ${p.samples.length} patterns · ${projectedPrice(p, end.median)}` : message;
  return <div class="projection-legend">
    <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
      title="Projection details">Projection · {label}{p?.estimated && ' · Est. dates'}</button>
    <button aria-label="Hide projection" onClick={remove}>×</button>
    {expanded && <div class="projection-details" role="region" aria-label="Projection details">
      <strong>Historical projection</strong>
      <button class="icon-button" aria-label="Close projection details" onClick={() => setExpanded(false)}><Icon name="close" size={15}/></button>
      {p && end ? <>
        <p>{dateLabel.format(end.time*1000)} · {p.points.length - 1} {p.cadence} steps</p>
        <p>Median <b>{projectedPrice(p, end.median)}</b><br/>Middle 50% <b>{money(end.low)} – {money(end.high)}</b></p>
        <p>The dashed line shows the median return after the {p.samples.length} closest historical patterns, each covering 20 price moves. The shaded band shows the middle half of those outcomes at each step. Future prices can fall outside this range.</p>
        {p.estimated && <p>Estimated weekdays. Exchange holidays may differ.</p>}
        <details><summary>Pattern end dates</summary>{p.samples.map(t => dateLabel.format(t*1000)).join(' · ')}</details>
      </> : <p>{message}</p>}
    </div>}
  </div>;
}
