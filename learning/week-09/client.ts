import {Buffer} from 'buffer';
import {sha256} from 'js-sha256';
import {
  Connection, PublicKey, SystemProgram, Transaction, TransactionInstruction,
  type AccountMeta, type Signer,
} from '@solana/web3.js';
import {
  ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync,
  getMint, unpackAccount,
} from '@solana/spl-token';

export const VAULT_PROGRAM = new PublicKey('BgzUDc8xCwHtHGjFh7WApEmN3MGB8ECAiWSjqWauMxKy');
export const CLMM_PROGRAM = new PublicKey('DRayAUgENGQBKVaX8owNhgzkEDyoHTGVEGHVJT1E9pfH');
export const MEMO_PROGRAM = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
export const DEVNET_GENESIS = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
export const MAX_U64 = (1n << 64n) - 1n;
export const DEFAULT_KEY = PublicKey.default;

type Atoms = bigint;
export type VaultState = {
  admin: PublicKey;
  mint: PublicKey;
  pairMint: PublicKey;
  pool: PublicKey;
  positionMint: PublicKey;
  assets: Atoms;
  fees0: Atoms;
  fees1: Atoms;
  paused: boolean;
  inMarket: boolean;
};

export function devnetConnection(rpc = 'https://api.devnet.solana.com') {
  const endpoint = new URL(rpc);
  if (endpoint.protocol !== 'https:') throw new Error('Devnet RPC должен использовать HTTPS.');
  return new Connection(endpoint.href, 'confirmed');
}

export async function assertDevnet(connection: Connection) {
  if (await connection.getGenesisHash() !== DEVNET_GENESIS) {
    throw new Error('RPC должен указывать на Solana Devnet.');
  }
}

export function bytes(kind: 'global' | 'account' | 'event', name: string) {
  return Buffer.from(sha256.arrayBuffer(`${kind}:${name}`)).subarray(0, 8);
}

export const rw = (pubkey: PublicKey, isSigner = false): AccountMeta => ({pubkey, isSigner, isWritable: true});
export const ro = (pubkey: PublicKey, isSigner = false): AccountMeta => ({pubkey, isSigner, isWritable: false});

export function ix(name: string, keys: AccountMeta[], args: Buffer[] = []) {
  return new TransactionInstruction({programId: VAULT_PROGRAM, keys, data: Buffer.concat([bytes('global', name), ...args])});
}

export function u64(value: bigint) {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(value);
  return b;
}

export function u128(value: bigint) {
  return Buffer.concat([u64(value & MAX_U64), u64(value >> 64n)]);
}

export function i32(value: number) {
  const b = Buffer.alloc(4);
  b.writeInt32LE(value);
  return b;
}

export function ata(mint: PublicKey, owner: PublicKey, tokenProgram = TOKEN_PROGRAM_ID) {
  return getAssociatedTokenAddressSync(mint, owner, true, tokenProgram);
}

export function vaultAddress(admin: PublicKey, mint: PublicKey) {
  return PublicKey.findProgramAddressSync([Buffer.from('vault'), admin.toBuffer(), mint.toBuffer()], VAULT_PROGRAM)[0];
}

export function shareMintAddress(vault: PublicKey) {
  return PublicKey.findProgramAddressSync([Buffer.from('shares'), vault.toBuffer()], VAULT_PROGRAM)[0];
}

export function cardAddress(vault: PublicKey, user: PublicKey) {
  return PublicKey.findProgramAddressSync([Buffer.from('card'), vault.toBuffer(), user.toBuffer()], VAULT_PROGRAM)[0];
}

export function initializeIx(admin: PublicKey, mint: PublicKey) {
  const vault = vaultAddress(admin, mint);
  return ix('initialize', [
    rw(admin, true), ro(mint), rw(vault), rw(ata(mint, vault)), rw(shareMintAddress(vault)),
    ro(TOKEN_PROGRAM_ID), ro(ASSOCIATED_TOKEN_PROGRAM_ID), ro(SystemProgram.programId),
  ]);
}

export function cardInstructions(vault: PublicKey, user: PublicKey) {
  const shareMint = shareMintAddress(vault);
  return [
    createAssociatedTokenAccountIdempotentInstruction(user, ata(shareMint, user), user, shareMint),
    ix('create_card', [rw(user, true), ro(vault), rw(cardAddress(vault, user)), ro(SystemProgram.programId)]),
  ];
}

export function depositInstructions(vault: PublicKey, state: VaultState, user: PublicKey, amount: Atoms, minShares: Atoms) {
  const {admin, mint} = state;
  const shareMint = shareMintAddress(vault);
  const feeWallet = ata(mint, admin);
  return [
    createAssociatedTokenAccountIdempotentInstruction(user, feeWallet, admin, mint),
    createAssociatedTokenAccountIdempotentInstruction(user, ata(shareMint, user), user, shareMint),
    ix('deposit', [
      ro(user, true), rw(vault), ro(mint), ro(cardAddress(vault, user)), rw(ata(mint, vault)),
      rw(ata(mint, user)), rw(feeWallet), rw(shareMint), rw(ata(shareMint, user)), ro(TOKEN_PROGRAM_ID),
    ], [u64(amount), u64(minShares)]),
  ];
}

export function withdrawInstructions(vault: PublicKey, mint: PublicKey, user: PublicKey, minAssets: Atoms, shares?: Atoms) {
  const userAsset = ata(mint, user);
  const shareMint = shareMintAddress(vault);
  return [
    createAssociatedTokenAccountIdempotentInstruction(user, userAsset, user, mint),
    ix(shares === undefined ? 'withdraw_all' : 'withdraw', [
      rw(user, true), rw(vault), ro(mint), rw(cardAddress(vault, user)), rw(ata(mint, vault)), rw(userAsset),
      rw(shareMint), rw(ata(shareMint, user)), ro(TOKEN_PROGRAM_ID),
    ], shares === undefined ? [u64(minAssets)] : [u64(shares), u64(minAssets)]),
  ];
}

export function closeCardIx(vault: PublicKey, user: PublicKey) {
  const shareMint = shareMintAddress(vault);
  return ix('close_card', [rw(user, true), ro(vault), rw(cardAddress(vault, user)), ro(shareMint), ro(ata(shareMint, user))]);
}

export function pauseIx(vault: PublicKey, admin: PublicKey, paused: boolean) {
  return ix('set_paused', [ro(admin, true), rw(vault)], [Buffer.from([Number(paused)])]);
}

export function syncIx(vault: PublicKey, state: VaultState) {
  return ix('sync_vault', [ro(state.admin, true), rw(vault), ro(ata(state.mint, vault)), ro(ata(state.pairMint, vault))]);
}

export async function readVault(connection: Connection, vault: PublicKey): Promise<VaultState> {
  const account = await connection.getAccountInfo(vault, 'confirmed');
  if (!account || !account.owner.equals(VAULT_PROGRAM) || account.data.length < 211 ||
      !account.data.subarray(0, 8).equals(bytes('account', 'Vault'))) {
    throw new Error('Vault ANTIMATTER по этому адресу пока не создан.');
  }
  const data = account.data;
  const key = (offset: number) => new PublicKey(data.subarray(offset, offset + 32));
  const large = (offset: number) => data.readBigUInt64LE(offset) | (data.readBigUInt64LE(offset + 8) << 64n);
  const admin = key(8);
  const mint = key(40);
  if (!vaultAddress(admin, mint).equals(vault)) throw new Error('Адрес Vault не совпадает с его PDA.');
  return {
    admin, mint, pairMint: key(72), pool: key(104), positionMint: key(136), assets: data.readBigUInt64LE(168),
    fees0: large(176), fees1: large(192), paused: data[208] === 1, inMarket: data[209] === 1,
  };
}

export async function snapshot(connection: Connection, vault: PublicKey, user?: PublicKey) {
  const state = await readVault(connection, vault);
  const shares = shareMintAddress(vault);
  const shareMint = await getMint(connection, shares, 'confirmed');
  const personal = user ? await connection.getMultipleAccountsInfo(
    [user, cardAddress(vault, user), ata(state.mint, user), ata(shares, user)], 'confirmed',
  ) : [];
  const [wallet, card, assets, receipts] = personal;
  return {
    ...state, supply: shareMint.supply, decimals: shareMint.decimals,
    lamports: wallet?.lamports ?? 0, card: card?.owner.equals(VAULT_PROGRAM) ?? false,
    userAssets: user && assets ? unpackAccount(ata(state.mint, user), assets).amount : 0n,
    userShares: user && receipts ? unpackAccount(ata(shares, user), receipts).amount : 0n,
  };
}

export async function submit(
  connection: Connection,
  payer: PublicKey,
  instructions: TransactionInstruction[],
  sign: (transaction: Transaction) => Promise<Transaction>,
  extra: Signer[] = [],
) {
  const block = await connection.getLatestBlockhash('confirmed');
  const transaction = new Transaction({feePayer: payer, blockhash: block.blockhash, lastValidBlockHeight: block.lastValidBlockHeight});
  transaction.add(...instructions);
  if (extra.length) transaction.partialSign(...extra);
  const signed = await sign(transaction);
  const signature = await connection.sendRawTransaction(signed.serialize(), {preflightCommitment: 'confirmed'});
  const result = await connection.confirmTransaction({...block, signature}, 'confirmed');
  if (result.value.err) throw new Error(`Транзакция отклонена: ${JSON.stringify(result.value.err)}`);
  return signature;
}

export const nftAta = (mint: PublicKey, owner: PublicKey) => ata(mint, owner, TOKEN_2022_PROGRAM_ID);
export const explorer = (kind: 'address' | 'tx', value: string | PublicKey) =>
  `https://explorer.solana.com/${kind}/${value}?cluster=devnet`;
