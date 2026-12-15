// Outcomia uses the SDK's existing WebAuthn domain and spending proof format.
export {
  compressedCredentialKey,
  deriveFalconKey,
  deriveWallet,
  falconMessage,
  fromBase64url,
  passkeyProof,
  requestWalletApproval,
  sessionPayload,
  setupPayload,
  toBase64url,
  tradeFundingPayload,
  walletChallenge,
  withdrawalPayload,
  type Action,
} from "solqkit";
