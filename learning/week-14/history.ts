import {Buffer} from 'buffer';
import {Connection, PublicKey} from '@solana/web3.js';
import {VAULT_PROGRAM, bytes, cardAddress} from '../week-09/client';

export type Activity = {kind: 'deposit' | 'withdraw'; assets: bigint; shares: bigint; fee: bigint; signature: string; time: number | null};

export function activityFromLogs(logs: string[], card: PublicKey) {
  const invocation: string[] = [];
  const activity: Omit<Activity, 'signature' | 'time'>[] = [];
  for (const line of logs) {
    const called = /^Program (\w+) invoke \[\d+\]$/.exec(line);
    if (called) invocation.push(called[1]);
    if (/^Program \w+ (success|failed:)/.test(line)) invocation.pop();
    if (invocation.at(-1) !== VAULT_PROGRAM.toBase58() || !line.startsWith('Program data: ')) continue;
    const data = Buffer.from(line.slice('Program data: '.length), 'base64');
    if (data.length !== 65 || !data.subarray(0, 8).equals(bytes('event', 'VaultActivity')) ||
        !data.subarray(8, 40).equals(card.toBuffer()) || data[40] > 1) continue;
    activity.push({
      kind: data[40] === 0 ? 'deposit' : 'withdraw',
      assets: data.readBigUInt64LE(41), shares: data.readBigUInt64LE(49), fee: data.readBigUInt64LE(57),
    });
  }
  return activity;
}

export async function history(connection: Connection, vault: PublicKey, user: PublicKey): Promise<Activity[]> {
  const card = cardAddress(vault, user);
  const signatures = (await connection.getSignaturesForAddress(card, {limit: 15}, 'confirmed')).filter(row => !row.err);
  const activity: Activity[] = [];
  for (let offset = 0; offset < signatures.length; offset += 4) {
    const batch = signatures.slice(offset, offset + 4);
    for (let attempt = 0; ; attempt++) {
      try {
        const txs = await connection.getTransactions(batch.map(row => row.signature),
          {maxSupportedTransactionVersion: 0, commitment: 'confirmed'});
        txs.forEach((tx, i) => {
          if (!tx?.meta || tx.meta.err) return;
          for (const row of activityFromLogs(tx.meta.logMessages ?? [], card)) {
            activity.push({...row, signature: batch[i].signature, time: batch[i].blockTime ?? null});
          }
        });
        break;
      } catch (cause) {
        const rateLimited = (cause as {code?: number})?.code === 429 || /429|rate limit/i.test(String(cause));
        if (!rateLimited || attempt === 3) throw cause;
        await new Promise(resolve => setTimeout(resolve, 1000 * 2 ** attempt));
      }
    }
  }
  return activity;
}
