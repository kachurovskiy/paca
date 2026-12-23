import type { AssetReference } from '../core/types';
import type { Instrument } from './ledger';

export interface InstrumentClassification {
  treatment: Instrument | null; name: string; reason: string; checkedAt: number;
}
export interface ResolvedInstrument extends InstrumentClassification { source: 'manual' | 'Alpaca asset catalog' | 'unresolved' }
export const CLASSIFICATION_VERSION = 1;

/** Name-based suggestions, not a broker tax classification. Exclusions take precedence. */
function classify(asset: AssetReference): Pick<InstrumentClassification, 'treatment' | 'reason'> {
  const name = asset.name.normalize('NFKC').replace(/[‐‑–—]/g, '-');
  if (!name.trim() || !asset.assetClass) return { treatment: null, reason: 'Broker metadata is incomplete.' };
  if (asset.assetClass !== 'us_equity') return { treatment: 'exclude', reason: 'Outside ordinary stock scope.' };
  if (/\b(?:funds?|ETFs?|ETNs?|ETCs?|UCITS|exchange[- ]traded)\b/i.test(name)
    || /\b(?:SPDR|iShares|ProShares|Direxion|GraniteShares|YieldMax|Roundhill|Tradr|T-Rex|Leverage Shares|Defiance)\b/i.test(name))
    return { treatment: 'exclude', reason: 'Broker name identifies a fund or exchange-traded product.' };
  if (/\b(?:warrants?|rights?|units?|preferred|preference|notes?|bonds?|debentures?|limited partnership|beneficial interest|royalty trust)\b|\d(?:\.\d+)?\s*%/i.test(name))
    return { treatment: 'exclude', reason: 'Broker name identifies a non-ordinary-share instrument.' };
  if (asset.attributes.includes('ptp_no_exception')) return { treatment: 'exclude', reason: 'Broker flags a publicly traded partnership.' };
  if (asset.attributes.includes('ptp_with_exception')) return { treatment: null, reason: 'Partnership-related broker attribute needs review.' };
  if (/\b(?:depositary|depository|ADRs?|ADSs?)\b/i.test(name)) return { treatment: null, reason: 'Depositary receipt: confirm the applicable treatment.' };
  if (/\btrust\b/i.test(name)) return { treatment: null, reason: 'Trust structure: confirm ordinary-share treatment.' };
  if (/\b(?:common (?:stock|shares)|ordinary (?:stock|shares)|registered shares)\b/i.test(name))
    return { treatment: 'stock', reason: 'Broker name explicitly identifies common or ordinary shares.' };
  return { treatment: null, reason: 'Broker name does not identify the security type clearly.' };
}

export function classifyInstruments(assets: readonly AssetReference[], symbols: readonly string[], checkedAt: number): Record<string, InstrumentClassification> {
  const wanted = new Set(symbols), matches = new Map<string, AssetReference[]>();
  for (const asset of assets) if (wanted.has(asset.symbol)) {
    const rows = matches.get(asset.symbol) ?? []; rows.push(asset); matches.set(asset.symbol, rows);
  }
  return Object.fromEntries([...wanted].map(symbol => {
    const rows = matches.get(symbol) ?? [], results = rows.map(classify);
    const name = [...new Set(rows.map(row => row.name).filter(Boolean))].join(' / ');
    const decision = !results.length ? { treatment: null, reason: 'No matching security in the broker catalog.' }
      : results.some(result => result.treatment !== results[0].treatment) ? { treatment: null, reason: 'Conflicting broker records for this symbol need review.' }
      : results[0];
    return [symbol, { ...decision, name, checkedAt }];
  }));
}

export function resolveInstrument(manual: Instrument | undefined, automatic: InstrumentClassification | undefined): ResolvedInstrument {
  if (manual) return { treatment: manual, name: automatic?.name ?? '', reason: 'Manual override.', checkedAt: automatic?.checkedAt ?? 0, source: 'manual' };
  if (automatic) return { ...automatic, source: 'Alpaca asset catalog' };
  return { treatment: null, name: '', reason: 'Awaiting instrument lookup.', checkedAt: 0, source: 'unresolved' };
}
