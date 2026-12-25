import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WorkspaceStore } from './workspace-store';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
it('debounces edits and flushes the latest layout when the session closes', async () => {
  const vault = {get: () => undefined, set: vi.fn(async () => {})}, store = new WorkspaceStore(vault, ['SPY']);
  store.update(w => ({...w, count: 1})); store.update(w => ({...w, charts: w.charts.map(c => ({...c, symbol: 'QQQ'}))}));
  await vi.advanceTimersByTimeAsync(249); expect(vault.set).not.toHaveBeenCalled();
  await store.dispose(); expect(vault.set).toHaveBeenCalledOnce();
  expect(vault.set.mock.calls[0]).toMatchObject(['workspace', {count: 1, charts: [{symbol: 'QQQ'}, {symbol: 'QQQ'}, {symbol: 'QQQ'}, {symbol: 'QQQ'}, {symbol: 'QQQ'}, {symbol: 'QQQ'}]}]);
  store.update(w => ({...w, count: 6})); await vi.advanceTimersByTimeAsync(1000);
  expect(vault.set).toHaveBeenCalledOnce(); expect(store.model.workspace.count).toBe(1);
});

it('reports failed saves without rolling back edits and retries on a later flush', async () => {
  const vault = {get: () => undefined, set: vi.fn().mockRejectedValueOnce(new Error('Full')).mockResolvedValue(undefined)};
  const store = new WorkspaceStore(vault, ['SPY']);
  store.update(w => ({...w, count: 1})); await vi.advanceTimersByTimeAsync(250);
  expect(store.model.error).toContain('could not be saved'); expect(store.model.workspace.count).toBe(1);
  await store.flush(); expect(store.model.error).toBe(''); await store.dispose();
  expect(vault.set).toHaveBeenCalledTimes(2);
});

it('ignores a stale save failure after newer edits have been saved', async () => {
  let reject!: (error: Error) => void;
  const vault = {get: () => undefined, set: vi.fn().mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; })).mockResolvedValue(undefined)};
  const store = new WorkspaceStore(vault, ['SPY']);
  await vi.advanceTimersByTimeAsync(250); store.update(w => ({...w, count: 1})); await store.flush();
  reject(new Error('Old failure')); await Promise.resolve();
  expect(store.model.error).toBe(''); await store.dispose();
});
