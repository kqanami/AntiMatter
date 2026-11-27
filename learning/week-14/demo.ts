import {Keypair, PublicKey, SystemProgram} from '@solana/web3.js';
import {
  MINT_SIZE, TOKEN_PROGRAM_ID, createInitializeMint2Instruction, createAssociatedTokenAccountIdempotentInstruction,
  createMintToInstruction, getMint,
} from '@solana/spl-token';
import {ata, VAULT_PROGRAM, explorer, initializeIx, readVault, vaultAddress} from '../week-09/client';
import {parseUnits} from '../week-10/amounts';
import {cliContext, readJson, saveJson} from '../week-11/devnet';
import {DECIMALS} from '../week-11/pool';

const path = '.devnet/vault-demo.json';
type Demo = {vault: string; mint: string; admin: string; signature: string};
const [action, arg, amount = '1000'] = process.argv.slice(2);
if (action !== 'setup' && action !== 'faucet') throw new Error('pnpm vault:demo setup [TOKEN_A] | faucet <кошелёк> [сумма]');
const {connection, wallet, send} = await cliContext();
const owner = wallet.publicKey;
if (!(await connection.getAccountInfo(VAULT_PROGRAM, 'confirmed'))?.executable) {
  throw new Error(`Программа ${VAULT_PROGRAM} ещё не развёрнута в Devnet.`);
}

if (action === 'setup') {
  const local = await readJson<Demo>(path);
  if (!arg && local && local.admin !== owner.toBase58()) throw new Error('Сохранённое демо относится к другому кошельку.');
  const mintKey = arg ?? local?.mint;
  const newMint = mintKey ? undefined : Keypair.generate();
  const mint = mintKey ? new PublicKey(mintKey) : newMint!.publicKey;
  const vault = vaultAddress(owner, mint);
  const ix = [];
  if (newMint) {
    ix.push(
      SystemProgram.createAccount({
        fromPubkey: owner, newAccountPubkey: mint, space: MINT_SIZE, programId: TOKEN_PROGRAM_ID,
        lamports: await connection.getMinimumBalanceForRentExemption(MINT_SIZE),
      }),
      createInitializeMint2Instruction(mint, DECIMALS, owner, null),
    );
  }
  const existing = await connection.getAccountInfo(vault, 'confirmed');
  if (existing) await readVault(connection, vault);
  const signature = existing
    ? local?.vault === vault.toBase58() ? local.signature : (await connection.getSignaturesForAddress(vault, {limit: 1}))[0]?.signature
    : await send([...ix, initializeIx(owner, mint)], newMint ? [newMint] : []);
  const config = {vault: vault.toBase58(), mint: mint.toBase58(), admin: owner.toBase58(), signature};
  await saveJson(path, config);
  console.log(JSON.stringify({...config, explorer: explorer('address', vault), page: `/vault.html?vault=${vault}`}, null, 2));
} else {
  if (!arg) throw new Error('Укажите публичный адрес кошелька получателя.');
  const demo = await readJson<Demo>(path);
  if (!demo) throw new Error('Сначала запустите настройку демо.');
  const mint = new PublicKey(demo.mint);
  const recipient = new PublicKey(arg);
  const info = await getMint(connection, mint, 'confirmed');
  if (!info.mintAuthority?.equals(owner)) throw new Error('Только mint authority тестового токена может выдать TOKEN_A.');
  const units = parseUnits(amount, info.decimals);
  const tokenAccount = ata(mint, recipient);
  const instructions = [
    createAssociatedTokenAccountIdempotentInstruction(owner, tokenAccount, recipient, mint),
    createMintToInstruction(mint, tokenAccount, owner, units),
  ];
  const balance = await connection.getBalance(recipient, 'confirmed');
  if (balance < 10_000_000) {
    instructions.push(SystemProgram.transfer({fromPubkey: owner, toPubkey: recipient, lamports: 20_000_000 - balance}));
  }
  const signature = await send(instructions);
  console.log(JSON.stringify({recipient: arg, mint: demo.mint, amount, signature, explorer: explorer('tx', signature)}, null, 2));
}
