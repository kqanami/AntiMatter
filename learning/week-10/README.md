# Неделя 10. Вывод через CPI

`withdraw` сжигает указанное количество shares через SPL Token Program и переводит TOKEN_A из Vault на ATA пользователя. `withdraw_all` читает остаток долей в момент исполнения. Если остаток в ATA становится нулевым, программа закрывает карточку и возвращает её ренту владельцу. Пустую карточку можно закрыть отдельно.

Пользователь подписывает сжигание, а Vault подписывает перевод через seeds PDA. Сумма равна `floor(shares × учтённые активы / supply)`. При выводе всех выпущенных долей последний пользователь получает все учтённые активы.

- [Формулы и преобразование сумм для клиента](amounts.ts)
- [Проверка депозита и вывода реальными инструкциями в LiteSVM](verify-local.ts)
- [Условие курса и пример](https://github.com/0xnurda/vault-dev/commit/cac7593)

Подтверждены [вывод 20 shares](https://explorer.solana.com/tx/2uijbwRYPksxnDMExD2YBPRn4rQ6icuj1wCZ5nC4tNTV799PNSvPyFPi5pcm82TKLaYr7nQ4Uxg4tHJnNPWAMy74?cluster=devnet) и [полный вывод третьего пользователя](https://explorer.solana.com/tx/5x74ikw123aXhD6tdaXnxpEu8Dqs4Xksk1fuvzbEaPovVsdb1yGYsSJstZHq3U8kPmQMfs2oMzZQbY1m8Zfn6TGT?cluster=devnet). После полного вывода RPC подтвердил, что PDA карточки закрыт.
