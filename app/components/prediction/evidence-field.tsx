"use client";
import { useEffect, useRef, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { useI18n } from "../preferences-provider";
import {
  EVIDENCE_TYPES,
  evidenceHash,
  evidenceIssue,
  hashHex,
  saveEvidenceUpload,
  savedEvidenceUpload,
  StoragePaymentRequired,
  uploadArweaveEvidence,
  verifyArweaveEvidence,
  type ArweaveEvidenceUpload,
  type StorageQuote,
} from "../../lib/arweave-rules";
import { StoragePayment } from "./storage-payment";
import { rulesDocumentUrl } from "../../lib/prediction-display";
import {
  ARWEAVE_REQUIRED,
  MAX_REFERENCE_BYTES,
  referenceIssue,
} from "../../lib/document-reference";

export interface Evidence {
  uri: string;
  hash: number[];
}

/** Resolution evidence for a proposal: the resolver picks the exact file,
 * the app hashes it and uploads it to Arweave, then checks the gateway serves
 * the same bytes. A file already published elsewhere can be referenced
 * instead. Receipts are kept, so a failed transaction reuses the upload. */
export function EvidenceField({
  disabled,
  onChange,
}: {
  disabled: boolean;
  onChange: (evidence: Evidence | null) => void;
}) {
  const { t } = useI18n();
  const { publicKey, signMessage, signTransaction } = useWallet();
  const owner = publicKey?.toBase58() ?? "";
  const [file, setFile] = useState<{
    bytes: Uint8Array;
    hash: number[];
    type: string;
  } | null>(null);
  const [upload, setUpload] = useState<ArweaveEvidenceUpload | null>(null);
  // The gateway served exactly the chosen bytes for `upload`.
  const [verified, setVerified] = useState(false);
  const [external, setExternal] = useState(false);
  const [uri, setUri] = useState("");
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState("");
  const [issue, setIssue] = useState("");
  // Past Turbo's free allowance: the cost waiting for the user's approval.
  const [quote, setQuote] = useState<StorageQuote | null>(null);
  const read = useRef(0);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const changed = useRef(onChange);
  changed.current = onChange;

  // The proposal gets evidence only when the reference and the file agree.
  const valid =
    file &&
    (external
      ? referenceIssue(uri.trim()) === null
      : verified &&
        upload?.owner === owner &&
        hashHex(upload.sha256) === hashHex(file.hash));
  const reference = external ? uri.trim() : (upload?.uri ?? "");
  const result = valid ? reference : "";
  const fingerprint = file ? hashHex(file.hash) : "";
  // `file.hash` changes only with `fingerprint`.
  const hash = file?.hash;
  useEffect(() => {
    changed.current(result && hash ? { uri: result, hash } : null);
  }, [result, fingerprint, hash]);

  async function choose(chosen: File | undefined) {
    const version = ++read.current;
    request.current?.abort();
    setFile(null);
    setUpload(null);
    setVerified(false);
    setIssue("");
    setStage("");
    setQuote(null);
    if (!chosen) return;
    const problem = evidenceIssue(chosen.size, chosen.type);
    if (problem && !external) setIssue(problem);
    try {
      const bytes = new Uint8Array(await chosen.arrayBuffer());
      const hash = await evidenceHash(bytes);
      if (version !== read.current) return;
      setFile({ bytes, hash, type: chosen.type });
      // The same file from the same wallet: reuse the earlier upload.
      const saved = owner ? savedEvidenceUpload(owner, hash) : null;
      if (saved) {
        setUpload(saved);
        setStage("You uploaded this file before. Verify it to reuse it.");
      }
    } catch (e) {
      if (version === read.current)
        setIssue(e instanceof Error ? e.message : String(e));
    }
  }

  async function send(approved: StorageQuote | null = null) {
    if (!file || !publicKey || !signMessage) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setIssue("");
    setQuote(null);
    try {
      let done = upload;
      if (!done || done.owner !== owner) {
        setStage("Approve the evidence upload in your wallet…");
        done = await uploadArweaveEvidence(
          file.bytes,
          file.type,
          { publicKey, signMessage, signTransaction },
          controller.signal,
          { approved },
        );
        // Keep the receipt even if verification or the proposal fails.
        saveEvidenceUpload(done);
        setUpload(done);
        setVerified(false);
      }
      setStage("Verifying the uploaded bytes…");
      await verifyArweaveEvidence(done, file.bytes, controller.signal);
      setVerified(true);
      setStage("Uploaded and verified.");
    } catch (e) {
      if (e instanceof StoragePaymentRequired) setQuote(e.quote);
      else setIssue(e instanceof Error ? e.message : String(e));
      setStage("");
    } finally {
      setBusy(false);
      request.current = null;
    }
  }

  const link = reference ? rulesDocumentUrl(reference) : null;
  const referenceProblem =
    external && uri.trim() ? referenceIssue(uri.trim()) : null;
  return (
    <div className="evidence-field">
      <label>
        {t("Exact evidence file")}
        <input
          type="file"
          accept={external ? undefined : EVIDENCE_TYPES.join(",")}
          disabled={disabled || busy}
          onChange={(e) => void choose(e.target.files?.[0])}
        />
      </label>
      {file && (
        <p className="rules-help">
          {t("SHA-256")}: <code>{fingerprint}</code>
        </p>
      )}
      {!external && (
        <>
          <button
            type="button"
            disabled={
              disabled ||
              busy ||
              !file ||
              !signMessage ||
              !!evidenceIssue(file.bytes.byteLength, file.type) ||
              verified
            }
            onClick={() => void send()}
          >
            {upload ? t("Verify upload") : t("Upload evidence to Arweave")}
          </button>
          <p className="rules-help">
            {t(
              "Uploads are public and permanent, up to 96 KB. Past Turbo's free allowance, you see the cost before anything is paid.",
            )}
          </p>
          {!signMessage && (
            <p className="access-denied" role="alert">
              {t(
                "This wallet does not support message signing. Choose a wallet with message signing to upload evidence.",
              )}
            </p>
          )}
        </>
      )}
      <details className="inline-explainer">
        <summary>{t("Already published this file?")}</summary>
        <label className="rules-checkbox">
          <input
            type="checkbox"
            checked={external}
            disabled={disabled || busy}
            onChange={(e) => {
              setExternal(e.target.checked);
              setIssue("");
            }}
          />
          {t("Use an existing reference")}
        </label>
        {external && (
          <label>
            {t("Evidence reference")}
            <input
              value={uri}
              maxLength={MAX_REFERENCE_BYTES}
              disabled={disabled}
              onChange={(e) => setUri(e.target.value)}
              placeholder="ar://…"
            />
            <small>
              {ARWEAVE_REQUIRED
                ? t("An ar:// address serving exactly the chosen file's bytes.")
                : t(
                    "An ar:// or HTTPS address serving exactly the chosen file's bytes.",
                  )}
            </small>
          </label>
        )}
        {referenceProblem && (
          <p className="access-denied" role="alert">
            {t(referenceProblem)}
          </p>
        )}
      </details>
      {quote && (
        <StoragePayment
          quote={quote}
          canSignTransactions={!!signTransaction}
          busy={busy}
          onApprove={() => void send(quote)}
          onCancel={() => setQuote(null)}
        />
      )}
      {stage && (
        <p className="rules-progress" role="status">
          {t(stage)}
        </p>
      )}
      {upload && !external && link && (
        <p className="rules-help">
          <a href={link} target="_blank" rel="noreferrer">
            {upload.uri} ↗
          </a>{" "}
          <button
            type="button"
            className="admin-action-button"
            onClick={() => {
              const url = URL.createObjectURL(
                new Blob([JSON.stringify(upload, null, 2)], {
                  type: "application/json",
                }),
              );
              const a = document.createElement("a");
              a.href = url;
              a.download = "outcomia-evidence-upload-receipt.json";
              a.click();
              setTimeout(() => URL.revokeObjectURL(url), 1000);
            }}
          >
            {t("Download upload receipt")}
          </button>
        </p>
      )}
      {issue && (
        <p className="access-denied" role="alert">
          {t(issue)}
        </p>
      )}
    </div>
  );
}
