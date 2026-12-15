import { Program, type Idl } from "@anchor-lang/core";
import type { Connection, PublicKey } from "@solana/web3.js";
import idl from "../../idl/outcomia_wallet.json";

export {
  custodyInstructions,
  enableFalconInstructions,
  enrollmentInstructions,
  falconApprovalInstructions,
  falconKeyInstruction,
  revokeSessionInstructions,
  selectFalconInstructions,
  sessionInstructions,
  tradeInstruction,
  withdrawalInstructions,
} from "solqkit";

/** Builds SDK instructions with the IDL generated from the current Outcomia program. */
export function smartWalletProgram(connection: Connection, programId: PublicKey) {
  return new Program({ ...idl, address: programId.toBase58() } as Idl, { connection });
}
