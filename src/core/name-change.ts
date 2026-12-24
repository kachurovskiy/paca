import { interestPaymentDate } from './cash-interest';

export const NAME_CHANGE_TYPES = ['NC', 'SC'] as const;
export interface NameChangeActivity {
  id: string; type: typeof NAME_CHANGE_TYPES[number]; date: string; symbol: string;
  qty: number; amountUsd: number; description: string; status: string;
}
export function isNameChangeActivity(value: unknown): value is NameChangeActivity {
  if (!value || typeof value !== 'object') return false;
  const item = value as NameChangeActivity;
  return typeof item.id === 'string' && item.id.trim().length > 0 && item.id.length <= 256 && !/[\u0000-\u001f\u007f]/.test(item.id)
    && NAME_CHANGE_TYPES.includes(item.type) && interestPaymentDate(item.date) !== null
    && typeof item.qty === 'number' && Number.isFinite(item.qty) && Math.abs(item.qty) <= 1e12
    && typeof item.amountUsd === 'number' && Number.isFinite(item.amountUsd) && Math.abs(item.amountUsd) <= 1e12
    && typeof item.symbol === 'string' && typeof item.description === 'string' && typeof item.status === 'string';
}
