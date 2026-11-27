import {Keypair, PublicKey, SystemProgram, ComputeBudgetProgram} from '@solana/web3.js';
import {
  MINT_SIZE, TOKEN_PROGRAM_ID, createInitializeMint2Instruction,
  createAssociatedTokenAccountIdempotentInstruction, createMintToInstruction,
} from '@solana/spl-token';
import {ata, CLMM_PROGRAM, explorer} from '../week-09/client';
import {cliContext, readJson, saveJson} from './devnet';
import {CONFIG, DECIMALS, checkClmmConfig, poolBudget, poolInstruction} from './pool';

const reportPath = '.devnet/vault-pool.json';
type PoolReport = { owner: string; mintA: string; mintB: string; mintSignature: string; pool?: string; signature?: string };

const {connection, wallet, send} = await cliContext();
const owner = wallet.publicKey;
const ownerAddress = owner.toBase58();
const config = await checkClmmConfig(connection);
const existing = await readJson<PoolReport>(reportPath);
if (existing && existing.owner !== ownerAddress) throw new Error('Локальный файл пула относится к другому кошельку.');
let report = existing;

if (report?.pool) {
  const pool = new PublicKey(report.pool);
  if (!(await connection.getAccountInfo(pool, 'confirmed'))?.owner.equals(CLMM_PROGRAM)) {
    throw new Error('Сохранённый адрес больше не является пулом CLMM Devnet.');
  }
  console.log(JSON.stringify({...report, explorer: explorer('address', pool)}, null, 2));
} else {
  const minimum = await poolBudget(connection, !report);
  const balance = await connection.getBalance(owner, 'confirmed');
  if (balance < minimum) {
    throw new Error(`На ${owner} нужно минимум ${minimum} Devnet lamports, доступно ${balance}.`);
  }
  if (!report) {
    const mints = [Keypair.generate(), Keypair.generate()];
    const lamports = await connection.getMinimumBalanceForRentExemption(MINT_SIZE);
    const instructions = mints.flatMap(({publicKey: mint}) => [
      SystemProgram.createAccount({fromPubkey: owner, newAccountPubkey: mint, lamports, space: MINT_SIZE, programId: TOKEN_PROGRAM_ID}),
      createInitializeMint2Instruction(mint, DECIMALS, owner, null),
      createAssociatedTokenAccountIdempotentInstruction(owner, ata(mint, owner), owner, mint),
      createMintToInstruction(mint, ata(mint, owner), owner, 1_000_000n * 10n ** BigInt(DECIMALS)),
    ]);
    const mintSignature = await send(instructions, mints);
    const [mintA, mintB] = mints.map(mint => mint.publicKey.toBase58());
    report = {owner: ownerAddress, mintA, mintB, mintSignature};
    await saveJson(reportPath, report);
  }
  const {pool, instruction} = poolInstruction(owner, new PublicKey(report.mintA), new PublicKey(report.mintB));
  const live = await connection.getAccountInfo(pool, 'confirmed');
  const signature = live
    ? (await connection.getSignaturesForAddress(pool, {limit: 1}, 'confirmed'))[0]?.signature
    : await send([ComputeBudgetProgram.setComputeUnitLimit({units: 400_000}), instruction]);
  if (!(await connection.getAccountInfo(pool, 'confirmed'))?.owner.equals(CLMM_PROGRAM)) {
    throw new Error('После транзакции пул не найден.');
  }
  const result = {
    ...report, cluster: 'devnet', pool: pool.toBase58(), signature,
    config: CONFIG.toBase58(), ...config, explorer: explorer('address', pool),
  };
  await saveJson(reportPath, result);
  console.log(JSON.stringify(result, null, 2));
}
