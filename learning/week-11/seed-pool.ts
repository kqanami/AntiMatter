import BN from 'bn.js';
import {ClmmInstrument, TickUtils, getPdaPersonalPositionAddress, getPdaTickArrayAddress} from '@raydium-io/raydium-sdk-v2';
import {ComputeBudgetProgram, Keypair, PublicKey} from '@solana/web3.js';
import {ata, CLMM_PROGRAM, explorer, nftAta} from '../week-09/client';
import {readPool} from '../week-12/swap';
import {cliContext, readJson, saveJson} from './devnet';

const {connection, wallet, send} = await cliContext();
const report = await readJson<{pool?: string; owner: string}>('.devnet/vault-pool.json');
if (!report?.pool || report.owner !== wallet.publicKey.toBase58()) {
  throw new Error('Сначала создайте пул тем же кошельком через pnpm vault:pool.');
}
const pool = new PublicKey(report.pool);
const output = '.devnet/vault-seed-position.json';
const existing = await readJson<{pool: string; position: string; signature: string}>(output);
if (existing?.pool === report.pool) {
  const account = await connection.getAccountInfo(new PublicKey(existing.position), 'confirmed');
  if (account?.owner.equals(CLMM_PROGRAM)) {
    console.log(JSON.stringify(existing, null, 2));
    process.exit(0);
  }
}

const state = await readPool(connection, pool);
const center = Math.floor(state.tickCurrent / state.tickSpacing) * state.tickSpacing;
const lower = center - 20 * state.tickSpacing;
const upper = center + 20 * state.tickSpacing;
const start = (tick: number) => TickUtils.getTickArrayStartIndexByTick(tick, state.tickSpacing);
const tickAccount = (tick: number) => getPdaTickArrayAddress(CLMM_PROGRAM, pool, start(tick)).publicKey;
const mint = Keypair.generate();
const owner = wallet.publicKey;
const position = getPdaPersonalPositionAddress(CLMM_PROGRAM, mint.publicKey).publicKey;
const instruction = ClmmInstrument.openPositionFromLiquidityInstruction22(
  CLMM_PROGRAM, owner, pool, owner, mint.publicKey, nftAta(mint.publicKey, owner),
  position, tickAccount(lower), tickAccount(upper), position,
  ata(state.mintA, owner), ata(state.mintB, owner), state.vaultA, state.vaultB, state.mintA, state.mintB,
  lower, upper, start(lower), start(upper), new BN('10000000000'), new BN('1000000000'), new BN('1000000000'), 'no-create',
);
const signature = await send([ComputeBudgetProgram.setComputeUnitLimit({units: 600_000}), instruction], [mint]);
const evidence = {pool: pool.toBase58(), position: position.toBase58(), positionMint: mint.publicKey.toBase58(),
  lower, upper, signature, explorer: explorer('tx', signature)};
await saveJson(output, evidence);
console.log(JSON.stringify(evidence, null, 2));
