/**
 * @file encryption-key.ts
 *
 * The API server's credential store (artifacts/api-server/src/lib/credentials.ts)
 * needs a 64-char-hex ENCRYPTION_KEY env var at boot. In the packaged app there's
 * no .env to put it in and no user to type one in — so on first run we generate a
 * random 32-byte key and persist it encrypted via Electron's `safeStorage` API,
 * which hands off to the OS's own credential store (Keychain on macOS, DPAPI on
 * Windows, libsecret on Linux). Nothing but this machine's OS-level user account
 * can decrypt the stored file.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { safeStorage } from "electron";

export function loadOrCreateEncryptionKey(userDataPath: string): string {
  const keyFile = path.join(userDataPath, "encryption-key.enc");

  if (existsSync(keyFile)) {
    const raw = readFileSync(keyFile);
    if (safeStorage.isEncryptionAvailable()) {
      try {
        return safeStorage.decryptString(raw);
      } catch {
        // Written before safeStorage was available on this machine — fall through.
      }
    }
    return raw.toString("utf8");
  }

  const key = randomBytes(32).toString("hex");

  if (safeStorage.isEncryptionAvailable()) {
    writeFileSync(keyFile, safeStorage.encryptString(key));
  } else {
    // Best effort — a real OS keychain should be present on every officially
    // supported platform (mac/Windows/Linux w/ libsecret). Plain-text fallback
    // only so first run doesn't hard-crash on an unusual setup.
    writeFileSync(keyFile, key, "utf8");
  }

  return key;
}
