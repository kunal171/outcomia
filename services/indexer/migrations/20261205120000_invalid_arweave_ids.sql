-- An ar:// reference whose ID no upload can have (wrong length, characters
-- or trailing bits) is marked invalid and never sent to Arweave.
ALTER TABLE archived_documents DROP CONSTRAINT archived_documents_status_check;
ALTER TABLE archived_documents ADD CONSTRAINT archived_documents_status_check CHECK (
    status IN ('pending', 'stored', 'mismatch', 'unreachable', 'too_large', 'external', 'invalid')
);
UPDATE archived_documents SET status = 'invalid'
WHERE reference LIKE 'ar://%'
  AND reference !~ '^ar://[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$'
  AND status <> 'stored';
