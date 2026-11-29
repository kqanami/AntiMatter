// Неделя 14 · операции администратора Vault для веб-интерфейса.
// Чтение рынка (балансы Vault, цена пула, позиция) и сборка транзакций:
// привязка пула, обмен, открытие позиции, сбор комиссий, закрытие, выход из рынка.
// Инструкции собираются существующими функциями недель 9, 12 и 13.
import {getPdaPersonalPositionAddress, LiquidityMath, PositionInfoLayout, SqrtPriceMath} from '@raydium-io/raydium-sdk-v2';
import {getAccount} from '@solana/spl-token';
import {ComputeBudgetProgram, PublicKey, type Connection, type Keypair, type TransactionInstruction} from '@solana/web3.js';
import BN from 'bn.js';
import {ata, CLMM_PROGRAM, DEFAULT_KEY, MAX_U64, syncIx, u64, type VaultState} from '../week-09/client';
import {bindPoolIx, quoteSwap, readPool} from '../week-12/swap';
import {buildOpenPosition, buildPositionAction} from '../week-13/position';

const TICK_BASE = Math.log(1.0001);
const COMPUTE = () => ComputeBudgetProgram.setComputeUnitLimit({units: 1_100_000});

export type AdminTx = {instructions: TransactionInstruction[]; signers: Keypair[]; summary: string};
type Pool = Awaited<ReturnType<typeof readPool>>;

/** Границы диапазона ±percent вокруг текущего тика, выровненные по шагу тика (наружу). */
export function rangeTicks(tickCurrent: number, percent: number, tickSpacing: number) {
  if (!Number.isFinite(percent) || percent <= 0 || percent >= 90) throw new Error('Ширина диапазона — от 0 до 90%.');
  const down = Math.log(1 - percent / 100) / TICK_BASE;
  const up = Math.log(1 + percent / 100) / TICK_BASE;
  const lower = Math.floor((tickCurrent + down) / tickSpacing) * tickSpacing;
  let upper = Math.ceil((tickCurrent + up) / tickSpacing) * tickSpacing;
  if (upper <= lower) upper = lower + tickSpacing;
  return {lower, upper};
}

/** Минимум с учётом проскальзывания (percent: 1 = 1%). */
export function withSlippage(amount: bigint, percent: number) {
  if (!Number.isFinite(percent) || percent < 0 || percent > 10) throw new Error('Допустимое проскальзывание — от 0 до 10%.');
  return amount * BigInt(Math.round((100 - percent) * 100)) / 10_000n;
}

const big = (value: BN | bigint | number) => BigInt(value.toString());
const bn = (value: bigint) => new BN(value.toString());

/** Цена тика как «сколько токена B за 1 токен A». */
function priceAInB(pool: Pool, aIs0: boolean, sqrtX64: BN) {
  const p = SqrtPriceMath.sqrtPriceX64ToPrice(sqrtX64, pool.mintDecimalsA, pool.mintDecimalsB);
  return aIs0 ? p : p.pow(-1);
}

export async function readMarket(connection: Connection, vault: PublicKey, state: VaultState) {
  const balance = async (mint: PublicKey) => {
    try {
      return (await getAccount(connection, ata(mint, vault), 'confirmed')).amount;
    } catch {
      return 0n;
    }
  };
  const bound = !state.pool.equals(DEFAULT_KEY);
  const [a, b] = await Promise.all([balance(state.mint), bound ? balance(state.pairMint) : Promise.resolve(0n)]);
  if (!bound) return {bound, a, b, pool: null, position: null} as const;

  const pool = await readPool(connection, state.pool);
  const aIs0 = pool.mintA.equals(state.mint);
  let position = null;
  if (!state.positionMint.equals(DEFAULT_KEY)) {
    const personal = getPdaPersonalPositionAddress(CLMM_PROGRAM, state.positionMint).publicKey;
    const account = await connection.getAccountInfo(personal, 'confirmed');
    if (account) {
      const p = PositionInfoLayout.decode(account.data);
      const amounts = LiquidityMath.getAmountsFromLiquidity(
        pool.sqrtPriceX64, SqrtPriceMath.getSqrtPriceX64FromTick(p.tickLower),
        SqrtPriceMath.getSqrtPriceX64FromTick(p.tickUpper), p.liquidity, false,
      );
      const [inA, inB] = aIs0 ? [amounts.amountA, amounts.amountB] : [amounts.amountB, amounts.amountA];
      position = {
        tickLower: p.tickLower, tickUpper: p.tickUpper, liquidity: big(p.liquidity),
        inRange: pool.tickCurrent >= p.tickLower && pool.tickCurrent < p.tickUpper,
        amountA: big(inA), amountB: big(inB),
        lowAInB: priceAInB(pool, aIs0, SqrtPriceMath.getSqrtPriceX64FromTick(aIs0 ? p.tickLower : p.tickUpper)),
        highAInB: priceAInB(pool, aIs0, SqrtPriceMath.getSqrtPriceX64FromTick(aIs0 ? p.tickUpper : p.tickLower)),
      };
    }
  }
  return {
    bound, a, b, position,
    pool: {
      address: state.pool, tickCurrent: pool.tickCurrent, tickSpacing: pool.tickSpacing,
      priceAInB: priceAInB(pool, aIs0, pool.sqrtPriceX64), aIs0,
    },
  } as const;
}

export type Market = Awaited<ReturnType<typeof readMarket>>;

export function bindPool(vault: PublicKey, state: VaultState, pairMint: string, pool: string): AdminTx {
  return {
    instructions: [bindPoolIx(vault, state, new PublicKey(pairMint.trim()), new PublicKey(pool.trim()))],
    signers: [],
    summary: 'Привязка пула Raydium CLMM',
  };
}

export async function swap(
  connection: Connection, vault: PublicKey, state: VaultState, amount: bigint, aToB: boolean, slippage: number,
): Promise<AdminTx & {minOut: bigint}> {
  if (!state.positionMint.equals(DEFAULT_KEY) && !aToB && amount === MAX_U64) throw new Error('Сначала закройте позицию.');
  const quote = await quoteSwap(connection, vault, state, amount, aToB, slippage);
  return {
    instructions: [COMPUTE(), quote.instruction], signers: [], minOut: quote.minOut,
    summary: aToB ? 'Обмен TOKEN_A → TOKEN_B' : 'Обмен TOKEN_B → TOKEN_A',
  };
}

/** План позиции: диапазон ±percent и ликвидность из текущих балансов Vault (используется 97%). */
export async function planOpen(connection: Connection, vault: PublicKey, state: VaultState, market: Market, percent: number) {
  if (!market.pool) throw new Error('Сначала привяжите пул.');
  if (market.position) throw new Error('Позиция уже открыта.');
  const pool = await readPool(connection, state.pool);
  const {lower, upper} = rangeTicks(pool.tickCurrent, percent, pool.tickSpacing);
  const sqrtLow = SqrtPriceMath.getSqrtPriceX64FromTick(lower);
  const sqrtUp = SqrtPriceMath.getSqrtPriceX64FromTick(upper);
  const aIs0 = pool.mintA.equals(state.mint);
  const [h0, h1] = aIs0 ? [market.a, market.b] : [market.b, market.a];
  const liquidity = big(LiquidityMath.getLiquidityFromTokenAmounts(
    pool.sqrtPriceX64, sqrtLow, sqrtUp, bn(h0 * 97n / 100n), bn(h1 * 97n / 100n),
  ));
  if (!liquidity) throw new Error('Для позиции нужны оба токена: обменяйте часть TOKEN_A на TOKEN_B.');
  const need = LiquidityMath.getAmountsFromLiquidity(pool.sqrtPriceX64, sqrtLow, sqrtUp, bn(liquidity), true);
  const cap = (x: bigint, max: bigint) => (x * 101n / 100n < max ? x * 101n / 100n : max);
  const max0 = cap(big(need.amountA), h0);
  const max1 = cap(big(need.amountB), h1);
  const [useA, useB] = aIs0 ? [big(need.amountA), big(need.amountB)] : [big(need.amountB), big(need.amountA)];
  return {
    lower, upper, liquidity, max0, max1, useA, useB,
    lowAInB: priceAInB(pool, aIs0, aIs0 ? sqrtLow : sqrtUp),
    highAInB: priceAInB(pool, aIs0, aIs0 ? sqrtUp : sqrtLow),
  };
}

export type OpenPlan = Awaited<ReturnType<typeof planOpen>>;

/**
 * Сколько токенов обменять, чтобы пропорция A/B подошла к диапазону ±percent.
 * Позиция CLMM требует оба токена в соотношении, которое зависит от положения цены в диапазоне.
 * Возвращает направление и сумму во входящем токене (A→B не больше 50% — ограничение программы).
 */
export async function suggestBalance(connection: Connection, state: VaultState, market: Market, percent: number) {
  if (!market.pool) throw new Error('Сначала привяжите пул.');
  const pool = await readPool(connection, state.pool);
  const {lower, upper} = rangeTicks(pool.tickCurrent, percent, pool.tickSpacing);
  const probe = LiquidityMath.getAmountsFromLiquidity(
    pool.sqrtPriceX64, SqrtPriceMath.getSqrtPriceX64FromTick(lower), SqrtPriceMath.getSqrtPriceX64FromTick(upper),
    new BN('1000000000000'), true,
  );
  const aIs0 = pool.mintA.equals(state.mint);
  const price = Number(priceAInB(pool, aIs0, pool.sqrtPriceX64).toString()); // B за 1 A
  const [needA, needB] = aIs0 ? [Number(probe.amountA), Number(probe.amountB)] : [Number(probe.amountB), Number(probe.amountA)];
  const shareB = needB / (needA * price + needB); // доля стоимости позиции в токене B
  const a = Number(market.a);
  const b = Number(market.b);
  const totalInB = a * price + b;
  const diffB = totalInB * shareB - b; // >0 — не хватает B
  if (Math.abs(diffB) < totalInB * 0.005) return null;
  if (diffB > 0) {
    const amount = BigInt(Math.floor(Math.min(diffB / price, a / 2)));
    return amount > 0n ? {aToB: true, amount} : null;
  }
  const amount = BigInt(Math.floor(Math.min(-diffB, b)));
  return amount > 0n ? {aToB: false, amount} : null;
}

export async function openPosition(connection: Connection, vault: PublicKey, state: VaultState, plan: OpenPlan): Promise<AdminTx> {
  const {instruction, mint} = await buildOpenPosition(
    connection, vault, state, plan.lower, plan.upper, plan.liquidity, plan.max0, plan.max1,
  );
  return {instructions: [COMPUTE(), instruction], signers: [mint], summary: 'Открытие позиции'};
}

export async function collectFees(connection: Connection, vault: PublicKey, state: VaultState): Promise<AdminTx> {
  return {
    instructions: [COMPUTE(), await buildPositionAction(connection, vault, state, 'collect_fees', [])],
    signers: [], summary: 'Сбор комиссий',
  };
}

export async function closePosition(
  connection: Connection, vault: PublicKey, state: VaultState, market: Market, slippage: number,
): Promise<AdminTx> {
  if (!market.position || !market.pool) throw new Error('Открытой позиции нет.');
  const [expected0, expected1] = market.pool.aIs0
    ? [market.position.amountA, market.position.amountB] : [market.position.amountB, market.position.amountA];
  const args = [u64(withSlippage(expected0, slippage)), u64(withSlippage(expected1, slippage))];
  return {
    instructions: [COMPUTE(), await buildPositionAction(connection, vault, state, 'close_position', args)],
    signers: [], summary: 'Закрытие позиции',
  };
}

/** Выход из рынка: весь TOKEN_B → TOKEN_A и синхронизация, после чего снова доступны внесение и вывод. */
export async function exitMarket(
  connection: Connection, vault: PublicKey, state: VaultState, market: Market, slippage: number,
): Promise<AdminTx> {
  if (market.position) throw new Error('Сначала закройте позицию.');
  const instructions = [COMPUTE()];
  if (market.b > 0n) instructions.push((await quoteSwap(connection, vault, state, MAX_U64, false, slippage)).instruction);
  instructions.push(syncIx(vault, state));
  return {instructions, signers: [], summary: 'Выход из рынка'};
}
