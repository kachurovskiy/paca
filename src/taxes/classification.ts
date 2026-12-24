import type { AssetReference } from '../core/types';
import type { Instrument } from './ledger';
import { instrumentReference, REFERENCE_REVIEWED_ON, REFERENCE_YEAR } from './instrument-reference';

export interface InstrumentClassification {
  treatment: Instrument | null; name: string; reason: string; checkedAt: number;
  referenceBlocked?: boolean;
}
export interface ResolvedInstrument extends InstrumentClassification {
  source: 'manual' | 'curated reference' | 'Alpaca asset catalog' | 'best-effort assumption';
  reference?: { url: string; reviewedOn: string; taxYear: number };
  taxAssumption?: string;
}
export const CLASSIFICATION_VERSION = 3;

/** Name-based planning categories. Unclear securities use an included fallback. */
function classify(asset: AssetReference): Pick<InstrumentClassification, 'treatment' | 'reason'> {
  const name = asset.name.normalize('NFKC').replace(/[‐‑–—]/g, '-');
  if (!name.trim() || !asset.assetClass) return { treatment: null, reason: 'Broker metadata is incomplete.' };
  if (asset.assetClass !== 'us_equity') return { treatment: 'other', reason: 'Non-equity product; general securities treatment assumed.' };
  if (/\b(?:ETNs?|ETCs?|warrants?|rights?(?!\s+to\s+receive)|preferred|preference|limited partnership|royalty trust)\b|\d(?:\.\d+)?\s*%/i.test(name)
    || asset.attributes.some(value => value === 'ptp_no_exception' || value === 'ptp_with_exception'))
    return { treatment: 'other', reason: 'Included as other securities; product-specific rules are not modeled.' };
  // The issuer identifies OFS Credit Company as a closed-end investment company:
  // https://ofscreditcompany.com/ . Match the name, not a potentially reused ticker.
  if (/\b(?:funds?|ETFs?|ETNs?|ETCs?|UCITS|exchange[- ]traded)\b/i.test(name)
    || /\b(?:SPDR|iShares|ProShares|Direxion|GraniteShares|YieldMax|Roundhill|Tradr|T-Rex|Leverage Shares|Defiance|OFS Credit Company)\b/i.test(name))
    return { treatment: 'fund', reason: 'Fund or exchange-traded product included; no partial exemption assumed.' };
  if (/\b(?:units?|notes?|bonds?|debentures?)\b/i.test(name)) return { treatment: 'other', reason: 'Included as other securities; product-specific rules are not modeled.' };
  if (/\b(?:depositary|depository|ADRs?|ADSs?)\b/i.test(name)) return { treatment: 'stock', reason: 'Depositary receipt: ordinary-share treatment assumed.' };
  if (/\btrust\b/i.test(name)) return { treatment: 'other', reason: 'Trust structure: general securities treatment assumed.' };
  if (/\b(?:common (?:stock|shares)|ordinary (?:stock|shares)|registered shares)\b/i.test(name))
    return { treatment: 'stock', reason: 'Broker name explicitly identifies common or ordinary shares.' };
  if (/\b(?:incorporated|inc|corporation|corp|limited|ltd|plc|AG|SE)\b/i.test(name))
    return { treatment: 'stock', reason: 'Company-style broker name: ordinary shares assumed.' };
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
    const referenceBlocked = new Set(rows.map(row => row.name.trim().toLowerCase()).filter(Boolean)).size > 1
      || rows.some(row => !!row.assetClass && row.assetClass !== 'us_equity'
        || row.attributes.some(value => value === 'ptp_no_exception' || value === 'ptp_with_exception'));
    return [symbol, { ...decision, name, checkedAt, referenceBlocked }];
  }));
}

export function resolveInstrument(manual: Instrument | undefined, automatic: InstrumentClassification | undefined,
  context?: { symbol: string; year: number }): ResolvedInstrument {
  const known = context && instrumentReference(context.symbol, context.year, automatic?.name ?? '', automatic?.referenceBlocked);
  const reference = known ? { url: known.url, reviewedOn: REFERENCE_REVIEWED_ON, taxYear: REFERENCE_YEAR } : undefined;
  if (manual) return { treatment: manual, name: automatic?.name || known?.name || '', reason: 'Manual override.', checkedAt: automatic?.checkedAt ?? 0, source: 'manual', reference };
  if (known) return { treatment: known.treatment, name: known.name, reason: known.reason,
    checkedAt: automatic?.checkedAt ?? 0, source: 'curated reference', reference, taxAssumption: known.taxAssumption };
  if (automatic?.treatment) return { ...automatic, source: 'Alpaca asset catalog' };
  return { treatment: 'other', name: automatic?.name ?? '', reason: `${automatic?.reason ?? 'No broker classification available.'} Included using the general securities assumption.`,
    checkedAt: automatic?.checkedAt ?? 0, source: 'best-effort assumption' };
}
