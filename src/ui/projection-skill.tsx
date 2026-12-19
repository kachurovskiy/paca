import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { maxTrials, minTrials, projectionSkill, projectionTrials, type Cadence, type ProjectionSkill, type ProjectionTrial } from '../charting/projection';
import type { Candle } from '../charting/types';

interface Run { history: Candle[]; steps: number }

/** Quote updates can replace the anchor many times while all completed closes stay unchanged. */
export function useProjectionSkill(history: Candle[] | undefined, steps: number) {
  const prior = useRef<Run>();
  const run = useMemo(() => {
    const previous = prior.current;
    if (!history) {
      prior.current = undefined;
      return;
    }
    if (previous && previous.steps === steps && previous.history.length === history.length &&
      history.every((bar, i) => i === history.length - 1 ||
        (bar.time === previous.history[i].time && bar.close === previous.history[i].close))) return previous;
    prior.current = {history, steps};
    return prior.current;
  }, [history, steps]);
  const [result, setResult] = useState<{run: Run; score: ProjectionSkill}>();
  useEffect(() => {
    setResult(undefined);
    if (!run) return;
    const checks = projectionTrials(run.history, run.steps);
    const trials: (ProjectionTrial | null)[] = [];
    // Yield to painting and input between short batches. Superseded runs are discarded.
    const batch = () => {
      const until = performance.now() + 6;
      do {
        const check = checks.next();
        if (check.done) {
          setResult({run, score: projectionSkill(trials)});
          return;
        }
        trials.push(check.value);
      } while (performance.now() < until);
      timer = window.setTimeout(batch, 0);
    };
    let timer = window.setTimeout(batch, 0);
    return () => window.clearTimeout(timer);
  }, [run]);
  return result && result.run === run ? result.score : undefined;
}

const dates = new Intl.DateTimeFormat('en-US', {timeZone:'America/New_York', month:'short', day:'numeric', year:'numeric'});
const percent = (hits: number, total: number) => total ? `${(100 * hits / total).toFixed(0)}% · ${hits}/${total}` : '—';

export function skillLabel(score?: ProjectionSkill) {
  if (!score) return '…';
  if (score.skill === null) return '—';
  const rounded = Number(score.skill.toFixed(1));
  return (rounded > 0 ? '+' : '') + rounded.toFixed(1) + '%';
}

export function skillTone(score?: ProjectionSkill) {
  const value = Number(score?.skill?.toFixed(1)) || 0;
  return value > 0 ? 'better' : value < 0 ? 'worse' : 'neutral';
}

export function HistoricalSkill({score, steps, cadence, intraday}: {
  score?: ProjectionSkill; steps: number; cadence: Cadence; intraday: boolean;
}) {
  if (!score) return <div class="historical-skill" role="status">Testing past forecasts…</div>;
  const {count, skipped, skill, modelError, flatError, start, end} = score;
  const max = Math.max(modelError ?? 0, flatError ?? 0) || 1;
  const tone = skillTone(score);
  return <section class="historical-skill" aria-label="Historical forecast performance">
    <div class="skill-heading"><strong>Historical skill</strong><b data-skill={tone}>{skillLabel(score)}</b></div>
    <div>{count} {count === 1 ? 'forecast' : 'forecasts'} · {steps} {cadence} {steps === 1 ? 'step' : 'steps'}
      {count > 0 && count < 20 && ' · Small sample'}</div>
    {start !== undefined && end !== undefined && <div>{dates.format(start * 1000)} – {dates.format(end * 1000)}</div>}
    <p>{count < minTrials ? `Need at least ${minTrials} completed forecasts to score this horizon.`
      : skill === null ? 'No price change at the tested endpoints, so relative skill is undefined.'
      : tone === 'neutral' ? 'About the same error as predicting no price change.'
      : `${Math.abs(skill).toFixed(1)}% ${skill > 0 ? 'less' : 'more'} error than predicting no price change.`}</p>
    {modelError !== null && flatError !== null && <>
      <div class="skill-metric">Mean absolute return error</div>
      <div class="skill-errors">
        <span>Projection</span><i style={{width:100 * modelError / max + '%'}}/><b>{modelError.toFixed(2)} pp</b>
        <span>No change</span><i style={{width:100 * flatError / max + '%'}}/><b>{flatError.toFixed(2)} pp</b>
      </div>
      <dl>
        <dt>Direction correct</dt><dd>{percent(score.correct, score.directional)}</dd>
        <dt>Inside middle 50%</dt><dd>{percent(score.inside, count)}</dd>
      </dl>
    </>}
    {intraday && <small>Tests use completed daily closes. Live intraday starts can differ.</small>}
    {skipped > 0 && <small>Skipped {skipped} {skipped === 1 ? 'period' : 'periods'} without a forecast.</small>}
    <details><summary>How skill is measured</summary>
      <p>Each test uses only prices through its start. Paca checks up to {maxTrials} recent non-overlapping periods ending before the selected candle.</p>
      <p>Errors compare predicted and actual returns at the end of each period, in percentage points (pp). Skill is the percent reduction in that error versus a flat price. Negative skill means larger errors.</p>
      <p>Direction excludes flat forecasts and outcomes. Band coverage counts final closes within the forecast’s middle 50%. These results describe the tested periods only.</p>
    </details>
  </section>;
}
