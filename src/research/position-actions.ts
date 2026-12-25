import { limitPriceError } from '../core/orders';

export type PositionAction =
  | {type: 'set_stop'; price: number; fraction: null; reason: string}
  | {type: 'take_profit'; price: number; fraction: number; reason: string}
  | {type: 'reduce'; price: null; fraction: number; reason: string}
  | {type: 'hold'; price: null; fraction: null; reason: string};

export const positionActionsSchema = {
  type: 'array', minItems: 1, maxItems: 3,
  items: {type: 'object', additionalProperties: false,
    properties: {type: {type: 'string', enum: ['set_stop', 'take_profit', 'reduce', 'hold']},
      price: {type: ['number', 'null']}, fraction: {type: ['number', 'null']}, reason: {type: 'string'}},
    required: ['type', 'price', 'fraction', 'reason']},
};
export const positionActionInstruction = `Recommend one to three concrete actions for the user to review, supported by the supplied chart evidence. Each action needs a short reason explaining its level or size. Allowed types: set_stop (price, fraction null; protect the full holding), take_profit (limit price and fraction of the holding from 0 exclusive to 1 inclusive), reduce (market exit fraction, price null), or hold (both null). Use hold alone when no change is warranted or evidence is insufficient. No duplicate types; never recommend increasing or reversing the holding. Price levels must use at most two decimals at or above $1, four below $1. Relative to the last supplied daily close, a long stop must be below and a short stop above; a long take-profit must be above and a short take-profit below. A fraction is a proportion of the existing holding, never a share count. If known stops exist, explain whether keeping or reviewing them is warranted; never suggest stacking duplicate protection. These are editable proposals, not executable commands. Do not claim a proposed action has been taken.`;

/** Old archives may omit actions; fresh provider responses must include them. */
export function parsePositionActions(value: unknown, context?: {side: 'long' | 'short'; lastClose: number}): PositionAction[] | undefined {
  const invalid = (): never => {throw new Error('The model returned invalid position actions.');};
  if (value === undefined && !context) return undefined;
  if (!Array.isArray(value) || !value.length || value.length > 3) return invalid();
  const seen = new Set<string>();
  return value.map(a => {
    if (!a || !['set_stop', 'take_profit', 'reduce', 'hold'].includes(a.type) || seen.has(a.type)
      || typeof a.reason !== 'string' || !a.reason.trim() || a.reason.length > 800) return invalid();
    seen.add(a.type);
    const priced = a.type === 'set_stop' || a.type === 'take_profit';
    if (priced ? typeof a.price !== 'number' || !!limitPriceError(a.price) : a.price !== null) return invalid();
    if (a.type === 'reduce' || a.type === 'take_profit') {
      if (typeof a.fraction !== 'number' || !Number.isFinite(a.fraction) || a.fraction <= 0 || a.fraction > 1) return invalid();
    } else if (a.fraction !== null) return invalid();
    if (a.type === 'hold' && value.length !== 1) return invalid();
    if (priced && context) {
      const above = a.type === 'set_stop' ? context.side === 'short' : context.side === 'long';
      if (!Number.isFinite(context.lastClose) || context.lastClose <= 0 || (above ? a.price <= context.lastClose : a.price >= context.lastClose)) return invalid();
    }
    return {type: a.type, price: a.price, fraction: a.fraction, reason: a.reason} as PositionAction;
  });
}
