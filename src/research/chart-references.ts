export interface ChartReference {label: string; price: number | null; date: string | null}

export const chartReferencesSchema = {
  type: 'array', maxItems: 12,
  items: {type: 'object', additionalProperties: false,
    properties: {label: {type: 'string'}, price: {type: ['number', 'null']}, date: {type: ['string', 'null']}},
    required: ['label', 'price', 'date']},
};
export const chartReferenceInstruction = `Include chartReferences for every specific historical date or price level cited anywhere in the analysis, including action and alert reasons. Use up to 12 references with concise labels. A historical observation has an exact YYYY-MM-DD date from the supplied candles and its cited price, or null price for a date-only event. A general support/resistance level has a price and null date. Do not invent dates, use future dates, or attach a historical date to a proposed action. Entry, existing stops, proposed action prices and alert prices are plotted separately; do not duplicate them unless citing a distinct dated observation. Use an empty list if there are no additional chart references.`;

/** Old archives can omit references. New references must point to an actual supplied session. */
export function parseChartReferences(value: unknown, dates?: ReadonlySet<string>): ChartReference[] | undefined {
  if (value === undefined && !dates) return undefined;
  if (!Array.isArray(value) || value.length > 12) throw new Error('The model returned invalid chart references.');
  return value.map(r => {
    if (!r || typeof r.label !== 'string' || !r.label.trim() || r.label.length > 100
      || !(r.price === null || typeof r.price === 'number' && Number.isFinite(r.price) && r.price > 0 && r.price < 1e7)
      || !(r.date === null || typeof r.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.date)
        && Number.isFinite(Date.parse(r.date)) && new Date(r.date).toISOString().slice(0, 10) === r.date && (!dates || dates.has(r.date)))
      || r.date === null && r.price === null) throw new Error('The model returned invalid chart references.');
    return {label: r.label.trim(), price: r.price, date: r.date};
  });
}
