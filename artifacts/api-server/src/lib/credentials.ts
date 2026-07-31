/**
 * @file credentials.ts
 * @description AES-256-GCM encryption/decryption for service credentials stored in the settings table.
 *
 * Credentials are stored with a "cred:" prefix key, e.g. "cred:gmail.user".
 * The ENCRYPTION_KEY env var must be a 64-character hex string (32 bytes).
 * Generate one with: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
 *
 * getCredential(key, envFallback) — reads DB first, falls back to env var (zero-downtime migration)
 * setCredential(key, value)       — upserts encrypted value to DB
 */
import { createCipheriv, createDecipheriv, randomBytes } from "crypto";
import { eq } from "drizzle-orm";
import { db, settingsTable } from "@workspace/db";

const ALGORITHM = "aes-256-gcm";
const IV_LEN = 12;    // 96-bit IV (GCM standard)
const TAG_LEN = 16;   // 128-bit auth tag

function getEncryptionKey(): Buffer {
  const raw = process.env["ENCRYPTION_KEY"];
  if (!raw || raw.length !== 64) {
    throw new Error(
      "ENCRYPTION_KEY must be a 64-character hex string (32 bytes). " +
      "Generate one: node -e \"console.log(require('crypto').randomBytes(32).toString('hex'))\""
    );
  }
  return Buffer.from(raw, "hex");
}

/**
 * Encrypt a plaintext string.
 * Returns a colon-separated hex string: `iv:authTag:ciphertext`
 */
export function encrypt(plaintext: string): string {
  const key = getEncryptionKey();
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}

/**
 * Decrypt a stored value produced by `encrypt()`.
 */
export function decrypt(stored: string): string {
  const parts = stored.split(":");
  if (parts.length !== 3) throw new Error("Invalid encrypted credential format");
  const [ivHex, tagHex, ctHex] = parts;
  const key = getEncryptionKey();
  const iv = Buffer.from(ivHex, "hex");
  const tag = Buffer.from(tagHex, "hex");
  const ct = Buffer.from(ctHex, "hex");
  const decipher = createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(tag);
  return decipher.update(ct).toString("utf8") + decipher.final("utf8");
}

/**
 * Read a credential.
 * Priority: DB (encrypted) → env var fallback → undefined
 *
 * @param key        Credential key without the "cred:" prefix (e.g. "gmail.user")
 * @param envFallback Optional env var name to fall back to (e.g. "GMAIL_USER")
 */
export async function getCredential(
  key: string,
  envFallback?: string
): Promise<string | undefined> {
  try {
    const rows = await db
      .select()
      .from(settingsTable)
      .where(eq(settingsTable.key, `cred:${key}`))
      .limit(1);

    if (rows[0]?.value) {
      return decrypt(rows[0].value);
    }
  } catch {
    // If DB is unavailable or decryption fails, fall through to env
  }

  if (envFallback) {
    return process.env[envFallback] ?? undefined;
  }

  return undefined;
}

/**
 * Store a credential in the DB (encrypted).
 * Upserts — safe to call on re-configuration.
 *
 * @param key   Credential key without the "cred:" prefix (e.g. "gmail.user")
 * @param value Plaintext value to encrypt and store
 */
export async function setCredential(key: string, value: string): Promise<void> {
  const encrypted = encrypt(value);
  await db
    .insert(settingsTable)
    .values({ key: `cred:${key}`, value: encrypted })
    .onConflictDoUpdate({
      target: settingsTable.key,
      set: { value: encrypted },
    });
}

/**
 * Delete a stored credential from the DB.
 * The env var fallback will then take effect on next read.
 */
export async function deleteCredential(key: string): Promise<void> {
  await db
    .delete(settingsTable)
    .where(eq(settingsTable.key, `cred:${key}`));
}
