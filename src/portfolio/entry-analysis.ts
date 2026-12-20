import { compareTimes } from '../core/time';
import { cleanProfit } from './analytics';
import type { HistoryTrade } from './trades';

export const properties = {
  window: 'Entry window', afternoon: '14:00–20:00 vs rest', previous: 'Previous exit', order: 'Entry order',
  repeat: 'Same-day repeat', symbol: 'Ticker', side: 'Direction', weekday: 'Weekday',
  amount: 'Entry amount', quantity: 'Share count', price: 'Average entry', duration: 'Holding time',
};
export type Property = keyof typeof properties;
// Final size, average price and holding time can depend on later fills.
const predictors = ['window','afternoon','previous','order','repeat','symbol','side','weekday'] as const;
export type Predictor = typeof predictors[number];
export const warmup = 20;
const boundaries = ['04:00','09:30','10:30','14:00','16:00','20:00'];
const windows = boundaries.map((start,i) => start+'–'+boundaries[(i+1)%boundaries.length]);
const weekdays = ['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'];
const amounts = ['Under $10k','$10k to <$50k','$50k to <$100k','$100k or more'];
const shares = ['Under 100','100 to <500','500 to <1,000','1,000 or more'];
const prices = ['Under $20','$20 to <$100','$100 or more'];
const holds = ['Under 15 min','15 to <60 min','1 to <6 hours','6 hours or more'];
const sequence = ['First','Second or third','Fourth or later'];
const ordered: Partial<Record<Property,string[]>> = {
  window:windows, weekday:weekdays, amount:amounts, quantity:shares, price:prices, duration:holds, order:sequence,
};
const ny = new Intl.DateTimeFormat('sv-SE', {
  timeZone:'America/New_York', year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23',
});
function eastern(ms: number) {
  const p = Object.fromEntries(ny.formatToParts(ms).map(part => [part.type,part.value]));
  return {day:p.year+'-'+p.month+'-'+p.day, time:p.hour+':'+p.minute};
}

export interface Entry {
  trade: HistoryTrade;
  day: string;
  time: string;
  exitDay: string;
  profit: number;
  traits: Record<Property,string>;
}

function entryTraits({day,time}: ReturnType<typeof eastern>, symbol: string, count: number, repeat: boolean,
  lastProfit: number | undefined) {
  const window = boundaries.filter(start=>time>=start).length-1;
  return {
    window:windows.at(window)!,
    afternoon:time >= '14:00' && time < '20:00' ? '14:00–20:00' : 'Other times',
    weekday:weekdays[(new Date(day).getUTCDay()+6)%7],
    order:sequence[!count ? 0 : count < 3 ? 1 : 2],
    repeat:repeat ? 'Repeat' : 'First in ticker',
    previous:lastProfit === undefined ? 'Unknown' : !cleanProfit(lastProfit) ? 'Flat' : lastProfit > 0 ? 'Win' : 'Loss',
    symbol,
  };
}

/** Compute context once, before filtering the sample. Open positions count as prior entries only. */
export function tradeEntries(trades: readonly HistoryTrade[]) {
  const orderedTrades = trades.map(trade => ({
    trade, start:Date.parse(trade.openedAt), end:trade.closedAt ? Date.parse(trade.closedAt) : NaN,
  })).filter(t => Number.isFinite(t.start)).sort((a,b) => a.start-b.start || compareTimes(a.trade.openedAt,b.trade.openedAt));
  const closed = (t: typeof orderedTrades[number]) => t.trade.openQty === 0 && t.end >= t.start &&
    Number.isFinite(t.end) && Number.isFinite(t.trade.realizedPl);
  const exits = orderedTrades.filter(closed).sort((a,b) => a.end-b.end);
  const entries: Entry[] = [];
  const symbols = new Set<string>();
  let day = '', count = 0, cursor = 0, lastMinute = -1, lastProfit = 0;
  for (let i=0; i<orderedTrades.length;) {
    const first = orderedTrades[i];
    const stamp = eastern(first.start);
    if (day !== stamp.day) {
      day = stamp.day;
      count = 0;
      symbols.clear();
    }
    // A group of simultaneous final exits contributes one net previous result.
    // Wait until its minute is over to avoid looking ahead within the minute.
    const minute = Math.floor(first.start / 60000);
    while (cursor < exits.length && Math.floor(exits[cursor].end / 60000) < minute) {
      const exit = exits[cursor++];
      const completed = Math.floor(exit.end / 60000);
      if (completed !== lastMinute) lastProfit = 0;
      lastMinute = completed;
      lastProfit += exit.trade.realizedPl;
    }
    // Entries at one instant all see the same earlier positions.
    let next = i;
    for (; next<orderedTrades.length && compareTimes(first.trade.openedAt,orderedTrades[next].trade.openedAt) === 0; next++) {
      const row = orderedTrades[next];
      if (!closed(row)) continue;
      const {trade, end, start} = row;
      const {qty, entryPrice, symbol} = trade;
      const amount = qty * entryPrice, minutes = (end-start)/60000;
      const exitDay = eastern(end).day;
      const profit = cleanProfit(trade.realizedPl);
      entries.push({trade, ...stamp, exitDay, profit, traits:{
        ...entryTraits(stamp,symbol,count,symbols.has(symbol),cursor ? lastProfit : undefined),
        side:trade.side === 'short' ? 'Short' : 'Long',
        amount:amounts[amount<10000 ? 0 : amount<50000 ? 1 : amount<100000 ? 2 : 3],
        quantity:shares[qty<100 ? 0 : qty<500 ? 1 : qty<1000 ? 2 : 3],
        price:prices[entryPrice<20 ? 0 : entryPrice<100 ? 1 : 2],
        duration:holds[minutes<15 ? 0 : minutes<60 ? 1 : minutes<360 ? 2 : 3],
      }});
    }
    count += next-i;
    while (i<next) symbols.add(orderedTrades[i++].trade.symbol);
  }
  return entries;
}

export function bestExit(entries: Entry[]) {
  const dayProfit = new Map<string, number>();
  for (const {exitDay,profit} of entries) dayProfit.set(exitDay,(dayProfit.get(exitDay) ?? 0)+profit);
  let bestDay: string | undefined, bestProfit = 0;
  for (const [date,profit] of dayProfit) {
    if (profit > bestProfit) { bestDay = date; bestProfit = profit; }
  }
  return {bestDay, bestProfit};
}

export type Sample = 'all' | 'recent' | 'before' | 'since';
export function selectEntries(entries: Entry[], sample: Sample, split: string) {
  // Select the latest 100 by final exit, then retain entry order for scoring.
  if (sample === 'all') return entries;
  const recent = sample === 'recent' ? new Set([...entries].sort((a,b) =>
    compareTimes(b.trade.closedAt!,a.trade.closedAt!) || a.trade.id.localeCompare(b.trade.id)).slice(0,100)) : null;
  return entries.filter(t => (!recent || recent.has(t)) &&
    (sample !== 'before' || t.exitDay < split) && (sample !== 'since' || t.day >= split));
}

export function entryStats(rows: Entry[]) {
  const pl = rows.map(r => r.profit).sort((a,b) => a-b);
  const count = pl.length, wins = pl.filter(v => v>0).length;
  return {count, wins, dates:new Set(rows.map(t=>t.day)).size, winRate:count ? 100*wins/count : null,
    profit:cleanProfit(pl.reduce((a,b) => a+b,0)),
    median:count ? (pl[Math.floor((count-1)/2)]+pl[Math.floor(count/2)])/2 : null,
    best:pl.at(-1), worst:pl[0]};
}

export function entryGroups(entries: Entry[], key: Property) {
  const groups = new Map<string,Entry[]>();
  for (const entry of entries) {
    const label = entry.traits[key];
    if (!groups.has(label)) groups.set(label,[]);
    groups.get(label)!.push(entry);
  }
  const order = ordered[key];
  return [...groups].map(([label,rows])=>({label,...entryStats(rows)})).sort((a,b)=>order
    ? order.indexOf(a.label)-order.indexOf(b.label) : b.count-a.count || a.label.localeCompare(b.label));
}

type Errors = {baseline:number; byGroup:number};
function improvement(days: Errors[]) {
  let baseline = 0, byGroup = 0;
  for (const day of days) { baseline += day.baseline; byGroup += day.byGroup; }
  return baseline ? 100 * (1 - byGroup/baseline) : null;
}

/** Walk forward by New York entry date. Only completed outcomes from earlier days train the two estimates. */
export function predictionCheck(entries: Entry[]) {
  const exits = [...entries].sort((a,b)=>a.exitDay.localeCompare(b.exitDay));
  const trackers = predictors.map(key => ({
    key, groups:new Map<string,{n:number; wins:number}>(), days:[] as Errors[],
  }));
  let prior = 0, wins = 0, date = '', tested = 0, dates = 0;
  for (const entry of entries) {
    while (prior < exits.length && exits[prior].exitDay < entry.day) {
      const closed = exits[prior++], win = Number(closed.profit > 0);
      wins += win;
      for (const {key,groups} of trackers) {
        const label = closed.traits[key];
        const stats = groups.get(label) ?? {n:0, wins:0};
        stats.n++;
        stats.wins += win;
        groups.set(label,stats);
      }
    }
    if (prior < warmup) continue;
    if (date !== entry.day) {
      for (const {days} of trackers) days.push({baseline:0, byGroup:0});
      dates++;
      date = entry.day;
    }
    const baseline = wins/prior;
    const outcome = Number(entry.profit > 0);
    for (const {key,groups,days} of trackers) {
      const group = groups.get(entry.traits[key]);
      // Shrink small samples toward the prior win rate. Unseen groups use the baseline.
      const estimate = group ? (group.wins + 10*baseline)/(group.n + 10) : baseline;
      const errors = days.at(-1)!;
      errors.baseline += (baseline-outcome)**2;
      errors.byGroup += (estimate-outcome)**2;
    }
    tested++;
  }
  const half = Math.floor(dates/2);
  const scores = trackers.map(({key,days}) => ({
    key, skill:improvement(days), early:improvement(days.slice(0,half)), late:improvement(days.slice(half)),
  }));
  return {tested, dates, ready:dates >= 2 && tested >= 10, scores:scores.sort((a,b)=>(b.skill??0)-(a.skill??0))};
}

/** Index a complete import once. Changing the ticket or clock only looks up the matching groups. */
export function entryReview(entries: Entry[], trades: readonly HistoryTrade[]) {
  const check = predictionCheck(entries);
  const groups = check.scores.map(score=>({
    ...score, stats:new Map(entryGroups(entries,score.key).map(group=>[group.label,group])),
  }));
  const tickerStats = (side: string) => new Map(entryGroups(entries.filter(e=>e.traits.side===side),'symbol')
    .map(group=>[group.label,group]));
  const bySide = {long:tickerStats('Long'), short:tickerStats('Short')};
  const starts = trades.map(t=>({symbol:t.symbol, time:Date.parse(t.openedAt)})).sort((a,b)=>a.time-b.time);
  const exits = new Map<number,number>();
  for (const {trade} of entries) {
    const minute = Math.floor(Date.parse(trade.closedAt!)/60000);
    exits.set(minute,(exits.get(minute) ?? 0)+trade.realizedPl);
  }
  const minutes = [...exits.keys()].sort((a,b)=>b-a);
  function preview(now: number, symbol: string, side?: 'long' | 'short') {
    const stamp = eastern(now);
    let count = 0, repeat = false;
    for (let i=starts.length-1; i>=0; i--) {
      if (starts[i].time >= now) continue;
      if (eastern(starts[i].time).day !== stamp.day) break;
      count++;
      if (starts[i].symbol === symbol) repeat = true;
    }
    const last = minutes.find(m=>m < Math.floor(now/60000));
    const traits = {...entryTraits(stamp,symbol,count,repeat,last === undefined ? undefined : exits.get(last)),
      side:side && (side === 'long' ? 'Long' : 'Short')};
    const rows = groups.flatMap(({key,stats,skill})=>{
      const label = traits[key];
      return label ? [{key,label,stats:stats.get(label),skill:check.ready ? skill : null}] : [];
    });
    return {...stamp, rows, ticker:side ? bySide[side].get(symbol) : rows.find(r=>r.key==='symbol')?.stats};
  }
  return {all:entryStats(entries), tested:check.tested, preview};
}
