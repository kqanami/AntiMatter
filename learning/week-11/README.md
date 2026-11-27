# Неделя 11. Свои токены и пул Raydium CLMM

`pnpm vault:pool` создаёт TOKEN_A и TOKEN_B с 6 десятичными знаками, выпускает по 1 000 000 тестовых единиц на кошелёк и создаёт пул по цене 1:1. Скрипт проверяет genesis hash Devnet, владельца конфигурации, шаг тика 60, комиссию 0,25% и минимальный баланс для ренты. Кошелёк берётся из `VAULT_WALLET` или `.devnet/vault-wallet.json`.

- [Создание токенов и пула](create-pool.ts)
- [Параметры пула и расчёт бюджета](pool.ts)
- [Условие курса и пример](https://github.com/0xnurda/vault-dev/commit/fe2adcf)

После подтверждения в `.devnet/vault-pool.json` появляются два mint, адрес пула, подпись и ссылка Explorer. Повторный запуск проверяет уже созданный пул. Команда `pnpm vault:seed` вносит стартовую ликвидность с кошелька создателя пула и сохраняет адрес позиции. Проверка в LiteSVM также вносит ликвидность перед тестом недели 12.

Пул `F8uhLqaX37ufap4or3JsWLzdwjmmMStkgtdaRwsqk9tG` создан в Devnet и принадлежит Raydium CLMM. Выпуск пары, создание пула и ввод стартовой ликвидности подтверждены в [Explorer](https://explorer.solana.com/address/F8uhLqaX37ufap4or3JsWLzdwjmmMStkgtdaRwsqk9tG?cluster=devnet) и [отчёте](../../verification/vault-devnet.json).
