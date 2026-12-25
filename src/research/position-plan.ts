import type { PositionAction } from './position-actions';

export interface PositionPlan {
  stop: number | null;
  target: number | null;
  horizonSessions: number | null;
  reviewAfterSessions: number | null;
}
export const positionPlanSchema = {
  type: 'object', additionalProperties: false,
  properties: {stop: {type: ['number', 'null']}, target: {type: ['number', 'null']},
    horizonSessions: {type: ['integer', 'null']}, reviewAfterSessions: {type: ['integer', 'null']}},
  required: ['stop', 'target', 'horizonSessions', 'reviewAfterSessions'],
};
export const positionPlanInstruction = `Provide a numeric plan: a chart-grounded protective stop and profit target relative to the final daily close (long: stop < close < target; short: target < close < stop). Use null for unsupported levels; do not manufacture a target to reach a reward/risk ratio. Give horizonSessions (1-60 trading sessions) as a planning horizon, not a promised arrival time, and reviewAfterSessions (1 through horizonSessions) for reassessment; both null if insufficient evidence. Any set_stop or take_profit action must use the exact corresponding plan price. A plan alone is not an instruction to trade. No invented stop-out probabilities, confidence percentages or expected returns: the application calculates historical touch frequencies separately. Summary must be one sentence under 240 characters. Other text fields and action reasons should be one short sentence; strengths and concerns at most two items each.`;

export function parsePositionPlan(value: unknown, actions?: PositionAction[], context?: {side: 'long' | 'short'; lastClose: number}): PositionPlan | undefined {
  // Old encrypted reviews remain readable; fresh provider responses require a plan.
  if (value === undefined && !context) return;
  const v = value as PositionPlan;
  const invalid = () => {throw new Error('The model returned an invalid position plan.');};
  if (!v || typeof v !== 'object') return invalid();
  for (const price of [v.stop, v.target]) if (price !== null && !(typeof price === 'number' && Number.isFinite(price) && price > 0 && price < 1e7)) return invalid();
  if (v.horizonSessions === null ? v.reviewAfterSessions !== null
    : !Number.isInteger(v.horizonSessions) || v.horizonSessions! < 1 || v.horizonSessions! > 60
      || !Number.isInteger(v.reviewAfterSessions) || v.reviewAfterSessions! < 1 || v.reviewAfterSessions! > v.horizonSessions!) return invalid();
  if (context) {
    const sign = context.side === 'long' ? 1 : -1;
    if (!Number.isFinite(context.lastClose) || context.lastClose <= 0
      || v.stop !== null && (context.lastClose - v.stop) * sign <= 0
      || v.target !== null && (v.target - context.lastClose) * sign <= 0) return invalid();
  }
  for (const action of actions ?? []) {
    if (action.type === 'set_stop' && action.price !== v.stop || action.type === 'take_profit' && action.price !== v.target) return invalid();
  }
  return {stop: v.stop, target: v.target, horizonSessions: v.horizonSessions, reviewAfterSessions: v.reviewAfterSessions};
}
