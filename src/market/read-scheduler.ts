export type ReadPriority = 'visible' | 'alert' | 'background';
const rank: Record<ReadPriority,number> = {visible:0,alert:1,background:2};
interface Job { priority: () => ReadPriority; start(): void; cancel(): void }

/** Read-only admission queue. Provider retries stay with the provider; order mutations never enter this queue. */
export class ReadScheduler {
  private queued = new Set<Job>();
  private active = new Set<Job>();
  private scheduled = false;
  private closed = false;
  constructor(private readonly concurrency = 4) {
    if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error('Invalid read concurrency.');
  }
  run<T>(read: (signal: AbortSignal) => Promise<T>, priority: ReadPriority | (() => ReadPriority) = 'background', signal?: AbortSignal): Promise<T> {
    if (this.closed || signal?.aborted) return Promise.reject(new DOMException('Read cancelled.','AbortError'));
    return new Promise<T>((resolve,reject) => {
      const controller = new AbortController();
      const job: Job = {
        priority: typeof priority === 'function' ? priority : () => priority,
        cancel: () => {
          controller.abort(); this.queued.delete(job);
          signal?.removeEventListener('abort',job.cancel);
          reject(new DOMException('Read cancelled.','AbortError')); this.schedule();
        },
        start: () => {
          this.active.add(job);
          Promise.resolve().then(() => { controller.signal.throwIfAborted(); return read(controller.signal); }).then(resolve,reject).finally(() => {
            signal?.removeEventListener('abort',job.cancel); this.active.delete(job); this.schedule();
          });
        },
      };
      signal?.addEventListener('abort',job.cancel,{once:true}); this.queued.add(job); this.schedule();
    });
  }
  private schedule() {
    if (this.scheduled || this.closed) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      while (!this.closed && this.active.size < this.concurrency && this.queued.size) {
        const job = [...this.queued].sort((a,b) => rank[a.priority()]-rank[b.priority()])[0];
        this.queued.delete(job); job.start();
      }
    });
  }
  diagnostics() { return {active:this.active.size,queued:this.queued.size,concurrency:this.concurrency}; }
  dispose() { this.closed=true; for(const job of [...this.queued,...this.active])job.cancel(); }
}
