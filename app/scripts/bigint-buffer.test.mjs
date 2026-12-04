/** The pure-JS bigint-buffer stand-in (vendor/bigint-buffer) must keep the
 * upstream API and results that @solana/spl-token's u64 layouts rely on. */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  toBigIntBE,
  toBigIntLE,
  toBufferBE,
  toBufferLE,
} = require("bigint-buffer");

test("reads both byte orders", () => {
  const bytes = Buffer.from([0x01, 0x02, 0x03]);
  assert.equal(toBigIntBE(bytes), 0x010203n);
  assert.equal(toBigIntLE(bytes), 0x030201n);
  assert.equal(toBigIntLE(Buffer.alloc(0)), 0n);
  assert.equal(toBigIntBE(new Uint8Array([0xff])), 255n);
});

test("writes fixed widths, keeping the low bytes of larger values", () => {
  assert.deepEqual(toBufferLE(1n, 8), Buffer.from([1, 0, 0, 0, 0, 0, 0, 0]));
  assert.deepEqual(toBufferBE(0x0102n, 4), Buffer.from([0, 0, 1, 2]));
  assert.deepEqual(
    toBufferBE(2n ** 70n + 3n, 8),
    Buffer.from([0, 0, 0, 0, 0, 0, 0, 3]),
  );
  assert.equal(toBufferLE(1n, 0).length, 0);
  assert.throws(() => toBufferLE(1n, -1), RangeError);
});

test("u64 max and random values round-trip", () => {
  const max = 2n ** 64n - 1n;
  assert.equal(toBigIntLE(toBufferLE(max, 8)), max);
  for (let i = 0; i < 500; i++) {
    const width = 1 + (i % 40);
    const bytes = randomBytes(width);
    assert.deepEqual(toBufferLE(toBigIntLE(bytes), width), bytes);
    assert.deepEqual(toBufferBE(toBigIntBE(bytes), width), bytes);
  }
});

test("input buffers are not modified", () => {
  const bytes = Buffer.from([1, 2, 3]);
  toBigIntLE(bytes);
  assert.deepEqual(bytes, Buffer.from([1, 2, 3]));
});

test("spl-token decodes and encodes a u64 through it", async () => {
  const { MintLayout } = await import("@solana/spl-token");
  const data = Buffer.alloc(MintLayout.span);
  MintLayout.encode(
    {
      mintAuthorityOption: 0,
      mintAuthority: new (await import("@solana/web3.js")).PublicKey(
        new Uint8Array(32),
      ),
      supply: 2n ** 64n - 1n,
      decimals: 6,
      isInitialized: true,
      freezeAuthorityOption: 0,
      freezeAuthority: new (await import("@solana/web3.js")).PublicKey(
        new Uint8Array(32),
      ),
    },
    data,
  );
  assert.equal(MintLayout.decode(data).supply, 2n ** 64n - 1n);
});
