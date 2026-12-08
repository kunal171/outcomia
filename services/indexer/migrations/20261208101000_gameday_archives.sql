-- Save the exact bytes before any I/O. Persist the Turbo receipt separately
-- so a retry after a delayed gateway read can verify the original upload.
CREATE TABLE gameday_archives (
    fixture TEXT NOT NULL REFERENCES gameday_fixtures(id),
    kind TEXT NOT NULL CHECK (kind IN ('kickoff', 'result')),
    body TEXT NOT NULL,
    receipt TEXT CHECK (receipt ~ '^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$'),
    sha256 TEXT CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    published_at TIMESTAMPTZ,
    lease UUID,
    lease_until TIMESTAMPTZ,
    PRIMARY KEY (fixture, kind),
    CHECK ((lease IS NULL) = (lease_until IS NULL)),
    CHECK ((published_at IS NULL) = (sha256 IS NULL)),
    CHECK (published_at IS NULL OR receipt IS NOT NULL)
);
CREATE INDEX gameday_archives_pending ON gameday_archives(fixture, kind) WHERE published_at IS NULL;

ALTER TABLE gameday_fixtures ADD COLUMN score_archived BOOLEAN NOT NULL DEFAULT FALSE;
