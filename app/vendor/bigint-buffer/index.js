"use strict";
// Pure-JS replacement for bigint-buffer's API. The upstream package's native
// binding overflows in toBigIntLE (GHSA-3gc7-fjrx-p6mg) and has no fixed
// release; this matches the native binding's output, including on overflow.

function toBigIntBE(buf) {
  const hex = Buffer.from(buf).toString("hex");
  return hex.length === 0 ? BigInt(0) : BigInt("0x" + hex);
}

function toBigIntLE(buf) {
  return toBigIntBE(Buffer.from(buf).reverse());
}

function toBufferBE(num, width) {
  if (!Number.isSafeInteger(width) || width < 0) {
    throw new RangeError("width must be a non-negative integer");
  }
  // Like the native binding: the low `width` bytes of the magnitude.
  const n = BigInt(num);
  const low = BigInt.asUintN(width * 8, n < 0 ? -n : n);
  return Buffer.from(low.toString(16).padStart(width * 2, "0"), "hex");
}

function toBufferLE(num, width) {
  return toBufferBE(num, width).reverse();
}

module.exports = { toBigIntBE, toBigIntLE, toBufferBE, toBufferLE };
