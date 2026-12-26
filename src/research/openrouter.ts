import type { Candle } from '../core/types';
import { parseIdea, type AiProvider, type AiModel, type AiUsageListener } from './types';
import { aiUsage } from './activity-types';
import { parseOpinion, tradeTerms, type PendingTrade } from './opinion-types';
import { parsePositionOpinion, positionTerms, type HeldPosition } from './position-types';
import { alertInstruction, alertSuggestionsSchema, parseAlertSuggestions } from './alert-suggestions';
import { positionActionInstruction, positionActionsSchema } from './position-actions';
import { chartReferenceInstruction, chartReferencesSchema } from './chart-references';
import { positionPlanInstruction, positionPlanSchema } from './position-plan';

const endpoint = 'https://openrouter.ai/api/v1';
export const opinionSchema = {
  type: 'object', additionalProperties: false,
  properties: {verdict: {type: 'string', enum: ['supports', 'caution', 'opposes', 'insufficient_data']},
    ...Object.fromEntries(['summary', 'entry', 'protection', 'timing', 'invalidation'].map(key => [key, {type: 'string'}])),
    strengths: {type: 'array', items: {type: 'string'}}, concerns: {type: 'array', items: {type: 'string'}}},
  required: ['verdict', 'summary', 'entry', 'protection', 'timing', 'invalidation', 'strengths', 'concerns'],
};
const positionSchema = {
  type: 'object', additionalProperties: false,
  properties: {assessment: {type: 'string', enum: ['constructive', 'caution', 'weakening', 'insufficient_data']},
    ...Object.fromEntries(['summary', 'trend', 'protection', 'invalidation'].map(key => [key, {type: 'string'}])),
    strengths: {type: 'array', items: {type: 'string'}}, concerns: {type: 'array', items: {type: 'string'}}, alerts: alertSuggestionsSchema, actions: positionActionsSchema, chartReferences: chartReferencesSchema, plan: positionPlanSchema},
  required: ['assessment', 'summary', 'trend', 'protection', 'invalidation', 'strengths', 'concerns', 'alerts', 'actions', 'chartReferences', 'plan'],
};
const positionInstruction = `Review the supplied EXISTING stock position using the completed daily candles, chart and allowlisted position terms. This is not a pending entry. Assess the current chart thesis, trend, observed invalidation and known protection relative to the position's long or short side. Average entry is historical cost, not a suggested entry. Treat bullish evidence differently for longs and shorts. Check existing stop quantities and statuses; held or pending-cancel stops are not assured active protection, stop-limit orders may not fill, and trailing stop offsets are unknown. No supplied stops means none are known in this snapshot, not proof there is no protection elsewhere. Do not equate any stop with guaranteed protection. No account balances, suitability, live prices, news or intraday confirmation are available. Daily candles are split-adjusted and may not be directly comparable with unadjusted historical entry prices. Verify quoted dates and levels against OHLCV rows, do not invent facts or returns, and do not give instructions to software or place trades. Keep each text field under 500 characters and each strengths/concerns list to six short items. Return only the specified JSON. ${alertInstruction}`;
export const OPINION_PROMPT_VERSION = 1;
export const opinionInstruction = `Assess the supplied pending stock trade against the completed daily candles and chart. Use only these observations and exact order terms. Give a structured second opinion, not a new order. Distinguish entry, exit, protection and mixed (may reverse a position) purposes. Assess entry/exit placement, attached protection, timing, strengths, concerns and observed invalidation. Do not equate selling with shorting or a protective stop with a new entry. stopPrice is the trigger of this order; attachedStop is separate protection attached to an entry. A null stopPrice on a limit entry does not negate an explicit attachedStop. Null attachedStop means no attached stop is known, not proof the entire position is unprotected. Judge strengths relative to the stated side and purpose; bullish evidence is a concern for a short entry. Verify quoted levels and dates against the OHLCV rows, and check above/below comparisons numerically. Do not infer affordability or suitability from quantity alone. Do not claim that a stop, market order or GTC duration guarantees protection, execution price or complete fills. For protection, assess the trigger relative to observed support/resistance; remaining untriggered is not itself a concern. Do not pad strengths or concerns with generic claims; leave them empty when unsupported. Daily bars are split-adjusted and cannot establish current quotes, spread, intraday triggers, news, suitability, buying power or broker eligibility. Note these limits when relevant. An order may have changed since this snapshot. No confidence percentages or promised returns. supports means chart evidence supports the stated terms, not permission to execute. Use caution, opposes or insufficient_data when warranted. Keep text fields under 500 characters and each list to six short items. Return only the specified JSON. Never instruct software to act.`;
class OpenRouterError extends Error {}
const schema = {
  type: 'object', additionalProperties: false,
  properties: {
    direction: {type: 'string', enum: ['long', 'short', 'none']},
    pattern: {type: 'string', description: 'A chart-pattern name of 2 to 8 words. Put evidence and explanation in summary.'},
    summary: {type: 'string'}, trigger: {type: 'string'}, invalidation: {type: 'string'},
    entry: {type: ['number', 'null']}, stop: {type: ['number', 'null']}, target: {type: ['number', 'null']},
    alerts: alertSuggestionsSchema,
  },
  required: ['direction', 'pattern', 'summary', 'trigger', 'invalidation', 'entry', 'stop', 'target', 'alerts'],
};
const instruction = `Review the supplied daily candlestick/volume chart and exact OHLCV rows for a potential stock swing trade over the next few sessions to weeks. Use only these observations; no news, fundamentals, live prices or invented facts. The image uses a linear USD price axis and equal spacing per trading session. Prices are split-adjusted. Identify at most one clear long or short setup, or choose none when evidence is weak or the move is already extended. Use a short pattern name of 2 to 8 words, such as Range breakout or Rebound into descending resistance. Put all evidence, dates and price levels in summary, not pattern. Explain the observed pattern, volume confirmation or lack of it, a concrete entry trigger, and invalidation. Verify quoted levels and dates against the OHLCV rows. Entry, stop and target must be grounded in visible levels, not manufactured to achieve a reward/risk ratio. A long requires stop < entry < target; a short requires target < entry < stop. For none use null for all three prices and explain what is missing. Keep each text field under 500 characters. This is chart research only; do not claim orders are executable, predict returns, or give instructions to software. Return only the specified JSON.`;
const price = (value: unknown) => typeof value === 'string' && value.trim() && Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null;
const statusMessage = (status: number, detail?: unknown) => [400, 403, 404].includes(status) && typeof detail === 'string' && /\bZDR\b|zero[- ]data[- ]retention/i.test(detail)
  ? 'OpenRouter blocked this model under your account\'s zero-data-retention policy. Choose a model permitted by your privacy settings.'
  : status === 401 ? 'OpenRouter rejected the API key.'
  : status === 402 ? 'OpenRouter credits are exhausted.' : status === 429 ? 'OpenRouter rate limit reached. Wait before resuming.'
  : status === 400 || status === 404 ? 'OpenRouter could not use this model with images and structured output. Choose a compatible model.'
  : status === 403 ? 'OpenRouter denied this request. Check the key and provider permissions.'
  : `OpenRouter request failed (HTTP ${status}). Resume manually when available.`;

/** Only this adapter knows the provider wire format. No broker or account capabilities. */
export class OpenRouter implements AiProvider {
  constructor(private readonly request: typeof fetch = (input, init) => fetch(input, init)) {}
  private async json(path: string, init: RequestInit, signal: AbortSignal, usage?: AiUsageListener): Promise<any> {
    signal.throwIfAborted();
    const controller = new AbortController(), abort = () => controller.abort();
    signal.addEventListener('abort', abort, {once: true});
    const timeout = setTimeout(abort, 90_000);
    try {
      const response = await this.request(endpoint + path, {...init, signal: controller.signal, credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error'});
      if (!response.ok) {
        const detail = await response.json().catch(() => undefined);
        usage?.(aiUsage({cost: detail?.usage?.cost, inputTokens: detail?.usage?.prompt_tokens, outputTokens: detail?.usage?.completion_tokens, generationId: detail?.id}));
        throw new OpenRouterError(statusMessage(response.status, detail?.error?.message));
      }
      const value = await response.json();
      usage?.(aiUsage({cost: value?.usage?.cost, inputTokens: value?.usage?.prompt_tokens, outputTokens: value?.usage?.completion_tokens, generationId: value?.id}));
      if (value?.error) throw new OpenRouterError(statusMessage(Number(value.error.code) || 502, value.error.message));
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
  async analyze(apiKey: string, model: string, symbol: string, bars: readonly Candle[], image: string, signal: AbortSignal, usage?: AiUsageListener) {
    const result = await this.complete(apiKey, model, symbol, bars, image, signal, 'daily_trade_setup', schema, `${instruction} ${alertInstruction}`, undefined, usage);
    return {idea: {...parseIdea(result.value), alerts: parseAlertSuggestions((result.value as {alerts?: unknown})?.alerts)}, cost: result.cost};
  }
  async review(apiKey: string, model: string, trade: PendingTrade, bars: readonly Candle[], image: string, signal: AbortSignal, usage?: AiUsageListener) {
    const terms = tradeTerms(trade);
    const result = await this.complete(apiKey, model, terms.symbol, bars, image, signal, 'pending_trade_opinion', opinionSchema, opinionInstruction, {trade: terms}, usage);
    return {opinion: parseOpinion(result.value), cost: result.cost};
  }
  async reviewPosition(apiKey: string, model: string, position: HeldPosition, bars: readonly Candle[], image: string, signal: AbortSignal, usage?: AiUsageListener) {
    const terms = positionTerms(position);
    const result = await this.complete(apiKey, model, terms.symbol, bars, image, signal, 'existing_position_opinion', positionSchema, `${positionInstruction} ${positionActionInstruction} ${chartReferenceInstruction} ${positionPlanInstruction}`, {position: terms}, usage);
    return {opinion: parsePositionOpinion(result.value, {side: terms.side, lastClose: bars.at(-1)?.close ?? NaN,
      dates: new Set(bars.map(b => new Date(b.time * 1000).toISOString().slice(0, 10)))}), cost: result.cost};
  }
  private async complete(apiKey: string, model: string, symbol: string, bars: readonly Candle[], image: string, signal: AbortSignal,
    name: string, outputSchema: object, prompt: string, context?: {trade?: PendingTrade; position?: HeldPosition}, usage?: AiUsageListener) {
    if (!image.startsWith('data:image/png;base64,')) throw new Error('A daily chart image is required.');
    const result = await this.json('/chat/completions', {
      method: 'POST', headers: {'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}`},
      body: JSON.stringify({model, stream: false, max_tokens: 4096, provider: {require_parameters: true},
        response_format: {type: 'json_schema', json_schema: {name, strict: true, schema: outputSchema}},
        messages: [{role: 'system', content: prompt}, {role: 'user', content: [
          {type: 'text', text: JSON.stringify({symbol, ...context, timeframe: '1Day', currency: 'USD', columns: ['date', 'open', 'high', 'low', 'close', 'volume'],
            candles: bars.map(b => [new Date(b.time * 1000).toISOString().slice(0, 10), b.open, b.high, b.low, b.close, b.volume])})},
          {type: 'image_url', image_url: {url: image}},
        ]}],
      }),
    }, signal, usage);
    const choice = result?.choices?.[0];
    if (!choice || choice.finish_reason !== 'stop' || typeof choice.message?.content !== 'string' || choice.message.content.length > 12_000)
      throw new Error('The model did not return a complete analysis. Try a different model.');
    let value: unknown;
    try { value = JSON.parse(choice.message.content); } catch { throw new Error('The model returned invalid JSON. Try a different model.'); }
    return {value, cost: typeof result.usage?.cost === 'number' && Number.isFinite(result.usage.cost) && result.usage.cost >= 0 ? result.usage.cost : null};
  }
}
