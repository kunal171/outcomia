import { notFound } from "next/navigation";
import { WalletAccess } from "../../../components/passkey-account";
import { PageShell } from "../../../components/site/page-shell";
import { PASSKEYS_ENABLED } from "../../../lib/auth/passkey";
import { INDEXER_ENABLED } from "../../../lib/graphql/client";

export default function WalletAccessPage() {
  if (!PASSKEYS_ENABLED || !INDEXER_ENABLED) notFound();
  return <PageShell><WalletAccess /></PageShell>;
}
