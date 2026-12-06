//! GameDay live: in-play markets that a match feed stops and settles.
//!
//! The resolver of a public binary market, while an active admin, registers it
//! as a live market of one fixture. Active admins name the bot keys (live
//! operators) that may run live markets. Admins and live operators can then:
//!
//! - pause trading the moment something happens on the pitch (Open → Frozen);
//! - cancel resting orders of a paused market, refunding each order's owner;
//! - reopen a paused market once its book is empty (Frozen → Open), so nobody
//!   trades against prices set before the event;
//! - propose the result as soon as it is known, before the close time.
//!
//! A live market's review delay and dispute window are at most 15 minutes, so
//! the result pays out 15 minutes after it is proposed. Until then it can be
//! corrected (a goal ruled out by VAR) or disputed like any other proposal.
//! Operators never receive funds: cancellations refund the order's owner and
//! settlement only stores a proposal.
use super::shared_orders::{cancel_order, CancelAccounts};
use crate::{
    constants::*,
    errors::{admin, live},
    events::{
        LiveOperatorChangedEvent, LiveOrderCanceledEvent, LivePredictionRegisteredEvent,
        LivePredictionSettledEvent, LivePredictionStatusEvent,
    },
    resolution,
    state::*,
};
use anchor_lang::prelude::*;

// ----- Operators -----

#[derive(Accounts)]
#[instruction(operator: Pubkey)]
pub struct AddLiveOperator<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(seeds = [ADMIN_SEED, admin.key().as_ref()], bump = admin_record.bump,
        constraint = admin_record.authority == admin.key() @ admin::UnauthorizedAdmin,
        constraint = admin_record.status == AdminStatus::Active @ admin::AdminDisabled)]
    pub admin_record: Account<'info, AdminRecord>,
    #[account(init, payer = admin, space = 8 + LiveOperator::INIT_SPACE,
        seeds = [LIVE_OPERATOR_SEED, operator.as_ref()], bump)]
    pub live_operator: Account<'info, LiveOperator>,
    pub system_program: Program<'info, System>,
}

/// Lets `operator` run live markets.
/// # Errors
/// Not an active admin, or the key is already an operator.
pub fn handle_add_live_operator(ctx: Context<AddLiveOperator>, operator: Pubkey) -> Result<()> {
    let record = &mut ctx.accounts.live_operator;
    record.operator = operator;
    record.added_by = ctx.accounts.admin.key();
    record.bump = ctx.bumps.live_operator;
    emit!(LiveOperatorChangedEvent {
        operator,
        admin: ctx.accounts.admin.key(),
        active: true,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct RemoveLiveOperator<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(seeds = [ADMIN_SEED, admin.key().as_ref()], bump = admin_record.bump,
        constraint = admin_record.authority == admin.key() @ admin::UnauthorizedAdmin,
        constraint = admin_record.status == AdminStatus::Active @ admin::AdminDisabled)]
    pub admin_record: Account<'info, AdminRecord>,
    #[account(mut, close = admin,
        seeds = [LIVE_OPERATOR_SEED, live_operator.operator.as_ref()], bump = live_operator.bump)]
    pub live_operator: Account<'info, LiveOperator>,
}

/// Takes the role away from an operator key; the rent goes to the admin.
/// # Errors
/// Not an active admin.
pub fn handle_remove_live_operator(ctx: Context<RemoveLiveOperator>) -> Result<()> {
    emit!(LiveOperatorChangedEvent {
        operator: ctx.accounts.live_operator.operator,
        admin: ctx.accounts.admin.key(),
        active: false,
    });
    Ok(())
}

/// Checks that `signer` may run live markets. `record` is either the signer's
/// admin record (it must be active) or its live-operator record.
/// # Errors
/// `LiveOperatorRequired` for any other account.
fn require_live_operator(signer: Pubkey, record: &AccountInfo) -> Result<()> {
    require_keys_eq!(*record.owner, crate::ID, live::LiveOperatorRequired);
    let data = record.try_borrow_data()?;
    let admin_key = Pubkey::find_program_address(&[ADMIN_SEED, signer.as_ref()], &crate::ID).0;
    let allowed = if *record.key == admin_key {
        let admin = AdminRecord::try_deserialize(&mut data.as_ref())?;
        admin.authority == signer && admin.status == AdminStatus::Active
    } else {
        let operator_key =
            Pubkey::find_program_address(&[LIVE_OPERATOR_SEED, signer.as_ref()], &crate::ID).0;
        *record.key == operator_key
            && LiveOperator::try_deserialize(&mut data.as_ref())?.operator == signer
    };
    require!(allowed, live::LiveOperatorRequired);
    Ok(())
}

// ----- Registration -----

#[derive(Accounts)]
pub struct RegisterLivePrediction<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(seeds = [ADMIN_SEED, admin.key().as_ref()], bump = admin_record.bump,
        constraint = admin_record.authority == admin.key() @ admin::UnauthorizedAdmin,
        constraint = admin_record.status == AdminStatus::Active @ admin::AdminDisabled)]
    pub admin_record: Account<'info, AdminRecord>,
    /// A public binary market; club markets live under another seed.
    #[account(seeds = [PREDICTION_MARKET_SEED, market.market_id.as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, PredictionMarket>>,
    #[account(init, payer = admin, space = 8 + LiveMarket::INIT_SPACE,
        seeds = [LIVE_MARKET_SEED, market.key().as_ref()], bump)]
    pub live_market: Account<'info, LiveMarket>,
    #[account(seeds = [DISPUTE_CONFIG_SEED], bump = dispute_config.bump)]
    pub dispute_config: Box<Account<'info, DisputeConfig>>,
    /// Created here with the live window unless an admin already gave the
    /// market a window of 15 minutes or less.
    #[account(init_if_needed, payer = admin, space = 8 + MarketDispute::INIT_SPACE,
        seeds = [MARKET_DISPUTE_SEED, market.key().as_ref()], bump)]
    pub dispute: Box<Account<'info, MarketDispute>>,
    pub system_program: Program<'info, System>,
}

/// Makes a market a live market of one fixture. Its resolver signs, which
/// lets admins and live operators settle it for them.
/// # Errors
/// Signer is not the market's resolver or not an active admin; the market has
/// a proposal or a result, or its fallback took over; its review delay or
/// existing dispute window is over 15 minutes.
pub fn handle_register_live_prediction(
    ctx: Context<RegisterLivePrediction>,
    fixture_id: u64,
) -> Result<()> {
    let m = &ctx.accounts.market;
    let admin = ctx.accounts.admin.key();
    require!(
        m.resolver == admin
            && matches!(m.status, PredictionStatus::Draft | PredictionStatus::Open)
            && m.proposal.is_none()
            && m.final_outcome.is_none()
            && m.resolution_phase == PredictionResolutionPhase::Primary
            && m.resolution_delay_seconds <= LIVE_PAYOUT_SECONDS,
        live::LiveMarketUnavailable
    );
    let record = &mut ctx.accounts.dispute;
    if record.market == Pubkey::default() {
        record.market = m.key();
        record.window_seconds =
            LIVE_PAYOUT_SECONDS.min(ctx.accounts.dispute_config.regular_window_seconds);
        record.club_market = false;
        record.state = DisputeState::None;
        record.bump = ctx.bumps.dispute;
    }
    require!(
        record.window_seconds <= LIVE_PAYOUT_SECONDS,
        live::LiveMarketUnavailable
    );
    let live_market = &mut ctx.accounts.live_market;
    live_market.market = m.key();
    live_market.fixture_id = fixture_id;
    live_market.registered_by = admin;
    live_market.bump = ctx.bumps.live_market;
    emit!(LivePredictionRegisteredEvent {
        market: m.key(),
        fixture_id,
        admin,
        dispute_window_seconds: record.window_seconds,
    });
    Ok(())
}

// ----- Running a match -----

#[derive(Accounts)]
pub struct OperateLivePrediction<'info> {
    pub operator: Signer<'info>,
    /// CHECK: The signer's admin record or live-operator record, checked by
    /// `require_live_operator`.
    pub operator_record: UncheckedAccount<'info>,
    #[account(mut, seeds = [PREDICTION_MARKET_SEED, market.market_id.as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, PredictionMarket>>,
    #[account(seeds = [LIVE_MARKET_SEED, market.key().as_ref()], bump = live_market.bump)]
    pub live_market: Account<'info, LiveMarket>,
}

/// Stops trading at once (Open → Frozen) while something on the pitch is
/// decided. Resting orders stay on the book until cancelled.
/// # Errors
/// Not an admin or live operator, not a live market, or not Open.
pub fn handle_pause_live_prediction(ctx: Context<OperateLivePrediction>) -> Result<()> {
    let operator = ctx.accounts.operator.key();
    require_live_operator(operator, &ctx.accounts.operator_record)?;
    let m = &mut ctx.accounts.market;
    require!(
        m.status == PredictionStatus::Open,
        crate::errors::shared::PredictionResolutionUnavailable
    );
    m.status = PredictionStatus::Frozen;
    emit!(LivePredictionStatusEvent {
        market: m.key(),
        operator,
        status: m.status,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct ResumeLivePrediction<'info> {
    pub operator: Signer<'info>,
    /// CHECK: The signer's admin record or live-operator record, checked by
    /// `require_live_operator`.
    pub operator_record: UncheckedAccount<'info>,
    #[account(mut, seeds = [PREDICTION_MARKET_SEED, market.market_id.as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, PredictionMarket>>,
    #[account(seeds = [LIVE_MARKET_SEED, market.key().as_ref()], bump = live_market.bump)]
    pub live_market: Account<'info, LiveMarket>,
    #[account(seeds = [SHARED_BOOK_SEED, market.key().as_ref()], bump = book.bump)]
    pub book: Box<Account<'info, SharedBook>>,
}

/// Reopens a paused live market (Frozen → Open). Every order placed before
/// the pause must be gone first, so the book restarts from fresh prices.
/// # Errors
/// Not an admin or live operator, not a live market, not paused, a proposal
/// or result exists, the fallback took over, the close time passed, or an
/// order is still resting.
pub fn handle_resume_live_prediction(ctx: Context<ResumeLivePrediction>) -> Result<()> {
    let operator = ctx.accounts.operator.key();
    require_live_operator(operator, &ctx.accounts.operator_record)?;
    let now = Clock::get()?.unix_timestamp;
    let m = &mut ctx.accounts.market;
    require!(
        m.status == PredictionStatus::Frozen
            && m.proposal.is_none()
            && m.final_outcome.is_none()
            && m.resolution_phase == PredictionResolutionPhase::Primary
            && now < m.close_ts
            && m.open_order_count == 0
            && ctx.accounts.book.open_order_count == 0,
        live::LiveResumeUnavailable
    );
    m.status = PredictionStatus::Open;
    emit!(LivePredictionStatusEvent {
        market: m.key(),
        operator,
        status: m.status,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct CancelLiveOrder<'info> {
    pub operator: Signer<'info>,
    /// CHECK: The signer's admin record or live-operator record, checked by
    /// `require_live_operator`.
    pub operator_record: UncheckedAccount<'info>,
    #[account(seeds = [PREDICTION_MARKET_SEED, market.market_id.as_ref()], bump = market.bump,
        constraint = market.status != PredictionStatus::Open @ live::LiveTradingOpen)]
    pub market: Box<Account<'info, PredictionMarket>>,
    #[account(seeds = [LIVE_MARKET_SEED, market.key().as_ref()], bump = live_market.bump)]
    pub live_market: Account<'info, LiveMarket>,
    #[account(mut, seeds = [SHARED_BOOK_SEED, market.key().as_ref()], bump = book.bump)]
    pub book: Box<Account<'info, SharedBook>>,
    #[account(mut)]
    pub base_balance: Option<Box<Account<'info, AssetBalance>>>,
    #[account(mut)]
    pub quote_balance: Box<Account<'info, AssetBalance>>,
    #[account(mut)]
    pub position: Option<Box<Account<'info, PredictionPosition>>>,
    #[account(mut)]
    pub order: Box<Account<'info, SharedOrder>>,
    #[account(mut)]
    pub price_level: Box<Account<'info, SharedPriceLevel>>,
    #[account(mut)]
    pub previous_order: Option<Box<Account<'info, SharedOrder>>>,
    #[account(mut)]
    pub next_order: Option<Box<Account<'info, SharedOrder>>>,
    #[account(mut)]
    pub better_level: Option<Box<Account<'info, SharedPriceLevel>>>,
    #[account(mut)]
    pub worse_level: Option<Box<Account<'info, SharedPriceLevel>>>,
    /// CHECK: Validated against the stored level rent payer, only when closing that level.
    #[account(mut)]
    pub level_rent_recipient: Option<UncheckedAccount<'info>>,
}

/// Cancels a resting order of a paused (or settled) live market and refunds
/// its owner, so the market can reopen without prices from before the pause.
/// # Errors
/// Not an admin or live operator, not a live market, the market is trading,
/// plus every shared cancellation error.
pub fn handle_cancel_live_order(ctx: Context<CancelLiveOrder>) -> Result<()> {
    let operator = ctx.accounts.operator.key();
    require_live_operator(operator, &ctx.accounts.operator_record)?;
    let accounts = &mut *ctx.accounts;
    let owner = accounts.order.owner;
    cancel_order(&mut CancelAccounts {
        owner,
        book: &mut accounts.book,
        base_balance: &mut accounts.base_balance,
        quote_balance: &mut accounts.quote_balance,
        position: &mut accounts.position,
        order: &mut accounts.order,
        price_level: &mut accounts.price_level,
        previous_order: &mut accounts.previous_order,
        next_order: &mut accounts.next_order,
        better_level: &mut accounts.better_level,
        worse_level: &mut accounts.worse_level,
        level_rent_recipient: &accounts.level_rent_recipient,
    })?;
    emit!(LiveOrderCanceledEvent {
        market: accounts.market.key(),
        order: accounts.order.key(),
        owner,
        operator,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct SettleLivePrediction<'info> {
    pub operator: Signer<'info>,
    /// CHECK: The signer's admin record or live-operator record, checked by
    /// `require_live_operator`.
    pub operator_record: UncheckedAccount<'info>,
    #[account(mut, seeds = [PREDICTION_MARKET_SEED, market.market_id.as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, PredictionMarket>>,
    #[account(seeds = [LIVE_MARKET_SEED, market.key().as_ref()], bump = live_market.bump)]
    pub live_market: Account<'info, LiveMarket>,
    #[account(seeds = [DISPUTE_CONFIG_SEED], bump = dispute_config.bump)]
    pub dispute_config: Box<Account<'info, DisputeConfig>>,
    /// Created at registration, so the operator pays no rent here.
    #[account(mut, seeds = [MARKET_DISPUTE_SEED, market.key().as_ref()], bump = dispute.bump)]
    pub dispute: Box<Account<'info, MarketDispute>>,
}

/// Stops trading and proposes the result in one step, before or after the
/// close time. A correction replaces the proposal and restarts the delay.
/// # Errors
/// Not an admin or live operator, not a live market, the fallback took over,
/// an open dispute, the wrong state for a proposal or correction, or invalid
/// evidence.
/// # Returns
/// Proposed market; anyone may finalize it after the delay and dispute window.
pub fn handle_settle_live_prediction(
    ctx: Context<SettleLivePrediction>,
    outcome: PredictionResolution,
    evidence_uri: String,
    evidence_hash: [u8; 32],
    correction: bool,
) -> Result<()> {
    let operator = ctx.accounts.operator.key();
    require_live_operator(operator, &ctx.accounts.operator_record)?;
    let now = Clock::get()?.unix_timestamp;
    let key = ctx.accounts.market.key();
    let bump = ctx.accounts.dispute.bump;
    super::disputes::prepare_proposal(
        &mut ctx.accounts.dispute,
        key,
        false,
        &ctx.accounts.dispute_config,
        bump,
    )?;
    let m: &mut PredictionMarket = &mut ctx.accounts.market;
    require!(
        m.resolution_phase == PredictionResolutionPhase::Primary
            && m.fallback.as_ref().is_none_or(|f| now < f.available_ts),
        crate::errors::shared::PredictionFallbackUnavailable
    );
    resolution::check_proposal_state(m, now, correction)?;
    resolution::validate_evidence(&evidence_uri, &evidence_hash)?;
    m.proposal = Some(PredictionProposal {
        outcome,
        proposed_at: now,
        evidence_uri,
        evidence_hash,
    });
    resolution::mark_proposed(m)?;
    emit!(LivePredictionSettledEvent {
        market: key,
        operator,
        outcome,
        correction,
    });
    Ok(())
}
