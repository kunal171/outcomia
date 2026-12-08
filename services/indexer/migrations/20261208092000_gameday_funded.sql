ALTER TABLE gameday_fixtures
    ADD COLUMN paid_address TEXT UNIQUE,
    ADD COLUMN paid_rules_uri TEXT,
    ADD CHECK ((paid_address IS NULL) = (paid_rules_uri IS NULL));
ALTER TABLE gameday_teams
    ADD COLUMN paid_entry TEXT UNIQUE,
    ADD COLUMN tier TEXT CHECK (tier IN ('ten', 'fifty', 'hundred')),
    ADD CHECK ((paid_entry IS NULL) = (tier IS NULL));
