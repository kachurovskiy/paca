import type { MarketClock } from '../core/types';
import { regularOrderQueued } from '../trading/order-session';

export function OrderSessionNotice({clock,extended=false,market=false,now=Date.now()}:{clock:MarketClock|null;extended?:boolean;market?:boolean;now?:number}) {
  if(extended)return <p class="trade-help">Alpaca can execute this limit order in eligible pre-market, after-hours and overnight sessions.</p>;
  if(!regularOrderQueued(clock,now))return null;
  return <p class="trade-help order-session-notice">Submit to Alpaca now for execution during regular hours. After acceptance, the order stays at Alpaca when you close the app.
    {market&&' The fill price is set when trading resumes; displayed prices are last known prices.'}</p>;
}
