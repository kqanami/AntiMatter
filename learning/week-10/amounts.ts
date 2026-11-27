const U64_MAX = (1n << 64n) - 1n;

export function parseUnits(raw: string, decimals: number) {
  const text = raw.trim().replace(',', '.');
  if (!/^\d+(?:\.\d+)?$/.test(text)) throw new Error('Введите положительное число.');
  const [whole, fraction = ''] = text.split('.');
  if (fraction.length > decimals || whole.length > 20) throw new Error('Число выходит за допустимую точность.');
  const value = BigInt(whole) * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, '0') || '0');
  if (value === 0n || value > U64_MAX) throw new Error('Сумма выходит за допустимый диапазон.');
  return value;
}

export function formatUnits(value: bigint, decimals: number) {
  const text = value.toString().padStart(decimals + 1, '0');
  if (!decimals) return text;
  const fraction = text.slice(-decimals).replace(/0+$/, '');
  return text.slice(0, -decimals) + (fraction ? `.${fraction}` : '');
}

export function quoteDeposit(amount: bigint, decimals: number, assets: bigint, supply: bigint) {
  if (amount < 10n ** BigInt(decimals)) throw new Error('Минимальный депозит — 1 TOKEN_A.');
  const fee = amount / 100n;
  const net = amount - fee;
  const shares = !supply ? net : assets ? net * supply / assets : 0n;
  if (!shares || shares > U64_MAX) throw new Error('Сумма не даёт допустимого количества shares.');
  return {fee, net, shares};
}

export function quoteWithdraw(shares: bigint, assets: bigint, supply: bigint) {
  if (shares <= 0n || shares > supply) throw new Error('Нужны доступные shares.');
  const received = shares * assets / supply;
  if (!received) throw new Error('После округления сумма вывода равна нулю.');
  return received;
}
