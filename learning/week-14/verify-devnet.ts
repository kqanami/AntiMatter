import {strict as assert} from 'node:assert';
import {Keypair, PublicKey, SystemProgram, ComputeBudgetProgram, Transaction, type TransactionInstruction} from '@solana/web3.js';
import {createAssociatedTokenAccountIdempotentInstruction, createMintToInstruction, getAccount} from '@solana/spl-token';
import {
  ata, cardAddress, cardInstructions, depositInstructions, explorer, MAX_U64, readVault, submit, syncIx, u128, u64, VAULT_PROGRAM,
  withdrawInstructions, shareMintAddress,
} from '../week-09/client';
import {cliContext, readJson, saveJson} from '../week-11/devnet';
import {bindPoolIx, quoteSwap} from '../week-12/swap';
import {buildOpenPosition, buildPositionAction} from '../week-13/position';
import {history} from './history';

type Trial = {vault: string; users: number[][]; transactions: Record<string, string>};
const path = '.devnet/vault-verify-state.json';
const {connection, wallet, send} = await cliContext();
const demo = await readJson<{vault: string; mint: string}>('.devnet/vault-demo.json');
const pool = await readJson<{pool: string; mintA: string; mintB: string}>('.devnet/vault-pool.json');
if (!demo || !pool?.pool || demo.mint !== pool.mintA) throw new Error('Создайте пул, внесите стартовую ликвидность и настройте демо для TOKEN_A пула.');
const vault = new PublicKey(demo.vault);
const initial = await readVault(connection, vault);
assert(initial.admin.equals(wallet.publicKey), 'Demo admin must match VAULT_WALLET');
const mint = initial.mint;
const pair = new PublicKey(pool.mintB);
const address = new PublicKey(pool.pool);
const existing = await readJson<Trial>(path);
const trial: Trial = existing ?? {
  vault: demo.vault, users: Array.from({length: 3}, () => [...Keypair.generate().secretKey]), transactions: {},
};
if (trial.vault !== demo.vault) throw new Error('Локальный прогон относится к другому Vault.');
if (!existing) {
  assert(initial.assets === 0n && initial.pool.equals(PublicKey.default), 'Use a fresh empty Vault for this verification.');
  await saveJson(path, trial);
}
const users = trial.users.map(secret => Keypair.fromSecretKey(Uint8Array.from(secret)));
const signatures = trial.transactions;
const units = 1_000_000n;
const toAdmin = (instructions: TransactionInstruction[], extra?: Keypair[]) =>
  send([ComputeBudgetProgram.setComputeUnitLimit({units: 1_200_000}), ...instructions], extra);
const userSend = (user: Keypair, instructions: TransactionInstruction[]) =>
  submit(connection, user.publicKey, instructions, async (transaction: Transaction) => {
    transaction.partialSign(user);
    return transaction;
  });

async function step(name: string, action: () => Promise<string>) {
  if (signatures[name]) return;
  signatures[name] = await action();
  await saveJson(path, trial);
  console.log(`${name} ${explorer('tx', signatures[name])}`);
}

for (const [index, user] of users.entries()) {
  const pub = user.publicKey;
  const asset = ata(mint, pub);
  await step(`fund-${index + 1}`, () => send([
    SystemProgram.transfer({fromPubkey: wallet.publicKey, toPubkey: pub, lamports: 15_000_000}),
    createAssociatedTokenAccountIdempotentInstruction(wallet.publicKey, asset, pub, mint),
    createMintToInstruction(mint, asset, wallet.publicKey, 1000n * units),
  ]));
  await step(`card-${index + 1}`, () => userSend(user, cardInstructions(vault, pub)));
  await step(`deposit-${index + 1}`, async () => {
    const gross = [400n, 200n, 100n][index] * units;
    const signature = await userSend(user, depositInstructions(vault, await readVault(connection, vault), pub, gross, gross * 99n / 100n));
    assert.equal((await getAccount(connection, ata(shareMintAddress(vault), pub), 'confirmed')).amount, gross * 99n / 100n);
    return signature;
  });
}
await step('withdraw-partial', () => userSend(users[0], withdrawInstructions(vault, mint, users[0].publicKey, 20n * units, 20n * units)));
await step('bind-pool', async () => toAdmin([bindPoolIx(vault, await readVault(connection, vault), pair, address)]));
await step('swap-a-to-b', async () => {
  const quote = await quoteSwap(connection, vault, await readVault(connection, vault), 120n * units, true, 1);
  return toAdmin([quote.instruction]);
});
await step('open-position', async () => {
  const {instruction, mint: nft} = await buildOpenPosition(connection, vault, await readVault(connection, vault),
    -1200, 1200, 500_000_000n, 40n * units, 40n * units);
  return toAdmin([instruction], [nft]);
});
await step('increase-position', async () => toAdmin([
  await buildPositionAction(connection, vault, await readVault(connection, vault), 'increase_liquidity',
    [u128(100_000_000n), u64(10n * units), u64(10n * units)]),
]));
await step('trade-with-open-position', async () => {
  const quote = await quoteSwap(connection, vault, await readVault(connection, vault), 20n * units, true, 1);
  return toAdmin([quote.instruction]);
});
await step('collect-fees', async () => toAdmin([
  await buildPositionAction(connection, vault, await readVault(connection, vault), 'collect_fees', []),
]));
await step('close-position', async () => toAdmin([
  await buildPositionAction(connection, vault, await readVault(connection, vault), 'close_position', [u64(0n), u64(0n)]),
]));
await step('exit-and-sync', async () => {
  const state = await readVault(connection, vault);
  const quote = await quoteSwap(connection, vault, state, MAX_U64, false, 1);
  return toAdmin([quote.instruction, syncIx(vault, state)]);
});
await step('withdraw-all', () => userSend(users[2], withdrawInstructions(vault, mint, users[2].publicKey, 1n)));
assert.equal(await connection.getAccountInfo(cardAddress(vault, users[2].publicKey), 'confirmed'), null);
const state = await readVault(connection, vault);
assert(state.fees0 + state.fees1 > 0n);
assert(state.positionMint.equals(PublicKey.default) && !state.inMarket);
const rows = await history(connection, vault, users[0].publicKey);
assert(rows.some(row => row.kind === 'deposit') && rows.some(row => row.kind === 'withdraw'));
const result = {
  cluster: 'devnet', program: VAULT_PROGRAM.toBase58(), vault: demo.vault, pool: pool.pool,
  tokenA: pool.mintA, tokenB: pool.mintB,
  feeToken0: state.fees0.toString(), feeToken1: state.fees1.toString(), vaultAssets: state.assets.toString(),
  depositors: users.map(user => user.publicKey.toBase58()),
  transactions: Object.fromEntries(Object.entries(signatures).map(([name, signature]) => [name, explorer('tx', signature)])),
};
await saveJson('.devnet/vault-devnet-proof.json', result);
console.log(JSON.stringify(result, null, 2));
