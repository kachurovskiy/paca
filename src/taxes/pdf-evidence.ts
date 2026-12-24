import type { FxRate, Instrument } from './ledger';
import type { TaxReport } from './report';

/** Shared evidence gets one reference; all source values remain available in the PDF. */
function registry<T>(prefix: string) {
  const keys = new Map<string, string>(), rows: { ref: string; value: T }[] = [];
  return { rows, add(value: T) {
    const key = JSON.stringify(value), found = keys.get(key);
    if (found) return found;
    const ref = `${prefix}${rows.length + 1}`;
    keys.set(key, ref); rows.push({ ref, value }); return ref;
  } };
}

export function germanPdfEvidence(report: TaxReport) {
  const categories = registry<Instrument>('C'), statuses = registry<string>('S'), notes = registry<string>('N');
  const rates = registry<{ date: string; rate: FxRate | null }>('R');
  const fills = registry<{ id: string; timestamp: string; side: 'buy' | 'sell'; date: string; rate: string }>('F');
  const decisions = registry<{ source: string; reason: string; checkedAt: number }>('E');
  const lots = report.lots.map((lot, index) => {
    const short = lot.direction === 'short';
    const entryDate = short ? lot.disposed : lot.acquired, exitDate = short ? lot.acquired : lot.disposed;
    const entry = fills.add({ id: lot.entryId, timestamp: lot.openedAt, side: short ? 'sell' : 'buy', date: entryDate,
      rate: rates.add({ date: entryDate, rate: (short ? lot.exitFx : lot.entryFx) ?? null }) });
    const exit = fills.add({ id: lot.exitId, timestamp: lot.closedAt, side: short ? 'buy' : 'sell', date: exitDate,
      rate: rates.add({ date: exitDate, rate: (short ? lot.entryFx : lot.exitFx) ?? null }) });
    return { lot, number: index + 1, entry, exit, category: categories.add(lot.instrument), status: statuses.add(lot.status),
      notes: lot.assumptions.map(note => notes.add(note)).join(', ') || '—' };
  });
  const classifications = Object.entries(report.classifications ?? {}).map(([symbol, item]) => ({
    symbol, category: categories.add(item.treatment ?? 'other'), name: item.name || 'Unavailable',
    evidence: decisions.add({ source: item.source, reason: item.reason, checkedAt: item.checkedAt }),
  }));
  return { lots, classifications, categories: categories.rows, statuses: statuses.rows, notes: notes.rows,
    rates: rates.rows, fills: fills.rows, decisions: decisions.rows };
}
