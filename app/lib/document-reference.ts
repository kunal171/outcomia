/** Which references new rules and evidence may use. Mainnet builds set
 * `NEXT_PUBLIC_REQUIRE_ARWEAVE=true`, so new documents stay retrievable after
 * a website changes or goes away. Existing markets with HTTPS references are
 * still read and checked as before. */
import { documentReadUrls } from "./arweave-read";

export const ARWEAVE_REQUIRED =
  process.env.NEXT_PUBLIC_REQUIRE_ARWEAVE === "true";
/** On-chain rules and evidence URIs are limited to 200 bytes. */
export const MAX_REFERENCE_BYTES = 200;

export const isArweaveReference = (reference: string) =>
  /^ar:\/\/[A-Za-z0-9_-]{43}$/.test(reference);

/** Why `reference` cannot be used for new rules or evidence, or null. */
export function referenceIssue(
  reference: string,
  requireArweave = ARWEAVE_REQUIRED,
): string | null {
  if (isArweaveReference(reference)) return null;
  if (requireArweave)
    return "Use an ar:// reference with a 43-character Arweave ID.";
  return documentReadUrls(reference).length === 1 &&
    new TextEncoder().encode(reference).length <= MAX_REFERENCE_BYTES
    ? null
    : "Use an ar:// or HTTPS reference of at most 200 characters.";
}
