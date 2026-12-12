-- A combined approval spends from both the collateral and trading budgets.
ALTER TABLE smart_wallet_collateral_attempts
    ADD COLUMN funded_trade BOOLEAN NOT NULL DEFAULT FALSE
        CHECK (NOT funded_trade OR trading);
