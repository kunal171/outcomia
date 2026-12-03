//! Closes finished orders so their rent goes back to the owner.
//!
//! A filled or cancelled order is already out of its queue and holds no funds,
//! so anyone may close it. The rent always goes to the order's owner.
use crate::{errors::order, state::*};
use anchor_lang::prelude::*;

#[derive(Accounts)]
pub struct CloseFinishedSharedOrder<'info> {
    /// Shared and club books both use this account type.
    #[account(mut, close = owner,
        constraint = order.status != OrderStatus::Open @ order::OrderStillOpen)]
    pub order: Account<'info, SharedOrder>,
    /// CHECK: Receives the rent; must be the order's owner.
    #[account(mut, address = order.owner @ order::UnauthorizedOrderOwner)]
    pub owner: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct CloseFinishedMultiOutcomeOrder<'info> {
    #[account(mut, close = owner,
        constraint = order.status != OrderStatus::Open @ order::OrderStillOpen)]
    pub order: Account<'info, MultiOutcomeOrder>,
    /// CHECK: Receives the rent; must be the order's owner.
    #[account(mut, address = order.owner @ order::UnauthorizedOrderOwner)]
    pub owner: UncheckedAccount<'info>,
}
