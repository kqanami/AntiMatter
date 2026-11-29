import '../../src/polyfills';
import {lazy, StrictMode, Suspense, useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode} from 'react';
import {createRoot} from 'react-dom/client';
import {PublicKey, LAMPORTS_PER_SOL, type Keypair, type Transaction} from '@solana/web3.js';
import {
  DEFAULT_KEY, VAULT_PROGRAM, ata, assertDevnet, cardAddress, cardInstructions, closeCardIx,
  depositInstructions, devnetConnection, explorer, shareMintAddress, snapshot, submit,
  withdrawInstructions,
} from '../week-09/client';
import {formatUnits, parseUnits, quoteDeposit, quoteWithdraw} from '../week-10/amounts';
import {history, type Activity} from './history';
import {humanError} from './errors';
import type {AdminTx} from './admin';
import demo from './vault-config.json';
import './style.css';

// Пульт администратора тянет Raydium SDK — грузим его только для администратора.
const AdminPanel = lazy(() => import('./AdminPanel').then(m => ({default: m.AdminPanel})));

type Wallet = {
  isPhantom?: boolean;
  isSolflare?: boolean;
  publicKey?: PublicKey | null;
  connect(): Promise<{publicKey?: PublicKey} | boolean | void>;
  disconnect(): Promise<void>;
  signTransaction(tx: Transaction): Promise<Transaction>;
  on?(event: 'accountChanged' | 'disconnect', callback: (key?: PublicKey) => void): void;
  off?(event: 'accountChanged' | 'disconnect', callback: (key?: PublicKey) => void): void;
};

type WalletKind = 'phantom' | 'solflare';
const WALLET_NAMES: Record<WalletKind, string> = {phantom: 'Phantom', solflare: 'Solflare'};

/** Провайдеры кошельков в браузере: Phantom (window.phantom.solana) и Solflare (window.solflare). */
function provider(kind: WalletKind): Wallet | undefined {
  const w = window as Window & {phantom?: {solana?: Wallet}; solflare?: Wallet};
  return kind === 'phantom'
    ? (w.phantom?.solana?.isPhantom ? w.phantom.solana : undefined)
    : (w.solflare?.isSolflare ? w.solflare : undefined);
}

const connection = devnetConnection(import.meta.env.VITE_VAULT_DEVNET_RPC);
const describe = (cause: unknown) => cause instanceof Error ? cause.message : String(cause);
const short = (key: PublicKey | string) => {
  const s = key.toString();
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
};
type VaultSnapshot = Awaited<ReturnType<typeof snapshot>>;

/** Статус последней транзакции: подпись в кошельке → отправка → подтверждено / ошибка. */
export type TxStatus =
  | {phase: 'sign' | 'send'; label: string}
  | {phase: 'done'; label: string; signature: string}
  | {phase: 'error'; label: string; message: string};

function Stat({label, value, unit, hint}: {label: string; value: ReactNode; unit?: string; hint?: ReactNode}) {
  return <div className="stat">
    <span className="stat-label">{label}</span>
    <span className="stat-value">{value}{unit && <small>{unit}</small>}</span>
    {hint && <span className="stat-hint">{hint}</span>}
  </div>;
}

function TxToast({status, onClose}: {status: TxStatus | null; onClose: () => void}) {
  if (!status) return null;
  const text = status.phase === 'error' ? status.message
    : status.phase === 'sign' ? 'Подтвердите транзакцию в кошельке'
      : status.phase === 'send' ? 'Отправляем в Solana Devnet…' : 'Подтверждено';
  return <div className={`toast toast-${status.phase}`} role={status.phase === 'error' ? 'alert' : 'status'}>
    <span className="toast-dot" aria-hidden="true" />
    <div>
      <b>{status.label}</b>
      <span>{text}</span>
      {status.phase === 'done' && <a href={explorer('tx', status.signature)} target="_blank" rel="noreferrer">Открыть в Explorer ↗</a>}
    </div>
    {(status.phase === 'done' || status.phase === 'error') &&
      <button type="button" className="toast-close" onClick={onClose} aria-label="Закрыть">×</button>}
  </div>;
}

function App() {
  const initialVault = new URLSearchParams(location.search).get('vault') ?? import.meta.env.VITE_VAULT_ADDRESS ?? demo.vault;
  const [address, setAddress] = useState(initialVault);
  const [vault, setVault] = useState<PublicKey | null>(() => {
    try { return initialVault ? new PublicKey(initialVault) : null; } catch { return null; }
  });
  const [user, setUser] = useState<PublicKey | null>(null);
  const [data, setData] = useState<VaultSnapshot | null>(null);
  const [activity, setActivity] = useState<Activity[]>([]);
  const [historyError, setHistoryError] = useState('');
  const [readError, setReadError] = useState('');
  const [notice, setNotice] = useState('');
  const [status, setStatus] = useState<TxStatus | null>(null);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [side, setSide] = useState<'deposit' | 'withdraw'>('deposit');
  const [input, setInput] = useState('');
  const [all, setAll] = useState(false);
  const [walletKind, setWalletKind] = useState<WalletKind>('phantom');
  const [walletMenu, setWalletMenu] = useState(false);
  const [editVault, setEditVault] = useState(false);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pairMint = data?.pairMint.toBase58();
  const assetMint = data?.mint.toBase58();

  useEffect(() => {
    const wallet = provider(walletKind);
    const changed = (key?: PublicKey) => {
      setData(null);
      setActivity([]);
      setUser(key ? new PublicKey(key.toString()) : null);
    };
    const disconnected = () => changed();
    wallet?.on?.('accountChanged', changed);
    wallet?.on?.('disconnect', disconnected);
    return () => {
      wallet?.off?.('accountChanged', changed);
      wallet?.off?.('disconnect', disconnected);
    };
  }, [walletKind]);

  useEffect(() => {
    if (!vault) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let generation = 0;
    const ids: number[] = [];

    async function refresh(target: PublicKey) {
      const run = ++generation;
      try {
        const loaded = await snapshot(connection, target, user ?? undefined);
        if (cancelled || run !== generation) return;
        setData(loaded);
        setReadError('');
      } catch (cause) {
        if (cancelled || run !== generation) return;
        setReadError(describe(cause));
        setData(null);
        return;
      }
      if (!user) return;
      try {
        const rows = await history(connection, target, user);
        if (!cancelled && run === generation) {
          setActivity(rows);
          setHistoryError('');
        }
      } catch (cause) {
        if (!cancelled && run === generation) setHistoryError(describe(cause));
      }
    }
    function schedule(target: PublicKey) {
      if (cancelled) return;
      clearTimeout(timer);
      timer = setTimeout(() => void refresh(target), 220);
    }
    const target = vault;
    void (async () => {
      try {
        await assertDevnet(connection);
        if (cancelled) return;
        const shares = shareMintAddress(target);
        const watched = [target, shares];
        if (pairMint && pairMint !== DEFAULT_KEY.toBase58()) watched.push(ata(new PublicKey(pairMint), target));
        if (user) {
          watched.push(cardAddress(target, user), ata(shares, user), user);
          if (assetMint) watched.push(ata(new PublicKey(assetMint), user));
        }
        for (const key of watched) ids.push(connection.onAccountChange(key, () => schedule(target), 'confirmed'));
        await refresh(target);
      } catch (cause) {
        if (!cancelled) setReadError(describe(cause));
      }
    })();
    return () => {
      cancelled = true;
      clearTimeout(timer);
      for (const id of ids) void connection.removeAccountChangeListener(id).catch(() => undefined);
    };
  }, [vault, user, revision, pairMint, assetMint]);

  const admin = !!(data && user && data.admin.equals(user));
  const decimals = data?.decimals ?? 6;
  const units = (value: bigint) => formatUnits(value, decimals);
  const sharePrice = data && data.supply ? units(data.assets * 10n ** BigInt(decimals) / data.supply) : '1';
  let parsed = 0n;
  let projected = 0n;
  let fee = 0n;
  let validation = '';
  if (data && (input || (side === 'withdraw' && all))) {
    try {
      parsed = side === 'withdraw' && all ? data.userShares : parseUnits(input, decimals);
      if (side === 'deposit') {
        if (parsed > data.userAssets) throw new Error(`На кошельке доступно ${units(data.userAssets)} TOKEN_A.`);
        const quote = quoteDeposit(parsed, decimals, data.assets, data.supply);
        projected = quote.shares;
        fee = quote.fee;
      } else {
        if (parsed > data.userShares) throw new Error(`На кошельке доступно ${units(data.userShares)} shares.`);
        projected = quoteWithdraw(parsed, data.assets, data.supply);
      }
    } catch (cause) {
      validation = describe(cause);
    }
  }
  const mode = !data ? null : data.inMarket ? 'market' : data.paused ? 'paused' : 'open';

  function load(event: FormEvent) {
    event.preventDefault();
    try {
      const key = new PublicKey(address.trim());
      if (vault?.equals(key)) {
        setRevision(n => n + 1);
      } else {
        setData(null);
        setActivity([]);
        setVault(key);
      }
      setNotice('');
      setReadError('');
      setEditVault(false);
      const url = new URL(location.href);
      url.searchParams.set('vault', key.toBase58());
      window.history.replaceState(null, '', url);
    } catch {
      setNotice('Введите корректный адрес Vault.');
    }
  }

  async function connect(kind: WalletKind) {
    setNotice('');
    setWalletMenu(false);
    const wallet = provider(kind);
    if (!wallet) {
      setNotice(`${WALLET_NAMES[kind]} не найден. Установите расширение ${WALLET_NAMES[kind]} и переключите его на Solana Devnet.`);
      return;
    }
    try {
      setBusy(true);
      const result = await wallet.connect();
      const key = (typeof result === 'object' && result?.publicKey) || wallet.publicKey;
      if (!key) throw new Error('Кошелёк не вернул публичный ключ.');
      setWalletKind(kind);
      setData(null);
      setActivity([]);
      setUser(new PublicKey(key.toString()));
    } catch (cause) {
      setNotice(humanError(cause));
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    setWalletMenu(false);
    try { await provider(walletKind)?.disconnect(); } catch { /* кошелёк уже отключён */ }
    setUser(null);
    setData(null);
    setActivity([]);
  }

  function showStatus(next: TxStatus) {
    clearTimeout(toastTimer.current);
    setStatus(next);
    if (next.phase === 'done') toastTimer.current = setTimeout(() => setStatus(null), 12_000);
  }

  /** Подписать и отправить транзакцию; true — подтверждена. */
  async function transact(label: string, instructions: Parameters<typeof submit>[2], extra: Keypair[] = []): Promise<boolean> {
    if (!vault || !user || busy) return false;
    const wallet = provider(walletKind);
    if (!wallet?.publicKey || !user.equals(new PublicKey(wallet.publicKey.toString()))) {
      showStatus({phase: 'error', label, message: `Подключите кошелёк ${WALLET_NAMES[walletKind]} ещё раз.`});
      return false;
    }
    setBusy(true);
    showStatus({phase: 'sign', label});
    try {
      await assertDevnet(connection);
      const signature = await submit(connection, user, instructions, async tx => {
        const signed = await wallet.signTransaction(tx);
        showStatus({phase: 'send', label});
        return signed;
      }, extra);
      showStatus({phase: 'done', label, signature});
      setInput('');
      setAll(false);
      setRevision(n => n + 1);
      return true;
    } catch (cause) {
      showStatus({phase: 'error', label, message: humanError(cause)});
      return false;
    } finally {
      setBusy(false);
    }
  }

  function trade(event: FormEvent) {
    event.preventDefault();
    if (!vault || !data || !user || !data.card || !projected || validation || data.inMarket ||
        (side === 'deposit' && data.paused)) return;
    if (side === 'deposit') void transact('Внесение', depositInstructions(vault, data, user, parsed, projected));
    else void transact('Вывод', withdrawInstructions(vault, data.mint, user, projected, all ? undefined : parsed));
  }

  function setMax() {
    if (!data) return;
    if (side === 'deposit') setInput(units(data.userAssets));
    else setAll(true);
  }

  const orbRing = data && data.supply ? Math.min(1, Number(data.userShares) / Number(data.supply)) : 0;

  return <div className="page">
    <div className="backdrop" aria-hidden="true"><i /><i /><i /></div>

    <header className="topbar">
      <a className="brand" href="learning.html"><span className="brand-mark" aria-hidden="true" />ANTIMATTER<em>Vault</em></a>
      <div className="topbar-right">
        <span className="net"><i />Devnet</span>
        <div className="wallet">
          {user ? <button type="button" className="chip" onClick={() => setWalletMenu(v => !v)} aria-expanded={walletMenu}>
            <span className="chip-dot" />{short(user)}{admin && <span className="badge">админ</span>}
          </button> : <button type="button" className="chip chip-cta" onClick={() => setWalletMenu(v => !v)} aria-expanded={walletMenu} disabled={busy}>
            Подключить кошелёк
          </button>}
          {walletMenu && <div className="menu" role="menu">
            {user ? <>
              <span className="menu-title">{WALLET_NAMES[walletKind]}</span>
              <code>{user.toBase58()}</code>
              <a href={explorer('address', user)} target="_blank" rel="noreferrer">Кошелёк в Explorer ↗</a>
              <button type="button" onClick={() => void disconnect()}>Отключить</button>
            </> : <>
              <span className="menu-title">Solana Devnet</span>
              {(['phantom', 'solflare'] as const).map(kind =>
                <button key={kind} type="button" onClick={() => void connect(kind)}>
                  <span className={`logo logo-${kind}`} aria-hidden="true" />{WALLET_NAMES[kind]}
                  <small>{provider(kind) ? 'установлен' : 'не найден'}</small>
                </button>)}
            </>}
          </div>}
        </div>
      </div>
    </header>

    <main className="shell">
      <section className="hero">
        <div className="hero-copy">
          <p className="eyebrow">Liquidity Vault · Raydium CLMM</p>
          <h1>Один котёл.<br /><span>Работает сам.</span></h1>
          <p className="lede">Внесите тестовый TOKEN_A и получите shares — долю в общем хранилище. Управляющий размещает котёл в пуле концентрированной ликвидности, комиссии увеличивают цену каждой доли. Средствами владеет программа, а не человек.</p>
          {!editVault ? <p className="vault-line">
            Vault <a href={vault ? explorer('address', vault) : '#'} target="_blank" rel="noreferrer"><code>{vault ? short(vault) : '—'}</code></a>
            <button type="button" className="link" onClick={() => setEditVault(true)}>сменить</button>
          </p> : <form className="vault-form" onSubmit={load}>
            <input aria-label="Адрес Vault" value={address} onChange={event => setAddress(event.target.value)}
              placeholder="Адрес Vault (PDA)" spellCheck={false} autoFocus />
            <button type="submit" disabled={!address.trim() || busy}>Открыть</button>
          </form>}
        </div>
        <div className="orb-wrap" aria-label={`Цена доли ${sharePrice} TOKEN_A`}>
          <div className={`orb ${mode ?? ''}`} style={{'--share': orbRing} as CSSProperties}>
            <span className="orb-ring" /><span className="orb-ring" /><span className="orb-core" />
            <div className="orb-label">
              <small>1 share =</small>
              <b>{data ? sharePrice : '…'}</b>
              <small>TOKEN_A</small>
            </div>
          </div>
          {mode && <span className={`mode mode-${mode}`}>
            {mode === 'market' ? 'Средства в рынке' : mode === 'paused' ? 'Депозиты на паузе' : 'Открыт для депозитов'}
          </span>}
        </div>
      </section>

      {notice && <p className="notice" role="alert">{notice}</p>}
      {readError && <p className="notice" role="alert">{readError}</p>}
      {vault && !data && !readError && <div className="skeleton" role="status">Читаем Vault из Devnet…</div>}

      {vault && data && <>
        <section className="stats" aria-label="Состояние Vault">
          <Stat label="В хранилище" value={units(data.assets)} unit="A" hint="учтённые активы" />
          <Stat label="Выпущено долей" value={units(data.supply)} unit="shares" />
          <Stat label="Цена доли" value={sharePrice} unit="A" hint={data.inMarket ? 'зафиксирована на входе в рынок' : 'активы ÷ доли'} />
          <Stat label="Пул" value={data.pool.equals(DEFAULT_KEY) ? 'не привязан'
            : <a href={explorer('address', data.pool)} target="_blank" rel="noreferrer">{short(data.pool)} ↗</a>}
            hint={!data.positionMint.equals(DEFAULT_KEY) ? 'позиция открыта' : 'Raydium CLMM'} />
        </section>

        <div className="grid">
          <section className="card trade" aria-labelledby="trade-title">
            <div className="card-head">
              <h2 id="trade-title">Мои shares</h2>
              {user && <span className="muted">{(data.lamports / LAMPORTS_PER_SOL).toLocaleString('ru', {maximumFractionDigits: 4})} SOL</span>}
            </div>

            {!user ? <div className="empty">
              <p>Подключите Phantom или Solflare в режиме <b>Devnet</b>, чтобы вносить и выводить.</p>
              <button type="button" onClick={() => setWalletMenu(true)}>Подключить кошелёк</button>
            </div> : <>
              <div className="holdings">
                <div><span>TOKEN_A на кошельке</span><b>{units(data.userAssets)}</b></div>
                <div><span>Мои shares</span><b>{units(data.userShares)}</b></div>
                <div><span>Стоят сейчас</span><b>{data.supply ? units(data.userShares * data.assets / data.supply) : '0'} <small>A</small></b></div>
              </div>

              {!data.card ? <div className="empty">
                <p>Карточка — ваш аккаунт в этом Vault (PDA от адреса кошелька). Создаётся один раз.</p>
                <button type="button" onClick={() => void transact('Создание карточки', cardInstructions(vault, user))} disabled={busy}>Создать карточку</button>
              </div> : <>
                <div className="segmented" role="tablist">
                  {(['deposit', 'withdraw'] as const).map(kind =>
                    <button key={kind} type="button" role="tab" aria-selected={side === kind}
                      onClick={() => { setSide(kind); setInput(''); setAll(false); }}>
                      {kind === 'deposit' ? 'Внести' : 'Вывести'}
                    </button>)}
                </div>
                <form className="amount-form" onSubmit={trade}>
                  <label htmlFor="amount">{side === 'deposit' ? 'Сколько TOKEN_A внести' : 'Сколько shares вернуть'}</label>
                  <div className="amount">
                    <input id="amount" inputMode="decimal" placeholder="0.00" autoComplete="off"
                      value={all ? units(data.userShares) : input}
                      onChange={event => { setAll(false); setInput(event.target.value); }} disabled={busy} />
                    <span className="amount-unit">{side === 'deposit' ? 'A' : 'shares'}</span>
                    <button type="button" className="ghost" onClick={setMax} disabled={busy}>макс</button>
                  </div>
                  <div className={`preview ${projected > 0n ? 'on' : ''}`}>
                    {validation ? <span className="bad">{validation}</span>
                      : projected > 0n ? <>
                        <span>Вы получите</span>
                        <b>{units(projected)} {side === 'deposit' ? 'shares' : 'TOKEN_A'}</b>
                        {side === 'deposit' && <small>комиссия управляющему {units(fee)} A (1%)</small>}
                      </> : <span className="muted">{side === 'deposit' ? 'Доли считаются по текущей цене доли' : 'Выплата по текущей цене доли'}</span>}
                  </div>
                  {data.inMarket && <p className="hint">Средства Vault сейчас в пуле Raydium. Внесение и вывод откроются, когда управляющий выведет их из рынка.</p>}
                  {side === 'deposit' && data.paused && !data.inMarket && <p className="hint">Депозиты приостановлены администратором. Вывод доступен.</p>}
                  <button type="submit" className="primary" disabled={busy || !projected || !!validation || data.inMarket || (side === 'deposit' && data.paused)}>
                    {side === 'deposit' ? 'Внести' : 'Вывести'}
                  </button>
                </form>
                {!data.userAssets && side === 'deposit' && <p className="hint">Нет TOKEN_A? Тестовые токены выдаёт администратор: <code>pnpm vault:demo faucet {short(user)} 1000</code></p>}
                {data.userShares === 0n && <button type="button" className="ghost wide"
                  onClick={() => void transact('Закрытие карточки', [closeCardIx(vault, user)])} disabled={busy}>Закрыть пустую карточку и вернуть ренту</button>}
              </>}
            </>}
          </section>

          <section className="card" aria-labelledby="history-title">
            <div className="card-head"><h2 id="history-title">История</h2></div>
            {!user ? <p className="muted">Подключите кошелёк, чтобы увидеть свои операции.</p>
              : historyError ? <p className="notice">История недоступна. {historyError}</p>
                : activity.length ? <ol className="timeline">{activity.map((row, index) =>
                  <li key={`${row.signature}-${index}`} className={row.kind}>
                    <span className="tl-kind">{row.kind === 'deposit' ? 'Внесение' : 'Вывод'}</span>
                    <span className="tl-amount">{row.kind === 'deposit' ? '+' : '−'}{units(row.shares)} <small>shares</small></span>
                    <span className="tl-sub">{units(row.assets)} A</span>
                    <a href={explorer('tx', row.signature)} target="_blank" rel="noreferrer" aria-label="Транзакция в Explorer">↗</a>
                  </li>)}</ol>
                  : <p className="muted">Подтверждённых внесений и выводов пока нет.</p>}
          </section>
        </div>

        {admin && <Suspense fallback={<div className="skeleton">Загружаем пульт управляющего…</div>}>
          <AdminPanel connection={connection} vault={vault} state={data} busy={busy} revision={revision}
            run={(tx: AdminTx) => transact(tx.summary, tx.instructions, tx.signers)} />
        </Suspense>}
      </>}
    </main>

    <footer className="foot">
      <a href={explorer('address', VAULT_PROGRAM)} target="_blank" rel="noreferrer">Программа Vault {short(VAULT_PROGRAM)} ↗</a>
      <span>Только тестовые токены Solana Devnet. Не используйте реальные средства.</span>
    </footer>

    <TxToast status={status} onClose={() => setStatus(null)} />
    {walletMenu && <button type="button" className="scrim" aria-label="Закрыть меню" onClick={() => setWalletMenu(false)} />}
  </div>;
}

createRoot(document.getElementById('vault-root')!).render(<StrictMode><App /></StrictMode>);
