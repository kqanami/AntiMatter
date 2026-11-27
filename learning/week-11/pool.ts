import {
  ClmmInstrument, ClmmConfigLayout, PoolInfoLayout, ObservationInfoLayout, TickArrayBitmapExtensionLayout,
  getPdaPoolId, getPdaPoolVaultId, getPdaExBitmapAccount, getPdaObservationAccount,
} from '@raydium-io/raydium-sdk-v2';
import BN from 'bn.js';
import {Connection, PublicKey} from '@solana/web3.js';
import {MINT_SIZE, ACCOUNT_SIZE, TOKEN_PROGRAM_ID} from '@solana/spl-token';
import {Buffer} from 'buffer';
import {CLMM_PROGRAM} from '../week-09/client';

// Raydium Devnet CLMM config 0, confirmed against the on-chain owner and spacing.
export const CONFIG = new PublicKey('CD4aJtX11cqTCAc83nxSPkkh5JW2yjD6uwHeovjqQ1qu');
export const DECIMALS = 6;

export function poolInstruction(owner: PublicKey, a: PublicKey, b: PublicKey) {
  const [mint0, mint1] = Buffer.compare(a.toBuffer(), b.toBuffer()) < 0 ? [a, b] : [b, a];
  const {publicKey: pool} = getPdaPoolId(CLMM_PROGRAM, CONFIG, mint0, mint1);
  const vault0 = getPdaPoolVaultId(CLMM_PROGRAM, pool, mint0).publicKey;
  const vault1 = getPdaPoolVaultId(CLMM_PROGRAM, pool, mint1).publicKey;
  const bitmap = getPdaExBitmapAccount(CLMM_PROGRAM, pool).publicKey;
  const observation = getPdaObservationAccount(CLMM_PROGRAM, pool).publicKey;
  const instruction = ClmmInstrument.createPoolInstruction(
    CLMM_PROGRAM, pool, owner, CONFIG, observation, mint0, vault0, TOKEN_PROGRAM_ID,
    mint1, vault1, TOKEN_PROGRAM_ID, bitmap, new BN(1).shln(64),
  );
  return {pool, vault0, vault1, bitmap, observation, instruction};
}

export async function checkClmmConfig(connection: Connection) {
  const cfg = await connection.getAccountInfo(CONFIG, 'confirmed');
  if (!cfg?.owner.equals(CLMM_PROGRAM)) throw new Error('CLMM-конфиг недоступен в Devnet.');
  const {tickSpacing, tradeFeeRate} = ClmmConfigLayout.decode(cfg.data);
  if (tickSpacing !== 60 || tradeFeeRate !== 2500) throw new Error('CLMM-конфиг Devnet изменился.');
  return {tickSpacing, tradeFeeRate};
}

export async function poolBudget(connection: Connection, includeMints: boolean) {
  const sizes = [PoolInfoLayout.span, ObservationInfoLayout.span, TickArrayBitmapExtensionLayout.span, ACCOUNT_SIZE, ACCOUNT_SIZE];
  if (includeMints) sizes.push(MINT_SIZE, MINT_SIZE, ACCOUNT_SIZE, ACCOUNT_SIZE);
  const rents = await Promise.all(sizes.map(size => connection.getMinimumBalanceForRentExemption(size, 'confirmed')));
  return rents.reduce((sum, rent) => sum + rent, 100_000);
}
