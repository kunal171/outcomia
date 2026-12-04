-- A Canton session records the party that signed in, so unlinking that
-- party ends it (issue #125). Older Canton sessions don't say which party
-- started them. Canton sign-in was not enabled in production, so they are
-- ended here rather than kept unrevocable.
ALTER TABLE user_sessions ADD COLUMN party TEXT;
DELETE FROM user_sessions WHERE method = 'canton';
ALTER TABLE user_sessions
  ADD CONSTRAINT user_sessions_party_matches_method
  CHECK ((method = 'canton') = (party IS NOT NULL));
CREATE INDEX user_sessions_user_party ON user_sessions(user_id, party)
  WHERE party IS NOT NULL;
