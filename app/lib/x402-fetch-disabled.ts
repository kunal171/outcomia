/** Stands in for `x402-fetch`, the optional peer `@ardrive/turbo-sdk` loads
 * only when an upload pays over x402 (issue #129). Outcomia uploads rules
 * inside Turbo's free allowance and never pays, and the real package pulls
 * in a large wallet stack with known advisories. Loading this module fails,
 * so the SDK reports that x402 payments are unavailable. */
throw new Error("x402 payments are not available in Outcomia.");
export {};
