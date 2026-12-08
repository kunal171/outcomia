//! Outcomia's on-chain Anchor program entrypoints.
//!
//! The crate delegates account validation and state transitions to focused
//! instruction modules while exposing a stable interface for generated clients.
//!
//! Public functions below are Anchor instruction entrypoints: their arguments
//! and account contexts form the client-facing interface. Anchor checks account
//! ownership, seeds, signers and constraints before calling a handler. A UI
//! route or wallet badge is never an authorization boundary.
//!
//! Spot quantities are base-mint atoms; prediction quantities are whole outcome
//! contracts. Both use integer collateral/quote prices. Only custody instructions
//! move SPL tokens; resting orders, matching and cancellation move backed
//! internal claims. Handler modules explain those state transitions in detail.

pub mod constants;
pub mod errors;
pub mod events;
pub mod fees;
pub mod instructions;
pub mod matching;
pub mod multi_outcome;
pub mod multi_outcome_trading;
pub mod pda;
pub mod prediction_config;
mod prediction_orders;
pub mod resolution;
pub mod shared_trading;
pub mod state;

use anchor_lang::prelude::*;

pub use constants::*;
pub use events::*;
pub use fees::*;
pub use instructions::*;
pub use matching::*;
pub use pda::*;
pub use state::*;

declare_id!("AG4ztZvcZjzFKjoXLzH8M6U3if9CwVFTXH2FHjqg7SdL");

#[program]
pub mod outcomia {
    use super::*;

    /// Registers a GameDay fixture with the protocol's configured collateral mint.
    pub fn register_game_day_fixture(
        ctx: Context<RegisterGameDayFixture>,
        fixture_id: [u8; 32],
        kickoff: i64,
        roster_hash: [u8; 32],
        positions: [u32; 4],
        rules_hash: [u8; 32],
        winner_fee_bps: u16,
    ) -> Result<()> {
        instructions::gameday_entries::handle_register_game_day_fixture(
            ctx,
            fixture_id,
            kickoff,
            roster_hash,
            positions,
            rules_hash,
            winner_fee_bps,
        )
    }

    /// Locks the selected tier amount in the owner's existing asset balance.
    pub fn enter_game_day(
        ctx: Context<EnterGameDay>,
        tier: GameDayTier,
        lineup_hash: [u8; 32],
        lineup: u32,
        captain: u8,
        expected_winner_fee_bps: u16,
        invitee: Option<Pubkey>,
        auto_match: bool,
    ) -> Result<()> {
        instructions::gameday_entries::handle_enter_game_day(
            ctx,
            tier,
            lineup_hash,
            lineup,
            captain,
            expected_winner_fee_bps,
            invitee,
            auto_match,
        )
    }

    /// Releases a pending GameDay stake and marks its entry refunded.
    pub fn refund_game_day_entry(ctx: Context<RefundGameDayEntry>) -> Result<()> {
        instructions::gameday_entries::handle_refund_game_day_entry(ctx)
    }

    /// Pairs two funded entries with the same tier.
    pub fn pair_game_day(ctx: Context<PairGameDay>) -> Result<()> {
        instructions::gameday_matches::handle_pair_game_day(ctx)
    }

    /// Proposes or corrects the result with evidence.
    pub fn propose_game_day(
        ctx: Context<ProposeGameDay>,
        outcome: PredictionResolution,
        evidence_uri: String,
        evidence_hash: [u8; 32],
    ) -> Result<()> {
        instructions::gameday_matches::handle_propose_game_day(
            ctx,
            outcome,
            evidence_uri,
            evidence_hash,
        )
    }

    /// Redeems both match positions after review or a no-result timeout.
    pub fn settle_game_day(ctx: Context<SettleGameDay>) -> Result<()> {
        instructions::gameday_matches::handle_settle_game_day(ctx)
    }

    /// Moves accrued GameDay fees to the established protocol treasury.
    pub fn sweep_game_day_fees(ctx: Context<SweepGameDayFees>) -> Result<()> {
        instructions::gameday_matches::handle_sweep_game_day_fees(ctx)
    }

    /// Creates a club owned by the signer, who also becomes its first admin.
    pub fn create_club(
        ctx: Context<CreateClub>,
        club_id: [u8; 32],
        name: String,
        kind: ClubKind,
    ) -> Result<()> {
        crate::instructions::club_settings::handle_create_club(ctx, club_id, name, kind)
    }

    /// Lets the super-admin set member caps, owned-club and admin limits.
    pub fn set_club_rules(
        ctx: Context<SetClubRules>,
        public_member_cap: u32,
        private_member_cap: u32,
        max_owned_clubs: u16,
        max_club_admins: u16,
    ) -> Result<()> {
        crate::instructions::club_rules::handle_set_club_rules(
            ctx,
            public_member_cap,
            private_member_cap,
            max_owned_clubs,
            max_club_admins,
        )
    }

    /// Lets the super-admin set the deposit mint, minimums and SOL price limits.
    pub fn set_club_deposit_rules(
        ctx: Context<SetClubDepositRules>,
        rules: ClubDepositRules,
    ) -> Result<()> {
        crate::instructions::club_deposits::handle_set_club_deposit_rules(ctx, rules)
    }

    /// Lets the club owner pay or top up the club's deposit in USDC.
    pub fn deposit_club_usdc(ctx: Context<DepositClubUsdc>, amount: u64) -> Result<()> {
        crate::instructions::club_deposits::handle_deposit_club_usdc(ctx, amount)
    }

    /// Lets the club owner pay or top up the club's deposit in SOL.
    pub fn deposit_club_sol(ctx: Context<DepositClubSol>, lamports: u64) -> Result<()> {
        crate::instructions::club_deposits::handle_deposit_club_sol(ctx, lamports)
    }

    /// Lets the super-admin backfill the market count of a club created before it existed.
    pub fn set_club_live_markets(ctx: Context<SetClubLiveMarkets>, count: u32) -> Result<()> {
        crate::instructions::club_deposits::handle_set_club_live_markets(ctx, count)
    }

    /// Lets the super-admin set dispute windows, the bond, the ruling deadline and the treasury.
    pub fn set_dispute_config(
        ctx: Context<SetDisputeConfig>,
        club_window_seconds: u64,
        regular_window_seconds: u64,
        bond_tokens: u64,
        ruling_deadline_seconds: u64,
        treasury: Pubkey,
    ) -> Result<()> {
        crate::instructions::disputes::handle_set_dispute_config(
            ctx,
            club_window_seconds,
            regular_window_seconds,
            bond_tokens,
            ruling_deadline_seconds,
            treasury,
        )
    }

    /// Lets an active admin give a public binary market a shorter dispute
    /// window (15 minutes up to the regular one) before its first proposal.
    pub fn set_market_dispute_window(
        ctx: Context<SetMarketDisputeWindow>,
        window_seconds: u64,
    ) -> Result<()> {
        crate::instructions::disputes::handle_set_market_dispute_window(ctx, window_seconds)
    }

    /// Lets an active admin give a bot key the live-operator role.
    pub fn add_live_operator(ctx: Context<AddLiveOperator>, operator: Pubkey) -> Result<()> {
        crate::instructions::live_markets::handle_add_live_operator(ctx, operator)
    }

    /// Lets an active admin take the live-operator role away from a key.
    pub fn remove_live_operator(ctx: Context<RemoveLiveOperator>) -> Result<()> {
        crate::instructions::live_markets::handle_remove_live_operator(ctx)
    }

    /// Makes a public binary market a GameDay live market of one fixture.
    /// The market's resolver signs; payout comes 15 minutes after a result.
    pub fn register_live_prediction(
        ctx: Context<RegisterLivePrediction>,
        fixture_id: u64,
    ) -> Result<()> {
        crate::instructions::live_markets::handle_register_live_prediction(ctx, fixture_id)
    }

    /// Pauses a live market's trading at once (admin or live operator).
    pub fn pause_live_prediction(ctx: Context<OperateLivePrediction>) -> Result<()> {
        crate::instructions::live_markets::handle_pause_live_prediction(ctx)
    }

    /// Reopens a paused live market once its order book is empty.
    pub fn resume_live_prediction(ctx: Context<ResumeLivePrediction>) -> Result<()> {
        crate::instructions::live_markets::handle_resume_live_prediction(ctx)
    }

    /// Cancels a resting order of a paused live market, refunding its owner.
    pub fn cancel_live_order(ctx: Context<CancelLiveOrder>) -> Result<()> {
        crate::instructions::live_markets::handle_cancel_live_order(ctx)
    }

    /// Stops a live market and proposes its result in one step, before or
    /// after its close time (admin or live operator).
    pub fn settle_live_prediction(
        ctx: Context<SettleLivePrediction>,
        outcome: PredictionResolution,
        evidence_uri: String,
        evidence_hash: [u8; 32],
        correction: bool,
    ) -> Result<()> {
        crate::instructions::live_markets::handle_settle_live_prediction(
            ctx,
            outcome,
            evidence_uri,
            evidence_hash,
            correction,
        )
    }

    /// Lets a holder dispute a binary market's proposal during its window, with a bond.
    pub fn open_prediction_dispute(ctx: Context<OpenPredictionDispute>) -> Result<()> {
        crate::instructions::disputes::handle_open_prediction_dispute(ctx)
    }

    /// Lets a holder dispute a multi-outcome market's proposal during its window, with a bond.
    pub fn open_multi_outcome_dispute(ctx: Context<OpenMultiOutcomeDispute>) -> Result<()> {
        crate::instructions::disputes::handle_open_multi_outcome_dispute(ctx)
    }

    /// Lets an eligible protocol admin rule on a binary market's dispute; the ruling is final.
    pub fn rule_prediction_dispute(
        ctx: Context<RulePredictionDispute>,
        ruling: PredictionRuling,
    ) -> Result<()> {
        crate::instructions::disputes::handle_rule_prediction_dispute(ctx, ruling)
    }

    /// Lets an eligible protocol admin rule on a multi-outcome market's dispute; the ruling is final.
    pub fn rule_multi_outcome_dispute(
        ctx: Context<RuleMultiOutcomeDispute>,
        ruling: MultiOutcomeRuling,
    ) -> Result<()> {
        crate::instructions::disputes::handle_rule_multi_outcome_dispute(ctx, ruling)
    }

    /// Lets an eligible admin void a binary market left without a proposal for 60 days.
    pub fn void_stranded_prediction(ctx: Context<VoidStrandedPrediction>) -> Result<()> {
        crate::instructions::disputes::handle_void_stranded_prediction(ctx)
    }

    /// Lets an eligible admin void a multi-outcome market left without a proposal for 60 days.
    pub fn void_stranded_multi_outcome(ctx: Context<VoidStrandedMultiOutcome>) -> Result<()> {
        crate::instructions::disputes::handle_void_stranded_multi_outcome(ctx)
    }

    /// Lets anyone make a binary market invalid when its dispute was not ruled in time.
    pub fn expire_prediction_dispute(ctx: Context<ExpirePredictionDispute>) -> Result<()> {
        crate::instructions::disputes::handle_expire_prediction_dispute(ctx)
    }

    /// Lets anyone make a multi-outcome market invalid when its dispute was not ruled in time.
    pub fn expire_multi_outcome_dispute(ctx: Context<ExpireMultiOutcomeDispute>) -> Result<()> {
        crate::instructions::disputes::handle_expire_multi_outcome_dispute(ctx)
    }

    /// Lets the club owner switch the club between private and public.
    pub fn set_club_kind(ctx: Context<SetClubKind>, kind: ClubKind) -> Result<()> {
        crate::instructions::club_lifecycle::handle_set_club_kind(ctx, kind)
    }

    /// Lets anyone settle a finished club market so it no longer blocks closing.
    pub fn settle_club_market(ctx: Context<SettleClubMarket>) -> Result<()> {
        crate::instructions::club_lifecycle::handle_settle_club_market(ctx)
    }

    /// Lets the club owner close a club with every market settled, refunding the deposit.
    pub fn close_club(ctx: Context<CloseClub>) -> Result<()> {
        crate::instructions::club_lifecycle::handle_close_club(ctx)
    }

    /// Lets the super-admin upgrade a club created before club types.
    pub fn migrate_club(ctx: Context<MigrateClub>, kind: ClubKind, owner: Pubkey) -> Result<()> {
        crate::instructions::club_rules::handle_migrate_club(ctx, kind, owner)
    }

    /// Lets a club admin choose who may create club markets.
    pub fn set_club_market_policy(
        ctx: Context<ManageClub>,
        policy: ClubMarketPolicy,
    ) -> Result<()> {
        crate::instructions::club_settings::handle_set_club_market_policy(ctx, policy)
    }

    /// Lets a club admin invite a wallet; the invitation expires after seven days.
    pub fn invite_club_member(ctx: Context<InviteClubMember>, wallet: Pubkey) -> Result<()> {
        crate::instructions::club_invites::handle_invite_club_member(ctx, wallet)
    }

    /// Lets the invited wallet join the club before its invitation expires.
    pub fn accept_club_invite(ctx: Context<AcceptClubInvite>) -> Result<()> {
        crate::instructions::club_invites::handle_accept_club_invite(ctx)
    }

    /// Revokes (club admin), declines (invited wallet) or clears an expired invitation (anyone).
    pub fn close_club_invite(ctx: Context<CloseClubInvite>) -> Result<()> {
        crate::instructions::club_invites::handle_close_club_invite(ctx)
    }

    /// Lets the club owner list the club as public (request to join) or open
    /// (join directly); the listing awaits protocol-admin verification.
    pub fn set_club_listing(
        ctx: Context<SetClubListing>,
        visibility: ClubVisibility,
        topic: String,
        description: String,
    ) -> Result<()> {
        crate::instructions::club_listings::handle_set_club_listing(
            ctx,
            visibility,
            topic,
            description,
        )
    }

    /// Lets the club owner remove the listing, making the club private again.
    pub fn close_club_listing(ctx: Context<CloseClubListing>) -> Result<()> {
        crate::instructions::club_listings::handle_close_club_listing(ctx)
    }

    /// Lets an active protocol admin allow a wallet to create clubs, recording its track.
    pub fn grant_club_creator(
        ctx: Context<GrantClubCreator>,
        wallet: Pubkey,
        track: ClubCreatorTrack,
    ) -> Result<()> {
        crate::instructions::club_creators::handle_grant_club_creator(ctx, wallet, track)
    }

    /// Lets an active protocol admin revoke a club creator grant; owned clubs keep running.
    pub fn revoke_club_creator(ctx: Context<RevokeClubCreator>) -> Result<()> {
        crate::instructions::club_creators::handle_revoke_club_creator(ctx)
    }

    /// Lets an active protocol admin verify or unverify a club listing.
    pub fn verify_club_listing(ctx: Context<VerifyClubListing>, verified: bool) -> Result<()> {
        crate::instructions::club_listings::handle_verify_club_listing(ctx, verified)
    }

    /// Lets a wallet request membership of a verified public club.
    pub fn request_club_membership(
        ctx: Context<RequestClubMembership>,
        note: String,
    ) -> Result<()> {
        crate::instructions::club_listings::handle_request_club_membership(ctx, note)
    }

    /// Lets a club admin approve a pending join request.
    pub fn approve_club_request(ctx: Context<ApproveClubRequest>) -> Result<()> {
        crate::instructions::club_listings::handle_approve_club_request(ctx)
    }

    /// Rejects (club admin), cancels (requester) or clears an expired join request (anyone).
    pub fn close_club_request(ctx: Context<CloseClubRequest>) -> Result<()> {
        crate::instructions::club_listings::handle_close_club_request(ctx)
    }

    /// Lets any wallet join a verified open club.
    pub fn join_open_club(ctx: Context<JoinOpenClub>) -> Result<()> {
        crate::instructions::club_listings::handle_join_open_club(ctx)
    }

    /// Lets the club owner promote a member to admin or demote an admin.
    pub fn set_club_member_role(ctx: Context<SetClubMemberRole>, role: ClubRole) -> Result<()> {
        crate::instructions::club_members::handle_set_club_member_role(ctx, role)
    }

    /// Lets a club admin remove a member; only the owner removes admins.
    pub fn remove_club_member(ctx: Context<RemoveClubMember>) -> Result<()> {
        crate::instructions::club_members::handle_remove_club_member(ctx)
    }

    /// Lets any member except the owner leave the club.
    pub fn leave_club(ctx: Context<LeaveClub>) -> Result<()> {
        crate::instructions::club_members::handle_leave_club(ctx)
    }

    /// Lets the club owner nominate a member as the next owner (or cancel with itself).
    pub fn nominate_club_owner(ctx: Context<NominateClubOwner>) -> Result<()> {
        crate::instructions::club_ownership::handle_nominate_club_owner(ctx)
    }

    /// Lets the nominated member accept ownership of the club.
    pub fn accept_club_ownership(ctx: Context<AcceptClubOwnership>) -> Result<()> {
        crate::instructions::club_ownership::handle_accept_club_ownership(ctx)
    }

    /// Lets the super-admin set the share of club-market taker fees paid to clubs.
    pub fn set_club_fee_share(ctx: Context<SetClubFeeShare>, club_share_bps: u16) -> Result<()> {
        crate::instructions::club_fees::handle_set_club_fee_share(ctx, club_share_bps)
    }

    /// Creates a draft binary market in a club, members-only or public. The
    /// collateral token must be on the protocol's list, which also sets its label.
    pub fn create_club_prediction_market(
        ctx: Context<CreateClubPredictionMarket>,
        market_id: [u8; 32],
        config: crate::prediction_config::PredictionMarketConfig,
        display_name: String,
        access: ClubMarketAccess,
    ) -> Result<()> {
        crate::instructions::club_markets::handle_create_club_prediction_market(
            ctx,
            market_id,
            config,
            display_name,
            access,
        )
    }

    /// Super admin: proposes a wallet to take over the role. Replaces any
    /// earlier proposal.
    pub fn propose_super_admin(
        ctx: Context<ProposeSuperAdmin>,
        new_super_admin: Pubkey,
    ) -> Result<()> {
        crate::instructions::super_admin_transfer::handle_propose_super_admin(ctx, new_super_admin)
    }

    /// Super admin: cancels a pending handover.
    pub fn cancel_super_admin_transfer(ctx: Context<CancelSuperAdminTransfer>) -> Result<()> {
        crate::instructions::super_admin_transfer::handle_cancel_super_admin_transfer(ctx)
    }

    /// The proposed wallet takes the super admin role.
    pub fn accept_super_admin(ctx: Context<AcceptSuperAdmin>) -> Result<()> {
        crate::instructions::super_admin_transfer::handle_accept_super_admin(ctx)
    }

    /// Super admin: adds a club collateral token, or changes its label or
    /// whether new club markets may use it.
    pub fn set_collateral_mint(
        ctx: Context<SetCollateralMint>,
        symbol: String,
        enabled: bool,
    ) -> Result<()> {
        crate::instructions::collateral_mints::handle_set_collateral_mint(ctx, symbol, enabled)
    }

    /// A member who may create club markets stages a club multi-outcome
    /// market's terms in chunks.
    pub fn write_club_multi_outcome_terms(
        ctx: Context<WriteClubMultiOutcomeTerms>,
        market_id: [u8; 32],
        offset: u32,
        bytes: Vec<u8>,
    ) -> Result<()> {
        crate::instructions::club_multi_outcome::handle_write_club_multi_outcome_terms(
            ctx, market_id, offset, bytes,
        )
    }

    /// Creates a draft multi-outcome market owned by a club from staged terms.
    pub fn create_club_multi_outcome_market(
        ctx: Context<CreateClubMultiOutcomeMarket>,
        market_id: [u8; 32],
        terms_hash: [u8; 32],
        display_name: String,
        access: ClubMarketAccess,
    ) -> Result<()> {
        crate::instructions::club_multi_outcome::handle_create_club_multi_outcome_market(
            ctx,
            market_id,
            terms_hash,
            display_name,
            access,
        )
    }

    /// Splits collateral into a complete set (members only when the market is)
    /// or merges one back (anyone holding it).
    pub fn club_multi_outcome_complete_set(
        ctx: Context<ClubMultiOutcomeCustody>,
        quantity: u64,
        split: bool,
    ) -> Result<()> {
        crate::instructions::club_multi_outcome_custody::handle_club_multi_outcome_complete_set(
            ctx, quantity, split,
        )
    }

    /// Redeems contracts of a resolved club multi-outcome market.
    pub fn redeem_club_multi_outcome(
        ctx: Context<ClubMultiOutcomeCustody>,
        quantities: [u64; 8],
    ) -> Result<()> {
        crate::instructions::club_multi_outcome_custody::handle_redeem_club_multi_outcome(
            ctx, quantities,
        )
    }

    /// A club admin proposes or corrects a club multi-outcome market's outcome.
    pub fn propose_club_multi_outcome(
        ctx: Context<ProposeClubMultiOutcome>,
        outcome: MultiOutcomeResolution,
        evidence_uri: String,
        evidence_hash: [u8; 32],
        correction: bool,
    ) -> Result<()> {
        crate::instructions::club_multi_outcome_resolution::handle_propose_club_multi_outcome(
            ctx,
            outcome,
            evidence_uri,
            evidence_hash,
            correction,
        )
    }

    /// Freezes or finalizes a club multi-outcome market on its published clock.
    pub fn advance_club_multi_outcome(
        ctx: Context<AdvanceClubMultiOutcome>,
        action: u8,
    ) -> Result<()> {
        crate::instructions::club_multi_outcome_resolution::handle_advance_club_multi_outcome(
            ctx, action,
        )
    }

    /// Frees a finished club multi-outcome market from its club's live count.
    pub fn settle_club_multi_outcome_market(
        ctx: Context<SettleClubMultiOutcomeMarket>,
    ) -> Result<()> {
        crate::instructions::club_multi_outcome_resolution::handle_settle_club_multi_outcome_market(
            ctx,
        )
    }

    /// The club owner withdraws the club's fee share from a club multi-outcome market.
    pub fn withdraw_club_multi_outcome_fees(
        ctx: Context<WithdrawClubMultiOutcomeFees>,
        amount: u64,
    ) -> Result<()> {
        crate::instructions::club_multi_outcome_resolution::handle_withdraw_club_multi_outcome_fees(
            ctx, amount,
        )
    }

    /// Rests an order on a club multi-outcome book (members only when the market is).
    pub fn place_club_multi_outcome_order(
        ctx: Context<PlaceClubMultiOutcomeOrder>,
        outcome: OutcomeId,
        side: OrderSide,
        price: u64,
        quantity: u64,
        order_id: u64,
    ) -> Result<()> {
        crate::instructions::club_multi_outcome_trading::handle_place_club_multi_outcome_order(
            ctx, outcome, side, price, quantity, order_id,
        )
    }

    /// Cancels a club multi-outcome order: the owner, or anyone once the owner
    /// has left a members-only club market.
    pub fn cancel_club_multi_outcome_order(
        ctx: Context<CancelClubMultiOutcomeOrder>,
    ) -> Result<()> {
        crate::instructions::club_multi_outcome_trading::handle_cancel_club_multi_outcome_order(ctx)
    }

    /// Fills the best maker on a club multi-outcome book; the club gets its fee share.
    pub fn match_club_multi_outcome_order(
        ctx: Context<MatchClubMultiOutcomeOrder>,
        outcome: OutcomeId,
        taker_side: OrderSide,
        limit_price: u64,
        quantity: u64,
        expected_fee_bps: u16,
    ) -> Result<()> {
        crate::instructions::club_multi_outcome_trading::handle_match_club_multi_outcome_order(
            ctx,
            outcome,
            taker_side,
            limit_price,
            quantity,
            expected_fee_bps,
        )
    }

    /// Fills one full set on a club multi-outcome book; the club gets its fee share.
    pub fn match_club_multi_outcome_complement<'info>(
        ctx: Context<'info, MatchClubMultiOutcomeComplement<'info>>,
        outcome: OutcomeId,
        taker_side: OrderSide,
        limit_price: u64,
        quantity: u64,
        expected_fee_bps: u16,
    ) -> Result<()> {
        crate::instructions::club_multi_outcome_trading::handle_match_club_multi_outcome_complement(
            ctx,
            outcome,
            taker_side,
            limit_price,
            quantity,
            expected_fee_bps,
        )
    }

    /// Opens a draft club multi-outcome market (club admin or its creator-member).
    pub fn open_club_multi_outcome_market(ctx: Context<OpenClubMultiOutcomeMarket>) -> Result<()> {
        crate::instructions::club_multi_outcome::handle_open_club_multi_outcome_market(ctx)
    }

    /// Stops trading in a club multi-outcome market early.
    pub fn close_club_multi_outcome_trading(
        ctx: Context<ManageClubMultiOutcomeMarket>,
    ) -> Result<()> {
        crate::instructions::club_multi_outcome::handle_close_club_multi_outcome_trading(ctx)
    }

    /// Creates a club multi-outcome market's empty book.
    pub fn initialize_club_multi_outcome_book(
        ctx: Context<InitializeClubMultiOutcomeBook>,
    ) -> Result<()> {
        crate::instructions::club_multi_outcome::handle_initialize_club_multi_outcome_book(ctx)
    }

    /// Creates an empty position in a club multi-outcome market.
    pub fn initialize_club_multi_outcome_position(
        ctx: Context<InitializeClubMultiOutcomePosition>,
    ) -> Result<()> {
        crate::instructions::club_multi_outcome::handle_initialize_club_multi_outcome_position(ctx)
    }

    /// Opens a draft club market (club admin or its creator-member).
    pub fn open_club_prediction_market(ctx: Context<OpenClubPredictionMarket>) -> Result<()> {
        crate::instructions::club_markets::handle_open_club_prediction_market(ctx)
    }

    /// Stops trading in a club market early (club admin or its creator-member).
    pub fn close_club_trading(ctx: Context<ManageClubPredictionMarket>) -> Result<()> {
        crate::instructions::club_markets::handle_close_club_trading(ctx)
    }

    /// Creates the signer's empty position in a club market.
    pub fn initialize_club_position(ctx: Context<InitializeClubPosition>) -> Result<()> {
        crate::instructions::club_markets::handle_initialize_club_position(ctx)
    }

    /// Splits cash into pairs (members only in members-only markets) or merges pairs.
    pub fn club_complete_set(
        ctx: Context<ClubPredictionCustody>,
        quantity: u64,
        split: bool,
    ) -> Result<()> {
        crate::instructions::club_custody::handle_club_complete_set(ctx, quantity, split)
    }

    /// Redeems resolved club-market contracts; open to every holder.
    pub fn redeem_club_prediction(
        ctx: Context<ClubPredictionCustody>,
        yes: u64,
        no: u64,
    ) -> Result<()> {
        crate::instructions::club_custody::handle_redeem_club_prediction(ctx, yes, no)
    }

    /// Lets any current club admin propose or correct a club market's outcome.
    pub fn propose_club_prediction(
        ctx: Context<ProposeClubPrediction>,
        outcome: PredictionResolution,
        evidence_uri: String,
        evidence_hash: [u8; 32],
        correction: bool,
    ) -> Result<()> {
        crate::instructions::club_resolution::handle_propose_club_prediction(
            ctx,
            outcome,
            evidence_uri,
            evidence_hash,
            correction,
        )
    }

    /// Permissionlessly advances a club market's published resolution clock.
    pub fn advance_club_prediction(ctx: Context<AdvanceClubPrediction>, action: u8) -> Result<()> {
        crate::instructions::club_resolution::handle_advance_club_prediction(ctx, action)
    }

    /// Creates a club market's book (club admin or the creator-member).
    pub fn initialize_club_book(ctx: Context<InitializeClubBook>) -> Result<()> {
        crate::instructions::club_orders::handle_initialize_club_book(ctx)
    }

    /// Places a resting order on a club book; members only in members-only markets.
    pub fn place_club_order(
        ctx: Context<PlaceClubOrder>,
        outcome: SharedOutcome,
        side: OrderSide,
        price: u64,
        quantity: u64,
        order_id: u64,
    ) -> Result<()> {
        crate::instructions::club_orders::handle_place_club_order(
            ctx, outcome, side, price, quantity, order_id,
        )
    }

    /// Cancels a club order: by its owner, or by anyone once the owner has left a
    /// members-only market. Funds always return to the owner.
    pub fn cancel_club_order(ctx: Context<CancelClubOrder>) -> Result<()> {
        crate::instructions::club_orders::handle_cancel_club_order(ctx)
    }

    /// Fills the best maker of the same outcome on a club book.
    /// `expected_fee_bps` must equal the configured taker fee (`FeeQuoteChanged`).
    pub fn match_club_order(
        ctx: Context<MatchClubOrder>,
        outcome: SharedOutcome,
        taker_side: OrderSide,
        limit_price: u64,
        quantity: u64,
        expected_fee_bps: u16,
    ) -> Result<()> {
        crate::instructions::club_matching::handle_match_club_order(
            ctx,
            outcome,
            taker_side,
            limit_price,
            quantity,
            expected_fee_bps,
        )
    }

    /// Fills the best maker of the other outcome on a club book through the complete set.
    /// `expected_fee_bps` must equal the configured taker fee (`FeeQuoteChanged`).
    pub fn match_club_complement(
        ctx: Context<MatchClubComplement>,
        outcome: SharedOutcome,
        taker_side: OrderSide,
        limit_price: u64,
        quantity: u64,
        expected_fee_bps: u16,
    ) -> Result<()> {
        crate::instructions::club_matching::handle_match_club_complement(
            ctx,
            outcome,
            taker_side,
            limit_price,
            quantity,
            expected_fee_bps,
        )
    }

    /// Lets the club owner withdraw the club's accrued fee share from a club market.
    pub fn withdraw_club_fees(ctx: Context<WithdrawClubFees>, amount: u64) -> Result<()> {
        crate::instructions::club_fees::handle_withdraw_club_fees(ctx, amount)
    }

    /// Lets the super-admin withdraw the protocol's fee share from a club book.
    pub fn withdraw_club_book_fees(ctx: Context<WithdrawClubBookFees>, amount: u64) -> Result<()> {
        crate::instructions::club_fees::handle_withdraw_club_book_fees(ctx, amount)
    }

    /// Uploads a contiguous chunk for a large market's immutable terms.
    pub fn write_multi_outcome_terms(
        ctx: Context<WriteMultiOutcomeTerms>,
        market_id: [u8; 32],
        offset: u32,
        bytes: Vec<u8>,
    ) -> Result<()> {
        instructions::multi_outcome_staging::write(ctx, market_id, offset, bytes)
    }
    /// Creates from a hash-bound owner buffer supplied as a read-only remaining account.
    pub fn initialize_multi_outcome_market_from_staged(
        ctx: Context<InitializeMultiOutcomeMarket>,
        market_id: [u8; 32],
        terms_hash: [u8; 32],
        display_name: String,
        collateral_symbol: String,
    ) -> Result<()> {
        instructions::multi_outcome_staging::create(
            ctx,
            market_id,
            terms_hash,
            display_name,
            collateral_symbol,
        )
    }
    /// Recovers rent from an owner-authorized staging buffer.
    pub fn close_multi_outcome_terms(_ctx: Context<CloseMultiOutcomeTerms>) -> Result<()> {
        Ok(())
    }

    /// Proposes/corrects an evidence-backed result; only the active published resolver.
    pub fn propose_multi_outcome(
        ctx: Context<ResolveMultiOutcome>,
        outcome: MultiOutcomeResolution,
        evidence_uri: String,
        evidence_hash: [u8; 32],
        correction: bool,
    ) -> Result<()> {
        instructions::multi_outcome_resolution::handle_propose_multi_outcome(
            ctx,
            outcome,
            evidence_uri,
            evidence_hash,
            correction,
        )
    }
    /// Permissionless freeze/fallback/finalize/timeout, bound to published clocks.
    pub fn advance_multi_outcome(ctx: Context<AdvanceMultiOutcome>, action: u8) -> Result<()> {
        instructions::multi_outcome_resolution::handle_advance_multi_outcome(ctx, action)
    }
    /// Burns selected free claims and pays exact winner/Invalid collateral once.
    pub fn redeem_multi_outcome(
        ctx: Context<MultiOutcomeCustody>,
        quantities: [u64; 8],
    ) -> Result<()> {
        instructions::multi_outcome_custody::handle_redeem_multi_outcome(ctx, quantities)
    }

    /// Initializes the creator's bounded price/FIFO book. Errors: role, duplicate or lifecycle.
    pub fn initialize_multi_outcome_book(ctx: Context<InitializeMultiOutcomeBook>) -> Result<()> {
        instructions::multi_outcome_orders::handle_initialize_multi_outcome_book(ctx)
    }
    /// Locks funded noncrossing maker claims. Inputs: outcome/side/price/quantity/ID.
    /// Errors: closed/capacity/priority/funds/overflow. Returns: indexed resting order.
    pub fn place_multi_outcome_order(
        ctx: Context<PlaceMultiOutcomeOrder>,
        outcome: OutcomeId,
        side: OrderSide,
        price: u64,
        quantity: u64,
        order_id: u64,
    ) -> Result<()> {
        instructions::multi_outcome_orders::handle_place_multi_outcome_order(
            ctx, outcome, side, price, quantity, order_id,
        )
    }
    /// Owner cancellation remains available after closure and resolution.
    pub fn cancel_multi_outcome_order(ctx: Context<CancelMultiOutcomeOrder>) -> Result<()> {
        instructions::multi_outcome_orders::handle_cancel_multi_outcome_order(ctx)
    }
    /// Matches one best-price FIFO maker atomically; taker pays quoted global fees.
    pub fn match_multi_outcome_order(
        ctx: Context<MatchMultiOutcomeOrder>,
        outcome: OutcomeId,
        taker_side: OrderSide,
        limit_price: u64,
        quantity: u64,
        expected_fee_bps: u16,
    ) -> Result<()> {
        instructions::multi_outcome_match::handle_match_multi_outcome_order(
            ctx,
            outcome,
            taker_side,
            limit_price,
            quantity,
            expected_fee_bps,
        )
    }
    /// Fills one full set against the best same-side order of every other outcome:
    /// buys mint a set into the reserve, sells merge one out. Makers are remaining
    /// accounts `[order, next, cash, position]` per other outcome, in outcome order.
    pub fn match_multi_outcome_complement<'info>(
        ctx: Context<'info, MatchMultiOutcomeComplement<'info>>,
        outcome: OutcomeId,
        taker_side: OrderSide,
        limit_price: u64,
        quantity: u64,
        expected_fee_bps: u16,
    ) -> Result<()> {
        instructions::multi_outcome_complement::handle_match_multi_outcome_complement(
            ctx,
            outcome,
            taker_side,
            limit_price,
            quantity,
            expected_fee_bps,
        )
    }
    /// Withdraws only earned fees to a super-admin-owned SPL destination.
    pub fn withdraw_multi_outcome_fees(
        ctx: Context<WithdrawMultiOutcomeFees>,
        amount: u64,
    ) -> Result<()> {
        instructions::multi_outcome_fees::handle_withdraw_multi_outcome_fees(ctx, amount)
    }

    /// Creates an active-admin creator's immutable Draft and SPL reserve.
    /// Inputs: ID, terms and display labels. Errors: role, terms, mint or PDAs.
    /// Returns: zero-backed new market; no outcome issuance yet.
    pub fn initialize_multi_outcome_market(
        ctx: Context<InitializeMultiOutcomeMarket>,
        market_id: [u8; 32],
        terms: MultiOutcomeTerms,
        display_name: String,
        collateral_symbol: String,
    ) -> Result<()> {
        instructions::multi_outcome_market::handle_initialize_multi_outcome_market(
            ctx,
            market_id,
            terms,
            display_name,
            collateral_symbol,
        )
    }
    /// Opens the creator's Draft before cutoff. Inputs: active-admin creator.
    /// Errors: role/state/time. Returns: Open without changing immutable terms.
    pub fn open_multi_outcome_market(ctx: Context<ManageMultiOutcomeMarket>) -> Result<()> {
        instructions::multi_outcome_market::handle_open_multi_outcome_market(ctx)
    }
    /// Stops new exposure. Inputs: active-admin creator. Errors: role/state.
    /// Returns: Frozen while preserving owner merge/withdrawal rights.
    pub fn close_multi_outcome_trading(ctx: Context<ManageMultiOutcomeMarket>) -> Result<()> {
        instructions::multi_outcome_market::handle_close_multi_outcome_trading(ctx)
    }
    /// Creates an owner's empty position. Inputs: owner/canonical market/PDA.
    /// Errors: duplicates, seeds or rent. Returns: zero outcome balances.
    pub fn initialize_multi_outcome_position(
        ctx: Context<InitializeMultiOutcomePosition>,
    ) -> Result<()> {
        instructions::multi_outcome_market::handle_initialize_multi_outcome_position(ctx)
    }
    /// Splits/merges complete sets. Inputs: owner, canonical shared custody,
    /// positive lot quantity and split flag. Errors: funds, state, accounting or CPI.
    /// Returns: equal physical reserve/cash movement and N backed outcome updates.
    pub fn multi_outcome_complete_set(
        ctx: Context<MultiOutcomeCustody>,
        quantity: u64,
        split: bool,
    ) -> Result<()> {
        instructions::multi_outcome_custody::handle_multi_outcome_complete_set(ctx, quantity, split)
    }

    /// Proposes/corrects a published outcome. Inputs: active resolver, outcome and evidence.
    /// Errors: role, timing, state or evidence. Returns: restarted delayed proposal, no payout yet.
    pub fn propose_prediction(
        ctx: Context<ProposePrediction>,
        outcome: PredictionResolution,
        evidence_uri: String,
        evidence_hash: [u8; 32],
        correction: bool,
    ) -> Result<()> {
        instructions::prediction_resolution::handle_propose_prediction(
            ctx,
            outcome,
            evidence_uri,
            evidence_hash,
            correction,
        )
    }
    /// Stops trading early. Inputs: active-admin creator and market. Errors: role/state.
    /// Returns: Frozen state without accelerating the resolution clock.
    pub fn close_prediction_trading(ctx: Context<ResolvePrediction>) -> Result<()> {
        instructions::prediction_resolution::handle_close_prediction_trading(ctx)
    }
    /// Advances a published resolution clock. Inputs: market/action (0 freeze, 1 fallback,
    /// 2 finalize, 3 Invalid timeout). Errors: unmet clock/state. Returns: monotonic transition.
    pub fn advance_prediction(ctx: Context<AdvancePrediction>, action: u8) -> Result<()> {
        instructions::prediction_resolution::handle_advance_prediction(ctx, action)
    }
    /// Splits/merges backed pairs. Inputs: shared custody, quantity, split flag.
    /// Errors: lifecycle, funds, arithmetic or CPI. Returns: equal cash/reserve movement.
    pub fn shared_complete_set(
        ctx: Context<SharedPredictionCustody>,
        quantity: u64,
        split: bool,
    ) -> Result<()> {
        instructions::shared_prediction::handle_shared_complete_set(ctx, quantity, split)
    }
    /// Locks a stake for one invited key. Inputs: ID, side, price, contracts, invitee.
    /// Errors: market closed, bad terms or funds. Returns: free → locked; no tokens move.
    pub fn create_challenge(
        ctx: Context<CreateChallenge>,
        challenge_id: u64,
        outcome: PredictionOutcome,
        price: u64,
        quantity: u64,
        invitee: Pubkey,
    ) -> Result<()> {
        instructions::challenges::handle_create_challenge(
            ctx,
            challenge_id,
            outcome,
            price,
            quantity,
            invitee,
        )
    }
    /// Takes the other side. Inputs: acceptor and invite signatures. Errors: market closed,
    /// wrong invite, self-accept, funds. Returns: both stakes in reserve, a pair minted.
    pub fn accept_challenge(ctx: Context<AcceptChallenge>) -> Result<()> {
        instructions::challenges::handle_accept_challenge(ctx)
    }
    /// Unlocks the stake. Inputs: the creator, or anyone after trading ends. Errors: still
    /// trading for others. Returns: locked → free and the account closed.
    pub fn cancel_challenge(ctx: Context<CancelChallenge>) -> Result<()> {
        instructions::challenges::handle_cancel_challenge(ctx)
    }
    /// Redeems free outcomes. Inputs: shared custody and YES/NO quantities. Errors: state,
    /// claims, arithmetic/CPI. Returns: burned contracts and fixed payout in shared free balance.
    pub fn redeem_prediction(
        ctx: Context<SharedPredictionCustody>,
        yes: u64,
        no: u64,
    ) -> Result<()> {
        instructions::shared_prediction::handle_redeem_prediction(ctx, yes, no)
    }

    /// Fills one shared-wallet maker. Inputs: taker/book/config, both users' claims, FIFO hints
    /// and exact order units. Errors: priority/funds/accounts/overflow. Returns: atomic maker-price fill.
    /// `expected_fee_bps` must equal the configured taker fee (`FeeQuoteChanged`).
    pub fn match_shared_order(
        ctx: Context<MatchSharedOrder>,
        outcome: SharedOutcome,
        taker_side: OrderSide,
        limit_price: u64,
        quantity: u64,
        expected_fee_bps: u16,
    ) -> Result<()> {
        instructions::shared_match::handle_match_shared_order(
            ctx,
            outcome,
            taker_side,
            limit_price,
            quantity,
            expected_fee_bps,
        )
    }

    /// Fills one maker of the other outcome on the same side of a binary shared book:
    /// two buys mint a YES+NO pair into the reserve, two sells merge one out of it.
    /// Inputs: taker outcome/side/limit/contracts and the maker's FIFO hints.
    /// Errors: priority/crossing/funds/accounts/overflow. Returns: atomic maker-price fill.
    /// `expected_fee_bps` must equal the configured taker fee (`FeeQuoteChanged`).
    pub fn match_shared_complement(
        ctx: Context<MatchSharedComplement>,
        outcome: SharedOutcome,
        taker_side: OrderSide,
        limit_price: u64,
        quantity: u64,
        expected_fee_bps: u16,
    ) -> Result<()> {
        instructions::shared_complement::handle_match_shared_complement(
            ctx,
            outcome,
            taker_side,
            limit_price,
            quantity,
            expected_fee_bps,
        )
    }

    /// Inserts a shared-wallet limit order. Inputs: owner/book/claims/hints and exact order units.
    /// Errors: closed/crossing/grid/identity/funds/overflow. Returns: funded FIFO order.
    pub fn place_shared_order(
        ctx: Context<PlaceSharedOrder>,
        outcome: SharedOutcome,
        side: OrderSide,
        price: u64,
        quantity: u64,
        order_id: u64,
    ) -> Result<()> {
        instructions::shared_orders::handle_place_shared_order(
            ctx, outcome, side, price, quantity, order_id,
        )
    }
    /// Cancels a shared order. Inputs: owner, claim accounts and queue removal hints. Errors:
    /// foreign/non-Open order, stale links or arithmetic. Returns: released remainder and repaired book.
    pub fn cancel_shared_order(ctx: Context<CancelSharedOrder>) -> Result<()> {
        instructions::shared_orders::handle_cancel_shared_order(ctx)
    }

    /// Closes a drained root. Inputs: active-admin creator, stopped source/root. Errors:
    /// role, lifecycle or outstanding orders/fees. Returns: root rent; global user funds remain.
    pub fn close_shared_book(ctx: Context<CloseSharedBook>) -> Result<()> {
        instructions::shared_book::handle_close_shared_book(ctx)
    }

    /// Closes a filled or cancelled shared or club order. Anyone may call it;
    /// the rent always goes to the order's owner.
    pub fn close_finished_shared_order(_ctx: Context<CloseFinishedSharedOrder>) -> Result<()> {
        Ok(())
    }

    /// Closes a filled or cancelled multi-outcome order. Anyone may call it;
    /// the rent always goes to the order's owner.
    pub fn close_finished_multi_outcome_order(
        _ctx: Context<CloseFinishedMultiOutcomeOrder>,
    ) -> Result<()> {
        Ok(())
    }

    /// Creates an admin-owned shared execution book. Inputs: creator, source market and kind.
    /// Errors: role/binding/duplicate/rent. Returns: empty namespaced book and zero fee claim.
    pub fn initialize_shared_book(
        ctx: Context<InitializeSharedBook>,
        kind: MarketKind,
    ) -> Result<()> {
        instructions::shared_book::handle_initialize_shared_book(ctx, kind)
    }
    /// Withdraws book-earned shared fees. Inputs: super-admin/config, book/vault and raw amount.
    /// Errors: ownership, amount or CPI. Returns: equal fee/custody debit, no trader claim change.
    /// Sweeps a shared or club book's earned fees to the protocol treasury.
    /// Anyone may call: the destination must belong to the treasury.
    pub fn sweep_book_fees(ctx: Context<SweepBookFees>) -> Result<()> {
        crate::instructions::fee_sweep::handle_sweep_book_fees(ctx)
    }

    /// Sweeps a multi-outcome book's earned fees (public or club) to the
    /// protocol treasury. Anyone may call.
    pub fn sweep_multi_outcome_fees(ctx: Context<SweepMultiOutcomeFees>) -> Result<()> {
        crate::instructions::fee_sweep::handle_sweep_multi_outcome_fees(ctx)
    }

    pub fn withdraw_shared_fees(ctx: Context<WithdrawSharedFees>, amount: u64) -> Result<()> {
        instructions::shared_book::handle_withdraw_shared_fees(ctx, amount)
    }

    /// Creates the owner's reusable mint ledger. Inputs: owner/mint/vault. Errors: duplicate or
    /// invalid custody/rent. Returns: zero shared balance; no deposit.
    pub fn initialize_asset_balance(ctx: Context<InitializeAssetBalance>) -> Result<()> {
        instructions::asset_wallet::handle_initialize_asset_balance(ctx)
    }
    /// Deposits mint atoms. Inputs: owner/ledger/source/vault, amount. Errors: bad funds/binding or
    /// overflow/CPI. Returns: equal shared-custody and free-claim credit.
    pub fn deposit_asset(ctx: Context<TransferAsset>, amount: u64) -> Result<()> {
        instructions::asset_wallet::handle_deposit_asset(ctx, amount)
    }
    /// Withdraws only free atoms. Inputs: owner/ledger/destination/vault, amount. Errors: bad
    /// binding, insufficient free/vault funds or CPI. Returns: equal custody/free debit.
    pub fn withdraw_asset(ctx: Context<TransferAsset>, amount: u64) -> Result<()> {
        instructions::asset_wallet::handle_withdraw_asset(ctx, amount)
    }
    /// Migrates legacy spot free atoms. Inputs: owner, market and shared custody, amount. Errors:
    /// wrong binding, insufficient free cash or overflow/CPI. Returns: atomic transfer and credit.
    pub fn migrate_spot_asset(ctx: Context<MigrateSpotAsset>, amount: u64) -> Result<()> {
        instructions::asset_wallet::handle_migrate_spot_asset(ctx, amount)
    }
    /// Migrates legacy prediction free cash. Inputs: owner/position/two vaults, amount. Errors:
    /// binding/funds/overflow/CPI. Returns: shared credit, leaving reserves and orders intact.
    pub fn migrate_prediction_asset(
        ctx: Context<MigratePredictionAsset>,
        amount: u64,
    ) -> Result<()> {
        instructions::asset_wallet::handle_migrate_prediction_asset(ctx, amount)
    }

    /// Settles up to one best FIFO maker; excess taker quantity is not posted.
    ///
    /// # Inputs
    /// `ctx`: taker, market/book/config/fees, best FIFO maker, two positions and removal hints;
    /// outcome, side, limit and whole quantity.
    ///
    /// # Errors
    /// Closed trading, invalid grid/backing/accounts, skipped priority, self/same-side/noncrossing
    /// trade, insufficient claims, overflow or stale hints.
    ///
    /// # Returns
    /// `Ok(())` after up to one maker fills at its resting price; excess stays unposted and next
    /// order ID is unchanged.
    /// `expected_fee_bps` must equal the configured taker fee (`FeeQuoteChanged`).
    pub fn match_prediction_order(
        ctx: Context<MatchPredictionOrder>,
        outcome: PredictionOutcome,
        taker_side: OrderSide,
        limit_price: u64,
        quantity: u64,
        expected_fee_bps: u16,
    ) -> Result<()> {
        instructions::match_prediction_order::handle_match_prediction_order(
            ctx,
            outcome,
            taker_side,
            limit_price,
            quantity,
            expected_fee_bps,
        )
    }

    /// Releases only the signing owner's unfilled claims, even after trading closes.
    ///
    /// # Inputs
    /// `ctx`: owner, position/book/order/level, FIFO hints and final-level price/rent hints;
    /// existing `order_id`.
    ///
    /// # Errors
    /// Foreign/non-Open order, bad backing/counts/links, stale or redundant hints, wrong rent
    /// recipient, refund overflow or locked underflow.
    ///
    /// # Returns
    /// `Ok(())` after refunding only the remainder and retaining Canceled history; final levels
    /// close without a trading-time gate.
    pub fn cancel_prediction_order(
        ctx: Context<CancelPredictionOrder>,
        order_id: u64,
    ) -> Result<()> {
        instructions::cancel_prediction_order::handle_cancel_prediction_order(ctx, order_id)
    }

    /// Inserts a funded order between verified adjacent prices on an occupied side.
    ///
    /// # Inputs
    /// `ctx`: trader/position, market/book, new order/level and adjacent hints; ID, outcome, side,
    /// price and whole quantity.
    ///
    /// # Errors
    /// Closed trading, crossing/bad price, stale ID/adjacency, wrong namespace, empty-side misuse,
    /// insufficient funds or overflow.
    ///
    /// # Returns
    /// `Ok(())` after a funded best/middle/worst splice; same-price submissions must append.
    pub fn insert_prediction_order(
        ctx: Context<InsertPredictionOrder>,
        order_id: u64,
        outcome: PredictionOutcome,
        side: OrderSide,
        price: u64,
        quantity: u64,
    ) -> Result<()> {
        instructions::insert_prediction_order::handle_insert_prediction_order(
            ctx, order_id, outcome, side, price, quantity,
        )
    }

    /// Appends a funded order after the verified tail at an existing price.
    ///
    /// # Inputs
    /// `ctx`: trader/position, market/book, existing level/tail and new order; ID, outcome, side,
    /// price and whole quantity.
    ///
    /// # Errors
    /// Closed trading, invalid price/ID/funding, wrong level, stale tail, counter overflow or
    /// account initialization failure.
    ///
    /// # Returns
    /// `Ok(())` after locking only this trader's claims and appending a node; first order and price
    /// neighbors are retained.
    pub fn append_prediction_order(
        ctx: Context<AppendPredictionOrder>,
        order_id: u64,
        outcome: PredictionOutcome,
        side: OrderSide,
        price: u64,
        quantity: u64,
    ) -> Result<()> {
        instructions::append_prediction_order::handle_append_prediction_order(
            ctx, order_id, outcome, side, price, quantity,
        )
    }

    /// Locks trader claims and seeds the first resting order on an empty side.
    ///
    /// # Inputs
    /// `ctx`: owner/position, Open market/book and new order/level; current ID, outcome, side, raw
    /// price and whole quantity.
    ///
    /// # Errors
    /// Closed trading, occupied side, crossing/off-tick price, stale ID, insufficient funds,
    /// overflow or account creation failure.
    ///
    /// # Returns
    /// `Ok(())` with updated head/IDs/counts and a backed order; no vault transfer or taker fee.
    pub fn place_prediction_order(
        ctx: Context<PlacePredictionOrder>,
        order_id: u64,
        outcome: PredictionOutcome,
        side: OrderSide,
        price: u64,
        quantity: u64,
    ) -> Result<()> {
        instructions::place_prediction_order::handle_place_prediction_order(
            ctx, order_id, outcome, side, price, quantity,
        )
    }

    /// Creates a draft prediction market, book, metadata, fees and collateral vault.
    ///
    /// # Inputs
    /// `ctx`: active creator, collateral mint and new market/vault/metadata/fees/book; 32-byte ID,
    /// rules config, display name and symbol.
    ///
    /// # Errors
    /// Invalid terms/labels/payout, resolver different from creator, role/PDA/duplicate/allocation
    /// or token-account creation failure.
    ///
    /// # Returns
    /// `Ok(())` with five new accounts and zero claims/supply/reserve; opening and funding are
    /// separate.
    pub fn initialize_prediction_market(
        ctx: Context<InitializePredictionMarket>,
        market_id: [u8; 32],
        config: prediction_config::PredictionMarketConfig,
        display_name: String,
        collateral_symbol: String,
    ) -> Result<()> {
        instructions::initialize_prediction_market::handle_initialize_prediction_market(
            ctx,
            market_id,
            config,
            display_name,
            collateral_symbol,
        )
    }

    /// Creates the signing wallet's zeroed prediction-position ledger.
    ///
    /// # Inputs
    /// `ctx`: owner signer/payer, canonical prediction market and new `(market, owner)` position.
    ///
    /// # Errors
    /// Duplicate position, incorrect PDA/market, insufficient rent or allocation failure.
    ///
    /// # Returns
    /// `Ok(())` with all six cash/YES/NO free and locked buckets zero; no assets are issued.
    pub fn initialize_prediction_position(
        ctx: Context<InitializePredictionPosition>,
    ) -> Result<()> {
        instructions::initialize_prediction_position::handle_initialize_prediction_position(ctx)
    }

    /// Deposits collateral and atomically credits the owner's free balance.
    ///
    /// # Inputs
    /// `ctx`: owner/position, collateral mint, owner source and canonical vault; positive raw
    /// `amount`.
    ///
    /// # Errors
    /// Resolved market, zero amount, wrong source/mint/PDA, insufficient tokens, credit overflow or
    /// failed CPI.
    ///
    /// # Returns
    /// `Ok(())` after custody/free cash increase equally; supply and payout reserve do not change.
    pub fn deposit_prediction_collateral(
        ctx: Context<DepositPredictionCollateral>,
        amount: u64,
    ) -> Result<()> {
        instructions::deposit_prediction_collateral::handle_deposit_prediction_collateral(
            ctx, amount,
        )
    }

    /// Moves a draft to Open before close under its stored authority.
    ///
    /// # Inputs
    /// `ctx`: stored creator signer, canonical Draft and that creator's Active admin record.
    ///
    /// # Errors
    /// Wrong creator/admin/resolver, `PredictionNotDraft` or `PredictionOpeningClosed` at/after
    /// close.
    ///
    /// # Returns
    /// `Ok(())` after changing only status to Open; rules, claims and counters are preserved.
    pub fn open_prediction_market(ctx: Context<OpenPredictionMarket>) -> Result<()> {
        instructions::open_prediction_market::handle_open_prediction_market(ctx)
    }

    /// Withdraws only free collateral, including after trading or resolution.
    ///
    /// # Inputs
    /// `ctx`: owner/position, collateral mint, owner destination and canonical vault; positive raw
    /// `amount`.
    ///
    /// # Errors
    /// Zero amount, wrong destination/mint/PDA, insufficient free cash/vault funds or rejected CPI.
    ///
    /// # Returns
    /// `Ok(())` after token transfer and free-claim debit; no lifecycle gate blocks existing
    /// free-cash recovery.
    pub fn withdraw_prediction_collateral(
        ctx: Context<WithdrawPredictionCollateral>,
        amount: u64,
    ) -> Result<()> {
        instructions::withdraw_prediction_collateral::handle_withdraw_prediction_collateral(
            ctx, amount,
        )
    }

    /// Reserves one payout of cash per newly created YES/NO pair.
    ///
    /// # Inputs
    /// `ctx`: owner position and canonical market; `quantity`: positive whole pairs, not token
    /// atoms.
    ///
    /// # Errors
    /// Not Open, at/after close, zero quantity, insufficient cash or multiplication/supply/reserve
    /// overflow.
    ///
    /// # Returns
    /// `Ok(())` after reserving `quantity * payout_per_contract` and issuing equal YES/NO; vault
    /// tokens do not move.
    pub fn split_prediction_complete_set(
        ctx: Context<PredictionCompleteSet>,
        quantity: u64,
    ) -> Result<()> {
        instructions::prediction_complete_set::handle_split_prediction_complete_set(ctx, quantity)
    }

    /// Burns free YES/NO pairs and releases their backing into free cash.
    ///
    /// # Inputs
    /// `ctx`: owner position and canonical market; `quantity`: positive whole free pairs.
    ///
    /// # Errors
    /// Status outside Open/Frozen/Proposed, insufficient free pairs, supply/reserve underflow or
    /// refund overflow.
    ///
    /// # Returns
    /// `Ok(())` after equal YES/NO burns and a reserve-to-free-cash refund; locked contracts are
    /// excluded.
    pub fn merge_prediction_complete_set(
        ctx: Context<PredictionCompleteSet>,
        quantity: u64,
    ) -> Result<()> {
        instructions::prediction_complete_set::handle_merge_prediction_complete_set(ctx, quantity)
    }

    /// Creates a configured market and its canonical base/quote token vaults.
    ///
    /// # Inputs
    /// `ctx`: active admin, distinct SPL mints and new market/fees/vaults; raw `price_tick_size`
    /// and `quantity_lot_size`.
    ///
    /// # Errors
    /// Zero tick/lot, identical/invalid mints, inactive admin, duplicate/PDA/allocation or
    /// token-account creation failures.
    ///
    /// # Returns
    /// `Ok(())` with an Active empty book, next ID 1, two empty vaults and zero accrued fees.
    pub fn initialize_market(
        ctx: Context<InitializeMarket>,
        price_tick_size: u64,
        quantity_lot_size: u64,
    ) -> Result<()> {
        crate::instructions::initialize::handle_initialize_market(
            ctx,
            price_tick_size,
            quantity_lot_size,
        )
    }

    /// Attaches immutable classification and mutable labels to a market.
    ///
    /// # Inputs
    /// `ctx`: active admin, spot market and new metadata; base/quote symbols, display name and
    /// immutable `kind`.
    ///
    /// # Errors
    /// Invalid labels, Prediction kind, inactive/unauthorized admin or duplicate/misbound metadata.
    ///
    /// # Returns
    /// `Ok(())` with stored labels/kind and a creation event; economic fields do not change.
    pub fn initialize_market_metadata(
        ctx: Context<InitializeMarketMetadata>,
        base_symbol: String,
        quote_symbol: String,
        display_name: String,
        kind: MarketKind,
    ) -> Result<()> {
        crate::instructions::market_metadata::handle_initialize_market_metadata(
            ctx,
            base_symbol,
            quote_symbol,
            display_name,
            kind,
        )
    }

    /// Updates market labels while preserving its original classification.
    ///
    /// # Inputs
    /// `ctx`: active admin, spot market and bound metadata; replacement symbols and display name.
    ///
    /// # Errors
    /// Invalid labels, inactive/unauthorized admin or incorrect metadata binding.
    ///
    /// # Returns
    /// `Ok(())` after replacing labels and emitting an update; kind and token mints remain
    /// unchanged.
    pub fn update_market_metadata(
        ctx: Context<UpdateMarketMetadata>,
        base_symbol: String,
        quote_symbol: String,
        display_name: String,
    ) -> Result<()> {
        crate::instructions::market_metadata::handle_update_market_metadata(
            ctx,
            base_symbol,
            quote_symbol,
            display_name,
        )
    }

    /// Reclaims metadata rent before the authority closes a paused market.
    ///
    /// # Inputs
    /// `ctx`: stored authority signer, Paused market and its metadata PDA.
    ///
    /// # Errors
    /// Wrong authority, non-Paused market or incorrect metadata binding.
    ///
    /// # Returns
    /// `Ok(())` and an event; Anchor returns metadata rent without closing vaults or market.
    pub fn close_market_metadata(ctx: Context<CloseMarketMetadata>) -> Result<()> {
        crate::instructions::market_metadata::handle_close_market_metadata(ctx)
    }

    /// Stops new order placement while preserving cancellation access.
    ///
    /// # Inputs
    /// `ctx`: stored spot-market authority signer and Active market.
    ///
    /// # Errors
    /// Wrong authority or `MarketAlreadyPaused` for a non-Active market.
    ///
    /// # Returns
    /// `Ok(())` after Active becomes Paused; orders and owner cancellation/withdrawal rights
    /// remain.
    pub fn pause_market(ctx: Context<PauseMarket>) -> Result<()> {
        crate::instructions::pause::handle_pause_market(ctx)
    }

    /// Returns a paused market to active trading state.
    ///
    /// # Inputs
    /// `ctx`: stored authority signer and Paused spot market.
    ///
    /// # Errors
    /// Wrong authority or `MarketAlreadyActive` for a non-Paused market.
    ///
    /// # Returns
    /// `Ok(())` after Paused becomes Active, preserving balances, book links and IDs.
    pub fn unpause_market(ctx: Context<UnpauseMarket>) -> Result<()> {
        crate::instructions::unpause::handle_unpause_market(ctx)
    }
    /// Closes a paused market account and returns its rent to its authority.
    ///
    /// # Inputs
    /// `ctx`: stored authority, Paused market, fee record, canonical vaults and empty faucet PDA.
    ///
    /// # Errors
    /// Open orders, nonzero fees/vault tokens, existing faucet, wrong authority/accounts or failed
    /// token close.
    ///
    /// # Returns
    /// `Ok(())` after vault closure; Anchor closes market/fees and refunds rent. Historical
    /// orders/ledgers are not swept.
    pub fn close_market(ctx: Context<CloseMarket>) -> Result<()> {
        crate::instructions::close::handle_close_market(ctx)
    }

    /// Creates singleton governance state and the deployer's admin record.
    ///
    /// # Inputs
    /// `ctx`: upgrade-authority signer, program/loader data and new config/deployer-role accounts.
    ///
    /// # Errors
    /// Wrong upgrade authority, duplicate initialization, invalid PDAs, allocation or rent failure.
    ///
    /// # Returns
    /// `Ok(())` with singleton governance, an Active deployer and zero taker fees.
    pub fn initialize_protocol(ctx: Context<InitializeProtocol>) -> Result<()> {
        crate::instructions::initialize_protocol::handle_initialize_protocol(ctx)
    }

    /// Grants an administrator role through an independent PDA record.
    ///
    /// # Inputs
    /// `ctx`: super-admin signer, config and new role PDA; `new_admin`: target wallet key.
    ///
    /// # Errors
    /// `InvalidAdmin` for the default key; context checks reject unauthorized callers, wrong PDAs
    /// and duplicate roles.
    ///
    /// # Returns
    /// `Ok(())` with the new role and creation event; errors leave no new role.
    pub fn add_admin(ctx: Context<AddAdmin>, new_admin: Pubkey) -> Result<()> {
        crate::instructions::add_admin::handle_add_admin(ctx, new_admin)
    }

    /// Suspends an administrator without deleting its provenance record.
    ///
    /// # Inputs
    /// `ctx`: super-admin/config and target role; `target_admin`: wallet key constrained by the
    /// context.
    ///
    /// # Errors
    /// Unauthorized governance, protected super-admin, incorrect target or `AdminAlreadyDisabled`.
    ///
    /// # Returns
    /// `Ok(())` after status becomes Disabled and an event is emitted.
    pub fn disable_admin(ctx: Context<ManageAdmin>, target_admin: Pubkey) -> Result<()> {
        crate::instructions::manage_admin::handle_disable_admin(ctx, target_admin)
    }

    /// Restores a previously disabled administrator.
    ///
    /// # Inputs
    /// `ctx`: super-admin/config and target role; `target_admin`: wallet key constrained by the
    /// context.
    ///
    /// # Errors
    /// Unauthorized governance, protected super-admin, incorrect target or `AdminAlreadyActive`.
    ///
    /// # Returns
    /// `Ok(())` after status becomes Active while preserving who originally added the role.
    pub fn enable_admin(ctx: Context<ManageAdmin>, target_admin: Pubkey) -> Result<()> {
        crate::instructions::manage_admin::handle_enable_admin(ctx, target_admin)
    }

    /// Closes a disabled administrator record and returns its rent.
    ///
    /// # Inputs
    /// `ctx`: super-admin/config and role; `target_admin`: wallet key bound by PDA constraints.
    ///
    /// # Errors
    /// Active role, protected super-admin, unauthorized governance or incorrect account binding.
    ///
    /// # Returns
    /// `Ok(())` and a removal event; Anchor then returns role rent to the super-admin.
    pub fn remove_admin(ctx: Context<RemoveAdmin>, target_admin: Pubkey) -> Result<()> {
        crate::instructions::remove_admin::handle_remove_admin(ctx, target_admin)
    }

    /// Updates the global quote-denominated taker fee in basis points.
    ///
    /// # Inputs
    /// `ctx`: super-admin and canonical config; `taker_fee_bps`: unsigned basis points.
    ///
    /// # Errors
    /// `FeeRateTooHigh` above 1,000 bps; unauthorized or incorrectly bound config.
    ///
    /// # Returns
    /// `Ok(())` after storing the rate and emitting old/new values; accrued fees are unchanged.
    pub fn set_taker_fee(ctx: Context<SetTakerFee>, taker_fee_bps: u16) -> Result<()> {
        crate::instructions::set_taker_fee::handle_set_taker_fee(ctx, taker_fee_bps)
    }

    /// Registers valueless test mints and transfers their authorities to a PDA.
    ///
    /// # Inputs
    /// `ctx`: super-admin, market, zero-supply mints and new faucet; claim amounts in raw mint
    /// atoms.
    ///
    /// # Errors
    /// Zero amounts, existing supply, wrong mint/governance authority, account creation or either
    /// authority-transfer failure.
    ///
    /// # Returns
    /// `Ok(())` with both authorities transferred and the claim configuration stored atomically.
    pub fn initialize_test_faucet(
        ctx: Context<InitializeTestFaucet>,
        base_claim_amount: u64,
        quote_claim_amount: u64,
    ) -> Result<()> {
        crate::instructions::test_faucet::handle_initialize_test_faucet(
            ctx,
            base_claim_amount,
            quote_claim_amount,
        )
    }

    /// Mints fixed test-token amounts to any connected wallet.
    ///
    /// # Inputs
    /// `ctx`: claimant, live faucet config, signing PDA, mints and claimant-owned destinations.
    ///
    /// # Errors
    /// Missing/misbound config, wrong mint/destination owner or either mint CPI failure; no
    /// cooldown is checked.
    ///
    /// # Returns
    /// `Ok(())` after both raw amounts are minted and an event is emitted.
    pub fn claim_test_tokens(ctx: Context<ClaimTestTokens>) -> Result<()> {
        crate::instructions::test_faucet::handle_claim_test_tokens(ctx)
    }

    /// Permanently disables a market's test faucet before safe market closure.
    ///
    /// # Inputs
    /// `ctx`: stored spot authority and canonical faucet configuration.
    ///
    /// # Errors
    /// Wrong authority or incorrect faucet/market/mint binding.
    ///
    /// # Returns
    /// `Ok(())` and a closure event; config rent is returned without handing mint authority to a
    /// wallet.
    pub fn close_test_faucet(ctx: Context<CloseTestFaucet>) -> Result<()> {
        crate::instructions::test_faucet::handle_close_test_faucet(ctx)
    }

    /// Lets an order owner cancel an open order, including while paused.
    ///
    /// # Inputs
    /// `ctx`: owner, ledger, order/level, exact FIFO hints and final-level price/rent hints;
    /// `order_id`: PDA-bound ID.
    ///
    /// # Errors
    /// Wrong owner/status, stale links, inconsistent backing/counters, refund overflow, locked
    /// underflow or incorrect rent recipient.
    ///
    /// # Returns
    /// `Ok(())` with a Canceled history account and refunded free balance; an empty level closes,
    /// even while paused.
    pub fn cancel_limit_order(ctx: Context<CancelLimitOrder>, order_id: u64) -> Result<()> {
        crate::instructions::cancel_limit_order::handle_cancel_limit_order(ctx, order_id)
    }

    /// Appends an order behind the current tail of an existing price level.
    ///
    /// # Inputs
    /// `ctx`: trader, Active market/ledger, canonical level/tail and new order; side, raw price and
    /// quantity.
    ///
    /// # Errors
    /// Invalid grid/notional, stale tail, misbound accounts, insufficient free funds, overflow or
    /// initialization failure.
    ///
    /// # Returns
    /// `Ok(())` after locking the trader's funds and extending the queue; earlier owners' claims
    /// and price links are unchanged.
    pub fn append_limit_order(
        ctx: Context<AppendLimitOrder>,
        side: OrderSide,
        price: u64,
        quantity: u64,
    ) -> Result<()> {
        crate::instructions::append_limit_order::handle_append_limit_order(
            ctx, side, price, quantity,
        )
    }

    /// Inserts an order at a new distinct sorted price level.
    ///
    /// # Inputs
    /// `ctx`: trader, Active market/ledger, new order/level and adjacent hints; side, raw price and
    /// quantity.
    ///
    /// # Errors
    /// Invalid grid/notional/ordering, stale neighbors, insufficient funds, overflow or account
    /// creation failure.
    ///
    /// # Returns
    /// `Ok(())` after an atomic level/order splice and counter advance; only new-best insertion
    /// changes the head.
    pub fn insert_limit_order(
        ctx: Context<InsertLimitOrder>,
        side: OrderSide,
        price: u64,
        quantity: u64,
    ) -> Result<()> {
        crate::instructions::insert_limit_order::handle_insert_limit_order(
            ctx, side, price, quantity,
        )
    }

    /// Creates the caller's canonical zeroed balance ledger for a market.
    ///
    /// # Inputs
    /// `ctx`: owner signer/payer, existing spot market and new `(market, owner)` ledger PDA.
    ///
    /// # Errors
    /// Duplicate ledger, incorrect PDA, insufficient rent or allocation failure.
    ///
    /// # Returns
    /// `Ok(())` with four zero free/locked buckets and an event; no tokens are deposited.
    pub fn initialize_trader_balance(ctx: Context<InitializeTraderBalance>) -> Result<()> {
        crate::instructions::initialize_trader_balance::handle_initialize_trader_balance(ctx)
    }

    /// Deposits base or quote tokens and credits the caller's free balance.
    ///
    /// # Inputs
    /// `ctx`: owner, ledger, selected market mint, source and vault; `amount`: positive mint atoms.
    ///
    /// # Errors
    /// Invalid amount/mint/owner, insufficient source funds, credit overflow or a failed SPL
    /// transfer.
    ///
    /// # Returns
    /// `Ok(())` after custody and the selected free bucket increase equally; locked buckets stay
    /// unchanged.
    pub fn deposit(ctx: Context<Deposit>, amount: u64) -> Result<()> {
        crate::instructions::deposit::handle_deposit(ctx, amount)
    }

    /// Withdraws free base or quote tokens to the caller's token account.
    ///
    /// # Inputs
    /// `ctx`: owner/ledger, market mint, owner destination and vault; `amount`: positive mint
    /// atoms.
    ///
    /// # Errors
    /// Wrong mint/destination, zero amount, insufficient free balance/vault funds or failed SPL
    /// transfer.
    ///
    /// # Returns
    /// `Ok(())` after both custody and the free claim decrease by `amount`; locked funds cannot be
    /// withdrawn.
    pub fn withdraw(ctx: Context<Withdraw>, amount: u64) -> Result<()> {
        crate::instructions::withdraw::handle_withdraw(ctx, amount)
    }

    /// Transfers accrued quote-denominated protocol revenue to a treasury.
    ///
    /// # Inputs
    /// `ctx`: super-admin, spot market/fees, quote mint/vault and governance destination; positive
    /// raw `amount`.
    ///
    /// # Errors
    /// Unauthorized governance, incorrect mint/destination, insufficient accrued fees/vault funds
    /// or failed token CPI.
    ///
    /// # Returns
    /// `Ok(())` after transferring fees and reducing the accumulator equally; trader claims are not
    /// debited.
    pub fn withdraw_protocol_fees(ctx: Context<WithdrawProtocolFees>, amount: u64) -> Result<()> {
        crate::instructions::withdraw_protocol_fees::handle_withdraw_protocol_fees(ctx, amount)
    }

    /// Settles against one best FIFO maker and removes it when fully filled.
    ///
    /// # Inputs
    /// `ctx`: taker, Active market/config/fees, maker/level, two ledgers and removal hints; side,
    /// raw limit and base-atom quantity.
    ///
    /// # Errors
    /// Same-side/noncrossing/self trade, skipped priority, incorrect grid/backing/accounts,
    /// insufficient funds, overflow or stale hints.
    ///
    /// # Returns
    /// `Ok(())` after one maker-price fill and fee accrual; partial priority is preserved and
    /// excess taker quantity is not posted.
    /// `expected_fee_bps` must equal the configured taker fee (`FeeQuoteChanged`).
    pub fn match_limit_order(
        ctx: Context<MatchLimitOrder>,
        taker_side: OrderSide,
        limit_price: u64,
        quantity: u64,
        expected_fee_bps: u16,
    ) -> Result<()> {
        crate::instructions::match_limit_order::handle_match_limit_order(
            ctx,
            taker_side,
            limit_price,
            quantity,
            expected_fee_bps,
        )
    }
}
