import { useMemo, useRef, useState } from 'preact/hooks';
import { Fragment } from 'preact';
import {
  bestExit, entryGroups, entryStats, predictionCheck, properties, selectEntries, warmup,
  type Entry, type Property, type Sample,
} from '../portfolio/entry-analysis';
import type { HistoryTrade } from '../portfolio/trades';
import { EmptyRow, Pnl, TablePanel, Timestamp } from './controls';
import { money, number } from './hooks';
import { rate } from './outcome-charts';
import './trade-analysis.css';

const keys = Object.keys(properties) as Property[];
const shares = new Intl.NumberFormat('en-US', { maximumFractionDigits: 9 }).format;
const noEntries: Entry[] = [];
const descriptions: Partial<Record<Property,string>> = {
  window: 'Each window includes its start time. Overnight runs from 20:00 to 04:00 ET.',
  afternoon: 'This exploratory split spans the afternoon and after-hours trading. It was chosen after reviewing past trades.',
  previous: 'Net result of all trades that closed in the most recent completed exit minute before entry.',
  order: 'Sequence across all tickers that day. Simultaneous entries share a place.',
  repeat: 'Whether the ticker had an earlier entry that day.',
};
const descriptive = 'Descriptive only. Later fills can affect this value, so it is excluded from the prediction check.';

function Skill({value}: {value: number | null}) {
  if (value === null) return <td class="numeric">—</td>;
  const score = Math.round(value*10)/10;
  return <td class={`numeric ${score>0?'positive':score<0?'negative':''}`}>{score>0?'+':''}{score.toFixed(1)}%</td>;
}

function PredictionCheck({entries, property, choose}: {entries:Entry[]; property:Property; choose:(key:Property)=>void}) {
  const {scores, tested, dates} = useMemo(()=>predictionCheck(entries),[entries]);
  const ready = dates >= 2 && tested >= 10;
  return <section class="prediction-check" aria-label="Prediction check">
    <h3>Prediction check</h3>
    <p>{number(tested)} tested trades · {number(dates)} entry dates</p>
    {!ready ? <p class="check-hint">After {warmup} earlier closes, the check needs 10 later trades across at least two entry dates in this sample.</p>
      : scores[0].skill === null ? <p class="check-hint">The baseline had no errors to compare against.</p> : <>
        <div class="table-scroll" tabIndex={0} role="region" aria-label="Win prediction scores">
          <table>
            <thead><tr><th>Property</th><th class="numeric">Overall</th><th class="numeric">Early</th><th class="numeric">Late</th></tr></thead>
            <tbody>{scores.map(s=><tr key={s.key}>
              <td><button class="text-button" aria-pressed={property===s.key} onClick={()=>choose(s.key)}>{properties[s.key]}</button></td>
              <Skill value={s.skill}/><Skill value={s.early}/><Skill value={s.late}/>
            </tr>)}</tbody>
          </table>
        </div>
        <small>Positive scores mean lower prediction error than the prior win rate. Early and late split the tested dates in half.</small>
      </>}
  </section>;
}

interface Props { trades: HistoryTrade[]; analysis?: Entry[] }

export function TradeAnalysis({trades, analysis}: Props) {
  const all = analysis ?? noEntries;
  const [property,setProperty] = useState<Property>('window');
  const [group,setGroup] = useState<string>();
  const [sample,setSample] = useState<Sample>('all');
  const [date,setDate] = useState('');
  const [omit,setOmit] = useState(false);
  const split = date || all[Math.floor(all.length/2)]?.day || '';
  const cohort = useMemo(()=>selectEntries(all,sample,split),[all,sample,split]);
  const {bestDay,bestProfit} = useMemo(()=>bestExit(cohort),[cohort]);
  const excluded = omit ? bestDay : undefined;
  const entries = useMemo(()=>excluded ? cohort.filter(t=>t.exitDay!==excluded) : cohort,[cohort,excluded]);
  const stats = useMemo(()=>entryStats(entries),[entries]);
  const groups = useMemo(()=>entryGroups(entries,property),[entries,property]);
  const selected = groups.some(g=>g.label===group) ? group : undefined;
  const profiles = useMemo(()=>new Map(entries.map(t=>[t.trade.id,t])),[entries]);
  const filtered = !!all.length && (sample !== 'all' || !!excluded || !!selected);
  const visible = useMemo(()=>!filtered ? trades : trades.filter(t=>{
    const row = profiles.get(t.id);
    return row && (!selected || row.traits[property] === selected);
  }),[filtered,profiles,property,selected,trades]);
  const table = useRef<HTMLDivElement>(null);
  const choose = (key: Property) => { setProperty(key); setGroup(undefined); };
  const filter = (label:string) => {
    setGroup(label);
    requestAnimationFrame(()=>{
      const list = table.current?.querySelector<HTMLElement>('.table-scroll');
      if (list) { list.scrollTo(0,0); list.focus(); }
    });
  };
  return <>
    {!!all.length && <section class="panel full-width entry-review" aria-label="Trade analysis">
      <div class="review-heading">
        <h2>Trade analysis</h2>
        <div class="review-controls">
          <select aria-label="Trade sample" value={sample} onChange={e=>{setSample(e.currentTarget.value as Sample);setGroup(undefined);}}>
            <option value="all">All closed trades</option>
            <option value="recent">Latest 100 closed</option>
            <option value="before">Closed before</option>
            <option value="since">Opened since</option>
          </select>
          {(sample==='before'||sample==='since') && <input aria-label="Sample split date" type="date" value={split}
            onChange={e=>{setDate(e.currentTarget.value);setGroup(undefined);}}/>}
          {bestDay && <label class="checkbox">
            <input type="checkbox" checked={omit} onChange={e=>{setOmit(e.currentTarget.checked);setGroup(undefined);}}/>
            Exclude best exit day · {bestDay} <Pnl value={bestProfit}/>
          </label>}
        </div>
      </div>
      <dl class="review-stats" aria-label="Selected trade sample">
        <div><dt>Wins / closed</dt><dd>{number(stats.wins)} / {number(stats.count)}</dd></div>
        <div><dt>Win rate</dt><dd>{rate(stats.winRate)}</dd></div>
        <div><dt>Median P/L</dt><dd><Pnl value={stats.median}/></dd></div>
        <div><dt>Total P/L</dt><dd><Pnl value={stats.count ? stats.profit : null}/></dd></div>
      </dl>
      {entries.length ? <div class="review-columns">
        <section aria-label="Trade groups">
          <div class="review-heading">
            <h3>Results by property</h3>
            <select aria-label="Trade property" value={property} onChange={e=>choose(e.currentTarget.value as Property)}>
              {keys.map(k=><option key={k} value={k}>{properties[k]}</option>)}
            </select>
          </div>
          <p>Select a group to inspect its trades. Dates count entry days in New York.</p>
          <div class="table-scroll" tabIndex={0} role="region" aria-label="Results by property">
            <table>
              <thead><tr><th>Group</th>{['Wins / trades','Win rate','Dates','Median P/L','Total P/L','Best','Worst'].map(h=><th key={h} class="numeric">{h}</th>)}</tr></thead>
              <tbody>{groups.map(g=><tr key={g.label}>
                <td><button class="text-button" aria-pressed={selected===g.label} onClick={()=>filter(g.label)}>{g.label}</button></td>
                <td class="numeric">{g.wins} / {g.count}</td>
                <td class="numeric"><span class="win-meter"><i style={{width:g.winRate+'%'}}/></span><span class="win-label">{rate(g.winRate)}</span></td>
                <td class="numeric">{g.dates}</td>
                <td class="numeric"><Pnl value={g.median}/></td>
                <td class="numeric"><Pnl value={g.profit}/></td>
                <td class="numeric"><Pnl value={g.best}/></td>
                <td class="numeric"><Pnl value={g.worst}/></td>
              </tr>)}</tbody>
            </table>
          </div>
          <small>{descriptions[property] ?? (['duration','quantity','price','amount'].includes(property)
            ? descriptive : 'Dates count distinct entry days. A few trades can make a group look unusually strong or weak.')}</small>
        </section>
        <PredictionCheck entries={entries} property={property} choose={choose}/>
      </div> : <p role="status">No closed trades match this sample. Change the date or exclusion.</p>}
      <details class="review-method">
        <summary>How the analysis works</summary>
        <p>Each fully closed trade counts once, before fees. Flats count as non-wins. All dates in this analysis use New York time. The best exit day groups full trade P/L by final close within the selected sample. Daily results above include partial exits on their actual dates.</p>
        <p>Filters preserve the original entry sequence and prior exit labels. The prediction check starts over in the selected sample. Each estimate uses trades closed before that entry date. It blends the group’s prior wins with 10 observations at the prior overall win rate. Unseen groups use the overall rate.</p>
        <p>Scores show the percentage reduction in mean squared probability error (Brier score). A dash means the baseline made no errors. Small groups, related exits and patterns chosen after reviewing history can overstate predictive power. A higher win rate can still lose money.</p>
      </details>
    </section>}
    <div class="full-width trade-list" ref={table}>
      <TablePanel title="Trades" tools={filtered && <>
        <small role="status">{selected ? selected+' · ' : ''}{number(visible.length)} of {number(trades.length)} trades</small>
        {selected && <button onClick={()=>setGroup(undefined)}>Clear group</button>}
        <button onClick={()=>{setSample('all');setOmit(false);setGroup(undefined);}}>Show all trades</button>
      </>}>
        <p>Entries for the same ticker and time, including partial fills of one order, form one trade. Exits match the oldest entries first (FIFO). Opened and Last exit use local time. Trade traits use New York time.</p>
        {!analysis && <p>Trade analysis will be available when the import completes.</p>}
        <table><thead><tr><th>Opened</th><th>Last exit</th><th>Symbol</th>{!!all.length && <th>Trade traits</th>}<th>Status</th>
          <th class="numeric">Quantity</th><th class="numeric">Avg. entry</th><th class="numeric">Avg. exit</th><th class="numeric">Realized P/L</th></tr></thead>
          <TradeRows trades={visible} profiles={all.length ? profiles : undefined} property={property}/>
        </table>
      </TablePanel>
    </div>
  </>;
}

const batch = 100;
function TradeRows({trades,profiles,property}: {
  trades: readonly HistoryTrade[]; profiles?: Map<string,Entry>; property: Property;
}) {
  const [limit,setLimit] = useState(batch);
  const [expanded,setExpanded] = useState<string>();
  const columns = profiles ? 9 : 8;
  return useMemo(() => <tbody>
    {trades.slice(0,limit).map(trade=>{
      const entry = profiles?.get(trade.id);
      const open = expanded === trade.id;
      return <Fragment key={trade.id}>
        <tr>
          <td><Timestamp value={trade.openedAt} /></td>
          <td>{trade.lastSoldAt ? <Timestamp value={trade.lastSoldAt} /> : '—'}</td>
          <td><strong>{trade.symbol}</strong><small class="cell-detail">{trade.side ?? 'long'}</small></td>
          {profiles && <td>{entry ? <button class="text-button" title={open?"Hide trade traits":"Show all trade traits"} aria-expanded={open} onClick={()=>setExpanded(open?undefined:trade.id)}>
            {open?'▾':'▸'} {entry.traits[property]}</button> : '—'}</td>}
          <td><span class="status-badge">{trade.closedAt ? 'Closed' : trade.soldQty > 0 ? 'Partially closed' : 'Open'}</span></td>
          <td class="numeric">{shares(trade.qty)}<small class="cell-detail">{shares(trade.soldQty)} closed · {shares(trade.openQty)} open</small></td>
          <td class="numeric">{money(trade.entryPrice)}</td>
          <td class="numeric">{money(trade.exitPrice)}</td>
          <td class="numeric"><Pnl value={trade.soldQty > 0 ? trade.realizedPl : null} /></td>
        </tr>
        {entry && open && <tr><td colSpan={columns}>
          <dl class="trade-traits">
            <div><dt>Opened (ET)</dt><dd>{entry.day} {entry.time}</dd></div>
            {keys.map(k=><div key={k}><dt>{properties[k]}</dt><dd>{entry.traits[k]}</dd></div>)}
          </dl>
        </td></tr>}
      </Fragment>;
    })}
    {!trades.length && <EmptyRow columns={columns}>{profiles ? 'No trades match this sample.' : 'No trades in the imported history.'}</EmptyRow>}
    {trades.length > limit && <tr><td colSpan={columns}><div class="more-trades">
      <button onClick={()=>setLimit(limit+batch)}>Show more trades</button>
      <small>{number(limit)} of {number(trades.length)} trades</small>
    </div></td></tr>}
  </tbody>,[trades,limit,profiles,property,expanded]);
}
