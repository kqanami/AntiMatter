import {Buffer} from 'buffer';
import {PublicKey, type Connection} from '@solana/web3.js';
import {ASSOCIATED_TOKEN_PROGRAM_ID, getAccount, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID} from '@solana/spl-token';
import {SystemProgram} from '@solana/web3.js';
import {PoolInfoLayout, PoolUtils, getPdaExBitmapAccount} from '@raydium-io/raydium-sdk-v2';
import BN from 'bn.js';
import {ata, CLMM_PROGRAM, ix, ro, rw, u64, MAX_U64, MEMO_PROGRAM, type VaultState} from '../week-09/client';
import {raydiumClient} from '../week-11/raydium';

export async function readPool(connection: Connection, address: PublicKey) {
  const account = await connection.getAccountInfo(address, 'confirmed');
  if (!account?.owner.equals(CLMM_PROGRAM)) throw new Error('Адрес не принадлежит Raydium CLMM в Devnet.');
  return PoolInfoLayout.decode(account.data);
}

export function bindPoolIx(vault: PublicKey, state: VaultState, pairMint: PublicKey, pool: PublicKey) {
  return ix('bind_pool', [
    rw(state.admin, true), rw(vault), ro(state.mint), ro(pairMint), rw(ata(pairMint, vault)), ro(pool),
    ro(TOKEN_PROGRAM_ID), ro(ASSOCIATED_TOKEN_PROGRAM_ID), ro(SystemProgram.programId),
  ]);
}

export function marketKeys(vault: PublicKey, state: VaultState) {
  return [
    rw(state.admin, true), rw(vault), rw(ata(state.mint, vault)), rw(ata(state.pairMint, vault)),
    rw(state.pool), ro(CLMM_PROGRAM), ro(TOKEN_PROGRAM_ID), ro(TOKEN_2022_PROGRAM_ID),
  ];
}

export function swapIx(
  vault: PublicKey, state: VaultState, pool: ReturnType<typeof PoolInfoLayout.decode>,
  amount: bigint, minOut: bigint, aToB: boolean, tickArrays: PublicKey[],
) {
  const input = aToB ? state.mint : state.pairMint;
  const output = aToB ? state.pairMint : state.mint;
  const inputIs0 = pool.mintA.equals(input);
  if (!(inputIs0 ? pool.mintB : pool.mintA).equals(output) ||
      !(inputIs0 ? pool.mintA : pool.mintB).equals(input)) throw new Error('Пул не соответствует паре Vault.');
  const bitmap = getPdaExBitmapAccount(CLMM_PROGRAM, state.pool).publicKey;
  return ix('swap', [
    ...marketKeys(vault, state), ro(pool.ammConfig), rw(inputIs0 ? pool.vaultA : pool.vaultB),
    rw(inputIs0 ? pool.vaultB : pool.vaultA), rw(pool.observationId), ro(input), ro(output), ro(MEMO_PROGRAM),
    rw(bitmap), ...tickArrays.filter(key => !key.equals(bitmap)).map(key => rw(key)),
  ], [u64(amount), u64(minOut), Buffer.from([Number(aToB)])]);
}

export async function quoteSwap(
  connection: Connection, vault: PublicKey, state: VaultState, amount: bigint, aToB: boolean, slippagePercent: number,
) {
  if (!Number.isFinite(slippagePercent) || slippagePercent <= 0 || slippagePercent > 10) {
    throw new Error('Допустимый диапазон проскальзывания — от 0 до 10%.');
  }
  const input = aToB ? state.mint : state.pairMint;
  const total = (await getAccount(connection, ata(input, vault), 'confirmed')).amount;
  const quoteAmount = !aToB && amount === MAX_U64 ? total : amount;
  if (!quoteAmount || quoteAmount > total) throw new Error('У Vault недостаточно входных токенов.');
  if (aToB && quoteAmount > total / 2n) throw new Error('За один обмен можно потратить до половины TOKEN_A.');
  const raydium = await raydiumClient(connection);
  const id = state.pool.toBase58();
  const [pool, {poolInfo, computePoolInfo, tickData}] = await Promise.all([
    readPool(connection, state.pool), raydium.clmm.getPoolInfoFromRpc(id),
  ]);
  const tokenOut = poolInfo.mintA.address === input.toBase58() ? poolInfo.mintB : poolInfo.mintA;
  const quote = PoolUtils.computeAmountOutFormat({
    poolInfo: computePoolInfo, tickArrayCache: tickData[id], amountIn: new BN(quoteAmount.toString()),
    tokenOut, slippage: slippagePercent / 100, epochInfo: await raydium.fetchEpochInfo(),
  });
  const minOut = BigInt(quote.minAmountOut.amount.raw.toString());
  if (!quote.allTrade || !minOut) throw new Error('В диапазоне недостаточно ликвидности для обмена.');
  return {minOut, instruction: swapIx(vault, state, pool, amount, minOut, aToB, quote.remainingAccounts)};
}
