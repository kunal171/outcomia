-- Account types the last scan left out because the program owns too many
-- accounts. Their rows are kept but stale, so reads of them are refused.
ALTER TABLE account_sync ADD COLUMN held TEXT[] NOT NULL DEFAULT '{}';
