import type { AiUsage } from './types';
import type { AiActivityStorage } from './activity-store';
import { activityEntry, aiUsage, unknownUsage, type AiActivityContext, type AiActivityEntry, type AiActivityStatus } from './activity-types';

export interface AiActivityState {entries: AiActivityEntry[]; loading: boolean; error: string; historyWarning: string}
export interface SavedAiActivity {entries: AiActivityEntry[]; incomplete: boolean}
/** Captures requests once, independent of result caching; never starts provider or broker requests. */
export class AiActivity {
  model: AiActivityState = {entries: [], loading: true, error: '', historyWarning: ''};
  private listeners = new Set<() => void>();
  private pending = new Map<string, AiActivityEntry>();
  private ready: Promise<void>;
  private tail: Promise<unknown> = Promise.resolve();
  private loadError = '';
  private disposed = false;
  constructor(private readonly store: AiActivityStorage, private readonly saved?: () => Promise<SavedAiActivity>, private readonly now = Date.now) {
    this.ready = this.restore();
  }
  subscribe(listener: () => void) {this.listeners.add(listener); return () => this.listeners.delete(listener);}
  private publish(patch: Partial<AiActivityState>) {if (this.disposed) return; this.model = {...this.model, ...patch}; this.listeners.forEach(fn => fn());}
  private remember(value: AiActivityEntry) {
    const entry = activityEntry(value); this.pending.set(entry.id, entry);
    this.publish({entries: [...this.model.entries.filter(e => e.id !== entry.id), entry].sort((a, b) => b.startedAt - a.startedAt || a.id.localeCompare(b.id))});
  }
  private async restore() {
    try {this.publish({entries: await this.store.load()});}
    catch {this.loadError = 'AI activity could not be loaded. Reconnect before requesting more AI analyses.'; this.publish({loading: false, error: this.loadError}); return;}
    for (const entry of this.model.entries) if (entry.status === 'running') this.remember({...entry, status: 'interrupted'});
    if (this.saved) {
      try {
        const saved = await this.saved();
        for (const entry of saved.entries) {
          if (!this.model.entries.some(e => e.id === entry.id || e.action === entry.action && e.symbol === entry.symbol && e.fingerprint === entry.fingerprint && e.status === 'succeeded')) this.remember(entry);
        }
        if (saved.incomplete) this.publish({historyWarning: 'Some saved analyses could not be included. Older activity may be incomplete.'});
      } catch {this.publish({historyWarning: 'Saved analyses could not be included. Older activity may be incomplete.'});}
    }
    try {await this.write();} catch { /* Pending writes remain available for retry. */ }
    this.publish({entries: [...this.model.entries].sort((a, b) => b.startedAt - a.startedAt || a.id.localeCompare(b.id)), loading: false});
  }
  private write() {
    const task = this.tail.catch(() => {}).then(async () => {
      for (const [id, entry] of this.pending) {
        try {await this.store.save(entry);}
        catch {this.publish({error: 'AI activity could not be saved. Retry saving before requesting another analysis.'}); throw new Error('AI activity could not be saved.');}
        if (this.pending.get(id) === entry) this.pending.delete(id);
      }
      this.publish({error: ''});
    });
    this.tail = task; return task;
  }
  async flush() {await this.ready; if (this.loadError) throw new Error(this.loadError); await this.write();}
  async retry() {try {await this.flush();} catch { /* The visible error remains until saved. */ }}
  async begin(context: AiActivityContext): Promise<string> {
    await this.flush(); if (this.disposed) throw new DOMException('AI activity closed.', 'AbortError');
    const entry: AiActivityEntry = {...context, ...unknownUsage(), id: crypto.randomUUID(), startedAt: this.now(), finishedAt: null, status: 'running', source: 'request', summary: ''};
    this.remember(entry);
    try {await this.write();} catch (error) {
      this.remember({...entry, status: 'cancelled', finishedAt: Math.max(entry.startedAt, this.now()), cost: 0}); throw error;
    }
    return entry.id;
  }
  async finish(id: string, status: Exclude<AiActivityStatus, 'running' | 'interrupted'>, usage: AiUsage, summary = '') {
    const entry = this.model.entries.find(e => e.id === id); if (!entry || this.disposed) return;
    this.remember({...entry, status, ...aiUsage(usage), summary: summary.slice(0, 1600), finishedAt: Math.max(entry.startedAt, this.now())});
    // Keep a successful paid result usable even if logging fails; begin() blocks the next spend until saved.
    try {await this.write();} catch { /* Retained in memory and exposed as a storage error. */ }
  }
  async dispose() {await this.retry(); await this.tail.catch(() => {}); this.disposed = true; this.listeners.clear(); this.pending.clear(); this.model = {...this.model, entries: []};}
}
