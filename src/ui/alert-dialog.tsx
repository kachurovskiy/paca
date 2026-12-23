import { useState } from 'preact/hooks';
import { isCryptoPair } from '../core/chart-symbol';
import { INTERVALS, type ChartAlert, type PriceAlert, type TrendlineCondition } from '../charting/workspace';
import { chartPrice } from './hooks';

export interface AlertTarget { symbol: string; price?: number; line?: TrendlineCondition }
export function AlertDialog({target,save,close}: {target: AlertTarget; save: (alert: ChartAlert) => void; close: () => void}) {
  const [price,setPrice]=useState(String(target.price??'')),[direction,setDirection]=useState<PriceAlert['direction']>('crossing');
  const line=target.line;
  return <div class="modal-backdrop"><form class="panel alert-dialog" role="dialog" aria-modal="true"
    aria-label={line?'Create trendline alert':'Create price alert'} onKeyDown={e=>{if(e.key==='Escape')close();}}
    onSubmit={e=>{
      e.preventDefault();
      const value=Number(price);if(!line&&(!Number.isFinite(value)||value<=0))return;
      const base={id:crypto.randomUUID(),symbol:target.symbol,direction,createdAt:new Date().toISOString()};
      save(line?{...base,kind:'trendline',line}:{...base,price:value});
    }}>
    <h2>{line?'Trendline':'Price'} alert · {target.symbol}</h2>
    {line?<>
      <p>{INTERVALS.find(t=>t.value===line.timeframe)!.label} · {line.scale==='log'?'Log':'Linear'} · {isCryptoPair(target.symbol)?'24/7':INTERVALS.find(t=>t.value===line.timeframe)!.seconds>=86400?'All sessions':line.extended?'Extended sessions':'Regular session'}
        {line.compare&&` · Compared with ${line.compare}`}</p>
      <p>Line from {chartPrice(target.symbol,line.points[0].price)} to {chartPrice(target.symbol,line.points[1].price)}, extended to each live bar.</p>
      <p>Uses a saved copy of the line and chart settings. Later drawing edits or deletion do not change this alert.</p>
    </>:<label>Price<input autoFocus aria-label="Alert price" type="number" min={isCryptoPair(target.symbol)?1e-12:0.0001} step="any" required value={price} onInput={e=>setPrice(e.currentTarget.value)}/></label>}
    <label>Condition<select autoFocus={!!line} aria-label="Alert condition" value={direction} onChange={e=>setDirection(e.currentTarget.value as PriceAlert['direction'])}>
      <option value="crossing">Crossing</option><option value="up">Crossing up</option><option value="down">Crossing down</option>
    </select></label>
    <p>Alerts watch live prices while this workspace is open. Each alert triggers once until rearmed.</p>
    <div class="dialog-actions"><button class="primary">Create alert</button><button type="button" onClick={close}>Cancel</button>
      {typeof Notification!=='undefined'&&Notification.permission==='default'&&<button type="button" onClick={()=>void Notification.requestPermission()}>Enable notifications</button>}
    </div>
  </form></div>;
}
