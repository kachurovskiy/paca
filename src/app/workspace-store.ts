import type { Vault } from '../core/vault';
import { readWorkspace, workspaceForStorage, type Workspace } from '../charting/workspace';

/** Persisted configuration belongs to the connection lifetime, not a mounted page. */
export class WorkspaceStore {
  model: {workspace: Workspace; error: string};
  private listeners = new Set<() => void>();
  private timer?: ReturnType<typeof setTimeout>;
  private revision = 1;
  private saved = 0;
  private saving = 0;
  private pending: Promise<void> = Promise.resolve();
  private disposed = false;
  constructor(private readonly vault: Pick<Vault, 'get' | 'set'>, symbols: string[]) {
    this.model = {workspace: readWorkspace(vault, symbols), error: ''};
    this.schedule();
  }
  subscribe(listener: () => void) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  update = (change: Workspace | ((workspace: Workspace) => Workspace)) => {
    if (this.disposed) return;
    const workspace = typeof change === 'function' ? change(this.model.workspace) : change;
    if (workspace === this.model.workspace) return;
    this.revision++; this.model = {...this.model, workspace}; this.schedule(); this.publish();
  };
  private publish() { if (!this.disposed) for (const listener of this.listeners) listener(); }
  private schedule() { clearTimeout(this.timer); this.timer = setTimeout(() => void this.flush(), 250); }
  flush(): Promise<void> {
    clearTimeout(this.timer);
    const revision = this.revision;
    if (this.saved === revision || this.saving === revision) return this.pending;
    const value = workspaceForStorage(this.model.workspace);
    this.saving = revision;
    // Vault serializes writes. Track failures without letting an old completion clear a newer error.
    const pending = this.vault.set('workspace', value).then(() => {
      this.saved = Math.max(this.saved, revision);
      if (revision === this.revision && this.model.error) { this.model = {...this.model, error: ''}; this.publish(); }
    }, () => {
      if (revision === this.revision) {
        this.model = {...this.model, error: 'Workspace could not be saved. Check browser storage.'}; this.publish();
      }
    }).finally(() => { if (this.saving === revision) this.saving = 0; });
    this.pending = pending;
    return pending;
  }
  dispose(): Promise<void> {
    if (this.disposed) return this.pending;
    const saved = this.flush(); this.disposed = true; this.listeners.clear(); return saved;
  }
}
