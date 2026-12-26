import { direction } from './evaluation-outcomes';
import { EVALUATION_RULES, opportunityKey, type EvaluationHorizon, type EvaluationOutcome, type EvaluationRecord } from './evaluation-types';

export interface EvaluationSample {record: EvaluationRecord; outcome: EvaluationOutcome}
export interface EvaluationSummary {label: string; count: number; acceptance: number; mean: number | null; excess: number | null; winRate: number | null; adverse: number | null}
const mean = (values: number[]) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
const excess = (sample: EvaluationSample) => sample.outcome.netReturn - sample.outcome.benchmarkReturn;
const supported = (sample: EvaluationSample) => sample.record.opinion!.verdict === 'supports';
const day = (sample: EvaluationSample) => Math.floor(Date.parse(sample.outcome.entryDate) / 86400_000);
export function summarize(label: string, samples: EvaluationSample[], total: number): EvaluationSummary {
  return {label, count: samples.length, acceptance: total ? samples.length / total : 0,
    mean: mean(samples.map(s => s.outcome.netReturn)), excess: mean(samples.map(excess)),
    winRate: mean(samples.map(s => Number(s.outcome.netReturn > 0))), adverse: mean(samples.map(s => s.outcome.adverse))};
}
/** Expected return of random selection with the same accepted count within each 28-day/side bucket. */
function matchedRandom(samples: EvaluationSample[]): EvaluationSummary {
  const groups = new Map<string, EvaluationSample[]>();
  for (const sample of samples) {
    const key = `${Math.floor(day(sample) / 28)}:${sample.record.trade.side}`;
    groups.set(key, [...(groups.get(key) ?? []), sample]);
  }
  let count = 0, net = 0, market = 0, wins = 0, adverse = 0;
  for (const group of groups.values()) {
    const k = group.filter(supported).length, stats = summarize('', group, group.length);
    count += k; net += k * stats.mean!; market += k * stats.excess!; wins += k * stats.winRate!; adverse += k * stats.adverse!;
  }
  return {label: 'Matched random (expected)', count, acceptance: samples.length ? count / samples.length : 0,
    mean: count ? net / count : null, excess: count ? market / count : null, winRate: count ? wins / count : null, adverse: count ? adverse / count : null};
}
interface LiftPoint {day: number; bucket: string; value: number; accepted: boolean}
const point = (s: EvaluationSample): LiftPoint => ({day: day(s), bucket: `${Math.floor(day(s) / 28)}:${s.record.trade.side}`, value: excess(s), accepted: supported(s)});
function lift(points: LiftPoint[]): number | null {
  const groups = new Map<string, {n: number; k: number; all: number; selected: number}>();
  for (const p of points) {
    let group = groups.get(p.bucket);
    if (!group) {group = {n: 0, k: 0, all: 0, selected: 0}; groups.set(p.bucket, group);}
    group.n++; group.all += p.value;
    if (p.accepted) {group.k++; group.selected += p.value;}
  }
  let k = 0, difference = 0;
  for (const group of groups.values()) {k += group.k; difference += group.selected - group.k * group.all / group.n;}
  const value = k ? difference / k : null;
  return value !== null && Math.abs(value) < 1e-12 ? 0 : value;
}
/** Resample contiguous calendar blocks, keeping all symbols and overlapping trades together. */
export function liftInterval(samples: EvaluationSample[], blockDays = 28): [number, number] | null {
  const count = samples.filter(supported).length;
  if (count < 20 || samples.length - count < 20) return null;
  const points = samples.map(point), first = Math.min(...points.map(p => p.day)), last = Math.max(...points.map(p => p.day)), span = last - first + 1;
  if (span < blockDays * 3) return null;
  const days = new Map<number, LiftPoint[]>();
  points.forEach(p => days.set(p.day - first, [...(days.get(p.day - first) ?? []), p]));
  let seed = 0x7f4a7c15;
  const random = () => {seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 4294967296;};
  const values: number[] = [];
  for (let trial = 0; trial < 1000; trial++) {
    const resample: LiftPoint[] = [];
    for (let offset = 0; offset < span; offset += blockDays) {
      const start = Math.floor(random() * span);
      for (let j = 0; j < Math.min(blockDays, span - offset); j++) resample.push(...(days.get((start + j) % span) ?? []));
    }
    const value = lift(resample); if (value !== null) values.push(value);
  }
  if (values.length < 950) return null;
  values.sort((a, b) => a - b);
  return [values[Math.floor(values.length * .025)], values[Math.ceil(values.length * .975) - 1]];
}
export function evaluationReport(records: EvaluationRecord[], horizon: EvaluationHorizon) {
  const reviewed = records.filter(r => r.state === 'reviewed').sort((a, b) => a.sequence - b.sequence);
  const first = new Map<string, EvaluationRecord>();
  reviewed.forEach(r => {if (!first.has(opportunityKey(r))) first.set(opportunityKey(r), r);});
  const unique = [...first.values()], samples: EvaluationSample[] = unique.flatMap(record => record.outcomes[horizon] ? [{record, outcome: record.outcomes[horizon]!}] : []);
  const ai = samples.filter(supported), momentum = samples.filter(({record}) => {
    const bars = record.bars;
    return direction(record) * (bars.at(-1)!.close / bars.at(-1 - EVALUATION_RULES.momentumSessions)!.close - 1) > 0;
  });
  const verdicts = ['supports', 'caution', 'opposes', 'insufficient_data'] as const;
  const blockDays = horizon === 20 ? 42 : 28, interval = liftInterval(samples, blockDays);
  const paper = samples.filter(s => s.outcome.paper.state === 'filled');
  return {unique, samples, duplicates: reviewed.length - unique.length, waiting: unique.length - samples.length,
    incomplete: records.length - reviewed.length, lift: lift(samples.map(point)), interval, blockDays,
    conclusion: !interval || interval[0] <= 0 && interval[1] >= 0 ? 'Inconclusive'
      : interval[0] > 0 ? 'Positive estimated lift; needs replication' : 'Negative estimated lift',
    groups: verdicts.map(verdict => summarize(verdict.replaceAll('_', ' '), samples.filter(s => s.record.opinion!.verdict === verdict), samples.length)),
    baselines: [summarize('All entry candidates', samples, samples.length), summarize('AI supports only', ai, samples.length),
      matchedRandom(samples), summarize('20-session momentum aligned', momentum, samples.length)],
    paper: {filled: paper.length, unfilled: samples.filter(s => s.outcome.paper.state === 'unfilled').length,
      ambiguous: samples.filter(s => s.outcome.paper.state === 'ambiguous').length, unsupported: samples.filter(s => s.outcome.paper.state === 'unsupported').length,
      mean: mean(paper.map(s => s.outcome.paper.netReturn!)), supportedMean: mean(paper.filter(supported).map(s => s.outcome.paper.netReturn!)),
      supportedFilled: paper.filter(supported).length},
  };
}
