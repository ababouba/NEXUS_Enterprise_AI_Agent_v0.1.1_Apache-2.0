// SPDX-License-Identifier: Apache-2.0
import test from "node:test";
import assert from "node:assert/strict";
import { decryptSecret, encryptSecret, hasEncryptionKey, isEncryptedSecret } from "../src/lib/agent/secrets.ts";

const originalKey = process.env.NEXUS_ENCRYPTION_KEY;
const originalNodeEnv = process.env.NODE_ENV;
const KEY_A = "a".repeat(64);
const KEY_B = "b".repeat(64);

test("encrypts and decrypts credentials with AES-256-GCM", () => {
  process.env.NODE_ENV = "test";
  process.env.NEXUS_ENCRYPTION_KEY = KEY_A;
  const encrypted = encryptSecret("gsk_test_secret_value");
  assert.ok(isEncryptedSecret(encrypted));
  assert.notEqual(encrypted, "gsk_test_secret_value");
  assert.equal(decryptSecret(encrypted), "gsk_test_secret_value");
});

test("rejects a ciphertext encrypted with a different key", () => {
  process.env.NODE_ENV = "test";
  process.env.NEXUS_ENCRYPTION_KEY = KEY_A;
  const encrypted = encryptSecret("gsk_test_secret_value");
  process.env.NEXUS_ENCRYPTION_KEY = KEY_B;
  assert.throws(() => decryptSecret(encrypted));
});

test("rejects malformed encryption keys", () => {
  process.env.NODE_ENV = "test";
  process.env.NEXUS_ENCRYPTION_KEY = "not-a-32-byte-key";
  assert.throws(() => hasEncryptionKey(), /exactly 32 bytes/);
});

test("requires encryption key in every environment before storing credentials", () => {
  delete process.env.NEXUS_ENCRYPTION_KEY;
  process.env.NODE_ENV = "development";
  assert.throws(() => encryptSecret("provider-key"), /required before storing provider credentials/);
  process.env.NODE_ENV = "production";
  assert.throws(() => encryptSecret("provider-key"), /required before storing provider credentials/);
});

test("accepts legacy plaintext for one-time migration", () => {
  process.env.NODE_ENV = "test";
  delete process.env.NEXUS_ENCRYPTION_KEY;
  assert.equal(decryptSecret("legacy-plaintext-key"), "legacy-plaintext-key");
});

test.after(() => {
  if (originalKey === undefined) delete process.env.NEXUS_ENCRYPTION_KEY;
  else process.env.NEXUS_ENCRYPTION_KEY = originalKey;
  if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = originalNodeEnv;
});
