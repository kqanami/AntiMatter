use anchor_lang::prelude::*;
use anchor_spl::{
    associated_token::AssociatedToken,
    memo::Memo,
    token::{self, Approve, Mint, Revoke, Token, TokenAccount},
    token_2022::Token2022,
};
use raydium_clmm_cpi::{
    cpi,
    states::{PersonalPositionState, PoolState},
};

use crate::{Vault, VaultError};

#[derive(Accounts)]
pub struct BindPool<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(mut, has_one = admin, has_one = mint)]
    pub vault: Account<'info, Vault>,
    pub mint: Account<'info, Mint>,
    #[account(constraint = pair_mint.key() != mint.key() @ VaultError::WrongPool)]
    pub pair_mint: Account<'info, Mint>,
    #[account(init, payer = admin, associated_token::mint = pair_mint, associated_token::authority = vault)]
    pub pair_custody: Account<'info, TokenAccount>,
    pub pool: AccountLoader<'info, PoolState>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

pub fn bind(ctx: Context<BindPool>) -> Result<()> {
    let a = ctx.accounts;
    require!(a.vault.pool == Pubkey::default(), VaultError::PoolBound);
    let pool = a.pool.load()?;
    let pair = [pool.token_mint_0, pool.token_mint_1];
    require!(
        pair.contains(&a.mint.key()) && pair.contains(&a.pair_mint.key()),
        VaultError::WrongPool
    );
    a.vault.pool = a.pool.key();
    a.vault.pair_mint = a.pair_mint.key();
    Ok(())
}

#[derive(Accounts)]
pub struct Market<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(mut, has_one = admin, has_one = pool)]
    pub vault: Box<Account<'info, Vault>>,
    #[account(mut, associated_token::mint = vault.mint, associated_token::authority = vault)]
    pub custody: Box<Account<'info, TokenAccount>>,
    #[account(mut, associated_token::mint = vault.pair_mint, associated_token::authority = vault)]
    pub pair_custody: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub pool: AccountLoader<'info, PoolState>,
    /// CHECK: pinned to the Raydium CLMM CPI crate's devnet program.
    #[account(address = raydium_clmm_cpi::ID, executable)]
    pub clmm: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
    pub token_2022: Program<'info, Token2022>,
}

impl<'info> Market<'info> {
    fn ordered_custody(&self) -> Result<[AccountInfo<'info>; 2]> {
        let pool = self.pool.load()?;
        let a = self.custody.to_account_info();
        let b = self.pair_custody.to_account_info();
        Ok(if pool.token_mint_0 == self.vault.mint {
            [a, b]
        } else {
            [b, a]
        })
    }
}

#[derive(Accounts)]
pub struct Swap<'info> {
    pub market: Market<'info>,
    /// CHECK: Raydium checks this against the pool's config.
    pub config: UncheckedAccount<'info>,
    /// CHECK: checked against the pool's input vault before CPI.
    #[account(mut)]
    pub input_vault: UncheckedAccount<'info>,
    /// CHECK: checked against the pool's output vault before CPI.
    #[account(mut)]
    pub output_vault: UncheckedAccount<'info>,
    /// CHECK: Raydium checks the observation address against the pool.
    #[account(mut)]
    pub observation: UncheckedAccount<'info>,
    pub input_mint: Box<Account<'info, Mint>>,
    pub output_mint: Box<Account<'info, Mint>>,
    pub memo: Program<'info, Memo>,
}

pub fn swap<'info>(
    ctx: Context<'_, '_, 'info, 'info, Swap<'info>>,
    amount: u64,
    min_out: u64,
    a_to_b: bool,
) -> Result<()> {
    let a = ctx.accounts;
    let m = &a.market;
    let (input, output) = if a_to_b {
        (&m.custody, &m.pair_custody)
    } else {
        (&m.pair_custody, &m.custody)
    };
    let amount = if !a_to_b && amount == u64::MAX {
        input.amount
    } else {
        amount
    };
    require!(amount > 0 && min_out > 0, VaultError::ZeroAmount);
    if a_to_b {
        require!(amount <= input.amount / 2, VaultError::SwapLimit);
    }
    {
        let pool = m.pool.load()?;
        let (v0, v1) = (pool.token_vault_0, pool.token_vault_1);
        let (expected_in, expected_out) = if input.mint == pool.token_mint_0 {
            (v0, v1)
        } else {
            (v1, v0)
        };
        require_keys_eq!(a.input_vault.key(), expected_in, VaultError::WrongPool);
        require_keys_eq!(a.output_vault.key(), expected_out, VaultError::WrongPool);
        require_keys_eq!(a.input_mint.key(), input.mint, VaultError::WrongPool);
        require_keys_eq!(a.output_mint.key(), output.mint, VaultError::WrongPool);
    }
    let bump = [m.vault.bump];
    let seeds = m.vault.seeds(&bump);
    cpi::swap_v2(
        CpiContext::new_with_signer(
            m.clmm.to_account_info(),
            cpi::accounts::SwapSingleV2 {
                payer: m.vault.to_account_info(),
                amm_config: a.config.to_account_info(),
                pool_state: m.pool.to_account_info(),
                input_token_account: input.to_account_info(),
                output_token_account: output.to_account_info(),
                input_vault: a.input_vault.to_account_info(),
                output_vault: a.output_vault.to_account_info(),
                observation_state: a.observation.to_account_info(),
                token_program: m.token_program.to_account_info(),
                token_program_2022: m.token_2022.to_account_info(),
                memo_program: a.memo.to_account_info(),
                input_vault_mint: a.input_mint.to_account_info(),
                output_vault_mint: a.output_mint.to_account_info(),
            },
            &[&seeds],
        )
        .with_remaining_accounts(ctx.remaining_accounts.to_vec()),
        amount,
        min_out,
        0,
        true,
    )?;
    a.market.vault.in_market = true;
    Ok(())
}

#[derive(Accounts)]
pub struct Range<'info> {
    /// CHECK: validated by Raydium against tick and pool.
    #[account(mut)]
    pub lower_array: UncheckedAccount<'info>,
    /// CHECK: validated by Raydium against tick and pool.
    #[account(mut)]
    pub upper_array: UncheckedAccount<'info>,
    /// CHECK: Raydium checks address against pool state and verifies mint.
    #[account(mut)]
    pub vault_0: UncheckedAccount<'info>,
    /// CHECK: Raydium checks address against pool state and verifies mint.
    #[account(mut)]
    pub vault_1: UncheckedAccount<'info>,
    pub mint_0: Box<Account<'info, Mint>>,
    pub mint_1: Box<Account<'info, Mint>>,
}

#[derive(Accounts)]
pub struct OpenPosition<'info> {
    pub market: Market<'info>,
    pub range: Range<'info>,
    #[account(mut)]
    pub nft_mint: Signer<'info>,
    /// CHECK: Raydium creates the NFT ATA for vault and mint.
    #[account(mut)]
    pub nft_account: UncheckedAccount<'info>,
    /// CHECK: Raydium initializes and validates the position PDA.
    #[account(mut)]
    pub personal: UncheckedAccount<'info>,
    pub rent: Sysvar<'info, Rent>,
    pub system_program: Program<'info, System>,
    pub associated_token_program: Program<'info, AssociatedToken>,
}

pub fn open<'info>(
    ctx: Context<'_, '_, 'info, 'info, OpenPosition<'info>>,
    lower: i32,
    upper: i32,
    lower_start: i32,
    upper_start: i32,
    liquidity: u128,
    max_0: u64,
    max_1: u64,
) -> Result<()> {
    let a = ctx.accounts;
    let m = &a.market;
    let r = &a.range;
    require!(lower < upper && liquidity > 0, VaultError::InvalidPosition);
    require!(
        m.vault.position_mint == Pubkey::default(),
        VaultError::PositionOpen
    );
    let [account_0, account_1] = m.ordered_custody()?;
    let bump = [m.vault.bump];
    let seeds = m.vault.seeds(&bump);
    let signer: &[&[&[u8]]] = &[&seeds];
    for (account, max) in [(&account_0, max_0), (&account_1, max_1)] {
        token::approve(
            CpiContext::new_with_signer(
                m.token_program.to_account_info(),
                Approve {
                    to: account.clone(),
                    delegate: m.admin.to_account_info(),
                    authority: m.vault.to_account_info(),
                },
                signer,
            ),
            max,
        )?;
    }

    cpi::open_position_with_token22_nft(
        CpiContext::new(
            m.clmm.to_account_info(),
            cpi::accounts::OpenPositionWithToken22Nft {
                payer: m.admin.to_account_info(),
                position_nft_owner: m.vault.to_account_info(),
                position_nft_mint: a.nft_mint.to_account_info(),
                position_nft_account: a.nft_account.to_account_info(),
                pool_state: m.pool.to_account_info(),
                protocol_position: a.personal.to_account_info(),
                tick_array_lower: r.lower_array.to_account_info(),
                tick_array_upper: r.upper_array.to_account_info(),
                personal_position: a.personal.to_account_info(),
                token_account_0: account_0.clone(),
                token_account_1: account_1.clone(),
                token_vault_0: r.vault_0.to_account_info(),
                token_vault_1: r.vault_1.to_account_info(),
                rent: a.rent.to_account_info(),
                system_program: a.system_program.to_account_info(),
                token_program: m.token_program.to_account_info(),
                associated_token_program: a.associated_token_program.to_account_info(),
                token_program_2022: m.token_2022.to_account_info(),
                vault_0_mint: r.mint_0.to_account_info(),
                vault_1_mint: r.mint_1.to_account_info(),
            },
        )
        .with_remaining_accounts(ctx.remaining_accounts.to_vec()),
        lower,
        upper,
        lower_start,
        upper_start,
        liquidity,
        max_0,
        max_1,
        false,
        None,
    )?;

    for account in [account_0, account_1] {
        token::revoke(CpiContext::new_with_signer(
            m.token_program.to_account_info(),
            Revoke {
                source: account,
                authority: m.vault.to_account_info(),
            },
            signer,
        ))?;
    }
    a.market.vault.position_mint = a.nft_mint.key();
    a.market.vault.in_market = true;
    Ok(())
}

#[derive(Accounts)]
pub struct Position<'info> {
    pub market: Market<'info>,
    pub range: Range<'info>,
    /// CHECK: bound to the only open position; checked by Raydium.
    #[account(mut, address = market.vault.position_mint @ VaultError::WrongPosition)]
    pub nft_mint: UncheckedAccount<'info>,
    /// CHECK: Raydium verifies the NFT mint, ownership and amount.
    #[account(mut)]
    pub nft_account: UncheckedAccount<'info>,
    #[account(mut, constraint = personal.nft_mint == nft_mint.key() && personal.pool_id == market.pool.key() @ VaultError::WrongPosition)]
    pub personal: Box<Account<'info, PersonalPositionState>>,
    pub memo: Program<'info, Memo>,
    pub system_program: Program<'info, System>,
}

pub fn increase<'info>(
    ctx: Context<'_, '_, 'info, 'info, Position<'info>>,
    liquidity: u128,
    max_0: u64,
    max_1: u64,
) -> Result<()> {
    require!(liquidity > 0, VaultError::InvalidPosition);
    let a = ctx.accounts;
    let m = &a.market;
    let r = &a.range;
    let [account_0, account_1] = m.ordered_custody()?;
    let bump = [m.vault.bump];
    let seeds = m.vault.seeds(&bump);
    cpi::increase_liquidity_v2(
        CpiContext::new_with_signer(
            m.clmm.to_account_info(),
            cpi::accounts::IncreaseLiquidityV2 {
                nft_owner: m.vault.to_account_info(),
                nft_account: a.nft_account.to_account_info(),
                pool_state: m.pool.to_account_info(),
                protocol_position: a.personal.to_account_info(),
                personal_position: a.personal.to_account_info(),
                tick_array_lower: r.lower_array.to_account_info(),
                tick_array_upper: r.upper_array.to_account_info(),
                token_account_0: account_0,
                token_account_1: account_1,
                token_vault_0: r.vault_0.to_account_info(),
                token_vault_1: r.vault_1.to_account_info(),
                token_program: m.token_program.to_account_info(),
                token_program_2022: m.token_2022.to_account_info(),
                vault_0_mint: r.mint_0.to_account_info(),
                vault_1_mint: r.mint_1.to_account_info(),
            },
            &[&seeds],
        )
        .with_remaining_accounts(ctx.remaining_accounts.to_vec()),
        liquidity,
        max_0,
        max_1,
        None,
    )
}

fn decrease<'info>(
    a: &Position<'info>,
    extra: &[AccountInfo<'info>],
    liquidity: u128,
    min_0: u64,
    min_1: u64,
) -> Result<()> {
    let m = &a.market;
    let r = &a.range;
    let [account_0, account_1] = m.ordered_custody()?;
    let bump = [m.vault.bump];
    let seeds = m.vault.seeds(&bump);
    cpi::decrease_liquidity_v2(
        CpiContext::new_with_signer(
            m.clmm.to_account_info(),
            cpi::accounts::DecreaseLiquidityV2 {
                nft_owner: m.vault.to_account_info(),
                nft_account: a.nft_account.to_account_info(),
                personal_position: a.personal.to_account_info(),
                pool_state: m.pool.to_account_info(),
                protocol_position: a.personal.to_account_info(),
                token_vault_0: r.vault_0.to_account_info(),
                token_vault_1: r.vault_1.to_account_info(),
                tick_array_lower: r.lower_array.to_account_info(),
                tick_array_upper: r.upper_array.to_account_info(),
                recipient_token_account_0: account_0,
                recipient_token_account_1: account_1,
                token_program: m.token_program.to_account_info(),
                token_program_2022: m.token_2022.to_account_info(),
                memo_program: a.memo.to_account_info(),
                vault_0_mint: r.mint_0.to_account_info(),
                vault_1_mint: r.mint_1.to_account_info(),
            },
            &[&seeds],
        )
        .with_remaining_accounts(extra.to_vec()),
        liquidity,
        min_0,
        min_1,
    )
}

pub fn collect<'info>(ctx: Context<'_, '_, 'info, 'info, Position<'info>>) -> Result<()> {
    let a = ctx.accounts;
    let before_a = a.market.custody.amount;
    let before_b = a.market.pair_custody.amount;
    decrease(a, ctx.remaining_accounts, 0, 0, 0)?;
    a.market.custody.reload()?;
    a.market.pair_custody.reload()?;
    let collected_a = a
        .market
        .custody
        .amount
        .checked_sub(before_a)
        .ok_or(VaultError::Overflow)?;
    let collected_b = a
        .market
        .pair_custody
        .amount
        .checked_sub(before_b)
        .ok_or(VaultError::Overflow)?;
    let a_is_0 = a.market.pool.load()?.token_mint_0 == a.market.vault.mint;
    let (fee_0, fee_1) = if a_is_0 {
        (collected_a, collected_b)
    } else {
        (collected_b, collected_a)
    };
    let vault = &mut a.market.vault;
    vault.fees_0 = vault
        .fees_0
        .checked_add(fee_0.into())
        .ok_or(VaultError::Overflow)?;
    vault.fees_1 = vault
        .fees_1
        .checked_add(fee_1.into())
        .ok_or(VaultError::Overflow)?;
    Ok(())
}

pub fn close<'info>(
    ctx: Context<'_, '_, 'info, 'info, Position<'info>>,
    min_0: u64,
    min_1: u64,
) -> Result<()> {
    let a = ctx.accounts;
    let m = &a.market;
    let liquidity = a.personal.liquidity;
    // Record final fees separately from the withdrawn principal.
    let before_a = m.custody.amount;
    let before_b = m.pair_custody.amount;
    decrease(a, ctx.remaining_accounts, 0, 0, 0)?;
    a.market.custody.reload()?;
    a.market.pair_custody.reload()?;
    let fee_a = a
        .market
        .custody
        .amount
        .checked_sub(before_a)
        .ok_or(VaultError::Overflow)?;
    let fee_b = a
        .market
        .pair_custody
        .amount
        .checked_sub(before_b)
        .ok_or(VaultError::Overflow)?;
    let a_is_0 = a.market.pool.load()?.token_mint_0 == a.market.vault.mint;
    let (fee_0, fee_1) = if a_is_0 {
        (fee_a, fee_b)
    } else {
        (fee_b, fee_a)
    };
    decrease(a, ctx.remaining_accounts, liquidity, min_0, min_1)?;
    let m = &mut a.market;
    let before_rent = m.vault.to_account_info().lamports();
    let bump = [m.vault.bump];
    let seeds = m.vault.seeds(&bump);
    cpi::close_position(CpiContext::new_with_signer(
        m.clmm.to_account_info(),
        cpi::accounts::ClosePosition {
            nft_owner: m.vault.to_account_info(),
            position_nft_mint: a.nft_mint.to_account_info(),
            position_nft_account: a.nft_account.to_account_info(),
            personal_position: a.personal.to_account_info(),
            system_program: a.system_program.to_account_info(),
            token_program: m.token_2022.to_account_info(),
        },
        &[&seeds],
    ))?;
    let returned = m
        .vault
        .to_account_info()
        .lamports()
        .saturating_sub(before_rent);
    m.vault.sub_lamports(returned)?;
    m.admin.add_lamports(returned)?;
    m.vault.fees_0 = m
        .vault
        .fees_0
        .checked_add(fee_0.into())
        .ok_or(VaultError::Overflow)?;
    m.vault.fees_1 = m
        .vault
        .fees_1
        .checked_add(fee_1.into())
        .ok_or(VaultError::Overflow)?;
    m.vault.position_mint = Pubkey::default();
    Ok(())
}

#[derive(Accounts)]
pub struct SyncVault<'info> {
    pub admin: Signer<'info>,
    #[account(mut, has_one = admin)]
    pub vault: Account<'info, Vault>,
    #[account(associated_token::mint = vault.mint, associated_token::authority = vault)]
    pub custody: Account<'info, TokenAccount>,
    #[account(associated_token::mint = vault.pair_mint, associated_token::authority = vault)]
    pub pair_custody: Account<'info, TokenAccount>,
}

pub fn sync(ctx: Context<SyncVault>) -> Result<()> {
    let a = ctx.accounts;
    require!(
        a.vault.position_mint == Pubkey::default(),
        VaultError::PositionOpen
    );
    require!(a.pair_custody.amount == 0, VaultError::PairBalance);
    a.vault.assets = a.custody.amount;
    a.vault.in_market = false;
    Ok(())
}
