// Неделя 14 · пульт управляющего: обмен, позиция в Raydium CLMM, комиссии, выход из рынка.
import {useEffect, useState, type FormEvent, type ReactNode} from 'react';
import type {Connection, PublicKey} from '@solana/web3.js';
import {DEFAULT_KEY, explorer, pauseIx, syncIx, type VaultState} from '../week-09/client';
import {formatUnits, parseUnits} from '../week-10/amounts';
import {humanError} from './errors';
import {
  bindPool, closePosition, collectFees, exitMarket, openPosition, planOpen, readMarket, suggestBalance, swap,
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

type Num = {toString(): string};
const fixed = (value: Num, digits = 4) => Number(value.toString()).toFixed(digits);

/** Шкала цены: диапазон позиции (или планируемый) и текущая цена пула. Логарифмический масштаб. */
function RangeTrack({price, low, high, live}: {price: number; low?: number; high?: number; live: boolean}) {
  const points = [price, low ?? price, high ?? price];
  const min = Math.min(...points) * 0.93;
  const max = Math.max(...points) * 1.07;
  const at = (v: number) => `${((Math.log(v) - Math.log(min)) / (Math.log(max) - Math.log(min))) * 100}%`;
  const inRange = low !== undefined && high !== undefined && price >= low && price < high;
  return <div className={`track ${live ? 'live' : 'plan'} ${inRange ? 'in' : 'out'}`}>
    <div className="track-rail" />
    {low !== undefined && high !== undefined && <div className="track-band" style={{left: at(low), width: `calc(${at(high)} - ${at(low)})`}}>
      <span className="track-edge left">{low.toFixed(4)}</span>
      <span className="track-edge right">{high.toFixed(4)}</span>
    </div>}
    <div className="track-price" style={{left: at(price)}}><span>{price.toFixed(4)}</span></div>
  </div>;
}

function Step({n, title, children, aside}: {n: string; title: string; children: ReactNode; aside?: ReactNode}) {
  return <article className="step">
    <header><span className="step-n">{n}</span><h3>{title}</h3>{aside}</header>
    {children}
  </article>;
}

export function AdminPanel({connection, vault, state, busy, revision, run}: Props) {
  const units = (value: bigint) => formatUnits(value, state.decimals);
  const [market, setMarket] = useState<Market | null>(null);
  const [error, setError] = useState('');
  const [working, setWorking] = useState('');
  const [pairMint, setPairMint] = useState('');
  const [poolAddress, setPoolAddress] = useState('');
  const [direction, setDirection] = useState<'a-to-b' | 'b-to-a'>('a-to-b');
  const [amount, setAmount] = useState('');
  const [slippage, setSlippage] = useState('1');
  const [quote, setQuote] = useState<(AdminTx & {minOut: bigint}) | null>(null);
  const [range, setRange] = useState('7');
  const [plan, setPlan] = useState<OpenPlan | null>(null);

  // Рынок читается сразу и затем каждые 15 с: цену пула двигают и чужие обмены.
  useEffect(() => {
    let cancelled = false;
    const load = () => readMarket(connection, vault, state)
      .then(result => { if (!cancelled) { setMarket(result); setError(''); } })
      .catch(cause => { if (!cancelled) setError(humanError(cause)); });
    void load();
    const timer = setInterval(() => { if (!document.hidden) void load(); }, 15_000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [connection, vault, revision, state.pool.toBase58(), state.positionMint.toBase58(), state.inMarket, state.assets]);

  const disabled = busy || !!working;
  const slip = Number(slippage.replace(',', '.'));
  const percent = Number(range.replace(',', '.'));

  async function task<T>(name: string, job: () => Promise<T>, done: (value: T) => void) {
    setWorking(name);
    setError('');
    try {
      done(await job());
    } catch (cause) {
      setError(humanError(cause));
    } finally {
      setWorking('');
    }
  }

  const send = (name: string, build: () => Promise<AdminTx> | AdminTx) => task(name, async () => run(await build()), ok => {
    if (ok) { setQuote(null); setPlan(null); setAmount(''); }
  });

  function quoteSwap(event: FormEvent) {
    event.preventDefault();
    void task('quote', () => swap(connection, vault, state, parseUnits(amount, state.decimals), direction === 'a-to-b', slip), setQuote);
  }

  function balance() {
    if (!market) return;
    void task('balance', () => suggestBalance(connection, state, market, percent), suggestion => {
      if (!suggestion) { setError('Пропорция уже подходит для этого диапазона — можно открывать позицию.'); return; }
      setDirection(suggestion.aToB ? 'a-to-b' : 'b-to-a');
      setAmount(units(suggestion.amount));
      setQuote(null);
      document.getElementById('step-swap')?.scrollIntoView({behavior: 'smooth', block: 'center'});
    });
  }

  const pool = market?.pool;
  const position = market?.position;
  const feesA = pool ? (pool.aIs0 ? state.fees0 : state.fees1) : 0n;
  const feesB = pool ? (pool.aIs0 ? state.fees1 : state.fees0) : 0n;
  const price = pool ? Number(pool.priceAInB.toString()) : 0;
  const hasPosition = !state.positionMint.equals(DEFAULT_KEY);

  return <section className="console" aria-labelledby="admin-title">
    <div className="console-head">
      <div>
        <p className="eyebrow">Только для управляющего</p>
        <h2 id="admin-title">Пульт управления</h2>
      </div>
      <p className="muted">Кнопки запускает администратор, а подписывает программа за PDA Vault. Токены не покидают хранилища Vault.</p>
    </div>

    {error && <p className="notice" role="alert">{error}</p>}
    {!market && !error && <div className="skeleton">Читаем пул Raydium…</div>}

    {market && <div className="readout">
      <div><span>TOKEN_A в Vault</span><b>{units(market.a)}</b></div>
      <div><span>TOKEN_B в Vault</span><b>{units(market.b)}</b></div>
      <div><span>Цена пула</span><b>{pool ? <>1 A = {fixed(pool.priceAInB)} B</> : '—'}</b></div>
      <div><span>Комиссии собраны</span><b>{units(feesA)} A · {units(feesB)} B</b></div>
    </div>}

    {market && !market.bound && <Step n="00" title="Привязать пул Raydium CLMM">
      <form className="fields" onSubmit={event => { event.preventDefault(); void send('bind', () => bindPool(vault, state, pairMint, poolAddress)); }}>
        <label>Mint второго токена (TOKEN_B)<input value={pairMint} onChange={e => setPairMint(e.target.value)} spellCheck={false} /></label>
        <label>Адрес CLMM-пула<input value={poolAddress} onChange={e => setPoolAddress(e.target.value)} spellCheck={false} /></label>
        <button type="submit" className="primary" disabled={disabled || !pairMint || !poolAddress}>Привязать пул</button>
      </form>
    </Step>}

    {pool && <div className="steps">
      <Step n="01" title="Обмен через Raydium" aside={<span className="muted small">slippage-защита</span>}>
        <form id="step-swap" className="fields" onSubmit={quoteSwap}>
          <div className="segmented">
            {(['a-to-b', 'b-to-a'] as const).map(d =>
              <button key={d} type="button" aria-selected={direction === d} onClick={() => { setDirection(d); setQuote(null); }}>
                {d === 'a-to-b' ? 'A → B' : 'B → A'}
              </button>)}
          </div>
          <div className="amount">
            <input aria-label="Сумма обмена" inputMode="decimal" placeholder="0.00" value={amount}
              onChange={e => { setAmount(e.target.value); setQuote(null); }} disabled={disabled} />
            <span className="amount-unit">{direction === 'a-to-b' ? 'A' : 'B'}</span>
            <button type="button" className="ghost" disabled={disabled} onClick={() => {
              setAmount(units(direction === 'a-to-b' ? market.a / 2n : market.b)); setQuote(null);
            }}>макс</button>
          </div>
          <label className="inline-label">Допустимое проскальзывание
            <span className="pct"><input aria-label="Проскальзывание, %" inputMode="decimal" value={slippage}
              onChange={e => { setSlippage(e.target.value); setQuote(null); }} disabled={disabled} />%</span>
          </label>
          {quote ? <div className="preview on">
            <span>Минимум к получению</span>
            <b>{units(quote.minOut)} {direction === 'a-to-b' ? 'B' : 'A'}</b>
            <small>если пул отдаст меньше — Raydium отменит обмен</small>
          </div> : <p className="hint">{direction === 'a-to-b' ? 'Не больше половины TOKEN_A за один обмен.' : `Доступно ${units(market.b)} TOKEN_B.`}</p>}
          {quote ? <button type="button" className="primary" disabled={disabled} onClick={() => void send('swap', () => quote)}>Обменять</button>
            : <button type="submit" disabled={disabled || !amount}>{working === 'quote' ? 'Считаем…' : 'Рассчитать котировку'}</button>}
        </form>
      </Step>

      <Step n="02" title="Позиция в CLMM-пуле" aside={position && <span className={`pill ${position.inRange ? 'ok' : 'warn'}`}>
        {position.inRange ? 'в диапазоне — зарабатывает' : 'вне диапазона'}</span>}>
        {position ? <>
          <RangeTrack price={price} low={Number(position.lowAInB.toString())} high={Number(position.highAInB.toString())} live />
          <div className="kv">
            <span>В позиции</span><b>{units(position.amountA)} A · {units(position.amountB)} B</b>
            <span>NFT позиции</span><a href={explorer('address', state.positionMint)} target="_blank" rel="noreferrer">{state.positionMint.toBase58().slice(0, 6)}… ↗</a>
          </div>
          <div className="row">
            <button type="button" className="primary" disabled={disabled} onClick={() => void send('collect', () => collectFees(connection, vault, state))}>Собрать комиссии</button>
            <button type="button" disabled={disabled} onClick={() => void send('close', () => closePosition(connection, vault, state, market, slip))}>Закрыть позицию</button>
          </div>
          <p className="hint">При закрытии минимум каждого токена — ожидаемое количество минус {slippage}%.</p>
        </> : <form className="fields" onSubmit={event => {
          event.preventDefault();
          void task('plan', () => planOpen(connection, vault, state, market, percent), setPlan);
        }}>
          <label className="inline-label">Ширина диапазона
            <span className="pct">±<input aria-label="Ширина диапазона, %" inputMode="decimal" value={range}
              onChange={e => { setRange(e.target.value); setPlan(null); }} disabled={disabled} />%</span>
          </label>
          <div className="presets">{['3', '5', '7', '10'].map(p =>
            <button key={p} type="button" className="ghost" aria-pressed={range === p} onClick={() => { setRange(p); setPlan(null); }}>±{p}%</button>)}
          </div>
          <RangeTrack price={price} low={plan ? Number(plan.lowAInB.toString()) : price * (1 - percent / 100)}
            high={plan ? Number(plan.highAInB.toString()) : price * (1 + percent / 100)} live={false} />
          {plan && <div className="preview on">
            <span>В пул уйдёт около</span>
            <b>{units(plan.useA)} A + {units(plan.useB)} B</b>
            <small>тики {plan.lower}…{plan.upper}; NFT позиции получит PDA Vault</small>
          </div>}
          <div className="row">
            <button type="button" className="ghost" disabled={disabled} onClick={balance}>{working === 'balance' ? 'Считаем…' : 'Сбалансировать A/B'}</button>
            {plan ? <button type="button" className="primary" disabled={disabled} onClick={() => void send('open', () => openPosition(connection, vault, state, plan))}>Открыть позицию</button>
              : <button type="submit" disabled={disabled}>{working === 'plan' ? 'Считаем…' : 'Рассчитать позицию'}</button>}
          </div>
          <p className="hint">Позиции нужны оба токена в пропорции, которая зависит от цены внутри диапазона. «Сбалансировать» подставит нужный обмен в шаг 01.</p>
        </form>}
      </Step>

      <Step n="03" title="Выход из рынка">
        <p className="muted">Весь TOKEN_B обменивается обратно в TOKEN_A, Vault синхронизирует учёт. После этого пользователи снова вносят и выводят по новой цене доли.</p>
        <div className="row">
          <button type="button" className="primary" disabled={disabled || !state.inMarket || hasPosition}
            onClick={() => void send('exit', () => exitMarket(connection, vault, state, market, slip))}>Выйти из рынка</button>
          {market.b === 0n && state.inMarket && !hasPosition &&
            <button type="button" disabled={disabled} onClick={() => void send('sync', () => ({instructions: [syncIx(vault, state)], signers: [], summary: 'Синхронизация'}))}>Только синхронизировать</button>}
        </div>
        {hasPosition && <p className="hint">Сначала закройте позицию (шаг 02).</p>}
        {!state.inMarket && <p className="hint">Vault уже вне рынка.</p>}
      </Step>
    </div>}

    <div className="console-foot">
      <button type="button" className="ghost" disabled={disabled}
        onClick={() => void send('pause', () => ({instructions: [pauseIx(vault, state.admin, !state.paused)], signers: [],
          summary: state.paused ? 'Возобновление депозитов' : 'Пауза депозитов'}))}>
        {state.paused ? 'Возобновить депозиты' : 'Приостановить депозиты'}
      </button>
      {pool && <a href={explorer('address', pool.address)} target="_blank" rel="noreferrer">Пул в Explorer ↗</a>}
    </div>
  </section>;
}
