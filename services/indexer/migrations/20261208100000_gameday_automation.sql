-- The schedule is visible before a roster exists. Provider IDs are namespaced
-- so they cannot collide with the ESPN IDs used by legacy GameDay.
CREATE TABLE gameday_schedule (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
    competition TEXT NOT NULL,
    kickoff TIMESTAMPTZ NOT NULL,
    home_id BIGINT NOT NULL,
    away_id BIGINT NOT NULL CHECK (away_id <> home_id),
    scheduled BOOLEAN NOT NULL
);
CREATE INDEX gameday_schedule_kickoff ON gameday_schedule(kickoff) WHERE scheduled;

-- A funded roster may be staged while its chain registration is in flight.
-- Keep it closed to both public entry and the existing free draw worker.
ALTER TABLE gameday_fixtures
    ADD COLUMN entries_pending BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN automated BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN source_home_id BIGINT,
    ADD COLUMN source_away_id BIGINT;
