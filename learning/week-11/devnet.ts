import {readFile, mkdir, writeFile, rename} from 'node:fs/promises';
import {dirname} from 'node:path';
import {Keypair, Transaction} from '@solana/web3.js';
import {Raydium, DEV_API_URLS} from '@raydium-io/raydium-sdk-v2';
import {assertDevnet, devnetConnection, submit} from '../week-09/client';

export async function cliContext() {
  const connection = devnetConnection(process.env.DEVNET_RPC);
  await assertDevnet(connection);
  const walletPath = process.env.VAULT_WALLET ?? '.devnet/vault-wallet.json';
  const wallet = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(await readFile(walletPath, 'utf8'))));
  const sign = async (transaction: Transaction) => {
    transaction.partialSign(wallet);
    return transaction;
  };
  return {connection, wallet, send: (instructions: Parameters<typeof submit>[2], extra?: Keypair[]) =>
    submit(connection, wallet.publicKey, instructions, sign, extra)};
}

export function raydiumClient(connection: ReturnType<typeof devnetConnection>, owner?: Keypair) {
  return Raydium.load({
    owner, connection, cluster: 'devnet', urlConfigs: DEV_API_URLS,
    disableFeatureCheck: true, disableLoadToken: true, blockhashCommitment: 'confirmed',
  });
}

export async function readJson<T>(path: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

export async function saveJson(path: string, value: unknown) {
  await mkdir(dirname(path), {recursive: true});
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', {flag: 'wx'});
  await rename(temporary, path);
}
