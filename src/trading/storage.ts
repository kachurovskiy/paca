import type { Database } from '../core/database';
import { EXECUTION_CONTRACT, recordKey, type CommandEvidence, type ExecutionStorage, type ManualCommand } from './records';
import { validateQuantity } from '../core/precision';
import { observeManualOrder } from './manual-order';
import type { Order } from '../core/types';
function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('Execution storage is corrupt or incompatible. Retained evidence requires explicit review.');
}
function row(value: unknown): Record<string, unknown> {
  check(value !== null && typeof value === 'object' && !Array.isArray(value));
  return value as Record<string, unknown>;
}
const validTime = (value: unknown): boolean => typeof value === 'string' && Number.isFinite(Date.parse(value));
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;
function validateOrder(value: unknown): asserts value is Order {
  const order = row(value);
  check(typeof order.id === 'string' && !!order.id && typeof order.symbol === 'string');
  check(['buy', 'sell'].includes(String(order.side)) && typeof order.type === 'string' && typeof order.status === 'string');
  check(validTime(order.submittedAt));
  for (const key of ['filledAt', 'updatedAt']) check(order[key] == null || validTime(order[key]));
  check(order.qty === null || positive(order.qty));
  check(order.filledQty === null || typeof order.filledQty === 'number' && Number.isFinite(order.filledQty) && order.filledQty >= 0);
  check(order.qty === null || order.filledQty === null || Number(order.filledQty) <= order.qty);
  for (const key of ['filledAvgPrice', 'limitPrice', 'stopPrice']) check(order[key] === undefined || positive(order[key]));
  for (const key of ['timeInForce', 'orderClass', 'parentOrderId']) check(order[key] === undefined || typeof order[key] === 'string');
  check(order.clientOrderId === undefined || typeof order.clientOrderId === 'string');
}
function validateCommand(value: unknown): asserts value is CommandEvidence {
  const command = row(value), action = row(command.action);
  check(typeof command.id === 'string' && command.id.length > 0 && validTime(command.createdAt));
  check(['pending', 'acknowledged', 'rejected', 'uncertain', 'not_sent', 'resolved', 'reviewed_absent'].includes(String(command.status)));
  check(command.brokerOrderId === null || typeof command.brokerOrderId === 'string');
  check(command.error === null || typeof command.error === 'string');
  if (action.kind === 'cancel') check(typeof action.orderId === 'string' && typeof action.symbol === 'string');
  else {
    check(action.kind === 'submit');
    const request = row(action.request);
    check(typeof request.symbol === 'string' && /^[A-Z][A-Z0-9.-]{0,14}$/.test(request.symbol));
    check(typeof request.qty === 'number' && Number.isFinite(request.qty) && request.qty > 0);
    validateQuantity(request.qty);
    check(['buy', 'sell'].includes(String(request.side)) && ['market', 'limit', 'stop'].includes(String(request.type)));
    check(typeof request.clientOrderId === 'string' && request.clientOrderId.length > 0);
    if (request.type === 'limit') check(typeof request.limitPrice === 'number' && Number.isFinite(request.limitPrice) && request.limitPrice > 0);
    check(request.extendedHours === undefined || typeof request.extendedHours === 'boolean');
    check(request.timeInForce === undefined || ['day', 'gtc'].includes(String(request.timeInForce)));
    if (request.timeInForce === 'gtc') check(Number.isInteger(request.qty));
    if (request.type === 'stop') check(request.side === 'sell' && ['day', 'gtc'].includes(String(request.timeInForce)) && !request.extendedHours && positive(request.stopPrice));
    if (request.stopLoss !== undefined) check(['market', 'limit'].includes(String(request.type))
      && ['day', 'gtc'].includes(String(request.timeInForce)) && Number.isInteger(request.qty) && !request.extendedHours && positive(row(request.stopLoss).stopPrice));
  }
}
function validateManual(value: unknown, scope: string): asserts value is ManualCommand {
  validateCommand(value);
  const command = row(value);
  check(command.contract === EXECUTION_CONTRACT && command.scope === scope && command.key === recordKey(scope, value.id));
  check(Number.isSafeInteger(command.commitmentCents) && Number(command.commitmentCents) >= 0);
  if (command.absenceReview !== undefined) {
    const review = row(command.absenceReview);
    check(value.action.kind === 'submit' && review.clientOrderId === value.action.request.clientOrderId
      && review.basis === 'confirmed_with_broker' && validTime(review.at) && Date.parse(String(review.at)) >= Date.parse(value.createdAt));
  }
  if (value.status === 'reviewed_absent') check(command.absenceReview !== undefined && value.action.kind === 'submit'
    && command.order === null && value.brokerOrderId === null);
  if (command.order !== null) {
    validateOrder(command.order);
    if (value.action.kind === 'submit' && (value.action.request.stopLoss || value.action.request.type === 'stop')) {
      for (const child of command.order.legs ?? []) validateOrder(child);
      observeManualOrder(value.action.request, null, command.order);
    }
  }
  if (value.action.kind === 'cancel') check(command.commitmentCents === 0);
  if (command.order !== null) {
    const order = row(command.order);
    check(value.action.kind === 'cancel' ? order.id === value.action.orderId
      : order.symbol === value.action.request.symbol && order.side === value.action.request.side
        && order.clientOrderId === value.action.request.clientOrderId && order.qty === value.action.request.qty);
  }
  if (['acknowledged', 'resolved'].includes(value.status)) check(command.order !== null && value.brokerOrderId === row(command.order).id);
}

/** Each write awaits tx.done: request success is not transaction commit. */
export class ExecutionStore implements ExecutionStorage {
  constructor(private readonly db: Database) {}
  async getManualCommands(scope: string): Promise<ManualCommand[]> {
    check(await this.db.countScopeKeys('manualCommands', scope) === await this.db.countFromIndex('manualCommands', 'scope', scope));
    const values = await this.db.getAllFromIndex('manualCommands', 'scope', scope);
    return values.map(value => { validateManual(value, scope); return value; });
  }
  async saveManualIntent(command: ManualCommand): Promise<void> {
    validateManual(command, command.scope);
    await this.db.put('manualCommands', command);
  }
}
