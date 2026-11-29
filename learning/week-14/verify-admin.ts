// Неделя 14 · проверка панели администратора в Devnet.
// Проходит тот же сценарий, что и кнопки vault.html, теми же функциями из admin.ts,
// но подписывает ключом администратора из VAULT_WALLET (по умолчанию .devnet/vault-wallet.json):
//   депозит → привязка пула → обмен A→B → открыть позицию ±7% → обмены трейдера →
//   собрать комиссии → закрыть позицию → выход из рынка → вывод долей.
//   pnpm vault:verify-admin [VAULT] [TOKEN_B_MINT] [POOL]
import {PoolUtils, TxVersion} from '@raydium-io/raydium-sdk-v2';
import {ComputeBudgetProgram, PublicKey, type TransactionInstruction} from '@solana/web3.js';
import BN from 'bn.js';
import {
  cardInstructions, depositInstructions, explorer, readVault, snapshot, withdrawInstructions,
} from '../week-09/client';
import {formatUnits} from '../week-10/amounts';
import {cliContext, readJson, saveJson} from '../week-11/devnet';
import {raydiumClient} from '../week-11/raydium';
import {bindPool, closePosition, collectFees, exitMarket, openPosition, planOpen, readMarket, swap, withSlippage} from './admin';

const demo = await readJson<{vault: string}>('.devnet/vault-demo.json');
const poolReport = await readJson<{pool: string; mintB: string}>('.devnet/vault-pool.json');
const [vaultArg = demo?.vault, pairArg = poolReport?.mintB, poolArg = poolReport?.pool] = process.argv.slice(2);
if (!vaultArg || !pairArg || !poolArg) throw new Error('pnpm vault:verify-admin <VAULT> <TOKEN_B_MINT> <POOL>');

const {connection, wallet, send} = await cliContext();
const vault = new PublicKey(vaultArg);
const report: Record<string, unknown> = {vault: vault.toBase58(), admin: wallet.publicKey.toBase58(), steps: []};
const steps = report.steps as {step: string; signature: string; explorer: string; detail?: string}[];
const units = (value: bigint) => formatUnits(value, 6);

async function step(name: string, instructions: TransactionInstruction[], signers: Parameters<typeof send>[1] = [], detail?: string) {
  const signature = await send(instructions, signers);
  steps.push({step: name, signature, explorer: explorer('tx', signature), detail});
  console.log(`✔ ${name}${detail ? ` — ${detail}` : ''}\n  ${explorer('tx', signature)}`);
}

let state = await readVault(connection, vault);
if (!state.admin.equals(wallet.publicKey)) throw new Error('Кошелёк не является администратором этого Vault.');

// 1. Депозит администратора как обычного пользователя, чтобы в Vault были средства.
const snap = await snapshot(connection, vault, wallet.publicKey);
if (!snap.card) await step('Карточка пользователя', cardInstructions(vault, wallet.publicKey));
if (snap.assets === 0n) {
  await step('Депозит 1000 TOKEN_A', depositInstructions(vault, state, wallet.publicKey, 1_000_000_000n, 1n));
}

// 2. Привязка пула.
state = await readVault(connection, vault);
if (state.pool.equals(PublicKey.default)) {
  const tx = bindPool(vault, state, pairArg, poolArg);
  await step(tx.summary, tx.instructions);
}

// 3. Обмен A → B.
state = await readVault(connection, vault);
let market = await readMarket(connection, vault, state);
if (!market.position && market.b === 0n) {
  const swapAmount = market.a * 45n / 100n;
  const swapTx = await swap(connection, vault, state, swapAmount, true, 1);
  await step(swapTx.summary, swapTx.instructions, [], `${units(swapAmount)} A, минимум ${units(swapTx.minOut)} B`);
}

// 4. Открыть позицию ±7%.
state = await readVault(connection, vault);
market = await readMarket(connection, vault, state);
if (!market.position) {
  const plan = await planOpen(connection, vault, state, market, 7);
  const openTx = await openPosition(connection, vault, state, plan);
  await step(openTx.summary, openTx.instructions, openTx.signers,
    `${plan.lowAInB.toFixed(4)}…${plan.highAInB.toFixed(4)} B за A, ~${units(plan.useA)} A + ${units(plan.useB)} B`);
}

// 5. Обмены «трейдера» напрямую в пуле Raydium (с того же кошелька), чтобы позиция заработала комиссии.
const raydium = await raydiumClient(connection, wallet);
for (let i = 0; i < 4; i++) {
  const {poolInfo, poolKeys, computePoolInfo, tickData} = await raydium.clmm.getPoolInfoFromRpc(poolArg);
  const input = i % 2 === 0 ? poolInfo.mintA : poolInfo.mintB;
  const output = i % 2 === 0 ? poolInfo.mintB : poolInfo.mintA;
  const amountIn = new BN(50_000_000);
  const q = PoolUtils.computeAmountOutFormat({
    poolInfo: computePoolInfo, tickArrayCache: tickData[poolArg], amountIn, tokenOut: output,
    slippage: 0.01, epochInfo: await raydium.fetchEpochInfo(),
  });
  const {execute} = await raydium.clmm.swap({
    poolInfo, poolKeys, inputMint: input.address, amountIn,
    amountOutMin: q.minAmountOut.amount.raw, observationId: computePoolInfo.observationId,
    ownerInfo: {useSOLBalance: false}, remainingAccounts: q.remainingAccounts, txVersion: TxVersion.LEGACY,
    computeBudgetConfig: {units: 600_000, microLamports: 1},
  });
  const {txId} = await execute({sendAndConfirm: true});
  steps.push({step: `Обмен трейдера #${i + 1}`, signature: txId, explorer: explorer('tx', txId), detail: `50 ${input.symbol || 'token'}`});
  console.log(`✔ Обмен трейдера #${i + 1}\n  ${explorer('tx', txId)}`);
}

// 6. Собрать комиссии.
state = await readVault(connection, vault);
const collectTx = await collectFees(connection, vault, state);
await step(collectTx.summary, collectTx.instructions);
state = await readVault(connection, vault);
market = await readMarket(connection, vault, state);
const [feesA, feesB] = market.pool!.aIs0 ? [state.fees0, state.fees1] : [state.fees1, state.fees0];
report.fees = {tokenA: units(feesA), tokenB: units(feesB)};
console.log(`  комиссии Vault: ${units(feesA)} A, ${units(feesB)} B`);

// 7. Закрыть позицию.
const closeTx = await closePosition(connection, vault, state, market, 1);
await step(closeTx.summary, closeTx.instructions);

// 8. Выход из рынка: весь B → A + синхронизация.
state = await readVault(connection, vault);
market = await readMarket(connection, vault, state);
const exitTx = await exitMarket(connection, vault, state, market, 1);
await step(exitTx.summary, exitTx.instructions, [], `${units(market.b)} B → A`);

// 9. Пользователь снова может выводить.
const after = await snapshot(connection, vault, wallet.publicKey);
if (after.inMarket) throw new Error('Vault всё ещё в рынке.');
const shares = after.userShares / 10n;
const expected = shares * after.assets / after.supply;
await step('Вывод 10% долей', [
  ComputeBudgetProgram.setComputeUnitLimit({units: 300_000}),
  ...withdrawInstructions(vault, after.mint, wallet.publicKey, withSlippage(expected, 1), shares),
], [], `${units(shares)} shares → ~${units(expected)} A`);

const final = await snapshot(connection, vault, wallet.publicKey);
report.final = {
  assets: units(final.assets), supply: units(final.supply), inMarket: final.inMarket,
  sharePrice: final.supply ? (Number(final.assets) / Number(final.supply)).toFixed(6) : null,
};
await saveJson('verification/vault-admin-devnet.json', report);
console.log(JSON.stringify(report.final, null, 2));
