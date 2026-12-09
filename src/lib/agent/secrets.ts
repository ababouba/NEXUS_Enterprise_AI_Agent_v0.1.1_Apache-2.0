// SPDX-License-Identifier: Apache-2.0
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const PREFIX = "nexus:enc:v1:";

function encryptionKey(): Buffer | null {
  const raw = process.env.NEXUS_ENCRYPTION_KEY?.trim();
  if (!raw) return null;

  let key: Buffer;
  if (/^[a-fA-F0-9]{64}$/.test(raw)) {
    key = Buffer.from(raw, "hex");
  } else {
    key = Buffer.from(raw, "base64");
  }

  if (key.length !== 32) {
    throw new Error("NEXUS_ENCRYPTION_KEY must be exactly 32 bytes (64 hex characters or base64). ");
  }
  return key;
}

export function hasEncryptionKey(): boolean {
  return encryptionKey() !== null;
}

export function isEncryptedSecret(value: string): boolean {
  return value.startsWith(PREFIX);
}

/** AES-256-GCM envelope encryption for provider credentials stored in PostgreSQL. */
export function encryptSecret(plaintext: string): string {
  const key = encryptionKey();
  if (!key) {
    throw new Error("NEXUS_ENCRYPTION_KEY is required before storing provider credentials in any environment.");
  }

  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString("base64url")}.${tag.toString("base64url")}.${ciphertext.toString("base64url")}`;
}

/** Supports legacy plaintext rows so they can be migrated once a key is configured. */
export function decryptSecret(value: string): string {
  if (!isEncryptedSecret(value)) return value;
  const key = encryptionKey();
  if (!key) throw new Error("NEXUS_ENCRYPTION_KEY is required to decrypt stored provider credentials.");

  const envelope = value.slice(PREFIX.length).split(".");
  if (envelope.length !== 3) throw new Error("Stored provider credential has an invalid encryption envelope.");
  const [ivEncoded, tagEncoded, ciphertextEncoded] = envelope;
  const iv = Buffer.from(ivEncoded, "base64url");
  const tag = Buffer.from(tagEncoded, "base64url");
  const ciphertext = Buffer.from(ciphertextEncoded, "base64url");
  if (iv.length !== 12 || tag.length !== 16) throw new Error("Stored provider credential has invalid AES-GCM parameters.");

  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}
