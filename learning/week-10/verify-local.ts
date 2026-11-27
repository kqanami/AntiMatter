import {strict as assert} from 'node:assert';
import {createHash} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import BN from 'bn.js';
import {address, getTransactionDecoder, lamports} from '@solana/kit';
import {FailedTransactionMetadata, LiteSVM} from 'litesvm';
import {ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, type Connection, type TransactionInstruction} from '@solana/web3.js';
import {
  MINT_SIZE, TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createInitializeMint2Instruction,
  createMintToInstruction, unpackAccount, unpackMint,
} from '@solana/spl-token';
import {ClmmInstrument, PoolInfoLayout, PositionInfoLayout, getPdaPersonalPositionAddress, getPdaTickArrayAddress, TickUtils} from '@raydium-io/raydium-sdk-v2';
import {
  assertDevnet, ata, cardAddress, cardInstructions, CLMM_PROGRAM, DEFAULT_KEY, depositInstructions,
  devnetConnection, initializeIx, MAX_U64, nftAta, pauseIx, readVault, rw, shareMintAddress, syncIx,
  VAULT_PROGRAM, vaultAddress, withdrawInstructions, u128, u64,
} from '../week-09/client';
import {CONFIG, DECIMALS, poolInstruction} from '../week-11/pool';
import {bindPoolIx, swapIx} from '../week-12/swap';
import {openPositionIx, positionIx} from '../week-13/position';
import {activityFromLogs} from '../week-14/history';

const local = new LiteSVM();
local.addProgramFromFile(address(VAULT_PROGRAM.toBase58()), process.argv[2] ?? 'learning/week-09/target/deploy/antimatter_vault.so');
const live = devnetConnection(process.env.DEVNET_RPC);
await assertDevnet(live);
const loader = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');
const [program, config] = await live.getMultipleAccountsInfo([CLMM_PROGRAM, CONFIG], 'confirmed');
assert(program?.executable && program.owner.equals(loader), 'Devnet CLMM program unavailable');
assert(config && config.owner.equals(CLMM_PROGRAM), 'Devnet fee configuration unavailable');
const programData = new PublicKey(program.data.subarray(4, 36));
const deployed = await live.getAccountInfo(programData, 'confirmed');
assert(deployed && deployed.owner.equals(loader) && deployed.data.subarray(45, 49).toString('hex') === '7f454c46');
const clmmBinary = deployed.data.subarray(45);
local.addProgram(address(CLMM_PROGRAM.toBase58()), clmmBinary);
local.setAccount({
  address: address(CONFIG.toBase58()), programAddress: address(CLMM_PROGRAM.toBase58()),
  lamports: lamports(BigInt(config.lamports)), executable: false, data: config.data, space: BigInt(config.data.length),
});
const clock = local.getClock();
clock.unixTimestamp = 1_800_000_000n;
local.setClock(clock);

const fakeAccountInfo = (key: PublicKey) => {
  const entry = local.getAccount(address(key.toBase58()));
  return entry.exists && entry.lamports ? {
    lamports: Number(entry.lamports), executable: entry.executable,
    owner: new PublicKey(entry.programAddress), data: Buffer.from(entry.data),
  } : null;
};
const getVault = (vault: PublicKey) =>
  readVault({getAccountInfo: async (key: PublicKey) => fakeAccountInfo(key)} as unknown as Connection, vault);
const balance = (mint: PublicKey, owner: PublicKey) => {
  const token = ata(mint, owner);
  return unpackAccount(token, fakeAccountInfo(token)).amount;
};
const decoder = getTransactionDecoder();
const steps: string[] = [];
function execute(label: string, payer: Keypair, instructions: TransactionInstruction[], extra: Keypair[] = [], error?: string) {
  local.expireBlockhash();
  const tx = new Transaction({feePayer: payer.publicKey, recentBlockhash: local.latestBlockhash()});
  tx.add(ComputeBudgetProgram.setComputeUnitLimit({units: 1_400_000}), ...instructions);
  tx.sign(payer, ...extra);
  const result = local.sendTransaction(decoder.decode(tx.serialize()));
  if (result instanceof FailedTransactionMetadata) {
    const description = `${result.err()}\n${result.meta().logs().join('\n')}`;
    assert(error && description.includes(error), `${label}\n${description}`);
    steps.push(`${label}: rejected as expected`);
    return [];
  }
  assert(!error, `${label}: expected rejection ${error}`);
  steps.push(label);
  console.log(label);
  return result.logs();
}

const admin = Keypair.generate();
const users = [Keypair.generate(), Keypair.generate(), Keypair.generate()];
const a = Keypair.generate();
const b = Keypair.generate();
for (const wallet of [admin, ...users]) local.airdrop(address(wallet.publicKey.toBase58()), lamports(10_000_000_000n));
for (const mint of [a, b]) {
  execute('Create and fund SPL mint', admin, [
    SystemProgram.createAccount({
      fromPubkey: admin.publicKey, newAccountPubkey: mint.publicKey,
      lamports: Number(local.minimumBalanceForRentExemption(BigInt(MINT_SIZE))), space: MINT_SIZE, programId: TOKEN_PROGRAM_ID,
    }),
    createInitializeMint2Instruction(mint.publicKey, DECIMALS, admin.publicKey, null),
    ...[admin, ...users].flatMap(user => [
      createAssociatedTokenAccountIdempotentInstruction(admin.publicKey, ata(mint.publicKey, user.publicKey), user.publicKey, mint.publicKey),
      createMintToInstruction(mint.publicKey, ata(mint.publicKey, user.publicKey), admin.publicKey, 1_000_000_000_000n),
    ]),
  ], [mint]);
}
const vault = vaultAddress(admin.publicKey, a.publicKey);
const shares = shareMintAddress(vault);
const scale = 1_000_000n;
execute('Initialize Vault PDA, custody and share mint', admin, [initializeIx(admin.publicKey, a.publicKey)]);
for (const user of users) execute('Create personal card', user, cardInstructions(vault, user.publicKey));
execute('Reject duplicate card', users[0], cardInstructions(vault, users[0].publicKey), [], 'already in use');
execute('Pause deposits', admin, [pauseIx(vault, admin.publicKey, true)]);
execute('Reject paused deposit', users[0], depositInstructions(vault, await getVault(vault), users[0].publicKey, scale, 1n), [], 'Paused');
execute('Resume deposits', admin, [pauseIx(vault, admin.publicKey, false)]);
execute('Reject below minimum deposit', users[0], depositInstructions(vault, await getVault(vault), users[0].publicKey, scale - 1n, 1n), [], 'MinimumDeposit');
const initialFeeWallet = balance(a.publicKey, admin.publicKey);
for (const [index, gross] of [400n, 200n, 100n].entries()) {
  const user = users[index];
  const net = gross * scale * 99n / 100n;
  const logs = execute(`Deposit ${gross} TOKEN_A at 1% fee`, user,
    depositInstructions(vault, await getVault(vault), user.publicKey, gross * scale, net));
  assert.equal(balance(shares, user.publicKey), net);
  assert.deepEqual(activityFromLogs(logs, cardAddress(vault, user.publicKey)), [
    {kind: 'deposit', assets: net, shares: net, fee: gross * scale / 100n},
  ]);
}
assert.equal(balance(a.publicKey, admin.publicKey) - initialFeeWallet, 7n * scale);
assert.equal(balance(a.publicKey, vault), 693n * scale);
assert.equal(unpackMint(shares, fakeAccountInfo(shares)).supply, 693n * scale);
execute('Redeem 20 shares by SPL burn and PDA transfer', users[0],
  withdrawInstructions(vault, a.publicKey, users[0].publicKey, 20n * scale, 20n * scale));
assert.equal(balance(shares, users[0].publicKey), 376n * scale);

const {pool, instruction} = poolInstruction(admin.publicKey, a.publicKey, b.publicKey);
execute('Create Raydium CLMM pool at 1:1', admin, [instruction]);
clock.unixTimestamp += 2n;
local.setClock(clock);
const poolData = () => PoolInfoLayout.decode(fakeAccountInfo(pool)!.data);
const p = poolData();
assert.equal(p.tickSpacing, 60);
const lower = -1200;
const upper = 1200;
const start = (tick: number) => TickUtils.getTickArrayStartIndexByTick(tick, p.tickSpacing);
const array = (i: number) => getPdaTickArrayAddress(CLMM_PROGRAM, pool, i).publicKey;
const seedNft = Keypair.generate();
const seedPersonal = getPdaPersonalPositionAddress(CLMM_PROGRAM, seedNft.publicKey).publicKey;
execute('Seed market liquidity via Raydium', admin, [ClmmInstrument.openPositionFromLiquidityInstruction22(
  CLMM_PROGRAM, admin.publicKey, pool, admin.publicKey, seedNft.publicKey, nftAta(seedNft.publicKey, admin.publicKey),
  seedPersonal, array(start(lower)), array(start(upper)), seedPersonal,
  ata(p.mintA, admin.publicKey), ata(p.mintB, admin.publicKey), p.vaultA, p.vaultB, p.mintA, p.mintB,
  lower, upper, start(lower), start(upper), new BN('10000000000'), new BN('1000000000'), new BN('1000000000'), 'no-create',
)], [seedNft]);
execute('Bind custodial Vault to the pool', admin, [bindPoolIx(vault, await getVault(vault), b.publicKey, pool)]);
const getSwap = (amount: bigint, minOut: bigint, aToB: boolean) => getVault(vault).then(state => {
  const poolState = poolData();
  const input = aToB ? state.mint : state.pairMint;
  const decreasing = poolState.mintA.equals(input);
  const ticks = decreasing ? [array(0), array(start(lower))] : [array(start(lower)), array(0)];
  return swapIx(vault, state, poolState, amount, minOut, aToB, ticks);
});
execute('Reject swap above 50% of A', admin, [await getSwap(350n * scale, 1n, true)], [], 'SwapLimit');
const unauthorized = await getSwap(scale, 1n, true);
unauthorized.keys[0] = rw(users[0].publicKey, true);
execute('Reject swap by an unauthorized signer', users[0], [unauthorized], [], 'ConstraintHasOne');
execute('Swap A to B by Raydium CPI', admin, [await getSwap(120n * scale, 100n * scale, true)]);
assert(balance(b.publicKey, vault) >= 100n * scale);
assert((await getVault(vault)).inMarket);
execute('Reject withdrawal during market exposure', users[0],
  withdrawInstructions(vault, a.publicKey, users[0].publicKey, 1n, scale), [], 'InMarket');

const positionMint = Keypair.generate();
execute('Open Vault-owned CLMM position', admin, [
  openPositionIx(vault, await getVault(vault), poolData(), positionMint.publicKey, lower, upper, 500_000_000n, 40n * scale, 40n * scale),
], [positionMint]);
const positionAddress = getPdaPersonalPositionAddress(CLMM_PROGRAM, positionMint.publicKey).publicKey;
const position = () => PositionInfoLayout.decode(fakeAccountInfo(positionAddress)!.data);
const positionCommand = async (action: Parameters<typeof positionIx>[6], args: Buffer[]) =>
  positionIx(vault, await getVault(vault), poolData(), positionMint.publicKey, lower, upper, action, args);
assert.equal(position().liquidity.toString(), '500000000');
execute('Increase existing CLMM liquidity', admin, [await positionCommand('increase_liquidity', [u128(100_000_000n), u64(10n * scale), u64(10n * scale)])]);
assert.equal(position().liquidity.toString(), '600000000');
execute('Trade while the position is active', admin, [await getSwap(20n * scale, 10n * scale, true)]);
execute('Collect CLMM fees without withdrawing principal', admin, [await positionCommand('collect_fees', [])]);
const collected = await getVault(vault);
assert(collected.fees0 + collected.fees1 > 0n);
assert.equal(position().liquidity.toString(), '600000000');
execute('Remove liquidity and close position', admin, [await positionCommand('close_position', [u64(0n), u64(0n)])]);
assert.equal(fakeAccountInfo(positionAddress), null);
assert((await getVault(vault)).positionMint.equals(DEFAULT_KEY));
execute('Swap all B back to A and sync in one transaction', admin, [
  await getSwap(MAX_U64, 1n, false), syncIx(vault, await getVault(vault)),
]);
assert.equal(balance(b.publicKey, vault), 0n);
assert(!(await getVault(vault)).inMarket);

for (const user of users) {
  const amount = balance(shares, user.publicKey);
  execute('Withdraw all shares and reclaim card rent', user, withdrawInstructions(vault, a.publicKey, user.publicKey, 1n));
  assert(amount > 0n);
  assert.equal(balance(shares, user.publicKey), 0n);
  assert.equal(fakeAccountInfo(cardAddress(vault, user.publicKey)), null);
}
assert.equal(balance(a.publicKey, vault), 0n);
assert.equal(unpackMint(shares, fakeAccountInfo(shares)).supply, 0n);
const report = {
  environment: 'local LiteSVM with a read-only copy of the Devnet Raydium program and fee config',
  programId: VAULT_PROGRAM.toBase58(),
  raydiumProgramId: CLMM_PROGRAM.toBase58(),
  raydiumSha256: createHash('sha256').update(clmmBinary).digest('hex'),
  raydiumProgramSlot: deployed.data.readBigUInt64LE(4).toString(),
  feeToken0: collected.fees0.toString(), feeToken1: collected.fees1.toString(),
  steps,
};
if (process.argv[3]) await writeFile(process.argv[3], JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
