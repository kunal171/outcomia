import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";
import { callWalletAuth, type WalletUser } from "./client";

export const PASSKEYS_ENABLED = process.env.NEXT_PUBLIC_PASSKEYS_ENABLED === "true";

type WalletSigner = (message: Uint8Array) => Promise<Uint8Array>;

function encode(signature: Uint8Array) {
  return btoa(String.fromCharCode(...signature));
}

/** Registers a discoverable credential, with a fresh wallet proof for enrollment. */
export async function registerPasskey(signWallet?: WalletSigner) {
  const { startRegistration } = await import("@simplewebauthn/browser");
  const { options, walletMessage } = await callWalletAuth<{
    options: { publicKey: PublicKeyCredentialCreationOptionsJSON };
    walletMessage: string | null;
  }>("passkey/register/options", { addToWallet: !!signWallet });
  const walletSignature =
    signWallet && walletMessage
      ? encode(await signWallet(new TextEncoder().encode(walletMessage)))
      : undefined;
  const credential = await startRegistration({ optionsJSON: options.publicKey });
  return callWalletAuth<WalletUser>("passkey/register", { credential, walletSignature });
}

/** The browser chooses the local passkey or offers its native phone QR flow. */
export async function signInWithPasskey() {
  return callWalletAuth<WalletUser>("passkey/sign-in", await authenticatePasskey({}));
}

async function authenticatePasskey(payload: unknown) {
  const { startAuthentication } = await import("@simplewebauthn/browser");
  const { options } = await callWalletAuth<{
    options: { publicKey: PublicKeyCredentialRequestOptionsJSON };
  }>("passkey/sign-in/options", payload);
  return startAuthentication({ optionsJSON: options.publicKey });
}

/** The extension signs a link-specific challenge for the current passkey session. */
export async function linkBrowserWallet(wallet: string, signWallet: WalletSigner) {
  const { nonce, message } = await callWalletAuth<{ nonce: string; message: string }>(
    "challenge",
    { wallet, link_passkey_wallet: true },
  );
  const signature = encode(await signWallet(new TextEncoder().encode(message)));
  await callWalletAuth<void>("passkey/sign-in", await authenticatePasskey({ walletLink: { wallet, nonce } }));
  return callWalletAuth<WalletUser>("solana/link", { wallet, nonce, signature });
}
