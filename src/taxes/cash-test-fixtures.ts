import type { CashActivity } from '../core/cash-activity';
import type { TradeActivity } from '../core/types';

export const cashActivity = (id: string, type: CashActivity['type'], amountUsd: number, patch: Partial<CashActivity> = {}): CashActivity => ({
  id, type, amountUsd, date: '2026-03-31', symbol: '', description: '', subtype: '', orderId: '', status: 'executed', ...patch,
});
export const tradingFill = (id: string, side: 'buy' | 'sell', qty: number, price: number, date = '2026-03-31', symbol = 'EXM'): TradeActivity => ({
  id, orderId: id, symbol, side, qty, price, transactionTime: `${date}T15:00:00Z`, type: 'fill',
});
