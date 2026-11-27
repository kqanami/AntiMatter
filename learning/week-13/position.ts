import {
  getPdaTickArrayAddress, getPdaPersonalPositionAddress, getPdaExBitmapAccount, TickUtils, PositionInfoLayout,
} from '@raydium-io/raydium-sdk-v2';
import {ASSOCIATED_TOKEN_PROGRAM_ID} from '@solana/spl-token';
import {Connection, Keypair, PublicKey, SystemProgram, SYSVAR_RENT_PUBKEY} from '@solana/web3.js';
import {CLMM_PROGRAM, DEFAULT_KEY, i32, ix, MEMO_PROGRAM, nftAta, ro, rw, u128, u64, type VaultState} from '../week-09/client';
import {marketKeys, readPool} from '../week-12/swap';

function rangeKeys(state: VaultState, p: Awaited<ReturnType<typeof readPool>>, lower: number, upper: number) {
  if (!Number.isInteger(lower) || !Number.isInteger(upper) || lower < -443636 || upper > 443636 ||
      lower >= upper || lower % p.tickSpacing || upper % p.tickSpacing) {
    throw new Error(`Границы должны идти по возрастанию и быть кратны шагу тика ${p.tickSpacing}.`);
  }
  const lowerStart = TickUtils.getTickArrayStartIndexByTick(lower, p.tickSpacing);
  const upperStart = TickUtils.getTickArrayStartIndexByTick(upper, p.tickSpacing);
  return {
    lowerStart, upperStart,
    keys: [
      rw(getPdaTickArrayAddress(CLMM_PROGRAM, state.pool, lowerStart).publicKey),
      rw(getPdaTickArrayAddress(CLMM_PROGRAM, state.pool, upperStart).publicKey),
      rw(p.vaultA), rw(p.vaultB), ro(p.mintA), ro(p.mintB),
    ],
    bitmap: rw(getPdaExBitmapAccount(CLMM_PROGRAM, state.pool).publicKey),
  };
}

export function openPositionIx(
  vault: PublicKey, state: VaultState, pool: Awaited<ReturnType<typeof readPool>>, nft: PublicKey,
  lower: number, upper: number, liquidity: bigint, max0: bigint, max1: bigint,
) {
  const range = rangeKeys(state, pool, lower, upper);
  const personal = getPdaPersonalPositionAddress(CLMM_PROGRAM, nft).publicKey;
  return ix('open_position', [
    ...marketKeys(vault, state), ...range.keys, rw(nft, true), rw(nftAta(nft, vault)), rw(personal),
    ro(SYSVAR_RENT_PUBKEY), ro(SystemProgram.programId), ro(ASSOCIATED_TOKEN_PROGRAM_ID), range.bitmap,
  ], [i32(lower), i32(upper), i32(range.lowerStart), i32(range.upperStart), u128(liquidity), u64(max0), u64(max1)]);
}

export function positionIx(
  vault: PublicKey, state: VaultState, pool: Awaited<ReturnType<typeof readPool>>, nft: PublicKey,
  lower: number, upper: number, action: 'increase_liquidity' | 'collect_fees' | 'close_position', args: Buffer[],
) {
  const range = rangeKeys(state, pool, lower, upper);
  const personal = getPdaPersonalPositionAddress(CLMM_PROGRAM, nft).publicKey;
  return ix(action, [
    ...marketKeys(vault, state), ...range.keys, rw(nft), rw(nftAta(nft, vault)), rw(personal),
    ro(MEMO_PROGRAM), ro(SystemProgram.programId), range.bitmap,
  ], args);
}

export async function buildOpenPosition(
  connection: Connection, vault: PublicKey, state: VaultState, lower: number, upper: number, liquidity: bigint, max0: bigint, max1: bigint,
) {
  if (!state.positionMint.equals(DEFAULT_KEY)) throw new Error('У Vault уже есть позиция.');
  const pool = await readPool(connection, state.pool);
  const mint = Keypair.generate();
  return {instruction: openPositionIx(vault, state, pool, mint.publicKey, lower, upper, liquidity, max0, max1), mint};
}

export async function buildPositionAction(
  connection: Connection, vault: PublicKey, state: VaultState,
  action: 'increase_liquidity' | 'collect_fees' | 'close_position', args: Buffer[],
) {
  if (state.positionMint.equals(DEFAULT_KEY)) throw new Error('Открытой позиции нет.');
  const personal = getPdaPersonalPositionAddress(CLMM_PROGRAM, state.positionMint).publicKey;
  const [pool, account] = await Promise.all([
    readPool(connection, state.pool), connection.getAccountInfo(personal, 'confirmed'),
  ]);
  if (!account?.owner.equals(CLMM_PROGRAM)) throw new Error('Позиция Raydium не найдена.');
  const position = PositionInfoLayout.decode(account.data);
  return positionIx(vault, state, pool, state.positionMint, position.tickLower, position.tickUpper, action, args);
}
