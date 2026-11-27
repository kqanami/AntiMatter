# Неделя 13. Позиция концентрированной ликвидности

Vault открывает одну позицию в диапазоне тиков и владеет её NFT Token-2022. При открытии программа выдаёт администратору временный SPL approve на максимальные суммы, вызывает Raydium и снимает approve в той же транзакции. Долить ликвидность, забрать комиссии или закрыть позицию может только администратор.

```bash
pnpm vault:market open <VAULT> <LOWER_TICK> <UPPER_TICK> <LIQUIDITY> <MAX_0> <MAX_1>
pnpm vault:market increase <VAULT> <LIQUIDITY> <MAX_0> <MAX_1>
pnpm vault:market collect <VAULT>
pnpm vault:market close <VAULT> <MIN_0> <MIN_1>
pnpm vault:market exit <VAULT> 1
```

Тики должны быть кратны шагу пула. `MAX_0` и `MAX_1` задаются в базовых единицах в порядке mint пула. `collect` сохраняет ликвидность и увеличивает два накопительных счётчика комиссий. При закрытии остаток комиссий учитывается отдельно от возвращённой ликвидности. Рента закрытой позиции возвращается тому же администратору.

- [Адреса позиции, NFT и tick arrays](position.ts)
- [CLI администратора](market-cli.ts)
- [Условие курса и пример](https://github.com/0xnurda/vault-dev/commit/26ac3a6)

В Devnet подтверждены открытие и пополнение позиции, сбор 2 377 базовых единиц комиссии token_0, закрытие позиции и возврат активов. Подписи всех действий и порядок mint можно сверить в [отчёте Devnet](../../verification/vault-devnet.json).
