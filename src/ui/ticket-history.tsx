import { useEffect, useMemo, useState } from 'preact/hooks';
import { properties, type entryStats, type entryReview, type Predictor } from '../portfolio/entry-analysis';
import type { Portfolio } from '../portfolio/service';
import { Pnl } from './controls';
import { number } from './hooks';
import { rate } from './outcome-charts';
import { localTimeZone } from './time-zone';
import './ticket-history.css';

type Stats = ReturnType<typeof entryStats>;
type Review = ReturnType<typeof entryReview>;
const checked = new Intl.DateTimeFormat('en-US', {
  timeZone:localTimeZone, month:'short', day:'numeric', year:'numeric',
  hour:'2-digit', minute:'2-digit', hourCycle:'h23', timeZoneName:'short',
});
const currentTime = new Intl.DateTimeFormat('en-US', {timeZone:localTimeZone, hour:'2-digit', minute:'2-digit', hourCycle:'h23', timeZoneName:'short'});
const labels: Partial<Record<Predictor,string>> = {window:'Entry window (ET)', afternoon:'Afternoon (ET)', repeat:'Same ticker'};

function Wins({stats}: {stats?:Stats}) {
  return stats ? <td><b>{rate(stats.winRate)}</b> <small>{number(stats.wins)}/{number(stats.count)}</small></td>
    : <td>—</td>;
}

function Result({label, stats}: {label:string; stats?:Stats}) {
  return <tr>
    <th scope="row">{label}</th>
    {stats ? <><Wins stats={stats}/><td><Pnl value={stats.median}/></td></> : <td colSpan={2}>No closes</td>}
  </tr>;
}

function Comparison({review, preview, title, now}: {
  review:Review; preview:ReturnType<Review['preview']>; title:string; now:number;
}) {
  const {rows, ticker} = preview;
  const window = rows.find(r=>r.key==='window')!;
  const scored = rows.some(r=>r.skill!==null);
  const best = rows.find(row=>row.stats && row.skill!==null && row.skill>=.05);
  const extra = best && best.key!=='window' && best.stats!==ticker;
  return <>
    <table aria-label="Closed trade comparison">
      <thead><tr><th>Now · {currentTime.format(now)}</th><th>Wins</th><th>Median P/L</th></tr></thead>
      <tbody>
        <Result label={title} stats={ticker}/>
        <Result label={window.label+' ET'} stats={window.stats}/>
        {extra && <Result label={best.key==='side' ? 'All '+best.label.toLowerCase()+'s'
          : best.key==='previous' ? 'Previous · '+best.label : best.label+(best.key==='afternoon'?' ET':'')} stats={best.stats}/>}
        <Result label="All trades" stats={review.all}/>
      </tbody>
    </table>
    {best?.skill && <p>{properties[best.key]} reduced win prediction error by {best.skill.toFixed(1)}% across {number(review.tested)} tests.</p>}
    <details>
      <summary>Entry traits &amp; prediction check</summary>
      <p>Each row matches one trait across your closed trades, before fees.</p>
      <table aria-label="Matching entry traits">
        <thead><tr><th>Entering now</th><th>Wins</th>{scored && <th>Score</th>}</tr></thead>
        <tbody>{rows.map(({key,label,stats,skill})=>
          <tr key={key}>
            <th scope="row"><small>{labels[key] ?? properties[key]}</small>{label}</th>
            <Wins stats={stats}/>
            {scored && <td>{skill===null ? '—' : (skill>=.05 ? '+' : '') + (Math.round(skill*10)/10).toFixed(1)+'%'}</td>}
          </tr>)}</tbody>
      </table>
      <p>{scored ? <>On {number(review.tested)} later trades, positive scores mean the trait reduced prediction error versus your prior win rate. Scores cover the whole trait.</>
        : 'No prediction scores yet. See History for sample requirements.'}</p>
      <p>Small samples can mislead. The actual fill time can change these groups.</p>
    </details>
  </>;
}

interface Props { portfolio:Portfolio; symbol:string; side?:'long'|'short'; now:number; compact:boolean }

export function TicketHistory({portfolio, symbol, side, now, compact}: Props) {
  useEffect(()=>{void portfolio.restoreHistory();},[portfolio]);
  const [expanded,setExpanded] = useState(false);
  const {activitiesComplete, activitiesCheckedAt, historyProgress, activities, orders} = portfolio.model;
  const phase = historyProgress?.phase;
  // Reuse the account's existing order feed. Never start, resume or retry an import automatically.
  useEffect(()=>{
    if (!activitiesComplete || activitiesCheckedAt===undefined || (phase && phase!=='complete')) return;
    const observed = Date.now();
    if (orders.some(order=>{
      if (!order.filledAt) return false;
      const time = Date.parse(order.filledAt);
      return time>activitiesCheckedAt && time<=observed;
    })) void portfolio.history();
  },[portfolio,orders,activitiesComplete,activitiesCheckedAt,phase]);
  const loading = phase==='restoring' || phase==='checking' || phase==='importing';
  const review = portfolio.entryReview();
  const minute = Math.floor(now/60000);
  const preview = useMemo(()=>review?.preview(now,symbol,side),[review,minute,symbol,side]);
  const title = side ? symbol + (side==='long' ? ' · Long' : ' · Short') : symbol;
  const show = !compact || expanded;
  const ticker = preview?.ticker;
  return <section class="ticket-history" aria-label="Your trade history">
    <div>
      {compact && preview ?
        <button type="button" class="text-button ticket-toggle" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>
          {expanded ? 'Hide history' : <>
            <b>History · {title}</b>
            {ticker ? number(ticker.wins)+'/'+number(ticker.count)+' wins · '+rate(ticker.winRate) : 'No closes'}
          </>}
        </button> : <strong>Your history</strong>}
      {(show || !preview) && <button type="button" class="text-button" disabled={loading} onClick={()=>{
        setExpanded(true);
        void portfolio.history();
      }}>
        {loading ? 'Updating…' : activitiesComplete ? 'Refresh' : activities.length ? 'Resume import' : 'Load history'}
      </button>}
    </div>
    {phase==='failed' && <p>Refresh failed. See History for details.</p>}
    {review && preview ? show && <Comparison review={review} preview={preview} title={title} now={now}/>
      : activitiesComplete ? <p>No closed trades yet.</p>
      : loading || activities.length ? <p>{number(historyProgress?.saved ?? activities.length)} fills saved. Analysis needs a complete import.</p> : null}
    {show && activitiesComplete && activitiesCheckedAt!==undefined && <small>Checked {checked.format(activitiesCheckedAt)}</small>}
  </section>;
}
