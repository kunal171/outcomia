ALTER TABLE gameday_fixtures
    ADD COLUMN score_revision INTEGER NOT NULL DEFAULT 0 CHECK (score_revision >= 0),
    ADD COLUMN match_score JSONB,
    ADD CONSTRAINT gameday_score_has_revision CHECK ((score_revision = 0) = (match_score IS NULL));
