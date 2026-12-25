import { accountKey, type AccountScope } from '../core/account';
import type { Database } from '../core/database';
import type { MarketSession } from '../core/types';

export interface CalendarWindow {start: string; end: string; values: MarketSession[]; checkedAt: number}
const date=(value:unknown):value is string=>typeof value==='string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value));
function valid(window:CalendarWindow) {
  return !!window && date(window.start) && date(window.end) && window.start<=window.end && Number.isFinite(window.checkedAt)
    && Array.isArray(window.values) && window.values.every(session=>session && date(session.date) && session.date>=window.start && session.date<=window.end
      && Number.isFinite(session.open) && Number.isFinite(session.close) && session.close>session.open
      && (session.extendedOpen===undefined || Number.isFinite(session.extendedOpen) && session.extendedOpen<=session.open)
      && (session.extendedClose===undefined || Number.isFinite(session.extendedClose) && session.extendedClose>=session.close));
}

/** Calendar coverage, including closed dates, shares the candle database and account lifetime. */
export class CalendarStore {
  private readonly scope:string;
  private readonly key:string;
  constructor(private readonly db:Pick<Database,'get'|'put'>,account:AccountScope) {
    this.scope=JSON.stringify(['exchange-calendar-v1',accountKey(account)]);this.key=JSON.stringify([this.scope,'windows']);
  }
  async load():Promise<CalendarWindow[]> {
    const saved=await this.db.get('research',this.key) as {key:string;scope:string;windows:CalendarWindow[]}|undefined;
    return saved?.key===this.key && saved.scope===this.scope && Array.isArray(saved.windows) && saved.windows.length<=64 && saved.windows.every(valid)?saved.windows:[];
  }
  async save(windows:CalendarWindow[]) {await this.db.put('research',{key:this.key,scope:this.scope,windows});}
}
