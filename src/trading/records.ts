import type { Order, OrderRequest } from '../core/types';
export const EXECUTION_CONTRACT = 'paca-snapshots-2';
export type CommandStatus = 'pending' | 'acknowledged' | 'rejected' | 'uncertain' | 'not_sent' | 'resolved';
export type CommandAction = { kind: 'submit'; request: OrderRequest } | { kind: 'cancel'; orderId: string; symbol: string };
export interface CommandEvidence {
  id: string;
  createdAt: string;
  action: CommandAction;
  status: CommandStatus;
  brokerOrderId: string | null;
  error: string | null;
}
export interface ManualCommand extends CommandEvidence {
  key: string;
  scope: string;
  contract: typeof EXECUTION_CONTRACT;
  commitmentCents: number;
  order: Order | null;
}

export const unresolved = (command: CommandEvidence): boolean =>
  ['pending', 'uncertain'].includes(command.status) || command.action.kind === 'cancel' && command.status === 'acknowledged';
export const recordKey = (scope: string, id: string): string => JSON.stringify([scope, id]);

export interface ExecutionStorage {
  getManualCommands(scope: string): Promise<ManualCommand[]>;
  saveManualIntent(command: ManualCommand): Promise<void>;
}
