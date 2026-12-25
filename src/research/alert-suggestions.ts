export interface AlertSuggestion {
  price: number; direction: 'up' | 'down' | 'crossing'; label: string; reason: string;
}

export const alertSuggestionsSchema = {
  type: 'array', maxItems: 4, items: {
    type: 'object', additionalProperties: false,
    properties: {price: {type: 'number'}, direction: {type: 'string', enum: ['up', 'down', 'crossing']},
      label: {type: 'string'}, reason: {type: 'string'}},
    required: ['price', 'direction', 'label', 'reason'],
  },
};
export const alertInstruction = `Include up to four useful price-alert suggestions at observed support, resistance, breakout or invalidation levels, even if there is no trade setup. Use an empty alerts array when no defensible levels exist. Each alert needs a positive numeric USD price, direction (up, down or crossing), a short label and a reason citing chart evidence. These alerts watch live price crossings, not daily closes or volume conditions: do not describe them as confirming a close or volume. They are notifications, not stops or orders, and do not protect a position. Do not invent levels to fill the list.`;

export function parseAlertSuggestions(value: unknown): AlertSuggestion[] {
  if (!Array.isArray(value) || value.length > 4) throw new Error('The model returned invalid alert suggestions.');
  return value.map(v => {
    if (!v || typeof v.price !== 'number' || !Number.isFinite(v.price) || v.price <= 0 || v.price >= 1e7
      || !['up', 'down', 'crossing'].includes(v.direction)
      || typeof v.label !== 'string' || !v.label.trim() || v.label.length > 120
      || typeof v.reason !== 'string' || !v.reason.trim() || v.reason.length > 1600)
      throw new Error('The model returned invalid alert suggestions.');
    return {price: v.price, direction: v.direction, label: v.label, reason: v.reason};
  });
}
