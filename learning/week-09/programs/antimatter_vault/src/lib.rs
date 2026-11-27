use anchor_lang::prelude::*;
use anchor_spl::{
    associated_token::AssociatedToken,
    token::{self, Burn, Mint, MintTo, Token, TokenAccount, TransferChecked},
};

pub mod market;
pub use market::*;

declare_id!("BgzUDc8xCwHtHGjFh7WApEmN3MGB8ECAiWSjqWauMxKy");

#[program]
pub mod antimatter_vault {
    use super::*;

    pub fn initialize(ctx: Context<Initialize>) -> Result<()> {
        let vault = &mut ctx.accounts.vault;
        vault.admin = ctx.accounts.admin.key();
        vault.mint = ctx.accounts.mint.key();
        vault.bump = ctx.bumps.vault;
        Ok(())
    }

    pub fn create_card(ctx: Context<CreateCard>) -> Result<()> {
        ctx.accounts.card.set_inner(UserCard {
            owner: ctx.accounts.user.key(),
            vault: ctx.accounts.vault.key(),
        });
        Ok(())
    }

    pub fn set_paused(ctx: Context<Manage>, paused: bool) -> Result<()> {
        ctx.accounts.vault.paused = paused;
        Ok(())
    }

    pub fn deposit(ctx: Context<Deposit>, amount: u64, min_shares: u64) -> Result<()> {
        let a = ctx.accounts;
        require!(!a.vault.paused, VaultError::Paused);
        require!(!a.vault.in_market, VaultError::InMarket);
        require!(
            a.user_asset.amount >= amount,
            VaultError::InsufficientAssets
        );
        let (fee, net, shares) =
            deposit_quote(amount, a.mint.decimals, a.vault.assets, a.share_mint.supply)?;
        require!(shares >= min_shares, VaultError::Slippage);
        let token_program = a.token_program.to_account_info();
        for (destination, units) in [(&a.fee_wallet, fee), (&a.custody, net)] {
            token::transfer_checked(
                CpiContext::new(
                    token_program.clone(),
                    TransferChecked {
                        from: a.user_asset.to_account_info(),
                        mint: a.mint.to_account_info(),
                        to: destination.to_account_info(),
                        authority: a.user.to_account_info(),
                    },
                ),
                units,
                a.mint.decimals,
            )?;
        }
        let bump = [a.vault.bump];
        let signer = a.vault.seeds(&bump);
        token::mint_to(
            CpiContext::new_with_signer(
                token_program,
                MintTo {
                    mint: a.share_mint.to_account_info(),
                    to: a.user_shares.to_account_info(),
                    authority: a.vault.to_account_info(),
                },
                &[&signer],
            ),
            shares,
        )?;
        a.vault.assets = a
            .vault
            .assets
            .checked_add(net)
            .ok_or(VaultError::Overflow)?;
        emit!(VaultActivity {
            card: a.card.key(),
            kind: 0,
            assets: net,
            shares,
            fee
        });
        Ok(())
    }

    pub fn withdraw(ctx: Context<Withdraw>, shares: u64, min_assets: u64) -> Result<()> {
        redeem(ctx.accounts, shares, min_assets)
    }

    pub fn withdraw_all(ctx: Context<Withdraw>, min_assets: u64) -> Result<()> {
        let shares = ctx.accounts.user_shares.amount;
        redeem(ctx.accounts, shares, min_assets)
    }

    pub fn close_card(_ctx: Context<CloseCard>) -> Result<()> {
        Ok(())
    }

    pub fn bind_pool(ctx: Context<BindPool>) -> Result<()> {
        market::bind(ctx)
    }

    pub fn swap<'info>(
        ctx: Context<'_, '_, 'info, 'info, Swap<'info>>,
        amount: u64,
        min_out: u64,
        a_to_b: bool,
    ) -> Result<()> {
        market::swap(ctx, amount, min_out, a_to_b)
    }

    pub fn open_position<'info>(
        ctx: Context<'_, '_, 'info, 'info, OpenPosition<'info>>,
        lower: i32,
        upper: i32,
        lower_start: i32,
        upper_start: i32,
        liquidity: u128,
        max_0: u64,
        max_1: u64,
    ) -> Result<()> {
        market::open(
            ctx,
            lower,
            upper,
            lower_start,
            upper_start,
            liquidity,
            max_0,
            max_1,
        )
    }

    pub fn increase_liquidity<'info>(
        ctx: Context<'_, '_, 'info, 'info, Position<'info>>,
        liquidity: u128,
        max_0: u64,
        max_1: u64,
    ) -> Result<()> {
        market::increase(ctx, liquidity, max_0, max_1)
    }

    pub fn collect_fees<'info>(ctx: Context<'_, '_, 'info, 'info, Position<'info>>) -> Result<()> {
        market::collect(ctx)
    }

    pub fn close_position<'info>(
        ctx: Context<'_, '_, 'info, 'info, Position<'info>>,
        min_0: u64,
        min_1: u64,
    ) -> Result<()> {
        market::close(ctx, min_0, min_1)
    }

    pub fn sync_vault(ctx: Context<SyncVault>) -> Result<()> {
        market::sync(ctx)
    }
}

fn redeem(a: &mut Withdraw, shares: u64, min_assets: u64) -> Result<()> {
    require!(!a.vault.in_market, VaultError::InMarket);
    let previous_balance = a.user_shares.amount;
    require!(shares <= previous_balance, VaultError::InsufficientShares);
    let assets = ratio(shares, a.vault.assets, a.share_mint.supply)?;
    require!(assets >= min_assets, VaultError::Slippage);
    let token_program = a.token_program.to_account_info();
    token::burn(
        CpiContext::new(
            token_program.clone(),
            Burn {
                mint: a.share_mint.to_account_info(),
                from: a.user_shares.to_account_info(),
                authority: a.user.to_account_info(),
            },
        ),
        shares,
    )?;
    let bump = [a.vault.bump];
    let signer = a.vault.seeds(&bump);
    token::transfer_checked(
        CpiContext::new_with_signer(
            token_program,
            TransferChecked {
                from: a.custody.to_account_info(),
                mint: a.mint.to_account_info(),
                to: a.user_asset.to_account_info(),
                authority: a.vault.to_account_info(),
            },
            &[&signer],
        ),
        assets,
        a.mint.decimals,
    )?;
    a.vault.assets = a
        .vault
        .assets
        .checked_sub(assets)
        .ok_or(VaultError::Overflow)?;
    emit!(VaultActivity {
        card: a.card.key(),
        kind: 1,
        assets,
        shares,
        fee: 0
    });
    if shares == previous_balance {
        a.card.close(a.user.to_account_info())?;
    }
    Ok(())
}

fn deposit_quote(amount: u64, decimals: u8, assets: u64, supply: u64) -> Result<(u64, u64, u64)> {
    let minimum = 10u64
        .checked_pow(decimals.into())
        .ok_or(VaultError::Overflow)?;
    require!(amount >= minimum, VaultError::MinimumDeposit);
    let fee = amount / 100;
    let net = amount - fee;
    let shares = if supply == 0 {
        net
    } else {
        ratio(net, supply, assets)?
    };
    Ok((fee, net, shares))
}

fn ratio(amount: u64, numerator: u64, denominator: u64) -> Result<u64> {
    require!(amount > 0, VaultError::ZeroAmount);
    require!(denominator > 0, VaultError::Empty);
    let value = (u128::from(amount) * u128::from(numerator)) / u128::from(denominator);
    require!(value > 0, VaultError::Dust);
    u64::try_from(value).map_err(|_| error!(VaultError::Overflow))
}

#[account]
#[derive(InitSpace)]
pub struct Vault {
    pub admin: Pubkey,
    pub mint: Pubkey,
    pub pair_mint: Pubkey,
    pub pool: Pubkey,
    pub position_mint: Pubkey,
    pub assets: u64,
    pub fees_0: u128,
    pub fees_1: u128,
    pub paused: bool,
    pub in_market: bool,
    pub bump: u8,
}

impl Vault {
    fn seeds<'a>(&'a self, bump: &'a [u8; 1]) -> [&'a [u8]; 4] {
        [b"vault", self.admin.as_ref(), self.mint.as_ref(), bump]
    }
}

#[account]
#[derive(InitSpace)]
pub struct UserCard {
    pub owner: Pubkey,
    pub vault: Pubkey,
}

#[event]
pub struct VaultActivity {
    pub card: Pubkey,
    pub kind: u8,
    pub assets: u64,
    pub shares: u64,
    pub fee: u64,
}

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(constraint = mint.decimals >= 2 && mint.decimals <= 9 @ VaultError::Decimals)]
    pub mint: Account<'info, Mint>,
    #[account(init, payer = admin, space = 8 + Vault::INIT_SPACE, seeds = [b"vault", admin.key().as_ref(), mint.key().as_ref()], bump)]
    pub vault: Account<'info, Vault>,
    #[account(init, payer = admin, associated_token::mint = mint, associated_token::authority = vault)]
    pub custody: Account<'info, TokenAccount>,
    #[account(init, payer = admin, mint::decimals = mint.decimals, mint::authority = vault, seeds = [b"shares", vault.key().as_ref()], bump)]
    pub share_mint: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct CreateCard<'info> {
    #[account(mut)]
    pub user: Signer<'info>,
    pub vault: Account<'info, Vault>,
    #[account(init, payer = user, space = 8 + UserCard::INIT_SPACE, seeds = [b"card", vault.key().as_ref(), user.key().as_ref()], bump)]
    pub card: Account<'info, UserCard>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Manage<'info> {
    pub admin: Signer<'info>,
    #[account(mut, has_one = admin)]
    pub vault: Account<'info, Vault>,
}

#[derive(Accounts)]
pub struct Deposit<'info> {
    pub user: Signer<'info>,
    #[account(mut, has_one = mint)]
    pub vault: Account<'info, Vault>,
    pub mint: Account<'info, Mint>,
    #[account(seeds = [b"card", vault.key().as_ref(), user.key().as_ref()], bump)]
    pub card: Account<'info, UserCard>,
    #[account(mut, associated_token::mint = mint, associated_token::authority = vault)]
    pub custody: Account<'info, TokenAccount>,
    #[account(mut, associated_token::mint = mint, associated_token::authority = user)]
    pub user_asset: Account<'info, TokenAccount>,
    #[account(mut, associated_token::mint = mint, associated_token::authority = vault.admin)]
    pub fee_wallet: Account<'info, TokenAccount>,
    #[account(mut, seeds = [b"shares", vault.key().as_ref()], bump)]
    pub share_mint: Account<'info, Mint>,
    #[account(mut, associated_token::mint = share_mint, associated_token::authority = user)]
    pub user_shares: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct Withdraw<'info> {
    #[account(mut)]
    pub user: Signer<'info>,
    #[account(mut, has_one = mint)]
    pub vault: Account<'info, Vault>,
    pub mint: Account<'info, Mint>,
    #[account(mut, seeds = [b"card", vault.key().as_ref(), user.key().as_ref()], bump)]
    pub card: Account<'info, UserCard>,
    #[account(mut, associated_token::mint = mint, associated_token::authority = vault)]
    pub custody: Account<'info, TokenAccount>,
    #[account(mut, associated_token::mint = mint, associated_token::authority = user)]
    pub user_asset: Account<'info, TokenAccount>,
    #[account(mut, seeds = [b"shares", vault.key().as_ref()], bump)]
    pub share_mint: Account<'info, Mint>,
    #[account(mut, associated_token::mint = share_mint, associated_token::authority = user)]
    pub user_shares: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct CloseCard<'info> {
    #[account(mut)]
    pub user: Signer<'info>,
    pub vault: Account<'info, Vault>,
    #[account(mut, close = user, seeds = [b"card", vault.key().as_ref(), user.key().as_ref()], bump)]
    pub card: Account<'info, UserCard>,
    #[account(seeds = [b"shares", vault.key().as_ref()], bump)]
    pub share_mint: Account<'info, Mint>,
    #[account(associated_token::mint = share_mint, associated_token::authority = user, constraint = user_shares.amount == 0 @ VaultError::InsufficientShares)]
    pub user_shares: Account<'info, TokenAccount>,
}

#[error_code]
pub enum VaultError {
    #[msg("Deposit at least one whole token")]
    MinimumDeposit,
    #[msg("Deposits are paused")]
    Paused,
    #[msg("Vault assets are in the market")]
    InMarket,
    #[msg("Amount must be positive")]
    ZeroAmount,
    #[msg("Vault has no assets or shares for this operation")]
    Empty,
    #[msg("Calculated amount rounds to zero")]
    Dust,
    #[msg("Arithmetic overflow")]
    Overflow,
    #[msg("Amount received is below the limit")]
    Slippage,
    #[msg("Insufficient share balance or card still has shares")]
    InsufficientShares,
    #[msg("Asset decimals must be between 2 and 9")]
    Decimals,
    #[msg("Insufficient deposit token balance")]
    InsufficientAssets,
    #[msg("Wrong Raydium pool, mint or custody")]
    WrongPool,
    #[msg("Pool is already bound")]
    PoolBound,
    #[msg("Swap exceeds 50% of liquid token A")]
    SwapLimit,
    #[msg("Position is already open")]
    PositionOpen,
    #[msg("Wrong or missing position")]
    WrongPosition,
    #[msg("Invalid tick range or liquidity")]
    InvalidPosition,
    #[msg("Swap back all token B first")]
    PairBalance,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn three_depositors_split_fee_adjusted_assets() {
        let mut assets = 0;
        let mut supply = 0;
        let mut holders = Vec::new();
        for units in [100_000_000, 50_000_000, 30_000_000] {
            let (fee, net, shares) = deposit_quote(units, 6, assets, supply).unwrap();
            assert_eq!(fee, units / 100);
            assets += net;
            supply += shares;
            holders.push(shares);
        }
        assert_eq!(holders, [99_000_000, 49_500_000, 29_700_000]);
        assert_eq!(supply, 178_200_000);
        assert_eq!(ratio(holders[1], assets, supply).unwrap(), 49_500_000);
        assert_eq!(ratio(supply, assets, supply).unwrap(), assets);
    }

    #[test]
    fn handles_minimum_rounding_full_redemption_and_large_products() {
        assert!(deposit_quote(999_999, 6, 0, 0).is_err());
        assert!(ratio(1, 1, 2).is_err());
        assert_eq!(ratio(u64::MAX, u64::MAX, u64::MAX).unwrap(), u64::MAX);
        assert_eq!(
            deposit_quote(10_000_000, 6, 150_000_000, 100_000_000)
                .unwrap()
                .2,
            6_600_000
        );
    }
}
