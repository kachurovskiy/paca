import { useEffect, useMemo, useState } from 'preact/hooks';
import type { ChartServices } from '../app/chart-services';
import { chartOnly } from '../core/chart-symbol';
import { IMPLIED_PERIODS, impliedPeriods, impliedMoves, type ImpliedInputs, type ImpliedPeriod } from '../analysis/implied-moves';
import type { ChartConfig } from '../charting/workspace';
import { chartPrice } from './hooks';
import { localTimeZone } from './time-zone';
import './implied-moves.css';

export function ImpliedMoveControl({chart, change}: {chart:ChartConfig; change:(periods?:ImpliedPeriod[])=>void}) {
  const periods = chart.impliedMoves ?? [];
  return <select aria-label="Implied moves" title="Show option-implied price ranges" disabled={chartOnly(chart.symbol)}
    value={periods.length > 1 ? 'all' : periods[0] ?? ''}
    onChange={event => change(event.currentTarget.value === 'all' ? [...impliedPeriods]
      : event.currentTarget.value ? [event.currentTarget.value as ImpliedPeriod] : undefined)}>
    <option value="">Implied moves: Off</option>
    {impliedPeriods.map(period => <option value={period}>Implied: {IMPLIED_PERIODS[period].label}</option>)}
    <option value="all">Implied: All periods</option>
  </select>;
}

interface InputsState { key:string; inputs?:ImpliedInputs; error?:string }
const empty: ImpliedPeriod[] = [];
export function useImpliedMoves(session:Pick<ChartServices, 'id' | 'market'>, config:ChartConfig, ready:boolean, replaying:boolean) {
  const periods = config.impliedMoves ?? empty;
  const enabled = periods.length > 0 && !chartOnly(config.symbol);
  const key = `${session.id}/${config.symbol}`;
  const [state, setState] = useState<InputsState>();
  useEffect(() => {
    setState(undefined);
    if (!enabled || !ready || replaying) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const inputs = await session.market.impliedMoveInputs(config.symbol, controller.signal);
        if (!controller.signal.aborted) setState({key, inputs});
      } catch (error) {
        if (!controller.signal.aborted) setState({key, error:error instanceof Error ? error.message : 'Options data unavailable.'});
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(refresh, 60_000);
      }
    };
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [session, key, enabled, ready, replaying]);
  const inputs = enabled && ready && !replaying && state?.key === key ? state.inputs : undefined;
  const moves = useMemo(() => inputs ? impliedMoves(inputs, periods) : [], [inputs, periods]);
  const message = !enabled ? undefined : replaying ? 'Paused during replay' : !ready || state?.key !== key ? 'Loading options…'
    : state.error ?? (!moves.length ? 'No recent at-the-money option IV available for these periods.' : undefined);
  return {enabled, inputs, moves, message, periods};
}

const dateTime = new Intl.DateTimeFormat('en-US', {timeZone:localTimeZone, month:'short', day:'numeric', hour:'numeric', minute:'2-digit', timeZoneName:'short'});
export function ImpliedMoveLegend({state, symbol, remove}: {state:ReturnType<typeof useImpliedMoves>; symbol:string; remove:()=>void}) {
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [symbol, state.enabled]);
  if (!state.enabled) return null;
  const {moves, inputs, message, periods} = state;
  return <div class="implied-legend">
    <button class="implied-summary" aria-label="Implied move details" aria-expanded={open} onClick={() => setOpen(!open)}>
      Implied · {message ?? moves.map(move => `${move.period} ±${move.percent.toFixed(2)}%`).join(' · ')}
      {!message && moves.length < periods.length && ' · Some periods unavailable'}
    </button>
    <button aria-label="Hide implied moves" onClick={remove}>×</button>
    {open && <div class="implied-details" role="region" aria-label="Implied move details" onKeyDown={event => {if (event.key === 'Escape') setOpen(false);}}>
      <strong>Option-implied moves · OPRA</strong>
      <button class="icon-button" aria-label="Close implied move details" onClick={() => setOpen(false)}>×</button>
      {message && <p role="status">{message}</p>}
      {inputs && <p>Reference {chartPrice(symbol, inputs.price)} · {dateTime.format(inputs.priceTime)}</p>}
      {!!moves.length && <table><thead><tr><th>Period</th><th>Move</th><th>Range</th></tr></thead><tbody>
        {moves.map(move => <tr><th style={{color:IMPLIED_PERIODS[move.period].color}}>{IMPLIED_PERIODS[move.period].label}</th>
          <td>±{chartPrice(symbol, move.move)}<br/>±{move.percent.toFixed(2)}%</td>
          <td>{chartPrice(symbol, move.low)} – {chartPrice(symbol, move.high)}</td></tr>)}
      </tbody></table>}
      {inputs && periods.filter(period => !moves.some(move => move.period === period)).map(period =>
        <p>{IMPLIED_PERIODS[period].label}: option IV unavailable.</p>)}
      {moves.map(move => <p class="implied-source"><b>{move.period}</b> · IV {(move.iv * 100).toFixed(2)}% · Expiry {move.expiration}
        <br/>Strike {chartPrice(symbol, move.strike)} · Quotes {dateTime.format(move.quoteTime)}</p>)}
      <p>Rolling ±1σ estimates from the reference price, using the average call and put IV at the nearest available strike and the first expiry on or after each horizon (within 35 days).</p>
      <p>Price × IV × √(days / 365). Daily, weekly, monthly and quarterly use 1, 7, 30 and 90 calendar days. Lower bounds stop at zero. These ranges are estimates, not price targets.</p>
      <small>Refreshes every minute. Quotes may be from the previous session; data over seven days old is excluded. Current ranges appear only while the latest candle is visible.</small>
    </div>}
  </div>;
}
