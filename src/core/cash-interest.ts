import { isTimestamp } from './time';

export const INTEREST_TYPES = ['INT', 'INTNRA', 'INTTW'] as const;
export interface InterestActivity {
  id: string; type: typeof INTEREST_TYPES[number]; date: string; amountUsd: number; description: string;
  netAmountUsd: number; quantity: number | null; symbol: string; amountSource: 'net_amount' | 'sweep_qty'; status: string;
}
/** Use the broker's payment date, without the overnight execution-date shift. */
export function interestPaymentDate(value: unknown): string | null {
  if (typeof value !== 'string' || (!/^\d{4}-\d{2}-\d{2}$/.test(value) && !isTimestamp(value))) return null;
  const date = value.slice(0, 10), parsed = Date.parse(date);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === date ? date : null;
}
export function isInterestActivity(value: unknown): value is InterestActivity {
  if (!value || typeof value !== 'object') return false;
  const item = value as InterestActivity;
  return typeof item.id === 'string' && item.id.trim().length > 0 && item.id.length <= 256 && !/[\u0000-\u001f\u007f]/.test(item.id)
    && INTEREST_TYPES.includes(item.type) && interestPaymentDate(item.date) !== null
    && typeof item.amountUsd === 'number' && Number.isFinite(item.amountUsd) && Math.abs(item.amountUsd) <= 1e12
    && typeof item.netAmountUsd === 'number' && Number.isFinite(item.netAmountUsd) && Math.abs(item.netAmountUsd) <= 1e12
    && (item.quantity === null || typeof item.quantity === 'number' && Number.isFinite(item.quantity) && Math.abs(item.quantity) <= 1e12)
    && typeof item.description === 'string' && typeof item.symbol === 'string' && typeof item.status === 'string'
    && (item.amountSource === 'net_amount' ? item.amountUsd === item.netAmountUsd
      : item.amountSource === 'sweep_qty' && item.type === 'INT' && item.symbol === 'SWEEPFDIC' && item.netAmountUsd === 0 && item.quantity !== null && item.amountUsd === item.quantity);
}
