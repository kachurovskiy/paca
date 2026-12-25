import type { AccountReads, BrokerMutations } from '../broker/capabilities';
import { BrokerWriteError } from '../broker/capabilities';
import { isWorkingOrder, stopDirectionError, stopLossDistanceError } from '../core/orders';
import { tradingSession } from '../core/trading-session';
import type { AccountObservation, Order, OrderRequest, Position } from '../core/types';
import { quantityUnits } from '../core/precision';
import { observeOrder } from './facts';
import { freshQuote, type ExecutionMarket } from './market';
import { AccountOwnership } from './ownership';
import { accountKey } from '../core/account';
import { EXECUTION_CONTRACT, recordKey, unresolved, type CommandAction, type CommandEvidence, type ExecutionStorage, type ManualCommand } from './records';
import { capitalAvailable } from './capital';
import { observeManualOrder, previewManual, type ManualOrder } from './manual-order';
import { hasOrderConflict, stopsForFullClose } from './order-conflicts';
export type { ManualOrder } from './manual-order';
type Facts = AccountObservation;
export interface TradingModel { manual: readonly ManualCommand[]; hold: string | null; liveArmed: boolean; observation: AccountObservation | null; reconciliationError: string | null }
const message = (error: unknown): string => error instanceof Error ? error.message : 'Execution failed.';
const iso = (time: number): string => new Date(time).toISOString();
const requireFact = (value: unknown, reason: string): void => { if (!value) throw new Error(reason); };
const REVIEW_LOOKUP_INTERVAL = 15_000;
const REVIEW_RECHECK_INTERVAL = 60_000;
/** One account queue. Persist each command before sending; uncertain writes are never retried. */
export class Trading {
  private tail: Promise<unknown> = Promise.resolve();
  private disposed = false;
  private tickPending = false;
  private manual = new Map<string, ManualCommand>();
  private reviewedChecks = new Map<string, number>();
  private nextReviewedCheck = 0;
  private hold: string | null = null;
  private observation: AccountObservation | null = null;
  private reconciliationError: string | null = null;
  private armed = false;
  private armingGeneration = 0;
  private listeners = new Set<() => void>();
  private snapshot: TradingModel = { manual: [], hold: null, liveArmed: false, observation: null, reconciliationError: null };
  readonly scope: string;
  constructor(private readonly owner: AccountOwnership, private readonly reads: AccountReads,
    private readonly writes: BrokerMutations, private readonly market: ExecutionMarket,
    private readonly storage: ExecutionStorage, private readonly now: () => number = Date.now,
    private readonly assertAccess: () => void = () => {}) { this.scope = accountKey(owner.scope); }
  get model(): TradingModel { return this.snapshot; }
  private publish(): void {
    if (this.disposed) return;
    this.snapshot = { manual: structuredClone([...this.manual.values()]), hold: this.hold, liveArmed: this.armed,
      observation: structuredClone(this.observation), reconciliationError: this.reconciliationError };
    for (const listener of this.listeners) listener();
  }
  initialize(): Promise<void> { return this.enqueue(async () => {
    try { const commands = await this.storage.getManualCommands(this.scope); this.assert(); this.manual = new Map(commands.map(c => [c.id,c])); }
    catch (error) { this.hold = message(error); } this.publish();
  }); }
  armLive(armed: boolean): Promise<void> {
    const generation = ++this.armingGeneration;
    if (!armed) { this.armed = false; this.publish(); }
    return this.enqueue(async () => { if (generation !== this.armingGeneration) return; this.armed = this.owner.scope.environment === 'live' && armed; this.publish(); });
  }
  async dispose(): Promise<void> { this.disposed = true; this.armed = false; this.listeners.clear(); await this.tail; await this.owner.release(); }
  private ambiguous(draft: ManualOrder): boolean {
    return [...this.manual.values()].some(command => unresolved(command) && (draft.intent !== 'close'
      || (command.action.kind === 'submit' ? command.action.request.symbol : command.action.symbol) === draft.symbol));
  }
  private sessionGate(facts: Facts, request: OrderRequest): void {
    this.ready();
    requireFact(!facts.account.tradingBlocked && this.market.ready(), 'A current account and real-time feed are required.');
    requireFact(this.owner.scope.environment !== 'live' || this.armed, 'Enable live trading for this connection first.');
    requireFact(this.now() - facts.at <= 15_000, 'Account observations became stale.');
    const session = tradingSession(facts.clock, this.now());
    if (request.stopLoss) {
      requireFact(session === 'regular' && !request.extendedHours, 'Orders with a stop loss require regular hours only.');
      const error = stopLossDistanceError(request.side, request.stopLoss.stopPrice, this.market.quote(request.symbol)?.price);
      requireFact(!error, error ?? 'Invalid stop loss.');
    }
    requireFact(request.extendedHours ? ['regular','extended','overnight'].includes(session) : session === 'regular', 'The selected trading session is closed.');
    // Explicit limits supply their own price, even when a quiet session has no recent quote.
    // Market orders and stop validation still depend on a fresh trade.
    if (request.type !== 'limit' || request.stopLoss) {
      requireFact(freshQuote(this.market.quote(request.symbol), this.now(), 'market'), 'A fresh market price is required.');
    }
    if (request.type === 'stop') {
      const error = stopDirectionError(request.side, request.stopPrice!, this.market.quote(request.symbol)?.price);
      requireFact(!error, error ?? 'Invalid stop price.');
    }
  }
  tick(): Promise<void> {
    if (this.tickPending || this.disposed) return Promise.resolve();
    this.tickPending = true;
    return this.enqueue(async () => {
      const working = [...this.manual.values()].some(c => !['not_sent','rejected','resolved','reviewed_absent'].includes(c.status)) || this.observation?.orders.some(o => isWorkingOrder(o.status));
      if (!working && !this.reconciliationError && this.observation && this.now() - this.observation.at < 15000) return;
      await this.reconcileAccount();
    }).finally(() => { this.tickPending = false; });
  }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  private assert(): void { requireFact(!this.disposed, 'This account session is closed.'); this.assertAccess(); this.owner.assert(); }
  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    try { this.assert(); } catch (error) { return Promise.reject(error); }
    const task = this.tail.then(() => { this.assert(); return work(); });
    this.tail = task.catch(() => {});
    return task.then(value => structuredClone(value));
  }
  private ready(): void { this.assert(); requireFact(!this.hold, this.hold ?? 'Execution is held.'); }
  private async saveManual(command: ManualCommand): Promise<void> {
    if (JSON.stringify(this.manual.get(command.id)) === JSON.stringify(command)) return;
    try { await this.storage.saveManualIntent(command); this.manual.set(command.id, command); }
    catch (error) { this.hold = `Execution storage failed: ${message(error)}`; this.publish(); throw error; }
    this.publish();
  }
  private async facts(): Promise<Facts> {
    const at = this.now();
    const [account, positions, orders, clock] = await Promise.all([
      this.reads.getAccount(), this.reads.getPositions(), this.reads.getOrders(), this.reads.getClock(),
    ]);
    this.assert();
    requireFact(account.id === this.owner.scope.accountId, 'The broker account identity changed. Reconnect.');
    requireFact(this.now() - at <= 15_000, 'Account observations became stale.');
    return { account, positions, orders, clock, at };
  }
  private command(id: string, action: CommandAction): CommandEvidence {
    requireFact(/^[A-Za-z0-9_-]{1,38}$/.test(id), 'Invalid command identity.');
    return { id, createdAt: iso(this.now()), action, status: 'pending', brokerOrderId: null, error: null };
  }
  submitManual(id: string, draft: ManualOrder): Promise<ManualCommand> {
    const captured = { ...draft };
    return this.enqueue(async () => {
      this.ready();
      const prior = this.manual.get(id); if (prior) return prior;
      // Recheck reviewed absences before allowing further risk; never resend them.
      if ([...this.manual.values()].some(command => command.status === 'reviewed_absent')) await this.reconcileAccount(true);
      requireFact(!this.ambiguous(captured), 'Reconcile uncertain commands before submitting another order. Review missing submissions in Orders.');
      let facts = await this.facts();
      let position = facts.positions.find(position => position.symbol === captured.symbol);
      const asset = await this.reads.getAsset(captured.symbol);
      requireFact(asset.tradable, 'This symbol is not tradable.');
      if (captured.intent === 'open_short') requireFact(facts.account.shortingEnabled === true && asset.shortable && asset.easyToBorrow, 'Short selling requires an enabled margin account and an easy-to-borrow symbol.');
      if (captured.extendedHours && tradingSession(facts.clock, this.now()) === 'overnight') requireFact(asset.overnightTradable, 'This symbol is not eligible for overnight trading.');
      let orders = await this.symbolOrders(facts, captured.symbol);
      if (captured.intent === 'close' && captured.closeAll && position) {
        requireFact(Number.isFinite(captured.quantity) && captured.quantity > 0, 'Enter a positive finite closing quantity.');
        requireFact(captured.quantity >= Math.abs(position.qty), 'Position size increased. Refresh before closing.');
        captured.quantity = Math.abs(position.qty);
      }
      let canceledProtection = false;
      try {
        if (captured.intent === 'close' && position && captured.quantity === Math.abs(position.qty) && ['market', 'limit'].includes(captured.type)) {
          const stops = stopsForFullClose(captured.symbol, position, orders);
          if (stops?.length) {
            // Validate the complete close before removing any protection, including its command ID.
            const preview = previewManual(captured, facts.account, position, this.market.quote(captured.symbol), 0, this.owner.scope.environment);
            requireFact(!preview.error, preview.error ?? 'Invalid close.');
            const request = { ...preview.request, clientOrderId: `paca-${id}` };
            const prepared = this.command(id, { kind: 'submit', request });
            this.sessionGate(facts, request);
            const refreshed = await this.cancelStopsForClose(stops, position, facts, request);
            canceledProtection = true; facts = refreshed; orders = await this.symbolOrders(facts, captured.symbol);
            position = facts.positions.find(p => p.symbol === captured.symbol && Math.abs(p.qty) > 0);
            if (!position) {
              const complete: ManualCommand = { ...prepared, key: recordKey(this.scope, id), scope: this.scope, contract: EXECUTION_CONTRACT,
                status: 'not_sent', commitmentCents: 0, order: null, error: 'Position already closed while canceling stops. No additional closing order was sent.' };
              await this.saveManual(complete); return complete;
            }
            captured.quantity = Math.abs(position.qty);
          }
        }
        const checkOrders = () => {
          const quote = this.market.quote(captured.symbol);
          // Adding beside an existing stop depends on a current price, even for an explicit limit.
          const price = freshQuote(quote, this.now(), 'market') ? quote?.price : null;
          requireFact(!hasOrderConflict(captured, position, orders, price), 'Resolve this symbol’s existing order first.');
        };
        checkOrders();
        const capital = capitalAvailable(facts.account, [...this.manual.values()], captured.extendedHours);
        const preview = previewManual(captured, facts.account, position, this.market.quote(captured.symbol), capital.availableCents / 100, this.owner.scope.environment);
        requireFact(!preview.error, preview.error ?? 'Invalid order.');
        const request: OrderRequest = { ...preview.request, clientOrderId: `paca-${id}` };
        this.sessionGate(facts, request);
        const command: ManualCommand = { ...this.command(id, { kind: 'submit', request }), key: recordKey(this.scope, id),
          scope: this.scope, contract: EXECUTION_CONTRACT, commitmentCents: captured.intent === 'close' ? 0 : Math.ceil(preview.estimatedValue * 100), order: null };
        await this.saveManual(command);
        const result = await this.sendManual(command, () => { this.sessionGate(facts, request); checkOrders(); });
        if (canceledProtection && ['not_sent', 'rejected', 'uncertain'].includes(result.status)) {
          const failed = { ...result, error: `Protective stops were canceled. ${result.error ?? 'Check the closing order and remaining position.'}` };
          await this.saveManual(failed); return failed;
        }
        return result;
      } catch (error) {
        if (canceledProtection) throw new Error(`Closing interrupted after canceling protective stops. Check Orders and the remaining position. ${message(error)}`);
        throw error;
      }
    });
  }
  private async symbolOrders(facts: Facts, symbol: string): Promise<Order[]> {
    // Refresh protected parents omitted from account lists before granting an exception.
    const lookup = this.orderReads(async () => facts).lookup;
    for (const command of this.manual.values()) if (command.status === 'acknowledged'
      && command.action.kind === 'submit' && command.action.request.symbol === symbol
      && command.action.request.stopLoss && command.order?.status === 'filled') await this.reconcileManual(command, lookup);
    const journal = [...this.manual.values()].filter(command => command.status === 'acknowledged'
      && command.action.kind === 'submit' && command.action.request.symbol === symbol);
    requireFact(!journal.some(command => !command.order || command.error), 'Resolve this symbol’s existing order first.');
    return [...facts.orders, ...journal.flatMap(command => command.order ? [command.order] : [])];
  }
  private async cancelStopsForClose(stops: Order[], position: Position, facts: Facts, request: OrderRequest): Promise<Facts> {
    let remaining = quantityUnits(Math.abs(position.qty));
    const confirmed = new Map<string, Order>();
    try {
      for (const stop of stops) {
        this.sessionGate(facts, request);
        const latest = await this.reads.getOrder(stop.id); this.ready();
        requireFact(latest.id === stop.id, 'Protective stop identity changed. Reconcile before closing.');
        let observed = observeOrder([stop], latest)[0];
        requireFact(observed.id === stop.id && observed.type === stop.type && observed.stopPrice === stop.stopPrice && observed.limitPrice === stop.limitPrice, 'Protective stop changed. Reconcile before closing.');
        let cancellation: ManualCommand | undefined;
        if (isWorkingOrder(observed.status)) {
          requireFact(['new', 'accepted', 'held', 'partially_filled'].includes(observed.status), 'Protective stop is not ready to cancel. Reconcile before closing.');
          const cancelId = crypto.randomUUID();
          cancellation = { ...this.command(cancelId, { kind: 'cancel', orderId: stop.id, symbol: stop.symbol }),
            key: recordKey(this.scope, cancelId), scope: this.scope, contract: EXECUTION_CONTRACT, commitmentCents: 0, order: observed };
          await this.saveManual(cancellation);
          cancellation = await this.sendManual(cancellation, () => this.sessionGate(facts, request));
          requireFact(cancellation.status !== 'not_sent', cancellation.error ?? 'Stop cancellation was not sent.');
          // A successful DELETE only requests cancellation. Confirm the exact order before any close.
          for (let attempt = 0; attempt < 10; attempt++) {
            if (attempt) await new Promise(resolve => setTimeout(resolve, 250));
            this.ready();
            const next = await this.reads.getOrder(stop.id);
            requireFact(cancellation.status !== 'rejected' || !isWorkingOrder(next.status), cancellation.error ?? 'Stop cancellation was rejected.');
            cancellation = this.observeManual(cancellation, next);
            await this.saveManual(cancellation); observed = cancellation.order!;
            if (!isWorkingOrder(observed.status)) break;
          }
        }
        requireFact(['canceled', 'filled', 'expired', 'rejected'].includes(observed.status), 'Stop cancellation is not confirmed. Reconcile before trying again.');
        remaining -= quantityUnits(observed.filledQty!) - quantityUnits(stop.filledQty!);
        requireFact(remaining >= 0n, 'Stop fills exceed the confirmed position. Reconcile before closing.');
        confirmed.set(stop.id, observed);
      }
      // Carry terminal exact-ID evidence into parent journals, even if a list briefly lags.
      for (const command of this.manual.values()) if (command.status === 'acknowledged' && command.action.kind === 'submit' && command.order
        && (confirmed.has(command.order.id) || command.order.legs?.some(leg => confirmed.has(leg.id)))) {
        const order = confirmed.has(command.order.id) ? observeOrder([command.order], confirmed.get(command.order.id)!)[0]
          : { ...command.order, legs: command.order.legs!.map(leg => confirmed.has(leg.id) ? observeOrder([leg], confirmed.get(leg.id)!)[0] : leg) };
        await this.saveManual(this.observeManual(command, order));
      }
      const refreshed = await this.facts();
      const merge = (order: Order): Order => {
        const proof = confirmed.get(order.id), current = proof ? observeOrder([proof], order)[0] : order;
        return current.legs ? { ...current, legs: current.legs.map(merge) } : current;
      };
      refreshed.orders = refreshed.orders.map(merge);
      const current = refreshed.positions.find(p => p.symbol === position.symbol && Math.abs(p.qty) > 0);
      requireFact(!current || current.side === position.side && quantityUnits(Math.abs(current.qty)) <= remaining,
        'Position size changed or stop fills have not reached holdings yet. Reconcile before closing.');
      // Public snapshots are rebuilt by reconciliation, which also retains omitted journal orders.
      return refreshed;
    } catch (error) {
      throw new Error(`Close interrupted during stop cancellation. No closing order was sent. Check Orders and the remaining position. ${message(error)}`);
    }
  }
  cancelManual(id: string, orderId: string): Promise<ManualCommand> {
    return this.enqueue(async () => {
      this.ready(); const prior = this.manual.get(id); if (prior) return prior;
      await this.facts();
      const order = await this.reads.getOrder(orderId); this.assert();
      requireFact(this.owner.scope.environment !== 'live' || this.armed, 'Arm live manual trading before cancellation.');
      requireFact(![...this.manual.values()].some(command => unresolved(command) && command.action.kind === 'cancel' && command.action.orderId === orderId), 'This cancellation is awaiting reconciliation.');
      const command: ManualCommand = { ...this.command(id, { kind: 'cancel', orderId, symbol: order.symbol }),
        key: recordKey(this.scope, id), scope: this.scope, contract: EXECUTION_CONTRACT, commitmentCents: 0, order };
      await this.saveManual(command); return this.sendManual(command, () => {
        this.ready();
        requireFact(this.owner.scope.environment !== 'live' || this.armed, 'Enable live trading for this connection first.');
      });
    });
  }
  private async sendManual(command: ManualCommand, check: () => void): Promise<ManualCommand> {
    const result = await this.send(command, check);
    let next = { ...command, ...result.command };
    if (result.order) next = this.observeManual(next, result.order);
    else if (['not_sent', 'rejected'].includes(next.status)) next.commitmentCents = 0;
    await this.saveManual(next); return next;
  }
  private async send(command: CommandEvidence, check: () => void): Promise<{ command: CommandEvidence; order: Order | null }> {
    try { this.assert(); check(); }
    catch (error) { return { command: { ...command, status: 'not_sent', error: message(error) }, order: null }; }
    try {
      const action = command.action;
      const order = action.kind === 'submit' ? await this.writes.submitOrder(action.request) : (await this.writes.cancelOrder(action.orderId), null);
      if (action.kind === 'submit') {
        requireFact(order && order.symbol === action.request.symbol && order.side === action.request.side
          && order.clientOrderId === action.request.clientOrderId && order.qty === action.request.qty, 'The broker acknowledgement does not match the persisted request.');
        observeOrder([], order!);
        observeManualOrder(action.request, null, order!);
      }
      return { command: { ...command, status: 'acknowledged', brokerOrderId: order?.id ?? (action.kind === 'cancel' ? action.orderId : null) }, order };
    } catch (error) {
      return { command: { ...command, status: error instanceof BrokerWriteError && !error.uncertain ? 'rejected' : 'uncertain', error: message(error) }, order: null };
    }
  }
  reconcile(): Promise<void> {
    return this.enqueue(() => this.reconcileAccount());
  }
  reviewAbsentSubmission(id: string, clientOrderId: string, confirmedWithBroker: boolean): Promise<void> {
    return this.enqueue(async () => {
      this.ready();
      const command = this.manual.get(id);
      if (!command || command.action.kind !== 'submit' || !['pending', 'uncertain'].includes(command.status)
        || command.order || command.brokerOrderId) throw new Error('Only an unconfirmed submission without a known broker order can be reviewed.');
      requireFact(confirmedWithBroker === true && clientOrderId === command.action.request.clientOrderId,
        'Confirm with Alpaca that this order was never accepted, then enter its exact client order ID.');
      requireFact(this.now() - Date.parse(command.createdAt) >= 60_000, 'Wait at least one minute after submission before reviewing a missing order.');
      requireFact(this.owner.scope.environment !== 'live' || this.armed, 'Enable live trading for this connection first.');
      const facts = await this.facts();
      // A 404 alone never authorizes recovery: it must accompany explicit external
      // broker confirmation. Recheck the exact ID and complete open-order set now.
      const order = await this.reads.getOrderByClientOrderId(clientOrderId); this.ready();
      if (order) {
        await this.saveManual(this.observeManual(command, order));
        throw new Error('This order exists at Alpaca and has been reconciled. Review its broker status before another action.');
      }
      requireFact(!facts.orders.some(order => order.clientOrderId === clientOrderId), 'Broker order observations conflict. Reconcile again before reviewing.');
      requireFact(this.now() - facts.at <= 15_000, 'Account observations became stale.');
      requireFact(this.owner.scope.environment !== 'live' || this.armed, 'Enable live trading for this connection first.');
      await this.saveManual({ ...command, status: 'reviewed_absent', error: null,
        absenceReview: { at: iso(this.now()), clientOrderId, basis: 'confirmed_with_broker' } });
    });
  }
  private async reconcileAccount(checkAllReviewed = false): Promise<void> {
    let facts: Promise<Facts> | undefined;
    const readFacts = () => facts ??= this.facts();
    const sharedOrders = this.orderReads(readFacts);
    const ordersByCommand = new Map<string, Promise<Order | null>>();
    const lookup = (command: CommandEvidence) => {
      const orderId = command.action.kind === 'cancel' ? command.action.orderId : command.brokerOrderId;
      const key = orderId ? `order:${orderId}` : `client:${command.action.kind === 'submit' ? command.action.request.clientOrderId : ''}`;
      let order = ordersByCommand.get(key);
      if (!order) { order = sharedOrders.lookup(command); ordersByCommand.set(key, order); }
      return order;
    };
    const errors: string[] = [];
    try {
      this.ready();
      const observed = await readFacts();
      // Reviewed history must not turn into an unbounded request queue. Inspect
      // every listed order, but rotate at most one extra lookup per 15 seconds.
      // Keep that budget after lookup errors restore uncertainty, too. New
      // submissions bypass the budget to verify all reviewed absences afresh.
      const listedClients = new Set(observed.orders.map(order => order.clientOrderId));
      const reviewedMissing = [...this.manual.values()].filter(command => command.absenceReview && !command.order && !command.brokerOrderId
        && ['reviewed_absent', 'uncertain'].includes(command.status) && command.action.kind === 'submit'
        && !listedClients.has(command.action.request.clientOrderId));
      const reviewedIds = new Set(reviewedMissing.map(command => command.id));
      const lastCheck = (command: ManualCommand) => this.reviewedChecks.get(command.id) ?? -Infinity;
      const due = this.now() >= this.nextReviewedCheck ? reviewedMissing
        .filter(command => this.now() - lastCheck(command) >= REVIEW_RECHECK_INTERVAL)
        .sort((a, b) => lastCheck(a) - lastCheck(b))[0]?.id : undefined;
      for (const command of [...this.manual.values()]) {
        if (reviewedIds.has(command.id)) {
          if (!checkAllReviewed && command.id !== due) continue;
          this.reviewedChecks.set(command.id, this.now());
          this.nextReviewedCheck = this.now() + REVIEW_LOOKUP_INTERVAL;
        }
        try { await this.reconcileManual(command, lookup); }
        catch (error) {
          this.ready(); // A storage failure or closed session must stop the cycle.
          errors.push(message(error));
          await this.saveManual({ ...command, ...(command.status === 'reviewed_absent' ? { status: 'uncertain' as const } : {}), error: message(error) });
        }
      }
      // Direct journal observations include terminal orders omitted by broker lists.
      // Keep the displayed order state tied to the evidence used for commitments.
      const orders = new Map(observed.orders.map(order => [order.id, order]));
      const manualOrders = new Map<string, Order>();
      for (const command of this.manual.values()) if (command.order) {
        const prior = manualOrders.get(command.order.id);
        manualOrders.set(command.order.id, observeOrder(prior ? [prior] : [], command.order)[0]);
      }
      for (const order of manualOrders.values()) {
        orders.set(order.id, order);
        for (const child of order.legs ?? []) orders.set(child.id, observeOrder(orders.has(child.id) ? [orders.get(child.id)!] : [], child)[0]);
      }
      this.observation = { ...observed, orders: [...orders.values()] };
      this.reconciliationError = errors.join('; ') || null;
    } catch (error) {
      this.reconciliationError = message(error); throw error;
    } finally { this.publish(); }
  }
  private async reconcileManual(command: ManualCommand, lookup: (command: CommandEvidence) => Promise<Order | null>): Promise<void> {
    if (['not_sent', 'rejected', 'resolved'].includes(command.status)) {
      if (command.commitmentCents) await this.saveManual({ ...command, commitmentCents: 0 });
      return;
    }
    const order = await lookup(command); this.assert();
    if (!order) return; // Absence is not proof that the original request was rejected.
    await this.saveManual(this.observeManual(command, order));
  }
  private observeManual(command: ManualCommand, order: Order): ManualCommand {
    const action = command.action;
    requireFact(action.kind === 'submit'
      ? order.clientOrderId === action.request.clientOrderId && order.symbol === action.request.symbol && order.side === action.request.side && order.qty === action.request.qty
      : order.id === action.orderId && order.symbol === action.symbol, 'Conflicting broker command identity.');
    const observed = action.kind === 'submit' ? observeManualOrder(action.request, command.order, order)
      : observeOrder(command.order ? [command.order] : [], order)[0];
    const working = isWorkingOrder(observed.status) || !!observed.legs?.some(child => isWorkingOrder(child.status));
    const remaining = observed.qty! - observed.filledQty!;
    const previousRemaining = observed.qty! - (command.order?.filledQty ?? 0);
    const commitmentCents = !isWorkingOrder(observed.status) ? 0 : action.kind === 'submit' && command.commitmentCents > 0
      ? action.request.limitPrice !== undefined ? Math.ceil(remaining * action.request.limitPrice * 100)
        : previousRemaining > 0 ? Math.ceil(command.commitmentCents * remaining / previousRemaining) : command.commitmentCents
      : 0;
    return { ...command, order: observed, brokerOrderId: observed.id,
      status: working ? 'acknowledged' : 'resolved', commitmentCents, error: null };
  }
  private orderReads(readFacts: () => Promise<Facts>) {
    const byId = new Map<string, Promise<Order>>();
    const get = (id: string): Promise<Order> => {
      const pending = byId.get(id); if (pending) return pending;
      const request = (async () => {
        const orders = (await readFacts()).orders, listed = orders.find(order => order.id === id);
        // An OTO child has no legs of its own. Its fresh parent linkage can come
        // from either the flattened order or the nested account response.
        const missingLegs = listed?.orderClass === 'oto' && !listed.legs?.length && !listed.parentOrderId
          && !orders.some(parent => parent.legs?.some(child => child.id === id));
        const order = listed && !missingLegs ? listed : await this.reads.getOrder(id);
        for (const child of order.legs ?? []) if (!byId.has(child.id)) byId.set(child.id, Promise.resolve(child));
        return order;
      })();
      byId.set(id, request); return request;
    };
    const lookup = async (command: CommandEvidence): Promise<Order | null> => {
      if (command.action.kind === 'cancel') return get(command.action.orderId);
      if (command.brokerOrderId) return get(command.brokerOrderId);
      const clientId = command.action.request.clientOrderId!;
      const listed = (await readFacts()).orders.find(order => order.clientOrderId === clientId);
      return listed ? get(listed.id) : this.reads.getOrderByClientOrderId(clientId);
    };
    return { get, lookup };
  }
}
