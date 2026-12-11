-- Reserve attempts before sending so a lost RPC response cannot spend twice.
CREATE TABLE smart_wallet_enrollments (
    signature TEXT PRIMARY KEY,
    wallet TEXT NOT NULL,
    last_valid_height BIGINT NOT NULL CHECK (last_valid_height >= 0),
    preflight_rejected BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX smart_wallet_enrollments_wallet ON smart_wallet_enrollments(wallet, last_valid_height DESC);
CREATE INDEX smart_wallet_enrollments_recent ON smart_wallet_enrollments(created_at);
