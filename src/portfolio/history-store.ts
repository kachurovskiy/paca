import { accountKey, type AccountScope } from '../core/account';
import type { Database } from '../core/database';
import type { TradeActivity, TradeActivitiesPage } from '../core/types';

interface SavedPage {
  key: string;
  scope: string;
  offset: number;
  previous: string | null;
  fills: TradeActivity[];
  complete: boolean;
  savedAt: number;
}

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('Saved trade history is incomplete or damaged.');
}

function validate(page: SavedPage, scope: string) {
  check(page && page.scope === scope && Number.isSafeInteger(page.offset) && page.offset >= 0);
  check(page.key === JSON.stringify([scope, page.offset]) && typeof page.complete === 'boolean' && Number.isFinite(page.savedAt));
  check(Array.isArray(page.fills) && (page.fills.length > 0 || (page.offset === 0 && page.complete)));
  for (const fill of page.fills) {
    check(fill && typeof fill.id === 'string' && fill.id && typeof fill.orderId === 'string' && fill.orderId);
    check(typeof fill.symbol === 'string' && fill.symbol && typeof fill.type === 'string' && fill.type);
    check((fill.side === 'buy' || fill.side === 'sell') && Number.isFinite(fill.qty) && fill.qty > 0 &&
      Number.isFinite(fill.price) && fill.price > 0 && Number.isFinite(Date.parse(fill.transactionTime)));
  }
}

/**
 * The last ID in each encrypted page is its forward cursor. A single committed
 * write saves both, even if the tab closes before the next request finishes.
 * The account session holds the exclusive writer lock.
 */
export class HistoryStore {
  private readonly scope: string;
  private tail?: SavedPage;
  private readonly fills: TradeActivity[] = [];
  private readonly ids = new Set<string>();
  private loaded = false;

  constructor(private readonly db: Pick<Database, 'getAllFromIndex' | 'countScopeKeys' | 'put'>, account: AccountScope) {
    this.scope = JSON.stringify(['trade-history-v1', accountKey(account)]);
  }

  get cursor() { return this.fills.at(-1)?.id; }
  get through() { return this.fills.at(-1)?.transactionTime; }
  get count() { return this.fills.length; }
  get complete() { return this.tail?.complete ?? false; }
  get savedAt() { return this.tail?.savedAt; }

  snapshot(): readonly TradeActivity[] { return this.fills.slice(); }

  async load(): Promise<void> {
    if (this.loaded) return;
    const pages = await this.db.getAllFromIndex('research', 'scope', this.scope) as SavedPage[];
    check(pages.length === await this.db.countScopeKeys('research', this.scope));
    for (const page of pages) validate(page, this.scope);
    pages.sort((a, b) => a.offset - b.offset);
    const ids = new Set<string>();
    let previous: string | null = null;
    for (const page of pages) {
      check(page.offset === ids.size && page.previous === previous);
      for (const fill of page.fills) {
        check(!ids.has(fill.id));
        ids.add(fill.id);
        previous = fill.id;
      }
    }
    for (const page of pages) this.fills.push(...page.fills);
    for (const id of ids) this.ids.add(id);
    this.tail = pages.at(-1);
    this.loaded = true;
  }

  async append({ activities, nextPageToken }: TradeActivitiesPage, now: number): Promise<void> {
    if (!this.loaded) throw new Error('Read saved history before appending fills.');
    const last = activities.at(-1)?.id;
    if ((nextPageToken !== null && nextPageToken !== last) || (last && this.ids.has(last))) {
      throw new Error('History cursor repeated or did not advance. Import paused.');
    }
    const unique = new Map(activities.map(fill => [fill.id, fill]));
    const added = [...unique.values()].filter(fill => !this.ids.has(fill.id));
    if (unique.size !== activities.length) throw new Error('Alpaca repeated a fill within one history page.');
    // Pack frequent small updates into the tail, without rewriting the full history.
    const merge = this.tail && this.tail.fills.length + added.length <= 100;
    const offset = merge ? this.tail!.offset : this.count;
    const page: SavedPage = {
      key: JSON.stringify([this.scope, offset]), scope: this.scope, offset,
      previous: this.fills[offset - 1]?.id ?? null,
      fills: merge ? [...this.tail!.fills, ...added] : added,
      complete: nextPageToken === null, savedAt: now,
    };
    validate(page, this.scope);
    await this.db.put('research', page);
    this.tail = page;
    this.fills.push(...added);
    for (const fill of added) this.ids.add(fill.id);
  }
}
