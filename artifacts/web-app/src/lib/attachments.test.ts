import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Sha256, sha256Hex } from "./sha256.ts";
import { resolveContentType, validateAttachment, formatBytes } from "./attachments.ts";

test("sha256 matches node crypto for edge sizes", () => {
  for (const n of [0, 1, 55, 56, 63, 64, 65, 1000, 100_003]) {
    const data = new Uint8Array(n).map((_, i) => (i * 31 + 7) & 255);
    assert.equal(sha256Hex(data), createHash("sha256").update(data).digest("hex"));
  }
});

test("sha256 incremental chunks equal one-shot", () => {
  const data = new Uint8Array(10_000).map((_, i) => i & 255);
  const h = new Sha256();
  for (let i = 0; i < data.length; i += 777) h.update(data.subarray(i, i + 777));
  assert.equal(h.digestHex(), sha256Hex(data));
});

test("content type resolution and limits", () => {
  assert.equal(resolveContentType("a.JPG", ""), "image/jpeg");
  assert.equal(resolveContentType("x", "audio/mp3"), "audio/mpeg");
  assert.equal(resolveContentType("a.exe", "application/octet-stream"), null);
  assert.equal(validateAttachment("a.pdf", "application/pdf", 536870912), null);
  assert.ok(validateAttachment("a.pdf", "application/pdf", 536870913));
  assert.ok(validateAttachment("a.pdf", "application/pdf", 0));
  assert.equal(formatBytes(1536), "1,5 KiB");
});
