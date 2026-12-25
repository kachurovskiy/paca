import { useEffect, useMemo, useState } from 'preact/hooks';
import type { ChartMarket } from '../app/chart-services';
import { isCryptoPair } from '../core/chart-symbol';
import { chartLabels } from './future-date';
import { localTimeZone } from './time-zone';
import { candles } from '../core/candles';
import { INTERVALS, type ChartConfig, type ProjectionPreferences } from '../charting/workspace';
import { projectionTimeline, sessionOffsets } from '../charting/projection-timeline';
import type { Candle } from '../charting/types';
import { forecast, historyThroughCandle, projectionWindow, horizons, projectionOptions, projectionDate, projectionDates, requiredBars, type HorizonSetting, type Projection } from '../analysis/projection';
import { pastProjections, type PastProjection } from '../analysis/past-projections';
import { useProjectionChecks, useProjectionHistory } from './projection-history';
import { chartPrice } from './hooks';
import { Icon } from './icons';
import { PastProjections } from './past-projections';
import { HistoricalSkill, skillLabel, skillTone, useProjectionSkill } from './projection-skill';
import './chart-projection.css';

function horizonFor(chart: ChartConfig) {
  return chart.timeframe === '1Month' && chart.projection === '5D' ? '1M' : chart.projection;
}

export function ProjectionControl({chart, change}: {chart: ChartConfig; change: (horizon?: HorizonSetting) => void}) {
  const horizon = horizonFor(chart);
  return <div class="projection-control">
    <button aria-label="Projection" title="Project historical price patterns" aria-pressed={!!horizon}
      onClick={() => change(horizon ? undefined : 'auto')}><Icon name="forecast" size={17}/><span>Projection</span></button>
    {horizon && <select aria-label="Projection horizon" value={horizon}
      onChange={event => change(event.currentTarget.value as HorizonSetting)}>
      {Object.entries(horizons).filter(([id]) => id !== '5D' || chart.timeframe !== '1Month')
        .map(([id,label]) => <option value={id}>{label}</option>)}
    </select>}
  </div>;
}

interface Inputs { key: string; days: string[]; daily?: readonly Candle[]; error?: string }
interface State { projection?: Projection; past?: PastProjection[]; history?: readonly Candle[]; message?: string }

export function useProjection(market: Pick<ChartMarket, 'bars' | 'futureSessions'>, config: ChartConfig, bars: readonly Candle[], ready: boolean, replaying: boolean, anchor?: number) {
  const horizon = horizonFor(config);
  const continuous = isCryptoPair(config.symbol);
  const adjustVolatility = config.projectionPreferences?.[config.symbol]?.adjustVolatility !== false;
  const options = useMemo(() => projectionOptions(config.timeframe, horizon ?? 'auto', adjustVolatility, continuous),
    [config.timeframe, horizon, adjustVolatility, continuous]);
  const {cadence, steps} = options[0];
  const intraday = cadence === 'daily' && config.timeframe !== '1Day';
  const segment = useMemo(() => horizon && ready && !replaying
    ? projectionWindow(bars, anchor, steps, intraday, continuous) : undefined, [bars, anchor, steps, intraday, horizon, ready, replaying, continuous]);
  const remaining = steps - (segment?.actual.length ?? 0);
  // Known steps already have chart timestamps. Only extend beyond the last observed bar.
  const date = segment && remaining ? projectionDate(bars.at(-1)!.time, continuous) : '';
  const key = segment && cadence === 'daily' && (intraday || (!continuous && date))
    ? `${config.symbol}/${date}/${intraday}` : '';
  const [inputs, setInputs] = useState<Inputs>();
  useEffect(() => {
    setInputs(undefined);
    if (!key) return;
    const controller = new AbortController();
    const {signal} = controller;
    const daily = intraday ? market.bars(config.symbol, '1Day', signal).then(candles) : undefined;
    const calendar = date && !continuous ? market.futureSessions(date, signal).catch(() => []) : [];
    Promise.all([calendar, daily]).then(([days, daily]) => {
      if (!signal.aborted) setInputs({key, days, daily});
    }).catch(() => {
      if (!signal.aborted) setInputs({key, days: [], error: 'Daily history unavailable. Toggle Projection to retry.'});
    });
    return () => controller.abort();
  }, [market, key]);
  const future = useMemo(() => date ? projectionDates(date, cadence, remaining, inputs?.days ?? [], continuous)
    : {times:[], estimated:false}, [date, cadence, remaining, inputs, continuous]);
  // A tick in the current session doesn't change the completed sessions used for spacing.
  const offsets = useMemo(() => date && intraday
    ? sessionOffsets(bars, INTERVALS.find(t=>t.value===config.timeframe)!.seconds, config.extended, continuous) : [0],
    [date, intraday, config.symbol, config.timeframe, config.extended, bars[0]?.time]);
  const state = useMemo<State>(() => {
    if (!horizon) return {};
    if (replaying) return {message:'Paused during replay'};
    if (ready && !bars.length) return {message:'No candles available'};
    if (!ready || (key && inputs?.key !== key)) return {message:'Loading history…'};
    if (!segment) return {message:'Start candle unavailable'};
    if (key && inputs?.error) return {message:inputs.error};
    const history = intraday ? historyThroughCandle(inputs?.daily ?? [], segment.history[0], continuous) : segment.history;
    const minimum = requiredBars(options.at(-1)!.steps);
    if (history.length < minimum)
      return {message:`Need ${minimum} ${cadence} bars · ${history.length} available`};
    const projection = forecast(history, options, anchor === undefined ? undefined : segment.actual,
      count => ({times: future.times.slice(0, count).map(t => t + offsets.at(-1)!), estimated: future.estimated}));
    if (!projection) return {message:horizon === 'auto' ? 'Too few separate patterns for any horizon.' : 'Too few separate patterns. Try a shorter horizon.'};
    return {history, projection};
  }, [horizon, replaying, ready, segment, anchor, future, key, inputs, intraday, bars.length, options, cadence, offsets]);

  const complete = useProjectionHistory(anchor === undefined ? state.history : undefined);
  const displayed = useProjectionHistory(complete && intraday ? bars : undefined);
  const checks = useMemo(() => complete && pastProjections(complete, date, options, displayed, continuous),
    [complete, date, options, displayed, continuous]);
  const past = useProjectionChecks(checks);
  const stepsAhead = state.projection ? state.projection.steps - (state.projection.comparison?.actual.length ?? 0) : 0;
  const slots = useMemo(() => projectionTimeline(future.times, offsets, stepsAhead), [future, offsets, stepsAhead]);
  return {...state, past, slots, continuous, symbol:config.symbol};
}


export function projectedPrice(symbol: string, projection: Projection, value: number) {
  const change = (value / projection.points[0].median - 1) * 100;
  const price = value < 1 && !isCryptoPair(symbol) ? '$' + value.toFixed(4) : chartPrice(symbol, value);
  return `${price} (${change > 0 ? '+' : ''}${change.toFixed(2)}%)`;
}

const intradayLabel = new Intl.DateTimeFormat('en-US', {timeZone:localTimeZone, month:'short', day:'numeric',
  year:'numeric', hour:'numeric', minute:'2-digit', timeZoneName:'short'});

export function ProjectionLegend({state, remove, anchor, intraday, picking, pick, reset, previous, next, inspect, preferences, updatePreferences}: {
  preferences: ProjectionPreferences; updatePreferences: (patch: ProjectionPreferences) => void;
  state: State & {continuous:boolean; symbol:string}; remove: () => void; anchor?: number; intraday: boolean;
  previous?: () => void; next?: () => void; inspect: (time:number) => void;
  picking: boolean; pick?: () => void; reset: () => void;
}) {
  const {projection: p, message, past, continuous, symbol} = state;
  const {crosshairDate:dateLabel} = chartLabels(continuous);
  const [panel, setPanel] = useState<'summary' | 'skill' | 'past'>();
  const steps = p ? p.points.length - 1 : 0;
  const score = useProjectionSkill(state.history, steps, preferences.adjustVolatility !== false);
  const showingPast = preferences.showPast === true;
  const visibilityLabel = showingPast ? 'Hide past projections' : 'Show past projections';
  const expanded = panel === 'summary' || (panel === 'skill' && !!p) || (panel === 'past' && !!past?.length);
  if (!p && !message) return null;
  const end = p?.points.at(-1), comparison = p?.comparison;
  const n = comparison?.actual.length ?? 0;
  const observed = comparison?.actual.at(-1);
  const start = anchor !== undefined ? 'From ' + (intraday ? intradayLabel : dateLabel).format(anchor * 1000) : 'Projection';
  const label = p && end ? comparison
    ? `${n}/${p.points.length - 1} steps · Median ${projectedPrice(symbol, p, observed ? p.points[n].median : end.median)}` +
      (observed ? ` · Actual ${projectedPrice(symbol, p, observed.close)}` : ' · Awaiting closes')
    : `${p.cadence} · ${p.horizon} · ${p.samples.length} patterns · ${projectedPrice(symbol, p, end.median)}` : message;
  return <div class="projection-legend">
    {picking ? <span role="status">Select a past candle</span> :
      <button type="button" class="projection-summary" aria-expanded={panel === 'summary'} onClick={() => setPanel(panel === 'summary' ? undefined : 'summary')}
        title="Projection details">{start} · {label}{p?.estimated && ' · Est. dates'}</button>}
    {p && !picking && <button class="skill-badge" data-skill={skillTone(score)}
      title="Historical skill versus no price change" aria-expanded={panel === 'skill'}
      onClick={() => setPanel(panel === 'skill' ? undefined : 'skill')}>Skill {skillLabel(score)}</button>}
    {!!past?.length && !picking && <button title="Past projections" aria-expanded={panel === 'past'}
      onClick={() => setPanel(panel === 'past' ? undefined : 'past')}>Past {past.length}</button>}
    {!picking && past?.some(path => path.onChart) && <button class="past-visibility" title={visibilityLabel}
      aria-label={visibilityLabel} onClick={() => updatePreferences({showPast:!showingPast})}>
      <Icon name={showingPast ? 'eye' : 'eyeOff'} size={15}/>
    </button>}
    {pick && <button class="projection-pick" aria-pressed={picking} title="Start a projection at a past candle" onClick={() => {
      setPanel(undefined); pick();
    }}>{picking ? 'Cancel' : 'Pick candle'}</button>}
    {anchor !== undefined && !picking && <button title="Project from the latest candle" onClick={reset}>From latest</button>}
    <button aria-label="Hide projection" onClick={remove}>×</button>
    {expanded && !picking && <div class="projection-details" role="region" aria-label="Projection details">
      <strong>{panel === 'past' ? 'Past projections' : panel === 'skill' ? 'Forecast history' : anchor !== undefined ? 'Projection vs actual' : 'Historical projection'}</strong>
      <button class="icon-button" aria-label="Close projection details" onClick={() => setPanel(undefined)}><Icon name="close" size={15}/></button>
      {panel === 'summary' && anchor !== undefined && <div class="projection-position">
        <button aria-label="Previous start candle" title="Previous candle" disabled={!previous} onClick={previous}><Icon name="chevron" size={14}/></button>
        <span>{start}{p && <> · <b>{chartPrice(symbol, p.points[0].median)}</b></>}</span>
        <button aria-label="Next start candle" title="Next candle" disabled={!next} onClick={next}><Icon name="chevron" size={14}/></button>
      </div>}
      {panel === 'past' && past?.length ?
        <PastProjections symbol={symbol} date={dateLabel} paths={past} inspect={time => { setPanel(undefined); inspect(time); }}/> :
        p && end ? <>
        {panel === 'summary' && comparison && <div class="projection-score">
          <strong>{n} of {p.points.length - 1} {p.cadence} steps observed</strong>
          {observed ? <>
            <div>Through {dateLabel.format(observed.time * 1000)}</div>
            <dl>
              <dt>Projected median</dt><dd>{projectedPrice(symbol, p, p.points[n].median)}</dd>
              <dt>Actual close</dt><dd>{projectedPrice(symbol, p, observed.close)}</dd>
              <dt>Inside middle 50%</dt><dd>{comparison.inside} of {n}</dd>
              <dt>Mean absolute error</dt><dd>{comparison.meanError!.toFixed(2)} pp</dd>
            </dl>
            <small>Error compares returns in percentage points across observed steps. {intraday && 'Each step uses the last displayed close of a trading day. '}The blue dot marks the latest close compared. The newest bar may still change.</small>
          </> : <p>No later {p.cadence} close yet. Pick an earlier candle to compare outcomes.</p>}
        </div>}
        {panel === 'summary' && <>
          <p>{dateLabel.format(end.time*1000)} · {steps} {p.cadence} {steps === 1 ? 'step' : 'steps'}</p>
          {past?.length === 0 && <p>No six-month starts with enough history. Load earlier candles to check further back.</p>}
          <p>Median <b>{projectedPrice(symbol, p, end.median)}</b><br/>Middle 50% <b>{chartPrice(symbol, end.low)} – {chartPrice(symbol, end.high)}</b></p>
          <div class="projection-volatility">
            <label class="checkbox"><input type="checkbox" checked={p.adjustVolatility}
              onChange={event => updatePreferences({adjustVolatility:event.currentTarget.checked})}/>Adjust for volatility</label>
            <span title="Root mean square of the last 20 close-to-close log returns at the forecast start">
              {(100 * p.moveRms).toFixed(2)}% {p.cadence} RMS
            </span>
            <small>{p.adjustVolatility
              ? 'Each historical move scales by ⅓× to 3× based on volatility over the 20 bars before the forecast and before that move.'
              : 'Uses historical percentage changes at their original size.'} The median can be smoother than individual paths.</small>
          </div>
        </>}
        <HistoricalSkill dates={dateLabel} score={score} steps={steps} cadence={p.cadence} intraday={intraday}/>
        {panel === 'summary' && <>
          <p>The dashed line shows the median return after the {p.samples.length} closest historical patterns, each covering 20 price moves. The shaded band shows the middle half of those outcomes at each step. {comparison ? 'Only prices through the selected candle determine the forecast.' : 'Future prices can fall outside this range.'}</p>
          {intraday && !continuous && steps > n && <p>Each projected day spans a typical session on this chart. Hover anywhere in that session to see its projected close.</p>}
          {continuous && <p>Crypto trades 24/7. Daily periods use UTC and include weekends. Intraday times use your local time zone.</p>}
          {p.estimated && <p>Estimated weekdays. Exchange holidays may differ.</p>}
          <details><summary>Pattern end dates</summary>{p.samples.map(t => dateLabel.format(t*1000)).join(' · ')}</details>
        </>}
      </> : <p>{message}</p>}
    </div>}
  </div>;
}
