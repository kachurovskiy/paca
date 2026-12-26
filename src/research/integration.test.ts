import { expect, it, vi } from 'vitest';
import { AiIntegration } from './integration';
import type { AiProvider } from './types';
import type { PendingTrade } from './opinion-types';
import type { HeldPosition } from './position-types';

it('migrates existing settings without exposing the key and independently disables AI features', async () => {
  const vault = {get: () => ({apiKey: 'secret', model: 'test/vision', count: 10}), set: vi.fn(async () => {}), assertUnlocked: vi.fn()};
  const provider: AiProvider = {models: vi.fn(), analyze: vi.fn(), review: vi.fn(), reviewPosition: vi.fn()};
  const ai = new AiIntegration(vault, provider, async () => {});
  expect(ai.model).toMatchObject({configured: true, scanEnabled: true, opinionsEnabled: true}); expect(ai.model).not.toHaveProperty('count'); expect(JSON.stringify(ai.model)).not.toContain('secret');
  await ai.configure({opinionsEnabled: false});
  await expect(ai.review('test/vision', {} as PendingTrade, [], '', new AbortController().signal)).rejects.toMatchObject({name: 'AbortError'});
  expect(provider.review).not.toHaveBeenCalled(); expect(ai.model.scanEnabled).toBe(true);
  await ai.configure({}, true); expect(ai.model.configured).toBe(false); expect(vault.set).toHaveBeenLastCalledWith('openrouter', undefined);
  ai.dispose();
});
it('serializes chart alert and opinion requests and cancels queued work on key removal', async () => {
  const vault = {get: vi.fn(), set: vi.fn(async () => {}), assertUnlocked: vi.fn()};
  let finish!: (value: any) => void;
  const provider: AiProvider = {models: vi.fn(), analyze: vi.fn<AiProvider['analyze']>(() => new Promise(resolve => {finish = resolve;})), review: vi.fn(), reviewPosition: vi.fn()};
  const ai = new AiIntegration(vault, provider, async () => {}); await ai.configure({apiKey: 'secret', model: 'test/vision'});
  const signal = new AbortController().signal, scan = ai.analyze('test/vision', 'SPY', [], '', signal);
  const review = ai.review('test/vision', {} as PendingTrade, [], '', signal), rejected = expect(review).rejects.toMatchObject({name: 'AbortError'});
  const position = ai.reviewPosition('test/vision', {} as HeldPosition, [], '', signal), positionRejected = expect(position).rejects.toMatchObject({name: 'AbortError'});
  await vi.waitFor(() => expect(provider.analyze).toHaveBeenCalledTimes(1)); expect(provider.review).not.toHaveBeenCalled();
  await ai.configure({}, true); expect((provider.analyze as ReturnType<typeof vi.fn>).mock.calls[0][5].aborted).toBe(true);
  finish({idea: {}, cost: null}); await scan; await rejected; await positionRejected;
  expect(provider.review).not.toHaveBeenCalled(); expect(provider.reviewPosition).not.toHaveBeenCalled(); ai.dispose();
});
