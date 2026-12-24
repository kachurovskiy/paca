import { interestPaymentDate } from './cash-interest';

export const TAX_CASH_TYPES = ['DIV', 'DIVCGS', 'DIVCGL', 'CGD', 'DIVROC', 'DIVTXEX', 'DIVFEE', 'DIVNRA', 'DIVTW', 'DIVWH', 'DIVFT', 'FEE', 'WH'] as const;
export interface CashActivity {
  id: string; type: typeof TAX_CASH_TYPES[number]; date: string; amountUsd: number;
  symbol: string; description: string; subtype: string; orderId: string; status: string;
}
export function isCashActivity(value: unknown): value is CashActivity {
  if (!value || typeof value !== 'object') return false;
  const item = value as CashActivity;
  return typeof item.id === 'string' && item.id.trim().length > 0 && item.id.length <= 256 && !/[\u0000-\u001f\u007f]/.test(item.id)
    && TAX_CASH_TYPES.includes(item.type) && interestPaymentDate(item.date) !== null
    && typeof item.amountUsd === 'number' && Number.isFinite(item.amountUsd) && Math.abs(item.amountUsd) <= 1e12
    && ['symbol', 'description', 'subtype', 'orderId', 'status'].every(key => typeof item[key as keyof CashActivity] === 'string');
}
export function dividendSymbol(item: CashActivity): string {
  const symbol = item.symbol || item.description.match(/^(?:Dividend|Distribution)(?: payment)? from ([A-Z][A-Z0-9.-]*)\b/i)?.[1]?.toUpperCase() || '';
  return /^[A-Z][A-Z0-9.-]*$/.test(symbol) ? symbol : '';
}
export const dividendTypes = new Set<string>(['DIV', 'DIVCGS', 'DIVCGL', 'CGD', 'DIVTXEX']);
export const withholdingTypes = new Set<string>(['DIVNRA', 'DIVTW', 'DIVWH', 'DIVFT', 'INTNRA', 'INTTW', 'WH']);
