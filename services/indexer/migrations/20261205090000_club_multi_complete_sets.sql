-- Club multi-outcome markets (#68) split and merge through their own
-- instruction; count those legs in positions and profit like the others.
CREATE OR REPLACE VIEW complete_set_legs AS
SELECT i.signature, i.execution_index, t.slot, t.transaction_index, t.block_time,
       i.accounts->>'owner' AS wallet, i.accounts->>'market' AS market,
       o.outcome::text AS outcome,
       CASE WHEN (i.arguments->>'split')::boolean THEN q.quantity ELSE -q.quantity END AS contracts,
       CASE WHEN o.outcome <> 0 THEN 0
            WHEN (i.arguments->>'split')::boolean THEN -q.quantity * a.payout
            ELSE q.quantity * a.payout END AS cash
  FROM decoded_instructions i
  JOIN chain_transactions t USING (signature)
  JOIN market_assets a ON a.market = i.accounts->>'market'
 CROSS JOIN LATERAL (SELECT (i.arguments->>'quantity')::numeric AS quantity) q
 CROSS JOIN LATERAL generate_series(0, a.outcome_count - 1) AS o(outcome)
 WHERE i.instruction_name IN ('shared_complete_set', 'multi_outcome_complete_set',
                              'club_complete_set', 'club_multi_outcome_complete_set')
   AND a.kind IN ('BINARY', 'MULTI');
