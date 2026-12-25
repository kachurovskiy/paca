import { useState } from 'preact/hooks';
import type { Session } from '../app/session';
import { useFeature } from './hooks';

/** Shared explicit arming control; enabling trading never submits an order. */
export function LiveTradingToggle({session}: {session: Session}) {
  const trading = useFeature(session.trading), [error, setError] = useState('');
  return <><label class="live-enable"><input type="checkbox" checked={trading.liveArmed} onChange={event => {
    setError(''); void session.trading.armLive(event.currentTarget.checked).catch(error => setError(String(error)));
  }}/>Enable live trading</label>{error && <span role="alert">{error}</span>}</>;
}
