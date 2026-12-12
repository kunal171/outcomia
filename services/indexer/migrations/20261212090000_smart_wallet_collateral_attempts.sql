-- Each proof authorizes one wallet nonce. Hold its reservation until finality
-- consumes the nonce, or the blockhash expires.
CREATE TABLE smart_wallet_collateral_attempts (
    signature TEXT PRIMARY KEY,
    wallet TEXT NOT NULL,
    wallet_nonce TEXT NOT NULL,
    last_valid_height BIGINT NOT NULL CHECK (last_valid_height >= 0),
    preflight_rejected BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX smart_wallet_collateral_pending
    ON smart_wallet_collateral_attempts(wallet, wallet_nonce, last_valid_height DESC);
CREATE INDEX smart_wallet_collateral_recent ON smart_wallet_collateral_attempts(created_at);
