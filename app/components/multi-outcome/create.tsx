"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../preferences-provider";
import Link from "next/link";
import { AnchorProvider, BN } from "@anchor-lang/core";
import {
  useAnchorWallet,
  useConnection,
  useWallet,
} from "@solana/wallet-adapter-react";
import { PublicKey } from "@solana/web3.js";
import { getMint } from "@solana/spl-token";
import { PredictionRulesEditor } from "../prediction-rules-editor";
import {
  initialPredictionRulesDraft,
  serializePredictionRulesDraft,
  MAX_RULES_UPLOAD_BYTES,
  MULTI_INVALID_REFUND,
} from "../../lib/prediction-rules-draft";
import { parseMultiOutcomeRules, scheduleIssue } from "../../lib/prediction";
import {
  StoragePaymentRequired,
  uploadArweaveRules,
  verifyArweaveRules,
  RULES_GATEWAY,
  type ArweaveRulesUpload,
  type StorageQuote,
} from "../../lib/arweave-rules";
import { StoragePayment } from "../prediction/storage-payment";
import { getOutcomiaAccounts, deriveAdminRecordPda } from "../../lib/outcomia";
import { AppHeader } from "../app-header";
import { useProtocolRole } from "../protocol-role-provider";
import { getOutcomiaProgram, parseTokenAmount } from "../../lib/outcomia";
import {
  MULTI_OUTCOME_ENABLED,
  transactionBytes,
  type Terms,
} from "../../lib/multi-outcome";
import {
  creationTransactions,
  validateTerms,
} from "../../lib/multi-outcome-creation";
import { TermsRecovery } from "./terms-recovery";
import { documentReadUrls, readVerifiedDocument } from "../../lib/arweave-read";
import { getOutcomiaReadProgram } from "../../lib/outcomia";
import {
  canCreateClubMarket,
  readClub,
  readCollateralTokens,
  type CollateralToken,
} from "../../lib/clubs";
import {
  clubCreationTransactions,
  clubPriceAccount,
} from "../../lib/club-multi-outcome";
/** Public markets need an active protocol admin. With `club`, a member the
 * club's policy allows creates a club market; club admins resolve it. */
export function CreateMultiOutcome({ club }: { club?: string } = {}) {
  const { t } = useI18n();
  const clubKey = useMemo(() => (club ? new PublicKey(club) : null), [club]);
  const { connection } = useConnection(),
    wallet = useAnchorWallet(),
    { role, loading, error: roleError } = useProtocolRole();
  const { signMessage, signTransaction } = useWallet();
  const [clubAccess, setClubAccess] = useState<{
    name: string;
    allowed: boolean;
  } | null>(null);
  const [publicAccess, setPublicAccess] = useState(false);
  // Club markets pick their token from the protocol's list.
  const [tokens, setTokens] = useState<CollateralToken[] | null>(null);
  // Why the club cannot create markets right now (deposit), if anything.
  const [depositIssue, setDepositIssue] = useState<string | null>(null);
  useEffect(() => {
    if (!clubKey) return;
    let dead = false;
    const reader = getOutcomiaReadProgram(connection);
    readCollateralTokens(reader)
      .then((rows) => !dead && setTokens(rows.filter((r) => r.enabled)))
      .catch(() => !dead && setTokens([]));
    clubPriceAccount(reader, connection, clubKey)
      .then(() => !dead && setDepositIssue(null))
      .catch(
        (cause) =>
          !dead &&
          setDepositIssue(
            cause instanceof Error ? cause.message : String(cause),
          ),
      );
    return () => {
      dead = true;
    };
  }, [clubKey, connection]);
  useEffect(() => {
    if (!clubKey || !wallet) return;
    let dead = false;
    void readClub(getOutcomiaReadProgram(connection), clubKey)
      .then((snapshot) => {
        if (dead) return;
        const member = snapshot?.members.find((m) =>
          m.wallet.equals(wallet.publicKey),
        );
        setClubAccess(
          snapshot
            ? {
                name: snapshot.club.name,
                allowed: canCreateClubMarket(snapshot.club, member),
              }
            : { name: "", allowed: false },
        );
      })
      .catch(() => !dead && setClubAccess({ name: "", allowed: false }));
    return () => {
      dead = true;
    };
  }, [clubKey, wallet, connection]);
  const p = useMemo(
    () => (wallet ? getOutcomiaProgram(connection, wallet) : null),
    [connection, wallet],
  );
  const [name, setName] = useState(""),
    [labels, setLabels] = useState(""),
    [mint, setMint] = useState(""),
    [symbol, setSymbol] = useState(""),
    [tick, setTick] = useState("0.01"),
    [lot, setLot] = useState(""),
    [uri, setUri] = useState(""),
    [reviewed, setReviewed] = useState(false);
  const [draft, setDraft] = useState(() => ({
    ...initialPredictionRulesDraft(),
    conflictingEvidencePolicy:
      "Use the named source as authoritative. Document any revisions and apply the same cutoff to all outcomes.",
  }));
  const [criteria, setCriteria] = useState<Record<string, string>>({});
  const [externalRules, setExternalRules] = useState(false);
  const [uploaded, setUploaded] = useState<ArweaveRulesUpload | null>(null);
  // Past Turbo's free allowance: the quoted cost, then the approved one.
  const [storageQuote, setStorageQuote] = useState<StorageQuote | null>(null);
  const approvedStorage = useRef<StorageQuote | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const creator = wallet?.publicKey.toBase58() ?? "";
  const outcomeLabels = useMemo(
    () => labels.split("\n").filter((v) => v !== ""),
    [labels],
  );
  const preview = useMemo(() => {
    try {
      return {
        json: serializePredictionRulesDraft(
          { ...draft, fallbackEnabled: !clubKey },
          creator,
          outcomeLabels.map((label) => ({
            label,
            criteria:
              typeof criteria[label] === "string" ? criteria[label] : "",
          })),
        ),
        issue: null,
      };
    } catch (e) {
      return { json: null, issue: e instanceof Error ? e.message : String(e) };
    }
  }, [draft, creator, outcomeLabels, criteria, clubKey]);
  const [busy, setBusy] = useState(false),
    [stage, setStage] = useState(""),
    [error, setError] = useState(""),
    [created, setCreated] = useState("");
  const identity = useRef(wallet?.publicKey.toBase58() ?? "");
  identity.current = wallet?.publicKey.toBase58() ?? "";
  const [recoveryRevision, setRecoveryRevision] = useState(0);
  const lock = useRef(false),
    id = useRef<Uint8Array | null>(null);
  const mounted = useRef(false),
    request = useRef<AbortController | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      request.current?.abort();
    };
  }, []);
  useEffect(() => {
    setReviewed(false);
  }, [creator]);
  const admin = clubKey
    ? !!clubAccess?.allowed
    : role === "admin" || role === "super-admin";
  const checking = clubKey ? !!wallet && !clubAccess : loading;
  const accessError = clubKey ? null : roleError;
  return (
    <div className="app-shell">
      <AppHeader />
      <main className="route-shell route-shell-narrow">
        {clubKey ? (
          <Link className="market-type-back" href={`/clubs/${club}`}>
            {t("← Club")}
          </Link>
        ) : (
          <Link className="market-type-back" href="/markets/new">
            ← {t("Change market type")}
          </Link>
        )}
        <div className="route-heading">
          <h1>
            {clubKey
              ? t("Create a club multi-outcome market")
              : t("Create a multi-outcome market")}
          </h1>
          {clubAccess?.name && <p>{clubAccess.name}</p>}
        </div>
        {!MULTI_OUTCOME_ENABLED && (
          <div className="access-card" role="status">
            {t(
              "Creation is disabled until the matching program deployment is verified.",
            )}
          </div>
        )}
        {!wallet ? (
          <div className="access-card">
            {clubKey
              ? t("Connect a wallet to see your clubs.")
              : t("Connect your administrator wallet.")}
          </div>
        ) : checking ? (
          <div className="access-card">{t("Checking role…")}</div>
        ) : (
          !admin && (
            <div className="access-card">
              {clubKey
                ? t("This club's policy does not let you create markets.")
                : t("An active administrator role is required.")}
            </div>
          )
        )}
        {clubKey && admin && depositIssue && (
          <div className="access-card access-denied" role="alert">
            {t(depositIssue)}
          </div>
        )}
        {accessError && (
          <div className="access-card access-denied" role="alert">
            {accessError}
          </div>
        )}
        {admin && (
          <form
            ref={form}
            className="admin-card market-create-form"
            onChange={() => setReviewed(false)}
            onSubmit={(e) => {
              e.preventDefault();
              if (
                !p ||
                !wallet ||
                !MULTI_OUTCOME_ENABLED ||
                !admin ||
                lock.current ||
                !reviewed ||
                !preview.json ||
                accessError ||
                (!externalRules && !signMessage)
              )
                return;
              lock.current = true;
              const controller = new AbortController();
              request.current = controller;
              setBusy(true);
              setError("");
              const owner = wallet.publicKey,
                expected = owner.toBase58();
              void (async () => {
                try {
                  const assertCreator = () => {
                    if (
                      !mounted.current ||
                      controller.signal.aborted ||
                      identity.current !== expected
                    )
                      throw new Error(
                        "Wallet changed or creation was canceled. Reconnect before continuing.",
                      );
                  };
                  setStage("Validating market and rules…");
                  const content = preview.json!;
                  const rules = await parseMultiOutcomeRules(
                    new TextEncoder().encode(content).buffer,
                    outcomeLabels,
                  );
                  if (clubKey && rules.fallback)
                    throw new Error(
                      "Club markets have no fallback resolver; club admins resolve them",
                    );
                  const unbounded = scheduleIssue(rules, !!clubKey);
                  if (unbounded) throw new Error(unbounded);
                  if (clubKey) {
                    // Check the club's deposit before the paid rules upload.
                    await clubPriceAccount(
                      getOutcomiaReadProgram(connection),
                      connection,
                      clubKey,
                    );
                  } else {
                    const record = await getOutcomiaAccounts(
                      p,
                    ).adminRecord.fetchNullable(deriveAdminRecordPda(owner));
                    if (
                      !record ||
                      !record.authority.equals(owner) ||
                      !("active" in record.status)
                    )
                      throw new Error(
                        "An active administrator record is required before uploading rules",
                      );
                  }
                  assertCreator();
                  const mintKey = new PublicKey(mint),
                    info = await getMint(connection, mintKey),
                    payout = new BN(10).pow(new BN(info.decimals));
                  if (info.decimals < 1 || info.decimals > 18)
                    throw new Error(
                      "Use an SPL collateral mint with 1–18 decimals.",
                    );
                  const count = outcomeLabels.length;
                  const terms: Terms = {
                    resolver: rules.resolver,
                    fallback: clubKey ? null : rules.fallback,
                    outcomeLabels,
                    questionHash: rules.questionHash,
                    rulesHash: rules.rulesHash,
                    rulesUri: externalRules ? uri : `ar://${"0".repeat(43)}`,
                    closeTs: rules.closeTs,
                    earliestResolutionTs: rules.earliestResolutionTs,
                    resolutionDelaySeconds: rules.resolutionDelaySeconds,
                    payoutPerContract: payout,
                    priceTick: parseTokenAmount(
                      tick,
                      info.decimals,
                      "Price tick",
                    ),
                    quantityLot: lot
                      ? new BN(lot)
                      : new BN(count).div(new BN(count).gcd(payout)),
                  };
                  validateTerms(terms);
                  // Validate metadata and packet plans before any permanent upload.
                  id.current ??= crypto.getRandomValues(new Uint8Array(32));
                  const plan = (priceUpdate: PublicKey | null) =>
                    clubKey
                      ? clubCreationTransactions(
                          p,
                          owner,
                          clubKey,
                          id.current!,
                          mintKey,
                          terms,
                          name,
                          !publicAccess,
                          priceUpdate,
                        )
                      : creationTransactions(
                          p,
                          owner,
                          id.current!,
                          mintKey,
                          terms,
                          name,
                          symbol,
                        );
                  await plan(null);
                  assertCreator();
                  if (!externalRules) {
                    let upload =
                      uploaded?.content === content &&
                      uploaded.owner === expected
                        ? uploaded
                        : null;
                    if (!upload) {
                      setStage("Approve the rules upload in your wallet…");
                      upload = await uploadArweaveRules(
                        content,
                        {
                          publicKey: owner,
                          signMessage: async (message) => {
                            assertCreator();
                            return signMessage!(message);
                          },
                          signTransaction: signTransaction
                            ? async (transaction) => {
                                assertCreator();
                                return signTransaction(transaction);
                              }
                            : undefined,
                        },
                        { approved: approvedStorage.current },
                      );
                      if (mounted.current) setUploaded(upload);
                    }
                    assertCreator();
                    setStage("Verifying the uploaded JSON bytes…");
                    await verifyArweaveRules(upload, controller.signal);
                    terms.rulesUri = upload.uri;
                  } else {
                    // Any gateway serving the exact reviewed bytes will do.
                    const read = await readVerifiedDocument(
                      documentReadUrls(uri),
                      rules.rulesHash,
                      MAX_RULES_UPLOAD_BYTES,
                      fetch,
                      controller.signal,
                    );
                    if (read.state === "mismatch")
                      throw new Error(
                        "Published rules differ from the reviewed document.",
                      );
                    if (read.state !== "verified")
                      throw new Error(
                        "Published rules could not be verified. Check the URI and CORS access.",
                      );
                  }
                  assertCreator();
                  validateTerms(terms);
                  // Club markets re-check the deposit with a fresh SOL price.
                  const steps = await plan(
                      clubKey
                        ? await clubPriceAccount(
                            getOutcomiaReadProgram(connection),
                            connection,
                            clubKey,
                          )
                        : null,
                    ),
                    provider = p.provider as AnchorProvider;
                  const send = async (
                    tx: Parameters<typeof transactionBytes>[0],
                    label: string,
                  ) => {
                    if (!mounted.current || identity.current !== expected)
                      throw new Error(
                        "Wallet changed. Reconnect before continuing.",
                      );
                    setStage(label);
                    transactionBytes(tx, owner);
                    await provider.sendAndConfirm(tx);
                  };
                  for (let i = 0; i < steps.uploads.length; i++)
                    await send(
                      steps.uploads[i],
                      `Approve terms upload ${i + 1} of ${steps.uploads.length}`,
                    );
                  await send(steps.create, "Approve market creation");
                  if (mounted.current && identity.current === expected)
                    setCreated(steps.market.toBase58());
                  if (steps.cleanup)
                    await send(steps.cleanup, "Recover terms buffer rent");
                  setStage(
                    "Market created as a draft. Initialize its book, then open trading.",
                  );
                } catch (e) {
                  if (mounted.current && e instanceof StoragePaymentRequired)
                    setStorageQuote(e.quote);
                  else if (mounted.current)
                    setError(e instanceof Error ? e.message : String(e));
                } finally {
                  lock.current = false;
                  request.current = null;
                  if (mounted.current) {
                    setBusy(false);
                    setRecoveryRevision((v) => v + 1);
                  }
                }
              })();
            }}
          >
            <div className="form-section-heading">
              <span className="section-marker" aria-hidden="true">
                01
              </span>
              <div>
                <h2>{t("Market details")}</h2>
              </div>
            </div>
            <label>
              {t("Short display name")}
              <input
                disabled={busy}
                required
                maxLength={64}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label>
              {t("Outcomes (one per line, 2–8)")}
              <textarea
                disabled={busy}
                required
                value={labels}
                onChange={(e) => setLabels(e.target.value)}
              />
            </label>
            {clubKey ? (
              <label>
                {t("Collateral token")}
                <select
                  required
                  value={mint}
                  disabled={busy || !tokens?.length}
                  onChange={(e) => {
                    const token = tokens?.find(
                      (x) => x.mint.toBase58() === e.target.value,
                    );
                    setMint(e.target.value);
                    setSymbol(token?.symbol ?? "");
                  }}
                >
                  <option value="">
                    {tokens === null ? t("Loading…") : t("Choose a token")}
                  </option>
                  {tokens?.map((x) => (
                    <option key={x.mint.toBase58()} value={x.mint.toBase58()}>
                      {`${x.symbol} · ${x.mint.toBase58().slice(0, 4)}…${x.mint.toBase58().slice(-4)}`}
                    </option>
                  ))}
                </select>
                {tokens?.length === 0 && (
                  <small role="alert">
                    {t(
                      "No tokens are listed for club markets yet. Ask the protocol admin to add one.",
                    )}
                  </small>
                )}
              </label>
            ) : (
              <>
                <label>
                  {t("Collateral mint")}
                  <input
                    disabled={busy}
                    required
                    value={mint}
                    onChange={(e) => setMint(e.target.value)}
                  />
                </label>
                <label>
                  {t("Collateral symbol")}
                  <input
                    disabled={busy}
                    required
                    maxLength={16}
                    value={symbol}
                    onChange={(e) => setSymbol(e.target.value)}
                  />
                </label>
              </>
            )}
            <label>
              {t("Price increment per contract")}
              <input
                disabled={busy}
                required
                inputMode="decimal"
                value={tick}
                onChange={(e) => setTick(e.target.value)}
              />
            </label>
            {clubKey && (
              <label className="rules-checkbox">
                <input
                  type="checkbox"
                  checked={publicAccess}
                  disabled={busy}
                  onChange={(e) => setPublicAccess(e.target.checked)}
                />
                {t(
                  "Public market: anyone can trade. Leave unchecked to admit only current club members.",
                )}
              </label>
            )}
            {clubKey && (
              <p className="rules-help">
                {t(
                  "Club markets have no fallback resolver: any current club admin resolves them. After creation, open the market page to initialize its book and open trading.",
                )}
              </p>
            )}
            <details className="inline-explainer">
              <summary>{t("Advanced trading settings")}</summary>
              <label>
                {t("Contract lot")}
                <input
                  disabled={busy}
                  inputMode="numeric"
                  value={lot}
                  onChange={(e) => setLot(e.target.value)}
                />
                <small>
                  {t(
                    "Optional; defaults to the smallest lot that permits exact equal Invalid refunds.",
                  )}
                </small>
              </label>
            </details>
            <details className="inline-explainer">
              <summary>{t("How does the price increment work?")}</summary>
              <p>
                {t(
                  "For example, a 0.01 increment allows prices of 0.50 or 0.51, but not 0.505.",
                )}
              </p>
            </details>
            <PredictionRulesEditor
              clubMarket={!!clubKey}
              value={draft}
              creator={creator}
              disabled={busy}
              json={preview.json}
              issue={preview.issue}
              onChange={(value) => {
                setDraft(value);
                setReviewed(false);
              }}
              outcomeCriteria={
                <>
                  {outcomeLabels.map((label, index) => (
                    <label key={index}>
                      {t("Outcome {number} criteria — {label}", {
                        number: index + 1,
                        label,
                      })}
                      <textarea
                        required
                        rows={3}
                        aria-label={t("Outcome {number} criteria", {
                          number: index + 1,
                        })}
                        value={
                          typeof criteria[label] === "string"
                            ? criteria[label]
                            : ""
                        }
                        onChange={(e) =>
                          setCriteria((current) => ({
                            ...current,
                            [label]: e.target.value,
                          }))
                        }
                      />
                    </label>
                  ))}
                  <p className="rules-help">
                    {t(
                      "One outcome wins and pays one collateral token per contract.",
                    )}{" "}
                    {MULTI_INVALID_REFUND}
                  </p>
                </>
              }
            />
            <details className="inline-explainer">
              <summary>{t("Already published these rules?")}</summary>
              <label className="rules-checkbox">
                <input
                  disabled={busy}
                  type="checkbox"
                  checked={externalRules}
                  onChange={(e) => setExternalRules(e.target.checked)}
                />
                {t("Use an existing rules document")}
              </label>
              {externalRules && (
                <label>
                  {t("Published rules URI")}
                  <input
                    disabled={busy}
                    required
                    aria-label={t("Published rules URI")}
                    value={uri}
                    maxLength={200}
                    onChange={(e) => setUri(e.target.value)}
                  />
                  <small>
                    {t(
                      "The published bytes must exactly match the generated JSON, including its final newline.",
                    )}
                  </small>
                </label>
              )}
            </details>
            {!externalRules && !signMessage && (
              <p className="access-denied" role="alert">
                {t(
                  "This wallet does not support message signing. Choose a wallet with message signing to upload the rules.",
                )}
              </p>
            )}
            <label className="rules-checkbox rules-review">
              <input
                disabled={busy}
                type="checkbox"
                checked={reviewed}
                onChange={(e) => {
                  e.stopPropagation();
                  setReviewed(e.target.checked);
                }}
              />
              {t(
                externalRules
                  ? "I reviewed the immutable outcomes, collateral, rules and resolution terms."
                  : "I reviewed these rules and authorize their public, permanent upload. If Turbo's free allowance is used up, you see the cost before anything is paid.",
              )}
            </label>
            <p className="rules-help">
              {t(
                "Rules upload is permanent, even if market creation is canceled. Retrying unchanged rules reuses the upload.",
              )}
            </p>
            <p className="rules-help">
              {t(
                "Large terms may require several wallet approvals. Partial terms uploads create no market, and their rent can be recovered below.",
              )}
            </p>
            {clubKey && !publicAccess && (
              <p className="rules-help">
                {t(
                  "Members only limits who can trade. The rules are still published on Arweave for anyone to read.",
                )}
              </p>
            )}
            {storageQuote && (
              <StoragePayment
                quote={storageQuote}
                canSignTransactions={!!signTransaction}
                busy={busy}
                onApprove={() => {
                  approvedStorage.current = storageQuote;
                  setStorageQuote(null);
                  form.current?.requestSubmit();
                }}
                onCancel={() => setStorageQuote(null)}
              />
            )}
            {stage && (
              <p className="rules-progress" role="status">
                {t(stage)}
              </p>
            )}
            <button
              className="primary-button"
              type="submit"
              disabled={
                busy ||
                !admin ||
                !MULTI_OUTCOME_ENABLED ||
                !wallet ||
                !reviewed ||
                !preview.json ||
                !!accessError ||
                (!externalRules && !signMessage) ||
                !!created
              }
            >
              {t(
                busy
                  ? "Creating draft…"
                  : externalRules
                    ? "Review creation in wallet"
                    : "Upload rules & create draft",
              )}
            </button>
          </form>
        )}
        {uploaded && (
          <div className="access-card rules-upload-receipt">
            <h2>{t("Rules upload saved")}</h2>
            <p>
              {t(
                uploaded.content === preview.json && uploaded.owner === creator
                  ? "This upload can be reused for the current rules."
                  : "The rules or creator changed. Creation will require a new upload.",
              )}
            </p>
            <a
              href={`${RULES_GATEWAY}${uploaded.id}`}
              target="_blank"
              rel="noreferrer"
            >
              {t("View uploaded JSON ↗")}
            </a>
            <code>{uploaded.uri}</code>
            <button
              type="button"
              className="admin-action-button"
              onClick={() => {
                const url = URL.createObjectURL(
                  new Blob([JSON.stringify(uploaded, null, 2)], {
                    type: "application/json",
                  }),
                );
                const link = document.createElement("a");
                link.href = url;
                link.download = "outcomia-rules-upload-receipt.json";
                link.click();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
              }}
            >
              {t("Download upload receipt")}
            </button>
          </div>
        )}
        <TermsRecovery
          program={p}
          owner={wallet?.publicKey ?? null}
          revision={recoveryRevision}
          disabled={busy}
        />
        {error && (
          <div className="access-card access-denied" role="alert">
            {error}
          </div>
        )}
        {created && (
          <p>
            <Link href={`/predictions/multi/${created}`}>
              {t("Open created market →")}
            </Link>
          </p>
        )}
      </main>
    </div>
  );
}
