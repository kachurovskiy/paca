import { useEffect, useState } from 'preact/hooks';
import type { PortfolioModel } from '../portfolio/service';
import { number } from './hooks';

function Elapsed({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  return <span aria-live="off">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')} elapsed</span>;
}

const local = (time: string | number) => new Date(time).toLocaleString(undefined, {
  month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
});

export function HistoryStatus({ model }: { model: Pick<PortfolioModel,'historyProgress'|'activities'|'activitiesComplete'> }) {
  const { historyProgress: progress, activities, activitiesComplete: complete } = model;
  if (!progress || progress.phase === 'restoring') return <div class="history-sync" role="status">
    Opening saved history… {progress && <Elapsed startedAt={progress.startedAt} />}
  </div>;
  const { phase, saved, pages, added, through, savedAt, error } = progress;
  const running = phase === 'checking' || phase === 'importing';
  const label = phase === 'complete' ? 'Up to date' : phase === 'failed' ? 'Refresh failed' : phase === 'paused' ? 'Import paused'
    : phase === 'importing' ? 'Importing fills…' : complete ? 'Checking for new fills…' : saved ? 'Resuming import…' : 'Requesting first page…';
  return <>
    <div class={`history-sync ${phase}`} role="status">
      <strong>{label}</strong>
      <span>{number(saved)} {saved === 1 ? 'fill' : 'fills'} saved</span>
      {through && <span>Last fill <time dateTime={through}>{local(through)}</time></span>}
      {(pages > 0 || running) && <span>{number(added)} new · {number(pages)} {pages === 1 ? 'page' : 'pages'}</span>}
      {running && <Elapsed startedAt={progress.startedAt} />}
      {!running && savedAt !== undefined && <span>{complete ? 'Checked' : 'Saved'} {local(savedAt)}</span>}
      {running && <progress aria-label="Importing trade history" />}
    </div>
    {error && <p class="notice" role="alert">{error}</p>}
    {(running || phase === 'paused' || (phase === 'failed' && saved > 0)) && <small class="history-hint">
      {running && saved > activities.length && <>Showing results for the first {number(activities.length)} saved fills. </>}
      {running && !complete ? 'Each page is saved on this device. You can pause or close Paca and resume later.' :
        running ? 'Saved results stay visible while the import runs.' :
        saved ? 'The next request will start after the last saved fill.' : 'Resume to load the first page.'}
    </small>}
  </>;
}
