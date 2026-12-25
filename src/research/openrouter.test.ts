import { describe, expect, it, vi } from 'vitest';
import { OpenRouter } from './openrouter';
import { parseIdea, rewardRisk } from './types';
import type { PendingTrade } from './opinion-types';
import type { HeldPosition } from './position-types';

const idea = {direction: 'long', pattern: 'Range breakout', summary: 'Price consolidates below resistance.', trigger: 'Close above 100 with volume.', invalidation: 'Below 95.', entry: 100, stop: 95, target: 110, alerts: []};
const bars = [{time: 1789473600, open: 98, high: 100, low: 97, close: 99, volume: 1000}];
const image = 'data:image/png;base64,cHVibGljLWNoYXJ0';
const success = (content = JSON.stringify(idea), finish = 'stop') => ({choices: [{finish_reason: finish, message: {content}}], usage: {cost: .002}});
const response = (value: unknown, status = 200) => new Response(JSON.stringify(value), {status, headers: {'Content-Type': 'application/json'}});
describe('OpenRouter boundary', () => {
  it('sends an existing holding as position context with stop terms, without private broker or account data', async () => {
    const position = {symbol: 'SPY', side: 'short', quantity: 3, averageEntry: 102, accountId: 'private-account',
      stops: [{type: 'stop', quantity: 2, stopPrice: 105, limitPrice: null, status: 'new', id: 'private-stop'}]};
    const opinion = {assessment: 'caution', summary: 'Partial stop coverage.', trend: 'Support below.', protection: 'One share is not covered by the known stop.',
      invalidation: 'Above resistance.', strengths: [], concerns: ['Partial coverage'],
      actions: [{type: 'set_stop', price: 105, fraction: null, reason: 'Review partial coverage at resistance.'}],
      chartReferences: [{label: 'Range high', price: 100, date: '2026-09-15'}],
      plan: {stop: 105, target: 90, horizonSessions: 20, reviewAfterSessions: 5},
      alerts: [{price: 105, direction: 'up', label: 'Resistance', reason: 'Prior high.'}]};
    const request = vi.fn<typeof fetch>().mockResolvedValue(response(success(JSON.stringify(opinion))));
    const result = await new OpenRouter(request).reviewPosition('key', 'vendor/vision', position as HeldPosition, bars, image, new AbortController().signal);
    expect(result).toEqual({opinion, cost: .002});
    const body = JSON.parse(request.mock.calls[0][1]!.body as string), data = JSON.parse(body.messages[1].content[0].text);
    expect(body.response_format.json_schema.name).toBe('existing_position_opinion');
    expect(body.response_format.json_schema.schema.required).toContain('actions');
    expect(body.response_format.json_schema.schema.required).toContain('chartReferences');
    expect(body.response_format.json_schema.schema.required).toContain('plan');
    expect(data.position).toMatchObject({side: 'short', quantity: 3, stops: [{quantity: 2, stopPrice: 105}]});
    expect(data.trade).toBeUndefined(); expect(JSON.stringify(body)).not.toContain('private-'); expect(body.tools).toBeUndefined();
    request.mockResolvedValue(response(success(JSON.stringify({...opinion, alerts: [{price: '105'}]}))));
    await expect(new OpenRouter(request).reviewPosition('key', 'vendor/vision', position as HeldPosition, bars, image, new AbortController().signal)).rejects.toThrow('invalid alert');
    request.mockResolvedValue(response(success(JSON.stringify({...opinion, chartReferences: [{label: 'Invented session', price: 100, date: '2026-09-16'}]}))));
    await expect(new OpenRouter(request).reviewPosition('key', 'vendor/vision', position as HeldPosition, bars, image, new AbortController().signal)).rejects.toThrow('invalid chart references');
  });
  it('whitelists trade terms and validates structured opinions before returning them', async () => {
    const trade = {symbol: 'SPY', side: 'sell', purpose: 'exit', type: 'limit', quantity: 2, limitPrice: 100, stopPrice: null,
      attachedStop: null, takeProfit: null, timeInForce: 'day', extendedHours: false, accountId: 'private-account', clientOrderId: 'private-order'};
    const opinion = {verdict: 'caution', summary: 'Near support.', entry: 'Exit placement.', protection: 'No linked stop is supplied.', timing: 'Daily only.', invalidation: 'Below support.', strengths: [], concerns: ['No live quote']};
    const request = vi.fn<typeof fetch>().mockResolvedValue(response(success(JSON.stringify(opinion))));
    expect(await new OpenRouter(request).review('synthetic-key', 'vendor/vision', trade as PendingTrade, bars, image, new AbortController().signal)).toEqual({opinion, cost: .002});
    const body = JSON.parse(request.mock.calls[0][1]!.body as string);
    expect(body.response_format.json_schema.name).toBe('pending_trade_opinion');
    expect(JSON.parse(body.messages[1].content[0].text).trade).toMatchObject({side: 'sell', purpose: 'exit'});
    expect(JSON.stringify(body)).not.toContain('private-'); expect(body.tools).toBeUndefined();
    request.mockResolvedValue(response(success(JSON.stringify({...opinion, verdict: 'buy_now'}))));
    await expect(new OpenRouter(request).review('key', 'vendor/vision', trade as PendingTrade, bars, image, new AbortController().signal)).rejects.toThrow('invalid trade opinion');
  });
  it('sends only public daily data with a vision image, bounded output and strict structured format', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(response(success()));
    const result = await new OpenRouter(request).analyze('synthetic-key', 'vendor/vision', 'SPY', bars, image, new AbortController().signal);
    const [url, init] = request.mock.calls[0], body = JSON.parse(init!.body as string);
    expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(init).toMatchObject({credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', headers: {Authorization: 'Bearer synthetic-key'}});
    expect(body).toMatchObject({model: 'vendor/vision', stream: false, max_tokens: 4096, provider: {require_parameters: true}, response_format: {type: 'json_schema', json_schema: {strict: true}}});
    expect(body.messages[1].content[1]).toEqual({type: 'image_url', image_url: {url: image}});
    expect(JSON.parse(body.messages[1].content[0].text)).toEqual({symbol: 'SPY', timeframe: '1Day', currency: 'USD', columns: ['date','open','high','low','close','volume'], candles: [['2026-09-15',98,100,97,99,1000]]});
    expect(init!.body).not.toContain('synthetic-key'); expect(body.tools).toBeUndefined();
    expect(result).toEqual({idea, cost: .002}); expect(rewardRisk(result.idea)).toBe(2);
  });
  it('filters the catalog for vision and structured output without sending a key', async () => {
    const model = {id: 'vendor/vision', name: 'Vision', architecture: {input_modalities: ['text','image'], output_modalities: ['text']}, supported_parameters: ['structured_outputs'], pricing: {prompt: '0.000001', completion: '0.000002'}};
    const request = vi.fn<typeof fetch>().mockResolvedValue(response({data: [model, {...model, id: 'text-only', architecture: {input_modalities: ['text']}}, {...model, id: 'no-schema', supported_parameters: []}, null]}));
    expect(await new OpenRouter(request).models(new AbortController().signal)).toEqual([{id: 'vendor/vision', name: 'Vision', inputPrice: .000001, outputPrice: .000002}]);
    expect(request.mock.calls[0][1]?.headers).toBeUndefined();
  });
  it.each([401, 402, 429, 500])('does not retry or expose provider bodies for HTTP %s', async status => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(response({error: {message: 'secret-key provider debug'}}, status));
    const error = await new OpenRouter(request).analyze('secret-key', 'vendor/vision', 'SPY', bars, image, new AbortController().signal).catch(e => e);
    expect(error.message).toMatch(/OpenRouter/); expect(error.message).not.toContain('secret-key'); expect(request).toHaveBeenCalledTimes(1);
  });
  it('does not echo network exceptions, including ones prefixed with the provider name', async () => {
    const request = vi.fn<typeof fetch>().mockRejectedValue(new Error('OpenRouter secret-key request failed'));
    await expect(new OpenRouter(request).models(new AbortController().signal)).rejects.toThrow('OpenRouter could not be reached');
  });
  it.each([200, 404])('explains a zero-retention routing block without exposing provider diagnostics (HTTP %s)', async status => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(response({error: {code: 404,
      message: 'No endpoints match: ZDR violation (account settings). private-provider-diagnostic secret-key'}}, status));
    const error = await new OpenRouter(request).analyze('secret-key', 'vendor/vision', 'SPY', bars, image, new AbortController().signal).catch(e => e);
    expect(error.message).toContain('zero-data-retention policy');
    expect(error.message).not.toContain('secret-key'); expect(error.message).not.toContain('private-provider-diagnostic');
    expect(request).toHaveBeenCalledTimes(1);
  });
  it.each([success('{'), success(JSON.stringify(idea), 'length'), success(JSON.stringify({...idea, stop: 101})), {error: {code: 429, message: 'do not echo'}}])('rejects unusable results', async body => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(response(body));
    await expect(new OpenRouter(request).analyze('key', 'vendor/vision', 'SPY', bars, image, new AbortController().signal)).rejects.toThrow();
  });
  it('propagates cancellation and cleans up the request', async () => {
    const request = vi.fn<typeof fetch>().mockImplementation((_url, init) => new Promise((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))));
    const abort = new AbortController(), task = new OpenRouter(request).models(abort.signal);
    abort.abort(); await expect(task).rejects.toMatchObject({name: 'AbortError'}); expect(request).toHaveBeenCalledTimes(1);
  });
});
describe('trade ideas', () => {
  it('allows abstention and short setups and computes R/R independently', () => {
    const none = parseIdea({...idea, direction: 'none', entry: null, stop: null, target: null});
    expect(rewardRisk(none)).toBeNull();
    expect(rewardRisk(parseIdea({...idea, direction: 'short', stop: 105, target: 90}))).toBe(2);
  });
  it.each([{entry: '100'}, {target: Infinity}, {stop: 100}, {summary: 'x'.repeat(1601)}, {direction: 'none'}, {direction: 'short'}])('rejects invalid price or text fields', patch => {
    expect(() => parseIdea({...idea, ...patch})).toThrow('invalid trade setup');
  });
});
