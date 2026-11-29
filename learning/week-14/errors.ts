// Понятные сообщения об ошибках для интерфейса Vault.
// Anchor пишет в логи «Error Code: <Имя>». Имена ошибок программы Vault и Raydium CLMM переводим на русский.

const MESSAGES: Record<string, string> = {
  // программа Vault (learning/week-09/programs/antimatter_vault/src/lib.rs, VaultError)
  MinimumDeposit: 'Минимальный депозит — один целый токен.',
  Paused: 'Администратор приостановил депозиты.',
  InMarket: 'Средства Vault сейчас в рынке: внесение и вывод возобновятся после выхода из рынка.',
  ZeroAmount: 'Сумма должна быть больше нуля.',
  Empty: 'В Vault нет активов или долей для этой операции.',
  Dust: 'Сумма слишком мала: результат округляется до нуля.',
  Overflow: 'Слишком большое число.',
  Slippage: 'Результат меньше допустимого минимума (проскальзывание). Обновите расчёт и повторите.',
  InsufficientShares: 'Недостаточно shares, или в карточке ещё остались доли.',
  InsufficientAssets: 'Недостаточно токенов на кошельке.',
  WrongPool: 'Пул, mint или хранилище не соответствуют Vault.',
  PoolBound: 'Пул уже привязан.',
  SwapLimit: 'За один обмен можно потратить не больше половины TOKEN_A Vault.',
  PositionOpen: 'Позиция уже открыта.',
  WrongPosition: 'Позиция не найдена или принадлежит другому Vault.',
  InvalidPosition: 'Неверный диапазон или ликвидность позиции.',
  PairBalance: 'Сначала обменяйте весь TOKEN_B обратно в TOKEN_A.',
  // Raydium CLMM
  TooLittleOutputReceived: 'Пул отдал бы меньше минимума — обмен отменён (защита от проскальзывания).',
  TooMuchInputPaid: 'Пул потребовал бы больше максимума — операция отменена.',
  PriceSlippageCheck: 'Цена сдвинулась сильнее допустимого — операция отменена.',
  SqrtPriceLimitOverflow: 'Цена вышла за допустимую границу.',
  // Anchor
  ConstraintHasOne: 'Эта операция доступна только администратору Vault.',
  AccountNotInitialized: 'Нужный аккаунт ещё не создан.',
};

export function humanError(cause: unknown): string {
  const text = cause instanceof Error ? cause.message : String(cause);
  const logs: string[] = (cause as {logs?: string[]})?.logs ?? [];
  if (/reject|declin|отклон/i.test(text)) return 'Подпись отменена в кошельке.';
  if (/insufficient lamports|insufficient funds for fee|Attempt to debit an account but found no record/i.test(text + logs.join('\n'))) {
    return 'Недостаточно SOL для комиссии сети. Пополните кошелёк на faucet.solana.com (Devnet).';
  }
  if (/blockhash not found|block height exceeded/i.test(text)) return 'Транзакция устарела, пока ждала подписи. Повторите.';
  if (/429|Too Many Requests/i.test(text)) return 'Публичный RPC Devnet перегружен. Повторите через несколько секунд.';
  for (const line of [...logs, text]) {
    const code = /Error Code: (\w+)/.exec(line)?.[1];
    if (code && MESSAGES[code]) return MESSAGES[code];
  }
  const anchorMessage = logs.find(line => line.includes('Error Message:'))?.split('Error Message: ')[1];
  return anchorMessage ?? text;
}
