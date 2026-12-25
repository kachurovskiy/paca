import type { Candle } from '../core/types';
import { parseIdea, type AiProvider, type AiModel } from './types';

const endpoint = 'https://openrouter.ai/api/v1';
class OpenRouterError extends Error {}
const schema = {
  type: 'object', additionalProperties: false,
  properties: {
    direction: {type: 'string', enum: ['long', 'short', 'none']},
    pattern: {type: 'string'}, summary: {type: 'string'}, trigger: {type: 'string'}, invalidation: {type: 'string'},
    entry: {type: ['number', 'null']}, stop: {type: ['number', 'null']}, target: {type: ['number', 'null']},
  },
  required: ['direction', 'pattern', 'summary', 'trigger', 'invalidation', 'entry', 'stop', 'target'],
};
const instruction = `Review the supplied daily candlestick/volume chart and exact OHLCV rows for a potential stock swing trade over the next few sessions to weeks. Use only these observations; no news, fundamentals, live prices or invented facts. The image uses a linear USD price axis and equal spacing per trading session. Prices are split-adjusted. Identify at most one clear long or short setup, or choose none when evidence is weak or the move is already extended. Explain the observed pattern, volume confirmation or lack of it, a concrete entry trigger, and invalidation. Entry, stop and target must be grounded in visible levels, not manufactured to achieve a reward/risk ratio. A long requires stop < entry < target; a short requires target < entry < stop. For none use null for all three prices and explain what is missing. Keep each text field under 500 characters. This is chart research only; do not claim orders are executable, predict returns, or give instructions to software. Return only the specified JSON.`;
const price = (value: unknown) => typeof value === 'string' && value.trim() && Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null;
const statusMessage = (status: number) => status === 401 ? 'OpenRouter rejected the API key.'
  : status === 402 ? 'OpenRouter credits are exhausted.' : status === 429 ? 'OpenRouter rate limit reached. Wait before resuming.'
  : status === 400 || status === 404 ? 'OpenRouter could not use this model with images and structured output. Choose a compatible model.'
  : status === 403 ? 'OpenRouter denied this request. Check the key and provider permissions.'
  : `OpenRouter request failed (HTTP ${status}). Resume manually when available.`;

/** Only this adapter knows the provider wire format. No broker or account capabilities. */
export class OpenRouter implements AiProvider {
  constructor(private readonly request: typeof fetch = (input, init) => fetch(input, init)) {}
  private async json(path: string, init: RequestInit, signal: AbortSignal): Promise<any> {
    signal.throwIfAborted();
    const controller = new AbortController(), abort = () => controller.abort();
    signal.addEventListener('abort', abort, {once: true});
    const timeout = setTimeout(abort, 90_000);
    try {
      const response = await this.request(endpoint + path, {...init, signal: controller.signal, credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error'});
      if (!response.ok) throw new OpenRouterError(statusMessage(response.status));
      const value = await response.json();
      if (value?.error) throw new OpenRouterError(statusMessage(Number(value.error.code) || 502));
      return value;
    } catch (error) {
      signal.throwIfAborted();
      if (controller.signal.aborted) throw new Error('OpenRouter timed out. The request may still incur a charge; it was not retried.');
      if (error instanceof OpenRouterError) throw error;
      throw new Error('OpenRouter could not be reached or returned an unreadable response. Resume manually.');
    } finally { clearTimeout(timeout); signal.removeEventListener('abort', abort); }
  }
  async models(signal: AbortSignal): Promise<AiModel[]> {
    const result = await this.json('/models?input_modalities=image&output_modalities=text&supported_parameters=structured_outputs', {}, signal);
    if (!Array.isArray(result?.data)) throw new Error('OpenRouter returned no model catalog.');
    return result.data.filter((m: any) => typeof m?.id === 'string' && m.id.length <= 200 && typeof m.name === 'string'
      && m.architecture?.input_modalities?.includes('image') && m.architecture?.output_modalities?.includes('text')
      && m.supported_parameters?.includes('structured_outputs'))
      .map((m: any) => ({id: m.id, name: m.name, inputPrice: price(m.pricing?.prompt), outputPrice: price(m.pricing?.completion)}))
      .sort((a: AiModel, b: AiModel) => a.name.localeCompare(b.name));
  }
  async analyze(apiKey: string, model: string, symbol: string, bars: readonly Candle[], image: string, signal: AbortSignal) {
    if (!image.startsWith('data:image/png;base64,')) throw new Error('A daily chart image is required.');
    const result = await this.json('/chat/completions', {
      method: 'POST', headers: {'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}`},
      body: JSON.stringify({model, stream: false, max_tokens: 4096, provider: {require_parameters: true},
        response_format: {type: 'json_schema', json_schema: {name: 'daily_trade_setup', strict: true, schema}},
        messages: [{role: 'system', content: instruction}, {role: 'user', content: [
          {type: 'text', text: JSON.stringify({symbol, timeframe: '1Day', currency: 'USD', columns: ['date', 'open', 'high', 'low', 'close', 'volume'],
            candles: bars.map(b => [new Date(b.time * 1000).toISOString().slice(0, 10), b.open, b.high, b.low, b.close, b.volume])})},
          {type: 'image_url', image_url: {url: image}},
        ]}],
      }),
    }, signal);
    const choice = result?.choices?.[0];
    if (!choice || choice.finish_reason !== 'stop' || typeof choice.message?.content !== 'string' || choice.message.content.length > 12_000)
      throw new Error('The model did not return a complete setup. Try a different model.');
    let value: unknown;
    try { value = JSON.parse(choice.message.content); } catch { throw new Error('The model returned invalid JSON. Try a different model.'); }
    return {idea: parseIdea(value), cost: typeof result.usage?.cost === 'number' && Number.isFinite(result.usage.cost) && result.usage.cost >= 0 ? result.usage.cost : null};
  }
}
