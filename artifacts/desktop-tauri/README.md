# DevAgent desktop app (Tauri)

The desktop app for macOS and Windows: a small Rust shell, the Express API
server with its own Node, and the built UI.

## Install

Get the installer from the repository's **Releases** page, or from the latest
**Desktop builds** run under **Actions** (under Artifacts).

| Computer | File |
| --- | --- |
| Mac with Apple silicon (M1 or later) | `DevAgent_*_Apple-Silicon.dmg` |
| Intel Mac | `DevAgent_*_Intel.dmg` |
| Windows 10 or 11 | `DevAgent_*_x64-setup.exe` |

The builds are not signed with a paid developer certificate, so the first
launch is blocked once:

- **macOS:** drag DevAgent to Applications and open it. Then go to System
  Settings, Privacy & Security, and choose **Open Anyway**.
- **Windows:** on the SmartScreen notice choose **More info**, then **Run
  anyway**. Windows 10 needs the Microsoft Edge WebView2 runtime, which the
  installer downloads if it is missing.

Then open **Settings** and add your own credentials. Data stays on your
computer: `~/Library/Application Support/com.devagent.app` on macOS,
`%APPDATA%\com.devagent.app` on Windows. "Draft my day" needs `git` installed.

## Release a version

Set the version in `src-tauri/tauri.conf.json`, commit, then push a matching
tag such as `v0.2.0`. The workflow builds all three installers and puts them in
a draft release for you to publish. Pushing a `build/...` branch builds them
without a release.

## How it works

- `src-tauri/src/main.rs` — the Rust shell. Loads or creates the AES key
  (`encryption-key.txt`, mode 0600, never overwritten), starts the Node server
  on `127.0.0.1:51737` and opens a window on it. Server output goes to
  `server.log` in the app data folder.
- A release build runs only from files staged into the app by `stage.mjs`
  (server, UI, migrations, `better-sqlite3`, Node). `tauri dev` runs from the
  checkout.
- `pnpm run package` builds, stages and bundles for the computer it runs on.
  The Mac app is ad-hoc signed only.
- The encryption key is a plain file (`encryption-key.txt` in the app data
  folder), because the keychain was unreliable for an unsigned binary.
- The database is snapshotted daily into `backups/` in the app data folder
  (14 kept).

## Running it locally

```bash
pnpm install   # from repo root, once
cd artifacts/desktop-tauri
pnpm run build   # builds devlog (frontend) + this package's server bundle
pnpm run dev     # cargo-compiles the Rust shell (slow first time), opens the window
```

Needs Rust and Node 22 or later.
