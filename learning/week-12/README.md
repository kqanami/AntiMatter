# Неделя 12. Обмен через Raydium CPI

Администратор один раз привязывает пул к Vault. Для обмена клиент получает свежую котировку из RPC через Raydium SDK, выставляет нижний предел выхода и добавляет нужные tick arrays. Программа сверяет пару токенов и хранилища пула и вызывает `swap_v2` с подписью Vault PDA.

Обмен A → B ограничен 50% текущего ликвидного остатка A. После любого обмена включается режим «В рынке», в котором нельзя внести активы или вывести доли. Команда `exit` обменивает весь B на A и сразу синхронизирует Vault одной транзакцией. Контракт проверяет, что B исчерпан и позиция закрыта.

```bash
pnpm vault:market bind <VAULT> <TOKEN_B_MINT> <POOL>
pnpm vault:market swap <VAULT> a-to-b 1000000 1
pnpm vault:market exit <VAULT> 1
```

Пример обмена передаёт 1 TOKEN_A при 6 знаках и допускает проскальзывание до 1%.

- [Котировка и сборка инструкции](swap.ts)
- [Условие курса и пример](https://github.com/0xnurda/vault-dev/commit/26ac3a6)

В Devnet подтверждены [обмен 120 TOKEN_A на TOKEN_B](https://explorer.solana.com/tx/2Pexxc5uNjNTdktNs68b5im9QkFgAT4W61Y9MA7CaVTau7UqNX6csM6QXCACRcyvFj5FP8asQG39MnuuTJkG3XVW?cluster=devnet) и [обратный обмен с синхронизацией](https://explorer.solana.com/tx/d4Hme6uy7kBk1HktYv68Agid9HHXBwKX9ThnnH5XzbVqFXYdCRPjULFuAnnSeUNRHRMKimoW2xZrGv4Do8hSV4f?cluster=devnet). После второй транзакции Vault вернулся в обычный режим.
