/** One consumer leaving must not cancel a request still needed by another view. */
export class SharedRequest<T> {
  readonly controller = new AbortController();
  readonly promise: Promise<T>;
  private users = 0;
  private settled = false;
  constructor(load: (signal: AbortSignal) => Promise<T>) {
    this.promise = load(this.controller.signal).finally(() => { this.settled = true; });
  }
  use(signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) return Promise.reject(new DOMException('Request cancelled.', 'AbortError'));
    this.users++;
    return new Promise<T>((resolve, reject) => {
      let done = false;
      const finish = (action: () => void) => {
        if (done) return;
        done = true; signal?.removeEventListener('abort', abort); this.users--;
        if (!this.users && !this.settled) this.controller.abort();
        action();
      };
      const abort = () => finish(() => reject(new DOMException('Request cancelled.', 'AbortError')));
      signal?.addEventListener('abort', abort, {once:true});
      this.promise.then(value => finish(() => resolve(value)), error => finish(() => reject(error)));
    });
  }
}
