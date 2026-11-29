// Клиент Raydium SDK без зависимостей от Node: используется и в CLI, и в браузере (vault.html).
import {Raydium, DEV_API_URLS} from '@raydium-io/raydium-sdk-v2';
import type {Connection, Keypair} from '@solana/web3.js';

export function raydiumClient(connection: Connection, owner?: Keypair) {
  return Raydium.load({
    owner, connection, cluster: 'devnet', urlConfigs: DEV_API_URLS,
    disableFeatureCheck: true, disableLoadToken: true, blockhashCommitment: 'confirmed',
  });
}
