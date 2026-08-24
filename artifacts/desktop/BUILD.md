# Building the DevAgent desktop app

This produces a real installable app (`.dmg` on macOS, `.exe` installer on
Windows) that other developers can install and run — each on their own
machine, with their own Jira/Bitbucket/Gmail/Basecamp credentials and their
own local SQLite database (no shared server, no Postgres to provision).

This is different from `MAC_SETUP.md` at the repo root, which covers running
the app in place on your own Mac against your own Postgres — that setup still
works unchanged and isn't affected by anything here.

## How it works

- `src/main.ts` runs the existing Express API server in-process and points a
  BrowserWindow at it — one process, one port, no separate frontend/backend
  origins.
- The database is SQLite (`better-sqlite3`), stored per-user under the OS's
  app-data folder (`~/Library/Application Support/DevAgent` on macOS,
  `%APPDATA%\DevAgent` on Windows). Schema migrations run automatically on
  first launch.
- The credential-encryption key is generated once per install and stored via
  Electron's `safeStorage` API, which hands off to the OS's own credential
  store (Keychain on macOS, DPAPI on Windows) — nothing but that machine's OS
  user account can read it.
- `src/updater.ts` checks the public `devagent` repo's GitHub releases for a
  newer version on launch and every 4 hours, downloads it in the background,
  then asks before restarting to install. **Windows** applies unsigned
  updates normally. **macOS** requires the app be code-signed to apply an
  update automatically (Squirrel.Mac) — until DevAgent is signed, mac users
  may need to grab a new release manually if auto-install doesn't complete;
  the DMG is still published every release for that. Publishing a new
  version: bump `version` in `package.json`, run `pnpm run package:mac:dmg`
  / `package:win`, and `gh release create`/`upload` the output to
  `ahsan0444/devagent` (needs `latest-mac.yml` / `latest.yml` and, on macOS,
  the `-mac.zip` files alongside the installer — electron-builder generates
  all of these automatically).

## Prerequisites (both platforms)

- Node.js 20+
- pnpm (`npm install -g pnpm`)
- The full repo installed: `pnpm install` from the repo root

Native modules (`better-sqlite3`, `electron`) need their platform-specific
binaries built for **the platform you're building on** — you can't build a
Windows package from a Mac or vice versa, because `better-sqlite3` is a native
addon. Build each platform's package on that platform (or a CI runner for
that platform).

---

## macOS

```bash
cd artifacts/desktop
pnpm run package:mac:dmg
```

Output: `artifacts/desktop/release/DevAgent-<version>-arm64.dmg` (Apple
Silicon) and `DevAgent-<version>.dmg` (Intel) — electron-builder builds both
by default.

To just produce an unpacked `.app` for a quick local test (faster, skips DMG
packaging):

```bash
pnpm run package:mac
```

The app lands in `artifacts/desktop/release/mac-arm64/DevAgent.app` (or
`release/mac/DevAgent.app` for the Intel build) — double-click to run it.

---

## Windows

Run these from **PowerShell on a Windows machine** (or a Windows CI runner —
GitHub Actions' `windows-latest` works well).

```powershell
# From the repo root, once:
pnpm install

# Native module compilation needs either a prebuilt binary (usually just
# works, no extra install) or, if none is available for your Node/Electron
# version, Visual Studio Build Tools with the "Desktop development with C++"
# workload. If `pnpm install` or the build step below fails on better-sqlite3,
# install that first: https://visualstudio.microsoft.com/visual-cpp-build-tools/

cd artifacts\desktop
pnpm run package:win
```

Output: `artifacts\desktop\release\DevAgent Setup <version>.exe` (NSIS
installer — the user picks an install location, gets a Start Menu shortcut,
and the app registers itself to launch at login, same as macOS).

### Windows-specific notes

- **SmartScreen warning**: an unsigned `.exe` shows "Windows protected your
  PC" on first run. Users can click "More info" → "Run anyway", but a real
  distribution needs a Windows code-signing certificate (see
  [electron-builder's code signing docs](https://www.electron.build/code-signing))
  to make that warning go away.
- **Antivirus false positives**: unsigned, freshly-built Electron apps
  occasionally get flagged by Windows Defender or other AV on first run —
  same root cause (no verified publisher), same fix (a real cert).
- Everything else — the SQLite path, the `safeStorage`-backed encryption key,
  login-at-startup, the bundled migrations — is already cross-platform via
  Electron's own APIs; nothing in `src/main.ts` is macOS-specific.

---

## Internal team distribution? Signing is optional

If this app is only ever shared inside your own dev team (not public
distribution), you can skip everything below. Unsigned just means each
teammate clicks through a one-time OS warning on first launch:

- **macOS**: right-click the `.app` → **Open** → **Open** (only needed once;
  normal double-click works after that).
- **Windows**: "Windows protected your PC" → **More info** → **Run anyway**.

That's it — no cert, no cost, no waiting on Apple/CA verification. Only get a
real cert (below) if you're distributing outside a trusted internal group,
where a security warning on every fresh install would look wrong or get
flagged by IT.

## Both platforms: no code signing configured yet

Right now `pnpm run package:*` produces **unsigned** builds — they work, but:

- macOS: Gatekeeper will warn "cannot be opened because the developer cannot
  be verified" — right-click → Open bypasses this once, but it's not a good
  first-run experience for anyone but you.
- Windows: see the SmartScreen note above.

To fix both properly you need:

- An **Apple Developer Program** membership ($99/yr) → a "Developer ID
  Application" certificate, plus notarizing each build with `xcrun notarytool`
  (electron-builder can automate this if you set `APPLE_ID`/
  `APPLE_APP_SPECIFIC_PASSWORD`/`APPLE_TEAM_ID` env vars — see
  [electron-builder's macOS notarization docs](https://www.electron.build/configuration/mac#Notarization)).
- A **Windows code-signing certificate** (from a CA like DigiCert/Sectigo, or
  Microsoft's newer Trusted Signing service) referenced via `win.certificateFile`
  / `win.certificatePassword` in `electron-builder.yml`.

Neither of these is something I can obtain for you — they require your own
Apple/CA accounts and payment. Once you have them, wiring them into
`electron-builder.yml` is a small config change, not a rebuild of anything
here.
