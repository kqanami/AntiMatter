import {ComputeBudgetProgram, PublicKey, type Keypair} from '@solana/web3.js';
import {DEFAULT_KEY, MAX_U64, VAULT_PROGRAM, explorer, pauseIx, readVault, syncIx, u128, u64} from '../week-09/client';
import {cliContext} from '../week-11/devnet';
import {bindPoolIx, quoteSwap} from '../week-12/swap';
import {buildOpenPosition, buildPositionAction} from './position';

const [action, vaultKey, ...args] = process.argv.slice(2);
if (!action || !vaultKey) throw new Error('pnpm vault:market <bind|swap|exit|open|increase|collect|close|sync|pause|resume> <VAULT> [...args]');
const {connection, wallet, send} = await cliContext();
const vault = new PublicKey(vaultKey);
const state = await readVault(connection, vault);
if (!state.admin.equals(wallet.publicKey)) throw new Error('Кошелёк не является администратором Vault.');
const number = (index: number, positive = false, max = MAX_U64) => {
  const raw = args[index] ?? '';
  if (!/^\d{1,39}$/.test(raw)) throw new Error(`Нужен целочисленный параметр №${index + 1} в базовых единицах.`);
  const value = BigInt(raw);
  if (value > max || (positive && !value)) throw new Error('Число выходит за допустимый диапазон.');
  return value;
};
const tick = (index: number) => {
  if (!/^-?\d{1,6}$/.test(args[index] ?? '')) throw new Error('Введите целый индекс тика.');
  return Number(args[index]);
};
const liquidity = (index: number) => number(index, true, (1n << 128n) - 1n);
const instructions = [ComputeBudgetProgram.setComputeUnitLimit({units: 1_100_000})];
const signers: Keypair[] = [];
if (action === 'bind') {
  instructions.push(bindPoolIx(vault, state, new PublicKey(args[0]), new PublicKey(args[1])));
} else if (action === 'swap' || action === 'exit') {
  if (action === 'swap' && !['a-to-b', 'b-to-a'].includes(args[0])) throw new Error('Направление: a-to-b или b-to-a.');
  if (action === 'exit' && !state.positionMint.equals(DEFAULT_KEY)) throw new Error('Сначала закройте позицию.');
  const quote = await quoteSwap(
    connection, vault, state, action === 'exit' ? MAX_U64 : number(1, true),
    action === 'swap' && args[0] === 'a-to-b', Number((action === 'exit' ? args[0] : args[2]) ?? '1'),
  );
  instructions.push(quote.instruction);
  if (action === 'exit') instructions.push(syncIx(vault, state));
} else if (action === 'open') {
  const {instruction, mint} = await buildOpenPosition(connection, vault, state, tick(0), tick(1), liquidity(2), number(3), number(4));
  instructions.push(instruction);
  signers.push(mint);
} else if (action === 'increase' || action === 'collect' || action === 'close') {
  const keys = action === 'increase' ? [u128(liquidity(0)), u64(number(1)), u64(number(2))]
    : action === 'close' ? [u64(number(0)), u64(number(1))] : [];
  const method = action === 'increase' ? 'increase_liquidity' : action === 'collect' ? 'collect_fees' : 'close_position';
  instructions.push(await buildPositionAction(connection, vault, state, method, keys));
} else if (action === 'sync') {
  instructions.push(syncIx(vault, state));
} else if (action === 'pause' || action === 'resume') {
  instructions.push(pauseIx(vault, state.admin, action === 'pause'));
} else {
  throw new Error(`Неизвестная команда: ${action}`);
}
const signature = await send(instructions, signers);
console.log(JSON.stringify({program: VAULT_PROGRAM.toBase58(), vault: vault.toBase58(), action, signature, explorer: explorer('tx', signature)}, null, 2));
