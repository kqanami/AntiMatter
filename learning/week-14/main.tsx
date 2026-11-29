import '../../src/polyfills';
import {lazy, StrictMode, Suspense, useEffect, useState, type FormEvent, type ReactNode} from 'react';
import {createRoot} from 'react-dom/client';
import {PublicKey, LAMPORTS_PER_SOL, type Keypair, type Transaction} from '@solana/web3.js';
import {
  DEFAULT_KEY, VAULT_PROGRAM, ata, assertDevnet, cardAddress, cardInstructions, closeCardIx,
  depositInstructions, devnetConnection, explorer, shareMintAddress, snapshot, submit,
  withdrawInstructions,
} from '../week-09/client';
import {formatUnits, parseUnits, quoteDeposit, quoteWithdraw} from '../week-10/amounts';
import {history, type Activity} from './history';
import type {AdminTx} from './admin';
import demo from './vault-config.json';

// Панель администратора тянет Raydium SDK — грузим её только для администратора.
const AdminPanel = lazy(() => import('./AdminPanel').then(m => ({default: m.AdminPanel})));
import './style.css';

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
type VaultSnapshot = Awaited<ReturnType<typeof snapshot>>;

function Metric({label, children}: {label: string; children: ReactNode}) {
  return <div className="metric"><dt>{label}</dt><dd>{children}</dd></div>;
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
  const [actionError, setActionError] = useState('');
  const [signature, setSignature] = useState('');
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [side, setSide] = useState<'deposit' | 'withdraw'>('deposit');
  const [input, setInput] = useState('');
  const [all, setAll] = useState(false);
  const [walletKind, setWalletKind] = useState<WalletKind>('phantom');
  const phantom = () => provider(walletKind);
  const pairMint = data?.pairMint.toBase58();
  const assetMint = data?.mint.toBase58();

  useEffect(() => {
    const wallet = phantom();
    const changed = (key?: PublicKey) => {
      setData(null);
      setActivity([]);
      setSignature('');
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

  const admin = data && user && data.admin.equals(user);
  const linkedPool = data && !data.pool.equals(DEFAULT_KEY);
  const decimals = data?.decimals ?? 6;
  const units = (value: bigint) => formatUnits(value, decimals);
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
      setSignature('');
      setActionError('');
      setReadError('');
      const url = new URL(location.href);
      url.searchParams.set('vault', key.toBase58());
      window.history.replaceState(null, '', url);
    } catch {
      setActionError('Введите корректный адрес Vault.');
    }
  }

  async function toggleWallet(kind: WalletKind = walletKind) {
    setActionError('');
    const wallet = provider(kind);
    if (!wallet) {
      setActionError(`${WALLET_NAMES[kind]} не найден. Установите расширение ${WALLET_NAMES[kind]} и выберите сеть Solana Devnet.`);
      return;
    }
    try {
      setBusy(true);
      if (user) {
        await wallet.disconnect();
        setUser(null);
      } else {
        const result = await wallet.connect();
        const key = (typeof result === 'object' && result?.publicKey) || wallet.publicKey;
        if (!key) throw new Error('Кошелёк не вернул публичный ключ.');
        setWalletKind(kind);
        setUser(new PublicKey(key.toString()));
      }
      setData(null);
      setActivity([]);
      setSignature('');
    } catch (cause) {
      setActionError(describe(cause));
    } finally {
      setBusy(false);
    }
  }

  /** Подписать и отправить транзакцию; true — подтверждена. */
  async function transact(instructions: Parameters<typeof submit>[2], extra: Keypair[] = []): Promise<boolean> {
    if (!vault || !user || busy) return false;
    const wallet = phantom();
    if (!wallet?.publicKey || !user.equals(new PublicKey(wallet.publicKey.toString()))) {
      setActionError(`Подключите текущий кошелёк ${WALLET_NAMES[walletKind]} ещё раз.`);
      return false;
    }
    setBusy(true);
    setActionError('');
    setSignature('');
    try {
      await assertDevnet(connection);
      const confirmed = await submit(connection, user, instructions, tx => wallet.signTransaction(tx), extra);
      setSignature(confirmed);
      setInput('');
      setAll(false);
      setRevision(n => n + 1);
      return true;
    } catch (cause) {
      const message = describe(cause);
      const details = (cause as {logs?: string[]})?.logs?.find(line => line.includes('Error Message:'));
      setActionError(details?.split('Error Message: ')[1] ?? message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  function trade(event: FormEvent) {
    event.preventDefault();
    if (!vault || !data || !user || !data.card || !projected || validation || data.inMarket ||
        (side === 'deposit' && data.paused)) return;
    const instructions = side === 'deposit'
      ? depositInstructions(vault, data, user, parsed, projected)
      : withdrawInstructions(vault, data.mint, user, projected, all ? undefined : parsed);
    void transact(instructions);
  }

  return <main className="shell">
    <header className="bar">
      <a href="learning.html">ANTIMATTER</a>
      <span>Solana Devnet</span>
    </header>
    <h1>Vault</h1>
    <p className="intro">Хранилище тестовых SPL-токенов с долями и ликвидностью Raydium CLMM.</p>

    <form className="lookup" onSubmit={load}>
      <label htmlFor="vault-address">Адрес Vault</label>
      <div className="inline">
        <input id="vault-address" value={address} onChange={event => setAddress(event.target.value)}
          placeholder="Введите публичный адрес PDA" spellCheck={false} />
        <button type="submit" disabled={!address.trim() || busy}>Открыть</button>
      </div>
    </form>
    {readError && <p className="feedback" role="alert">{readError}</p>}
    {actionError && <p className="feedback" role="alert">{actionError}</p>}
    {signature && <p className="feedback" role="status">Подтверждено. <a href={explorer('tx', signature)} target="_blank" rel="noreferrer">Транзакция ↗</a></p>}

    {vault && !data && !readError && <p role="status">Загружаем состояние Vault…</p>}
    {!vault && <p className="hint">Адрес выдаёт команда pnpm vault:demo setup после развёртывания программы.</p>}

    {vault && data && <>
      <section aria-labelledby="state-title">
        <div className="section-title">
          <h2 id="state-title">Состояние</h2>
          <a href={explorer('address', vault)} target="_blank" rel="noreferrer">Explorer ↗</a>
        </div>
        <dl className="metrics">
          <Metric label="Учтено TOKEN_A">{units(data.assets)}</Metric>
          <Metric label="Выпущено shares">{units(data.supply)}</Metric>
          <Metric label="TOKEN_A за share">{data.supply ? units(data.assets * 10n ** BigInt(decimals) / data.supply) : '—'}</Metric>
          <Metric label="Режим">{data.inMarket ? 'В рынке' : data.paused ? 'Депозиты на паузе' : 'Обычный'}</Metric>
        </dl>
        {data.inMarket && <p className="hint">Цена доли сохранена на момент выхода в рынок. Внесение и вывод возобновятся после закрытия позиции и синхронизации.</p>}
      </section>

      <section aria-labelledby="account-title">
        <div className="section-title">
          <h2 id="account-title">Мой кошелёк</h2>
          {user ? <button type="button" className="secondary" onClick={() => void toggleWallet()} disabled={busy}>
            Отключить {WALLET_NAMES[walletKind]}
          </button> : <div className="inline">
            <button type="button" className="secondary" onClick={() => void toggleWallet('phantom')} disabled={busy}>Phantom</button>
            <button type="button" className="secondary" onClick={() => void toggleWallet('solflare')} disabled={busy}>Solflare</button>
          </div>}
        </div>
        {user && <>
          <code className="address">{user.toBase58()}</code>
          <dl className="metrics">
            <Metric label="SOL">{(data.lamports / LAMPORTS_PER_SOL).toLocaleString('ru', {maximumFractionDigits: 9})}</Metric>
            <Metric label="TOKEN_A">{units(data.userAssets)}</Metric>
            <Metric label="Shares">{units(data.userShares)}</Metric>
            <Metric label="Доля в TOKEN_A">{data.supply ? units(data.userShares * data.assets / data.supply) : '0'}</Metric>
          </dl>
          {!data.userAssets && <p className="hint">Тестовые токены выдаёт администратор командой <code>pnpm vault:demo faucet {user.toBase58()}</code>.</p>}
          {!data.card ? <button type="button" onClick={() => void transact(cardInstructions(vault, user))} disabled={busy}>Создать карточку</button> :
            <>
              <div className="tabs">
                <button type="button" aria-pressed={side === 'deposit'} onClick={() => {setSide('deposit'); setInput(''); setAll(false);}}>Внесение</button>
                <button type="button" aria-pressed={side === 'withdraw'} onClick={() => {setSide('withdraw'); setInput(''); setAll(false);}}>Вывод</button>
              </div>
              <form className="order" onSubmit={trade}>
                <label htmlFor="amount">{side === 'deposit' ? 'Сумма в TOKEN_A' : 'Количество shares'}</label>
                <div className="inline">
                  <input id="amount" inputMode="decimal" placeholder="0" value={all ? units(data.userShares) : input}
                    onChange={event => setInput(event.target.value)} disabled={all || busy} />
                  {side === 'withdraw' && <button type="button" className="secondary" disabled={!data.userShares || busy}
                    aria-pressed={all} onClick={() => setAll(value => !value)}>Все shares</button>}
                </div>
                {validation && <p className="feedback" role="alert">{validation}</p>}
                {projected > 0n && <p>Получите {units(projected)} {side === 'deposit' ? 'shares' : 'TOKEN_A'}. {side === 'deposit' && `Комиссия ${units(fee)} TOKEN_A.`}</p>}
                <button type="submit" disabled={busy || !projected || !!validation || data.inMarket || (side === 'deposit' && data.paused)}>
                  {side === 'deposit' ? 'Внести' : 'Вывести'}
                </button>
              </form>
              {data.userShares === 0n && <button type="button" className="secondary"
                onClick={() => void transact([closeCardIx(vault, user)])} disabled={busy}>Закрыть пустую карточку</button>}
            </>}
        </>}
      </section>

      {admin && <Suspense fallback={<section><p role="status">Загружаем панель администратора…</p></section>}>
        <AdminPanel connection={connection} vault={vault} state={data} busy={busy} revision={revision}
          run={(tx: AdminTx) => transact(tx.instructions, tx.signers)} />
      </Suspense>}

      {user && <section aria-labelledby="history-title">
        <h2 id="history-title">История операций</h2>
        {historyError ? <p className="feedback" role="alert">История недоступна. {historyError}</p> :
          activity.length ? <ul className="activity">{activity.map((row, index) =>
            <li key={`${row.signature}-${index}`}>
              <span>{row.kind === 'deposit' ? 'Депозит' : 'Вывод'} · {units(row.assets)} TOKEN_A</span>
              <span>{units(row.shares)} shares</span>
              <a href={explorer('tx', row.signature)} target="_blank" rel="noreferrer">Транзакция ↗</a>
            </li>)}</ul> : <p className="hint">Подтверждённых депозитов и выводов пока нет.</p>}
      </section>}
    </>}
    <footer><a href={explorer('address', VAULT_PROGRAM)} target="_blank" rel="noreferrer">Программа Vault ↗</a></footer>
  </main>;
}

createRoot(document.getElementById('vault-root')!).render(<StrictMode><App /></StrictMode>);
