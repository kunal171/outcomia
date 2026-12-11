-- The WebAuthn handle belongs to the credential and survives a profile merge.
-- Financial accounts remain keyed by the existing Solana wallet address.
CREATE TABLE passkey_credentials (
    credential_id BYTEA PRIMARY KEY,
    user_handle UUID NOT NULL UNIQUE,
    user_id UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    credential JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Ceremony state is server-side and bound to the browser's challenge cookie.
CREATE TABLE passkey_challenges (
    challenge_hash TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('register', 'add', 'sign_in', 'link_wallet')),
    user_handle UUID,
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    session_hash TEXT,
    wallet TEXT,
    wallet_challenge_hash TEXT,
    state JSONB NOT NULL,
    client_hash TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL,
    CHECK ((kind IN ('sign_in', 'link_wallet')) = (user_handle IS NULL)),
    CHECK ((kind IN ('add', 'link_wallet')) = (user_id IS NOT NULL AND session_hash IS NOT NULL AND wallet IS NOT NULL)),
    CHECK ((kind = 'link_wallet') = (wallet_challenge_hash IS NOT NULL))
);
CREATE INDEX passkey_challenges_expiry ON passkey_challenges(expires_at);
CREATE INDEX passkey_challenges_recent ON passkey_challenges(client_hash, created_at);

ALTER TABLE user_sessions DROP CONSTRAINT user_sessions_method_check;
ALTER TABLE user_sessions ADD CONSTRAINT user_sessions_method_check
    CHECK (method IN ('solana', 'canton', 'passkey'));

-- A wallet link needs an explicit signed link message and the same passkey
-- session that requested it. Legacy sign-in and Canton flows use nulls here.
ALTER TABLE login_challenges ADD COLUMN passkey_link_session TEXT;
ALTER TABLE login_challenges ADD COLUMN passkey_link_approved BOOLEAN NOT NULL DEFAULT FALSE;
