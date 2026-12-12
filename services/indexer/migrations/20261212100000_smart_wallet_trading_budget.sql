-- Passkey approvals share a wallet nonce across collateral and trading.
-- The two operations have independent sponsorship budgets.
ALTER TABLE smart_wallet_collateral_attempts
    ADD COLUMN trading BOOLEAN NOT NULL DEFAULT FALSE;
