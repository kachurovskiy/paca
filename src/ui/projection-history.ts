import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Candle } from '../charting/types';

/** Both history checks exclude the live close. Reuse their input while only that close changes. */
export function useProjectionHistory(history?: readonly Candle[]) {
  const prior = useRef<readonly Candle[]>();
  return useMemo(() => {
    const previous = prior.current;
    if (history && previous && history.length === previous.length &&
      history.every((bar, i) => i === history.length - 1 ||
        (bar.time === previous[i].time && bar.close === previous[i].close))) return previous;
    prior.current = history;
    return history;
  }, [history]);
}

/** Yield to painting and input between short batches. Superseded runs are discarded. */
export function useProjectionChecks<T>(run: Generator<T> | undefined) {
  const [result, setResult] = useState<{run: Generator<T>; values: T[]}>();
  useEffect(() => {
    setResult(undefined);
    if (!run) return;
    const values: T[] = [];
    const batch = () => {
      const until = performance.now() + 6;
      do {
        const check = run.next();
        if (check.done) {
          setResult({run, values});
          return;
        }
        values.push(check.value);
      } while (performance.now() < until);
      timer = window.setTimeout(batch, 0);
    };
    let timer = window.setTimeout(batch, 0);
    return () => window.clearTimeout(timer);
  }, [run]);
  return result && result.run === run ? result.values : undefined;
}
