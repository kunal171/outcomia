-- Rules and evidence documents referenced on chain. The indexer keeps a copy
-- whose SHA-256 matches the on-chain hash, and records when an ar:// upload
-- is included in an Arweave block.
CREATE TABLE archived_documents (
    reference TEXT NOT NULL CHECK (char_length(reference) <= 200),
    sha256 BYTEA NOT NULL CHECK (octet_length(sha256) = 32),
    kind TEXT NOT NULL CHECK (kind IN ('rules', 'evidence')),
    first_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    -- external: an HTTPS reference; the indexer does not fetch arbitrary hosts.
    status TEXT NOT NULL DEFAULT 'pending' CHECK (
        status IN ('pending', 'stored', 'mismatch', 'unreachable', 'too_large', 'external')
    ),
    content BYTEA,
    fetched_at TIMESTAMPTZ,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    block_height BIGINT,
    block_time TIMESTAMPTZ,
    checked_at TIMESTAMPTZ,
    warned_at TIMESTAMPTZ,
    PRIMARY KEY (reference, sha256),
    CHECK ((status = 'stored') = (content IS NOT NULL))
);
CREATE INDEX archived_documents_due ON archived_documents(next_attempt_at)
    WHERE status IN ('pending', 'mismatch', 'unreachable');
CREATE INDEX archived_documents_unconfirmed ON archived_documents(checked_at NULLS FIRST)
    WHERE block_height IS NULL AND reference LIKE 'ar://%';
-- Discovery reads only the instructions that carry a document reference.
CREATE INDEX decoded_instructions_name ON decoded_instructions(instruction_name);
