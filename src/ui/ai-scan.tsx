import type { AiScanner } from '../research/scanner';
import { rewardRisk, type AiScanRow } from '../research/types';
import { useFeature } from './hooks';
import { AiAlertSuggestions } from './ai-alert-suggestions';
import './ai-scan.css';

const usd = (value: number) => value.toLocaleString('en-US', {style: 'currency', currency: 'USD', maximumFractionDigits: 4});
export function AiScanControls({scanner, review}: {scanner: AiScanner; review:(symbol:string)=>void}) {
  const state=useFeature(scanner),settings=useFeature(scanner.integration),running=state.phase==='running';
  const done=state.rows.filter(r=>r.state==='done').length,ideas=state.rows.filter(r=>r.state==='done'&&r.finding&&r.finding.idea.direction!=='none').length;
  return <section class="ai-scan" aria-label="AI daily chart scanner">
    <div class="ai-controls">
      {running?<button onClick={()=>scanner.stop()}>Stop AI scan</button>:<button disabled={!settings.configured||!settings.scanEnabled||state.loading||settings.saving} onClick={()=>void scanner.start()}>Scan daily charts</button>}
      <span>{!settings.configured?'Configure AI in Settings':!settings.scanEnabled?'AI scanning disabled':`AI · Top ${settings.count} · Uses OpenRouter credits`}</span>
      <a href="#settings">AI settings</a>
      {!!state.rows.length&&<label>Review AI result<select aria-label="Review AI result" value="" onChange={e=>{if(e.currentTarget.value)review(e.currentTarget.value);e.currentTarget.value='';}}>
        <option value="">Choose stock…</option>{state.rows.map(row=><option key={row.symbol} value={row.symbol}>{row.symbol} · {row.state==='done'?(row.finding?.idea.direction==='none'?'No setup':'Candidate'):row.state==='loading'?'Reviewing':row.state==='error'?'Unavailable':'Waiting'}</option>)}
      </select></label>}
    </div>
    <p role="status">{state.loading?'Loading saved AI results…':`${running?'Scanning':state.phase==='done'?'Scan complete':state.phase==='stopped'?'Stopped / saved results':state.phase==='error'?'Scan paused':'Ready'} · ${done} reviewed · ${ideas} potential ${ideas===1?'setup':'setups'}`}</p>
    {state.error&&<p class="notice" role="alert">{state.error}</p>}
  </section>;
}

export function AiFindingDetails({row,openChart}:{row:AiScanRow;openChart:()=>void}) {
  const finding=row.finding,idea=finding?.idea,ratio=idea?rewardRisk(idea):null;
  return <section class="ai-result" aria-label={`${row.symbol} AI review`}>
    <header><h3>AI daily · {idea?idea.direction==='none'?'No setup':`${idea.direction==='long'?'Long':'Short'} candidate`:row.state==='loading'?'Reviewing…':row.state==='error'?'Unavailable':'Waiting'}</h3></header>
    {row.error&&<p class="notice">{row.error}</p>}
    {finding&&idea&&<>
      <small>Daily candles through {finding.asOf} · {row.reused?'Saved result':'New result'}<br/>{finding.model} · {new Date(finding.createdAt).toLocaleString()}{finding.cost!==null?` · Reported cost ${usd(finding.cost)}`:''}</small>
      <h4>{idea.pattern.length<=100?idea.pattern:'Chart pattern'}</h4>
      {idea.pattern.length>100&&<p>{idea.pattern}</p>}<p>{idea.summary}</p>
      {ratio!==null&&<p class="ai-levels">Entry {usd(idea.entry!)} · Stop {usd(idea.stop!)} · Target {usd(idea.target!)}<br/><strong>{ratio.toFixed(2)}:1 reward/risk</strong></p>}
      <p><b>Trigger:</b> {idea.trigger}</p><p><b>Invalidation:</b> {idea.invalidation}</p>
      <AiAlertSuggestions key={finding.fingerprint} symbol={row.symbol} suggestions={idea.alerts}/>
    </>}
    <button onClick={openChart} aria-label={`Review ${row.symbol} daily chart`}>Open daily chart</button>
  </section>;
}
