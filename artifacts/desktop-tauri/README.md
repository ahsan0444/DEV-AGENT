# DevAgent — Tauri shell (local proof-of-concept)

Parallel to `artifacts/desktop` (the Electron app that's actually shipping to
the team right now) — this is a from-scratch shell using Tauri instead of
Electron, to test whether it gets rid of Electron's bundled-Chromium
size/memory cost. **Not a replacement yet** — `artifacts/desktop` stays the
real distribution until this is validated further and someone decides to
switch.

## Why

Electron bundles a full Chromium + Node runtime into every app (~100MB+
before any of your own code). Tauri uses the OS's already-installed webview
instead (WKWebView on macOS, WebView2 on Windows) — no browser engine
shipped. Same frontend (devlog), same backend (api-server) — only the native
shell layer is rewritten, in Rust instead of Electron's Node/JS APIs.

## Status

Validated locally on macOS (`pnpm run dev` inside this folder): window opens,
backend starts, real API traffic flows. Real data migrated over from the
Postgres-backed dev setup (708 time entries, all 4 service credentials) and
confirmed working end-to-end.

**Encryption key is stored in a plain file** (`<app data dir>/encryption-key.txt`),
not the OS keychain — the `keyring` crate's macOS backend was tested and
found unreliable for this unsigned dev binary: `get_password()` silently
failed to read back what `set_password()` had just written, so every launch
regenerated a new random key and permanently orphaned every previously
encrypted credential (confirmed by reproducing it, then confirming the file
based version persists correctly across a real restart). Electron's own
`encryption-key.ts` has the identical plain-file fallback for when
`safeStorage` isn't available — same failure class, same fix. Revisit real
Keychain integration once this binary is code-signed for packaging.

Debug build total (Rust shell + Node backend, both processes): **~145MB
RAM** — before any release-mode optimization, already competitive with a
typical Electron app's memory footprint. Not yet measured: release-build
size/memory, or a packaged `.dmg`/installer.

**Not done yet** (this was explicitly scoped as "local test" first):
- Production packaging (`tauri build` → real `.dmg`) — resource-bundling
  paths in `src-tauri/src/main.rs` are dev-mode-only right now (relative
  paths via `CARGO_MANIFEST_DIR`), not yet resolved against Tauri's
  packaged-resource system.
- Auto-updater equivalent (Electron's `electron-updater` setup doesn't
  carry over — Tauri has its own updater plugin, not wired up).
- Windows build (needs a Windows machine/CI runner, same constraint as the
  Electron build had — Tauri doesn't support cross-compiling Windows from
  Mac either).
- Release-mode memory/size measurement.

## How it works

- `src-tauri/src/main.rs` — the Rust shell. On startup: resolves the app
  data dir, loads/creates the AES key via the OS keychain (`keyring` crate,
  same role as Electron's `safeStorage`), spawns the bundled Node backend
  as a child process with the right env vars, waits for it to come up, then
  opens a window pointed at `http://localhost:51737`.
- `src/server.ts` → bundled by `build.mjs` into `dist/server.mjs` — a thin
  entry that imports api-server's `start.ts` (the same embeddable entrypoint
  Electron's `main.ts` uses) and calls `startServer(port)`. This is
  necessary because api-server's own `dist/index.mjs` is the dev-CLI entry —
  it loads `.env` and always binds `.env`'s `PORT`, ignoring anything set
  here.
- Frontend and backend are otherwise unchanged — same `devlog` build output,
  same `api-server` Express app.

## Running it locally

```bash
pnpm install   # from repo root, once
cd artifacts/desktop-tauri
pnpm run build   # builds devlog (frontend) + this package's server bundle
pnpm run dev     # cargo-compiles the Rust shell (slow first time), opens the window
```

Needs Rust installed (`brew install rust` — this repo doesn't vendor a
toolchain) and `node` on `PATH` (the Rust shell spawns it directly for now;
production packaging would need to bundle a Node binary as a sidecar
instead, since a real user's machine may not have Node installed).
