import { randomUUID } from "node:crypto";
import { jsonQuery, query } from "./database.mjs";
import { kickoffDocument, resultDocument } from "./documents.mjs";

// Preserve the precise bytes in SQL stdin. Base64 has no SQL quotes or
// escapes, and avoids the OS argv size limit for an entire match's entries.
function bodySql(document) {
  const base64 = Buffer.from(JSON.stringify(document), "utf8").toString(
    "base64",
  );
  return `convert_from(decode('${base64}','base64'),'UTF8')`;
}

export async function queueArchives(readChain, report) {
  const fixtures = jsonQuery(`
    SELECT json_build_object('id',f.id,'title',f.title,'kickoff',f.kickoff,'starters',f.starters,
      'paidAddress',f.paid_address,'paidRulesUri',f.paid_rules_uri,'paired',f.paired,
      'score',f.match_score,'revision',f.score_revision,'entriesFrozen',k.kind IS NOT NULL,
      'kickoffReceipt',k.receipt,'kickoffHash',k.sha256)
    FROM gameday_fixtures f
    LEFT JOIN gameday_archives k ON k.fixture=f.id AND k.kind='kickoff'
    LEFT JOIN gameday_archives r ON r.fixture=f.id AND r.kind='result'
    WHERE f.automated AND NOT f.entries_pending AND f.kickoff <= clock_timestamp()
      AND r.kind IS NULL
      AND (k.kind IS NULL OR (k.published_at IS NOT NULL AND (
        f.match_score->>'state' IN ('final','void') OR
        (f.paid_address IS NOT NULL AND f.kickoff + interval '7 days' <= now())
      )))
    ORDER BY f.kickoff DESC;
  `);
  for (const fixture of fixtures) {
    try {
      const chain = fixture.paidAddress ? await readChain(fixture.id) : null;
      const teams = jsonQuery(
        `
        SELECT json_build_object('id',id,'players',players,'captain',captain,'mode',mode,
          'opponent',opponent,'status',status,'autoMatch',auto_match,'paidEntry',paid_entry)
        FROM gameday_teams WHERE fixture=:'id';
      `,
        { id: fixture.id },
      );
      if (!fixture.entriesFrozen) {
        // Free entry and the draw serialize under a fixture row lock. Wait
        // for the draw transaction to commit before taking the snapshot, so
        // any last valid entry holding the lock has also committed.
        if (!fixture.paidAddress && !fixture.paired) continue;
        const document = kickoffDocument(fixture, teams, chain);
        if (!document) continue;
        query(
          `
          INSERT INTO gameday_archives(fixture,kind,body)
          VALUES (:'id','kickoff',${bodySql(document)})
          ON CONFLICT DO NOTHING;
        `,
          { id: fixture.id },
        );
      } else {
        const document = resultDocument(fixture, teams, chain, {
          uri: `ar://${fixture.kickoffReceipt}`,
          sha256: fixture.kickoffHash,
        });
        if (!document) continue;
        // Freeze precisely the reviewed score revision captured in this
        // document. A concurrent score correction wins or retries cleanly.
        query(
          `
          WITH frozen AS (
            UPDATE gameday_fixtures SET score_archived=true
            WHERE id=:'id' AND NOT score_archived AND score_revision=:'revision'::int
            RETURNING id
          )
          INSERT INTO gameday_archives(fixture,kind,body)
          SELECT id,'result',${bodySql(document)} FROM frozen;
        `,
          { id: fixture.id, revision: fixture.revision },
        );
      }
    } catch (error) {
      report(fixture.id, error);
    }
  }
}

/** Lease one pending job at a time. A restart can resume a known upload ID
 * even if the gateway had never served its bytes to the original worker. */
export async function publishArchive(upload) {
  const lease = randomUUID();
  const [job] = jsonQuery(
    `
    WITH next AS (
      SELECT fixture,kind FROM gameday_archives
      WHERE published_at IS NULL AND (lease_until IS NULL OR lease_until < now())
      ORDER BY lease_until NULLS FIRST, fixture, kind
      LIMIT 1 FOR UPDATE SKIP LOCKED
    )
    UPDATE gameday_archives j SET lease=:'lease'::uuid, lease_until=now() + interval '5 minutes'
    FROM next WHERE j.fixture=next.fixture AND j.kind=next.kind
    RETURNING json_build_object('fixture',j.fixture,'kind',j.kind,'body',j.body,'receipt',j.receipt);
  `,
    { lease },
  );
  if (!job) return false;
  try {
    const saved = await upload(Buffer.from(job.body, "utf8"), {
      documentType: `gameday-${job.kind}`,
      receiptId: job.receipt,
      readAttempts: 1,
      onReceipt(id) {
        requireLease(
          `
          UPDATE gameday_archives SET receipt=:'receipt'
          WHERE lease=:'lease'::uuid RETURNING receipt;
        `,
          { receipt: id, lease },
        );
      },
    });
    requireLease(
      `
      UPDATE gameday_archives SET published_at=now(), sha256=:'sha', lease=NULL, lease_until=NULL
      WHERE lease=:'lease'::uuid AND receipt=:'receipt' RETURNING receipt;
    `,
      { sha: saved.sha256, receipt: saved.id, lease },
    );
  } catch (error) {
    query(
      `
      UPDATE gameday_archives SET lease_until=now()+interval '1 minute'
      WHERE lease=:'lease'::uuid;
    `,
      { lease },
    );
    throw error;
  }
  return true;
}

function requireLease(sql, values) {
  if (!query(sql, values)) throw new Error("GameDay archive lease expired.");
}
