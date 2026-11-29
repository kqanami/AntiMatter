// Неделя 14 · страница администратора: обмен, позиция в Raydium CLMM, комиссии, выход из рынка.
import {useEffect, useState, type FormEvent, type ReactNode} from 'react';
import type {Connection, PublicKey} from '@solana/web3.js';
import {DEFAULT_KEY, explorer, pauseIx, syncIx, type VaultState} from '../week-09/client';
import {formatUnits, parseUnits} from '../week-10/amounts';
import {
  bindPool, closePosition, collectFees, exitMarket, openPosition, planOpen, readMarket, swap,
  type AdminTx, type Market, type OpenPlan,
} from './admin';

type Props = {
  connection: Connection;
  vault: PublicKey;
  state: VaultState & {decimals: number};
  busy: boolean;
  revision: number;
  run: (tx: AdminTx) => Promise<boolean>;
};

const describe = (cause: unknown) => cause instanceof Error ? cause.message : String(cause);
const price = (value: {toFixed(n: number): string}) => value.toFixed(6);

function Metric({label, children}: {label: string; children: ReactNode}) {
  return <div className="metric"><dt>{label}</dt><dd>{children}</dd></div>;
}

export function AdminPanel({connection, vault, state, busy, revision, run}: Props) {
  const units = (value: bigint) => formatUnits(value, state.decimals);
  const [market, setMarket] = useState<Market | null>(null);
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const [pairMint, setPairMint] = useState('');
  const [poolAddress, setPoolAddress] = useState('');
  const [direction, setDirection] = useState<'a-to-b' | 'b-to-a'>('a-to-b');
  const [amount, setAmount] = useState('');
  const [slippage, setSlippage] = useState('1');
  const [quote, setQuote] = useState<(AdminTx & {minOut: bigint}) | null>(null);
  const [range, setRange] = useState('7');
  const [plan, setPlan] = useState<OpenPlan | null>(null);

  useEffect(() => {
    let cancelled = false;
    readMarket(connection, vault, state)
      .then(result => { if (!cancelled) { setMarket(result); setError(''); } })
      .catch(cause => { if (!cancelled) setError(describe(cause)); });
    return () => { cancelled = true; };
  }, [connection, vault, revision, state.pool.toBase58(), state.positionMint.toBase58(), state.inMarket]);

  const disabled = busy || working;
  const slip = Number(slippage.replace(',', '.'));

  async function act(build: () => Promise<AdminTx> | AdminTx) {
    setWorking(true);
    setError('');
    try {
      if (await run(await build())) {
        setQuote(null);
        setPlan(null);
        setAmount('');
      }
    } catch (cause) {
      setError(describe(cause));
    } finally {
      setWorking(false);
    }
  }

  async function prepare<T>(build: () => Promise<T>, save: (value: T) => void) {
    setWorking(true);
    setError('');
    try {
      save(await build());
    } catch (cause) {
      setError(describe(cause));
    } finally {
      setWorking(false);
    }
  }

  function quoteSwap(event: FormEvent) {
    event.preventDefault();
    void prepare(() => swap(connection, vault, state, parseUnits(amount, state.decimals), direction === 'a-to-b', slip), setQuote);
  }

  const [fees0, fees1] = [state.fees0, state.fees1];
  const feesA = market?.pool ? (market.pool.aIs0 ? fees0 : fees1) : 0n;
  const feesB = market?.pool ? (market.pool.aIs0 ? fees1 : fees0) : 0n;
  const position = market?.position;

  return <section aria-labelledby="admin-title" className="admin">
    <div className="section-title">
      <h2 id="admin-title">Управление</h2>
      <span className="hint">Только администратор · подписывает программа за PDA Vault</span>
    </div>
    {error && <p className="feedback" role="alert">{error}</p>}
    {!market && !error && <p role="status">Загружаем рынок…</p>}

    {market && <dl className="metrics">
      <Metric label="TOKEN_A в Vault">{units(market.a)}</Metric>
      <Metric label="TOKEN_B в Vault">{units(market.b)}</Metric>
      <Metric label="Цена пула">{market.pool ? `1 A = ${price(market.pool.priceAInB)} B` : 'пул не привязан'}</Metric>
      <Metric label="Комиссий собрано">{units(feesA)} A · {units(feesB)} B</Metric>
    </dl>}

    {market && !market.bound && <form className="order" onSubmit={event => {
      event.preventDefault();
      void act(() => bindPool(vault, state, pairMint, poolAddress));
    }}>
      <h3>Привязать пул Raydium CLMM</h3>
      <label htmlFor="pair-mint">Mint второго токена (TOKEN_B)</label>
      <input id="pair-mint" value={pairMint} onChange={e => setPairMint(e.target.value)} spellCheck={false} />
      <label htmlFor="pool-address">Адрес CLMM-пула</label>
      <input id="pool-address" value={poolAddress} onChange={e => setPoolAddress(e.target.value)} spellCheck={false} />
      <button type="submit" disabled={disabled || !pairMint || !poolAddress}>Привязать пул</button>
    </form>}

    {market?.pool && <>
      <form className="order" onSubmit={quoteSwap}>
        <h3>Обмен через Raydium</h3>
        <div className="tabs">
          <button type="button" aria-pressed={direction === 'a-to-b'} onClick={() => { setDirection('a-to-b'); setQuote(null); }}>A → B</button>
          <button type="button" aria-pressed={direction === 'b-to-a'} onClick={() => { setDirection('b-to-a'); setQuote(null); }}>B → A</button>
        </div>
        <div className="inline">
          <input aria-label="Сумма обмена" inputMode="decimal" placeholder={direction === 'a-to-b' ? 'TOKEN_A' : 'TOKEN_B'}
            value={amount} onChange={e => { setAmount(e.target.value); setQuote(null); }} disabled={disabled} />
          <input aria-label="Проскальзывание, %" className="narrow" inputMode="decimal" value={slippage}
            onChange={e => { setSlippage(e.target.value); setQuote(null); }} disabled={disabled} />
          <span className="hint">%</span>
        </div>
        <p className="hint">{direction === 'a-to-b' ? 'За один обмен — не больше половины TOKEN_A Vault.' : `Доступно ${units(market.b)} TOKEN_B.`}</p>
        {!quote ? <button type="submit" disabled={disabled || !amount}>Рассчитать</button> : <>
          <p>Минимум к получению: <b>{units(quote.minOut)} {direction === 'a-to-b' ? 'TOKEN_B' : 'TOKEN_A'}</b>. Если пул отдаст меньше, транзакция отменится.</p>
          <button type="button" disabled={disabled} onClick={() => void act(() => quote)}>Обменять</button>
        </>}
      </form>

      <div className="order">
        <h3>Позиция в CLMM-пуле</h3>
        {position ? <>
          <dl className="metrics">
            <Metric label="Диапазон">{price(position.lowAInB)} … {price(position.highAInB)} B за A</Metric>
            <Metric label="Статус">{position.inRange ? 'В диапазоне — зарабатывает' : 'Вне диапазона'}</Metric>
            <Metric label="В позиции">{units(position.amountA)} A · {units(position.amountB)} B</Metric>
            <Metric label="NFT позиции"><a href={explorer('address', state.positionMint)} target="_blank" rel="noreferrer">Explorer ↗</a></Metric>
          </dl>
          <div className="inline">
            <button type="button" disabled={disabled} onClick={() => void act(() => collectFees(connection, vault, state))}>Собрать комиссии</button>
            <button type="button" className="secondary" disabled={disabled}
              onClick={() => void act(() => closePosition(connection, vault, state, market, slip))}>Закрыть позицию</button>
          </div>
          <p className="hint">При закрытии минимум каждого токена — ожидаемое количество минус {slippage}%.</p>
        </> : <form onSubmit={event => {
          event.preventDefault();
          void prepare(() => planOpen(connection, vault, state, market, Number(range.replace(',', '.'))), setPlan);
        }}>
          <label htmlFor="range">Ширина диапазона, ± % от текущей цены</label>
          <div className="inline">
            <input id="range" inputMode="decimal" value={range} onChange={e => { setRange(e.target.value); setPlan(null); }} disabled={disabled} />
            <button type="submit" className="secondary" disabled={disabled}>Рассчитать</button>
          </div>
          {plan && <>
            <p>Диапазон <b>{price(plan.lowAInB)} … {price(plan.highAInB)} B за A</b> (тики {plan.lower}…{plan.upper}).
              В пул уйдёт около {units(plan.useA)} TOKEN_A и {units(plan.useB)} TOKEN_B.</p>
            <button type="button" disabled={disabled} onClick={() => void act(() => openPosition(connection, vault, state, plan))}>Открыть позицию</button>
          </>}
        </form>}
      </div>
    </>}

    <div className="inline">
      <button type="button" className="secondary" disabled={disabled}
        onClick={() => void act(() => ({instructions: [pauseIx(vault, state.admin, !state.paused)], signers: [], summary: ''}))}>
        {state.paused ? 'Возобновить депозиты' : 'Приостановить депозиты'}
      </button>
      {market?.pool && <button type="button" className="secondary"
        disabled={disabled || !state.inMarket || !state.positionMint.equals(DEFAULT_KEY)}
        onClick={() => void act(() => exitMarket(connection, vault, state, market, slip))}>Выйти из рынка (B → A)</button>}
      {market?.pool && market.b === 0n && state.inMarket && state.positionMint.equals(DEFAULT_KEY) &&
        <button type="button" className="secondary" disabled={disabled}
          onClick={() => void act(() => ({instructions: [syncIx(vault, state)], signers: [], summary: ''}))}>Синхронизировать</button>}
    </div>
  </section>;
}
