# Неделя 14. ANTIMATTER Vault: продукт

Liquidity Vault с веб-интерфейсом (вариант А методички). Пользователь вносит тестовый TOKEN_A и получает shares, то есть долю в общем котле. Администратор управляет средствами через Raydium CLMM: меняет токены и ставит их в позицию с концентрированной ликвидностью, где они зарабатывают комиссии. Пользователь в любой момент вне рынка может вернуть shares и забрать свою долю.

Страница: `/vault.html` ([как запустить](#как-запустить)). Публикация на GitHub Pages: `https://kqanami.github.io/AntiMatter/vault.html` (после включения Pages, см. ниже).

## Что умеет интерфейс

Дизайн в стиле приложения ANTIMATTER: графит, серебро, шрифт Manrope. Орб в центре показывает цену доли, а кольцо вокруг него — долю пользователя в котле. Каждая транзакция сопровождается статусом «подтвердите в кошельке → отправка → подтверждено ↗». Ошибки программы Vault и Raydium переведены на понятный русский ([errors.ts](errors.ts)). Вёрстка адаптивная, анимации отключаются при `prefers-reduced-motion`.

**Пользователь** (Phantom или Solflare в режиме Solana Devnet):

- подключить кошелёк, увидеть SOL, TOKEN_A, свои shares и их стоимость в TOKEN_A;
- увидеть состояние Vault: сколько учтено TOKEN_A, сколько выпущено shares, цену доли и режим;
- создать карточку, **внести** TOKEN_A (с расчётом долей и комиссии 1% до подписи), **вывести** часть или все shares;
- после каждой операции получить ссылку на транзакцию в Explorer. Интерфейс обновляется сам через `onAccountChange`, история депозитов и выводов читается из событий программы.

**Администратор** (кнопки видны только кошельку `vault.admin`, файлы [AdminPanel.tsx](AdminPanel.tsx) и [admin.ts](admin.ts)):

| Действие | Что происходит |
| --- | --- |
| Привязать пул | `bind_pool`: свой CLMM-пул Raydium и второе хранилище TOKEN_B |
| Обмен A → B / B → A | котировка Raydium SDK, минимум = ожидаемое − N% (slippage), `swap` через CPI. За один обмен не больше 50% TOKEN_A |
| Сбалансировать A/B | считает, сколько обменять, чтобы пропорция токенов подошла к диапазону, и подставляет сумму в форму обмена |
| Открыть позицию | диапазон ±N% от текущей цены (пресеты ±3/5/7/10%, выровнен по шагу тика), ликвидность из 97% балансов Vault. Шкала показывает диапазон и текущую цену. NFT позиции принадлежит PDA Vault |
| Собрать комиссии | `collect_fees`, счётчики комиссий видны в панели |
| Закрыть позицию | `close_position` с минимумом каждого токена (ожидаемое − N%) |
| Выйти из рынка | весь TOKEN_B → TOKEN_A + `sync_vault` одной транзакцией. После этого пользователи снова вносят и выводят |
| Пауза депозитов | `set_paused` |

Тяжёлый Raydium SDK загружается только для администратора (`React.lazy`), поэтому пользователь скачивает около 18 КБ кода страницы.

## Адреса в Devnet

| Что | Адрес |
| --- | --- |
| Программа Vault | [`BgzUDc8xCwHtHGjFh7WApEmN3MGB8ECAiWSjqWauMxKy`](https://explorer.solana.com/address/BgzUDc8xCwHtHGjFh7WApEmN3MGB8ECAiWSjqWauMxKy?cluster=devnet) |
| Демо-Vault (открывается по умолчанию) | [`A3ryVyLWbjSpcEtCajscu8q74HeSSg3z5EiM2oUZmXs5`](https://explorer.solana.com/address/A3ryVyLWbjSpcEtCajscu8q74HeSSg3z5EiM2oUZmXs5?cluster=devnet) |
| Пул Raydium CLMM демо-Vault | [`F8uhLqaX37ufap4or3JsWLzdwjmmMStkgtdaRwsqk9tG`](https://explorer.solana.com/address/F8uhLqaX37ufap4or3JsWLzdwjmmMStkgtdaRwsqk9tG?cluster=devnet) |
| TOKEN_A / TOKEN_B | [`CYiT…qGQy`](https://explorer.solana.com/address/CYiTowQS7fps8fmmiez81Xod1vVNtoS8mgSuQKD5qGQy?cluster=devnet) / [`GJhv…yk2T`](https://explorer.solana.com/address/GJhv8d2aL9vAUD32b56rqsSrhGcT6JBfXQEAUW7Uyk2T?cluster=devnet) |
| Тестовый Vault, проверка CLI-скриптом | [`D2uGMtZv1YxwL49dvX4n2L9gVAS6uTn8W53K8W8enmzd`](https://explorer.solana.com/address/D2uGMtZv1YxwL49dvX4n2L9gVAS6uTn8W53K8W8enmzd?cluster=devnet) |
| Тестовый Vault, проверка через кнопки интерфейса | [`Ec29bCHxSkpNj6DCjTDkU2ChKpksYkmNyUPRXpRWT5NU`](https://explorer.solana.com/address/Ec29bCHxSkpNj6DCjTDkU2ChKpksYkmNyUPRXpRWT5NU?cluster=devnet) |
| Тестовый пул Raydium CLMM | [`6Rrdr9V4YUUb22HosDAvKhHHGfnNEX6dXhxBKJ3vjdVJ`](https://explorer.solana.com/address/6Rrdr9V4YUUb22HosDAvKhHHGfnNEX6dXhxBKJ3vjdVJ?cluster=devnet) |
| Raydium CLMM (devnet) | `DRayAUgENGQBKVaX8owNhgzkEDyoHTGVEGHVJT1E9pfH` |

Транзакции недель 9–13 собраны в [отчёте Devnet](../../verification/vault-devnet.json), проверка панели администратора — в [vault-admin-devnet.json](../../verification/vault-admin-devnet.json).

## Схема аккаунтов

```mermaid
flowchart TB
    user(["Пользователь"]) -- "create_card · deposit · withdraw" --> program
    admin(["Администратор"]) -- "bind_pool · swap · open/collect/close · sync" --> program
    program["Программа Vault<br/>BgzU…MxKy"]
    subgraph pdas ["Аккаунты Vault"]
        vault["Vault PDA<br/>[vault, admin, mint_a]<br/>админ, пул, позиция, учёт, режим"]
        shares["Share-mint PDA<br/>[shares, vault]<br/>mint authority = Vault"]
        card["Карточка PDA<br/>[card, vault, user]"]
        custodyA["ATA TOKEN_A Vault"]
        custodyB["ATA TOKEN_B Vault"]
        nft["NFT позиции (Token-2022)<br/>ATA Vault"]
    end
    program --- vault
    vault -- "подписывает seeds" --> shares & custodyA & custodyB & nft
    program -- "CPI swap_v2, open/decrease/close" --> raydium["Raydium CLMM"]
```

| Аккаунт | Seeds / адрес | Владелец | Что хранит |
| --- | --- | --- | --- |
| Vault | `["vault", admin, mint_a]` | программа Vault | администратор, TOKEN_A/B, пул, NFT позиции, учтённые активы, комиссии, пауза, «в рынке» |
| Share-mint | `["shares", vault]` | Token Program | выпуск долей. Mint authority — Vault PDA |
| Хранилища | ATA(TOKEN_A, vault), ATA(TOKEN_B, vault) | Token Program | токены Vault. Authority — Vault PDA |
| Карточка | `["card", vault, user]` | программа Vault | принадлежность пользователя Vault |
| NFT позиции | ATA(NFT, vault), Token-2022 | Token-2022 | право на позицию в Raydium |

## Как запустить

```bash
pnpm install
pnpm build
pnpm desktop            # http://127.0.0.1:5174/vault.html
```

Phantom или Solflare переключите на **Devnet**. Тестовые SOL можно взять на <https://faucet.solana.com>, TOKEN_A для демо-Vault выдаёт администратор командой `pnpm vault:demo faucet <АДРЕС> 1000`.

Свой Vault с собой в роли администратора:

```bash
export VAULT_WALLET=~/.config/solana/id.json   # devnet-кошелёк с SOL
pnpm vault:pool                                # TOKEN_A, TOKEN_B и CLMM-пул
pnpm vault:seed                                # стартовая ликвидность пула
pnpm vault:demo setup <TOKEN_A из vault:pool>  # Vault, адрес страницы в выводе
pnpm vault:verify-admin                        # весь сценарий администратора в Devnet
```

`VITE_VAULT_DEVNET_RPC` задаёт свой HTTPS RPC, `VITE_VAULT_ADDRESS` — Vault по умолчанию.

### GitHub Pages

Workflow [`vault-pages.yml`](../../.github/workflows/vault-pages.yml) собирает сайт и публикует его при пуше в `main`. Один раз владельцу репозитория нужно открыть **Settings → Pages → Build and deployment → Source: GitHub Actions**.

## Проверка

- `pnpm test`: юнит-тесты, включая [расчёт диапазона и slippage](../../tests/vault-admin.test.ts).
- `pnpm vault:verify-admin`: в Devnet проходит депозит → привязку пула → обмен → открытие позиции ±7% → обмены трейдера → сбор комиссий → закрытие → выход из рынка → вывод. Используются те же функции, что у кнопок панели. Результат: [vault-admin-devnet.json](../../verification/vault-admin-devnet.json).
- **Через кнопки `vault.html`** весь сценарий пройден в Devnet с настоящими подписями: создать карточку → внести 1000 A → привязать пул → сбалансировать и обменять → открыть позицию ±7% → (обмены трейдера) → собрать комиссии → закрыть позицию → выйти из рынка → вывести 200 shares. Подписи — в разделе `ui` файла [vault-admin-devnet.json](../../verification/vault-admin-devnet.json).
- Демо-Vault по умолчанию открывается без кошелька: состояние читается, пульт скрыт. CLI `pnpm vault:market` работает как раньше, программа Vault не менялась.

## Кто что сделал

| Участник | Вклад |
| --- | --- |
| [kqanami](https://github.com/kqanami) | программа Vault (недели 9–13), свой CLMM-пул, CLI администратора, первая версия страницы: внесение, вывод, история |
| [ex1zide](https://github.com/ex1zide) | неделя 14: страница администратора (обмен, позиция, комиссии, закрытие, выход из рынка), поддержка Solflare, проверка в Devnet, README продукта, GitHub Pages, сценарий Demo Day |
| _участник_ | _заполнить_ |

Сценарий выступления на неделе 15: [docs/demo-day.md](../../docs/demo-day.md).
