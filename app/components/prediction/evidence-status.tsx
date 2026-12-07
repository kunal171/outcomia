"use client";
import { useEffect, useState } from "react";
import { useI18n } from "../preferences-provider";
import { checkEvidence, type EvidenceCheck } from "../../lib/evidence-check";
import { rulesDocumentUrl } from "../../lib/prediction-display";
import { EvidenceDialog } from "./evidence-dialog";

const hex = (bytes: ArrayLike<number>) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

/** A proposal's evidence: whether the file matches the on-chain SHA-256, a
 * dialog that lays it out, and the hash itself. Only ar:// and HTTPS
 * references can be opened. */
export function EvidenceStatus({
  uri,
  hash,
}: {
  uri: string;
  hash: ArrayLike<number>;
}) {
  const { t } = useI18n();
  const url = rulesDocumentUrl(uri);
  const fingerprint = hex(hash);
  const key = `${uri}#${fingerprint}`;
  const [checked, setChecked] = useState<{
    key: string;
    result: EvidenceCheck;
  } | null>(null);
  useEffect(() => {
    let live = true;
    void checkEvidence(uri, hash).then((result) => {
      if (live) setChecked({ key, result });
    });
    return () => {
      live = false;
    };
    // The hash contents identify the evidence; the array itself is re-created.
  }, [key]);
  const result = checked?.key === key ? checked.result : null;

  const [badge, label] = !result
    ? ["", t("Checking evidence…")]
    : result.state === "verified"
      ? ["ui-badge-yes", t("Matches the on-chain evidence hash")]
      : result.state === "mismatch"
        ? ["ui-badge-no", t("Does not match the on-chain evidence hash")]
        : ["ui-badge-warn", t("Not checked")];
  const note =
    result?.state !== "unavailable"
      ? null
      : result.reason === "unsupported"
        ? t("Not an ar:// or HTTPS reference, so it cannot be opened here.")
        : result.reason === "too-large"
          ? t("Too large to check here. Download it and compare the SHA-256.")
          : t(
              "The evidence could not be loaded. Download it and compare the SHA-256.",
            );

  return (
    <div className="evidence-status">
      <p>
        {url ? (
          <EvidenceDialog
            uri={uri}
            url={url}
            fingerprint={fingerprint}
            result={result}
          />
        ) : (
          <code className="shared-address">{uri}</code>
        )}{" "}
        <span className={`ui-badge ${badge}`} role="status">
          {label}
        </span>
      </p>
      {note && <p className="rules-help">{note}</p>}
      <details>
        <summary>{t("Evidence fingerprint")}</summary>
        <code className="shared-address">{fingerprint}</code>
      </details>
    </div>
  );
}
