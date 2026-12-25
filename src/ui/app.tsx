import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Session } from '../app/session';
import type { Credentials } from '../core/types';
import { forgetCredentials, savedCredentials, saveCredentials, saveWatchlist, watchlist } from '../core/preferences';
import { TerminalView } from './terminal';
import { PortfolioView } from './portfolio';
import { TradingPortfolio } from './trading-portfolio';
import { TradingWorkspace } from './trading-workspace';
import { TaxesView } from './taxes';
import { ExplorerView, initialExplorerView } from './explorer';
import type { ExplorerPositions } from './explorer-scroll';
import type { ExplorerSelection } from '../explorer/types';
import { money, useFeature } from './hooks';
import { extendedMarketStatus, marketStatus } from '../core/market-status';
import { Segmented, Pnl } from './controls';
import { ApiActivityView } from './api-activity';
import THIRD_PARTY_NOTICES from '../../THIRD_PARTY_NOTICES.md?raw';
import type { Vault } from '../core/vault';
import { AiIntegration } from '../research/integration';
import { OpenRouter } from '../research/openrouter';
import { SettingsView } from './settings';

function Connection({ vault, connecting, error, connect, cancel }: { vault: Vault; connecting: boolean; error: string; connect: (credentials: Credentials) => void; cancel: () => void }) {
  const [saved, setSaved] = useState(() => savedCredentials(vault)), [storageError, setStorageError] = useState(''), [forgetting, setForgetting] = useState(false);
  const [keyId, setKey] = useState(saved?.keyId ?? ''), [secretKey, setSecret] = useState(saved?.secretKey ?? ''), [environment, setEnvironment] = useState<'paper' | 'live'>(saved?.environment ?? 'paper');
  const forget = async () => {
    setForgetting(true);
    try { await forgetCredentials(vault); setSaved(null); setKey(''); setSecret(''); setStorageError(''); }
    catch { setStorageError('Saved keys could not be removed. Check your browser storage settings.'); }
    finally { setForgetting(false); }
  };
  return <div class="modal-backdrop"><section class="panel connect-dialog" role="dialog" aria-modal="true" aria-label="Connect Alpaca"><h2>Connect Alpaca</h2>
    <form onSubmit={event => { event.preventDefault(); connect({ keyId, secretKey, environment }); }}>
      <div class="field"><span>Environment</span><Segmented label="Environment" disabled={connecting} value={environment} onChange={setEnvironment} options={[{ value: 'paper', label: 'Paper' }, { value: 'live', label: 'Live' }]} /></div>
      <label>API key<input aria-label="API key" disabled={connecting} autoComplete="off" spellcheck={false} value={keyId} onInput={event => setKey(event.currentTarget.value)} /></label>
      <label>Secret key<input aria-label="Secret key" disabled={connecting} type="password" autoComplete="off" value={secretKey} onInput={event => setSecret(event.currentTarget.value)} /></label>
      <p>Real-time SIP market data is required.</p>
      <p>Keys are encrypted in this browser and used to reconnect after you unlock with your password. Live trading must be enabled after connecting.</p>
      {(error || storageError) && <p role="alert">{error || storageError}</p>}
      <div class="dialog-actions"><button class="primary" disabled={connecting || !keyId.trim() || !secretKey.trim()}>{connecting ? 'Connecting…' : 'Connect account'}</button><button type="button" onClick={cancel}>Cancel</button>
        {saved && <button type="button" disabled={connecting || forgetting} onClick={() => void forget()}>Forget saved keys</button>}</div>
    </form></section></div>;
}
function LiveTradingToggle({ session }: { session: Session }) {
  const trading = useFeature(session.trading), [error, setError] = useState('');
  return <><label class="live-enable"><input type="checkbox" checked={trading.liveArmed} onChange={event => {
    setError(''); void session.trading.armLive(event.currentTarget.checked).catch(error => setError(String(error)));
  }} />Enable live trading</label>{error && <span role="alert">{error}</span>}</>;
}
function AccountSummary({ session }: { session: Session }) {
  const portfolio = useFeature(session.portfolio), market = useFeature(session.market), schedule=useFeature(session.schedule);
  const [now,setNow]=useState(Date.now);
  useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);},[]);
  const clock = marketStatus(portfolio.clock, now),extended=extendedMarketStatus(schedule.sessions,now);
  return <div class="account-summary"><dl class="stats-grid" aria-label="Account summary">
    <div><dt>Account equity</dt><dd>{money(portfolio.account?.equity)}</dd></div>
    <div><dt>Today's P/L</dt><dd><Pnl value={portfolio.account ? portfolio.account.equity - portfolio.account.lastEquity : null} /></dd></div>
    <div><dt>Cash balance</dt><dd>{money(portfolio.account?.cash)}</dd></div>
    <div><dt>Buying power</dt><dd>{money(portfolio.account?.buyingPower)}</dd></div>
    <div class="data-stat"><dt>Market data</dt><dd><span class={`status-dot ${market.status === 'ready' ? 'connected' : ''}`} />{market.status} · {market.feed}</dd></div>
  </dl><div class="market-clock">{[{status:clock,label:'Regular US market'},{status:extended,label:'Extended US market'}].map(({status,label})=>
    <div key={label} role="group" aria-label={label} title={status.eventTime?new Date(status.eventTime).toLocaleString():undefined}><strong>{status.status}</strong><small>{status.countdown}</small></div>
  )}</div></div>;
}
function Status({ session }: { session: Session }) {
  const portfolio = useFeature(session.portfolio), market = useFeature(session.market), trading = useFeature(session.trading);
  return <div class="session-status">
    {(trading.hold || market.error || portfolio.error) && <p class="notice" role="alert">{trading.hold || market.error || portfolio.error}</p>}
    </div>;
}
function SessionFooter({ session }: { session: Session }) {
  const [licenses, setLicenses] = useState(false);
  return <footer class="session-footer"><span>Connected to Alpaca · {session.environment === 'paper' ? 'Paper account' : 'Live account'}</span>
    <ApiActivityView activity={session.apiActivity} candles={session.market.candles} />
    <span class="chart-attribution"><a href="https://github.com/keptaduona/wickline" target="_blank" rel="noreferrer">Wickline indicators</a> · <a href="https://www.tradingview.com/" target="_blank" rel="noreferrer">TradingView Lightweight Charts™</a> · <button onClick={() => setLicenses(true)}>Licenses</button></span>{licenses && <div class="modal-backdrop"><section class="panel license-dialog" role="dialog" aria-modal="true" aria-label="Third-party licenses"><div class="dialog-heading"><h2>Third-party licenses</h2><button onClick={() => setLicenses(false)}>Close</button></div><pre>{THIRD_PARTY_NOTICES}</pre></section></div>}</footer>;
}

const pages = ['terminal', 'explore', 'portfolio', 'performance', 'history', 'taxes', 'settings'] as const;
type Page = typeof pages[number];
const currentPage = (): Page => pages.find(page => location.hash === `#${page}`) ?? 'terminal';
export function App({ vault }: { vault: Vault }) {
  const [ai] = useState(() => new AiIntegration(vault, new OpenRouter()));
  const [initialCredentials] = useState(() => savedCredentials(vault));
  const [session, setSession] = useState<Session | null>(null), [page, setPage] = useState<Page>(currentPage);
  const [symbols, setSymbols] = useState(() => watchlist(vault));
  const [explorerSelection,setExplorerSelection]=useState<ExplorerSelection>();
  const [explorerView,setExplorerView]=useState(initialExplorerView);
  const explorerPosition=useRef<ExplorerPositions>({market:{top:0},setups:{top:0}});
  const [dialog, setDialog] = useState(false), [connecting, setConnecting] = useState(!!initialCredentials), [error, setError] = useState('');
  const [storageNotice, setStorageNotice] = useState('');
  const [locking, setLocking] = useState(false);
  const [lockError, setLockError] = useState('');
  const lockStarted = useRef(false);
  const current = useRef<Session | null>(null), request = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    const navigate = () => setPage(currentPage()); addEventListener('hashchange', navigate);
    if (initialCredentials) void connect(initialCredentials);
    return () => { removeEventListener('hashchange', navigate); request.current?.abort(); ai.dispose(); void current.current?.dispose(); };
  }, []);
  const disconnect = async () => {
    request.current?.abort(); request.current = null; const prior = current.current;
    current.current = null; setSession(null); await prior?.dispose();
  };
  const lock = async (forget = true) => {
    if (lockStarted.current) return;
    lockStarted.current = true; setLocking(true); setLockError('');
    const disconnected = disconnect().catch(() => {});
    try {
      if (forget) await vault.lock();
      await disconnected; location.reload();
    } catch {
      await disconnected; lockStarted.current = false;
      setLockError('The saved unlock could not be cleared. Retry locking this workspace.');
    }
  };
  useLayoutEffect(() => {
    const check = () => { if (!vault.isUnlocked()) void lock(false); };
    const timer = setTimeout(check, Math.max(0, vault.expiresAt - Date.now()));
    // Also check after sleep/background throttling and revocation in another tab.
    addEventListener('focus', check); addEventListener('pageshow', check); addEventListener('storage', check);
    document.addEventListener('visibilitychange', check); check();
    return () => {
      clearTimeout(timer); removeEventListener('focus', check); removeEventListener('pageshow', check); removeEventListener('storage', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [vault]);
  const cancelConnection = () => {
    request.current?.abort(); request.current = null; setConnecting(false); setDialog(false);
  };
  const connect = async (credentials: Credentials) => {
    request.current?.abort(); const controller = new AbortController(); request.current = controller;
    setConnecting(true); setError('');
    try {
      const prior = current.current; current.current = null; setSession(null); await prior?.dispose();
      const next = await Session.connect(vault, credentials, symbols, controller.signal, ai);
      if (controller.signal.aborted || request.current !== controller) { await next.dispose(); return; }
      try { await saveCredentials(vault, credentials); setStorageNotice(''); }
      catch { setStorageNotice('Keys could not be saved in this browser. You will need to enter them again next time.'); }
      if (controller.signal.aborted || request.current !== controller) { await next.dispose(); return; }
      explorerPosition.current={market:{top:0},setups:{top:0}};setExplorerView(initialExplorerView);
      current.current = next; setSession(next); setDialog(false);
    } catch (error) {
      if (request.current === controller && !controller.signal.aborted) {
        setError(error instanceof Error ? error.message : 'Connection failed.'); setDialog(true);
      }
    }
    finally { if (request.current === controller) setConnecting(false); }
  };
  const changeWatchlist = (values: string[]) => { setSymbols(values); void saveWatchlist(vault, values).catch(() => setStorageNotice('Watchlist preferences could not be saved.')); };
  if (locking) return <main class="unlock-page">{lockError ? <section><p role="alert">{lockError}</p><button onClick={() => void lock()}>Retry lock</button></section> : <p role="status">Locking workspace…</p>}</main>;
  return <div class={`app ${session&&page==='terminal'?'terminal-app':''}`}><header class="app-header"><nav aria-label="Main navigation">{pages.map(value => <a key={value} href={`#${value}`} aria-current={page === value ? 'page' : undefined}>{value}</a>)}</nav>
    {session && <AccountSummary session={session} />}
    <div class="header-actions"><span class={`mode-badge ${session?.environment ?? ''}`}>{session ? session.environment === 'paper' ? 'Paper' : 'Live' : connecting ? 'Connecting' : 'Disconnected'}</span>
      {session?.environment === 'live' && <LiveTradingToggle session={session} />}
      {session ? <button onClick={() => void disconnect()}>Disconnect</button> : <button class="primary" disabled={connecting} onClick={() => { setDialog(true); setError(''); }}>{connecting ? 'Connecting…' : 'Connect Alpaca'}</button>}
      <button title="Disconnect and lock this workspace in all tabs" onClick={() => void lock()}>Lock app</button></div>
    <div class="app-notices">
      {storageNotice && <p class="notice" role="alert">{storageNotice}</p>}
      {vault.rememberError && <p class="notice" role="alert">{vault.rememberError}</p>}
      {session && <Status session={session} />}
    </div></header>
    <main aria-label="Trading terminal">{!session ? page === 'settings' ? <SettingsView ai={ai}/> : connecting && !dialog ? <section class="panel welcome" aria-busy="true"><span class="eyebrow">ALPACA CONNECTION</span><h1>Connecting to your account</h1><p role="status">Reconnecting to your saved {initialCredentials?.environment} account…</p><button onClick={cancelConnection}>Cancel connection</button></section>
      : <section class="panel welcome"><span class="eyebrow">YOUR MARKETS. ONE WORKSPACE.</span><h1>Your trading workspace</h1><p>Six charts. One trading workspace. Connect Alpaca for live market data and fast long and short execution.</p><div class="welcome-features"><span>Live market data</span><span>Portfolio insights</span><span>100 indicators</span></div><button class="primary" disabled={connecting} onClick={() => setDialog(true)}>Connect account</button><p>Account values and market evidence remain unavailable until connected.</p><small>Watchlist: {symbols.join(', ') || 'Empty'}</small></section>
      : <TradingWorkspace key={session.id} session={session} symbols={symbols}>{page === 'terminal' ? <TerminalView session={session} symbols={symbols} changeWatchlist={changeWatchlist} openChart={explorerSelection} chartOpened={()=>setExplorerSelection(undefined)} />
          : page === 'explore' ? <ExplorerView session={session} symbols={symbols} changeWatchlist={changeWatchlist} view={explorerView} changeView={setExplorerView} position={explorerPosition.current} openChart={selection=>{setExplorerSelection(selection);location.hash='#terminal';}} />
          : page === 'portfolio' ? <TradingPortfolio session={session} />
          : page === 'settings' ? <SettingsView ai={ai}/>
          : page === 'taxes' ? <TaxesView key={session.id} controller={session.taxReport} vault={vault} />
          : <PortfolioView session={session} history={page === 'history'} />}</TradingWorkspace>}</main>
    {session && <SessionFooter session={session} />}
    {dialog && <Connection vault={vault} connecting={connecting} error={error} connect={credentials => void connect(credentials)} cancel={cancelConnection} />}
  </div>;
}
