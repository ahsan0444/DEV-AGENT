// Local proof-of-concept: same architecture as artifacts/desktop's Electron
// shell (spawn the existing Express API server in-process-adjacent, point a
// native window at it), but using Tauri's OS-webview instead of a bundled
// Chromium. Dev-mode only for now — paths below are relative to this crate,
// not yet resolved against packaged resources (see artifacts/desktop-tauri
// notes once this is validated).

use rand::RngCore;
use std::net::TcpStream;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;
use tauri::Manager;

const PORT: u16 = 51737;

/// GUI launches (Dock/Finder) get launchd's bare PATH — no homebrew, no nvm,
/// no whatever-else a given machine's node lives under (verified live: this
/// machine's node is at ~/.hermes/node/bin, not /opt/homebrew/bin). Terminal
/// launches inherit the shell's PATH and don't hit this at all.
///
/// Tried spawning through the user's shell (`-i -l -c`) to re-source
/// .zshrc/.zprofile the way a real Terminal session would — verified live
/// that this is NOT reliable when truly detached from any TTY (a Dock/
/// `open` launch, as opposed to a Bash-tool-spawned process, has even less
/// terminal context): the interactive shell sometimes never completes at
/// all, silently hanging setup() with no visible error in a GUI app.
///
/// Simpler and actually reliable: check a short list of real install
/// locations directly (no subprocess, no shell semantics to fight), falling
/// back to a bare PATH lookup for Terminal-launched dev runs.
fn resolve_node_path() -> String {
    let home = std::env::var("HOME").unwrap_or_default();
    let candidates = [
        format!("{home}/.hermes/node/bin/node"),
        "/opt/homebrew/bin/node".to_string(),
        "/usr/local/bin/node".to_string(),
    ];
    candidates
        .into_iter()
        .find(|p| std::path::Path::new(p).exists())
        .unwrap_or_else(|| "node".to_string())
}

fn spawn_backend(node_path: &str, server_entry: &str, port: u16, env_vars: &[(&str, &str)]) -> Child {
    let mut cmd = Command::new(node_path);
    cmd.arg(server_entry);
    cmd.env("PORT", port.to_string());
    for (k, v) in env_vars {
        cmd.env(k, v);
    }
    cmd.stdout(Stdio::inherit())
        .stderr(Stdio::inherit())
        .spawn()
        .expect("failed to start backend server")
}

/// Plain-file key storage — NOT the OS keychain. Verified live: the `keyring`
/// crate's macOS backend is unreliable for this unsigned dev binary —
/// `get_password()` silently fails to read back what `set_password()` just
/// wrote, so every launch would regenerate a fresh random key and orphan
/// every previously-encrypted credential. Electron's own encryption-key.ts
/// has the identical fallback (plain file when safeStorage isn't reliably
/// available) — same failure mode, same fix. Revisit proper Keychain
/// integration once this binary is code-signed for real packaging; an
/// unsigned binary's ACL grant is apparently not stable across process
/// launches even when the binary itself hasn't changed.
fn load_or_create_encryption_key(data_dir: &std::path::Path) -> String {
    let key_path = data_dir.join("encryption-key.txt");

    if let Ok(key) = std::fs::read_to_string(&key_path) {
        let key = key.trim().to_string();
        if key.len() == 64 {
            return key;
        }
    }

    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    let key = hex::encode(bytes);
    std::fs::write(&key_path, &key).expect("failed to write encryption key file");
    key
}

fn wait_for_server(port: u16) {
    for _ in 0..150 {
        if TcpStream::connect(("127.0.0.1", port)).is_ok() {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    eprintln!("warning: backend didn't come up within 15s, loading window anyway");
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .expect("could not resolve app data dir");
            std::fs::create_dir_all(&data_dir).ok();

            let manifest_dir = env!("CARGO_MANIFEST_DIR");
            // dist/server.mjs (built by ../build.mjs from src/server-entry.ts) — NOT
            // api-server's own dist/index.mjs, which is the dev-CLI entry that loads
            // .env and always binds .env's PORT, ignoring what we set below.
            let server_entry = format!("{manifest_dir}/../dist/server.mjs");
            let migrations_path = format!("{manifest_dir}/../../../lib/db/migrations-sqlite");
            let static_dir = format!("{manifest_dir}/../../devlog/dist/public");
            let sqlite_path = data_dir.join("devagent.sqlite3");
            let encryption_key = load_or_create_encryption_key(&data_dir);

            let node_path = resolve_node_path();
            let sqlite_path_str = sqlite_path.to_string_lossy().to_string();
            let child = spawn_backend(
                &node_path,
                &server_entry,
                PORT,
                &[
                    ("DB_DIALECT", "sqlite"),
                    ("SQLITE_DB_PATH", &sqlite_path_str),
                    ("SQLITE_MIGRATIONS_PATH", &migrations_path),
                    ("SERVE_STATIC_DIR", &static_dir),
                    ("ENCRYPTION_KEY", &encryption_key),
                ],
            );

            app.manage(Mutex::new(Some(child)));

            // Tauri's own dev-server-wait (devUrl) can't be used here — that
            // polls before our code runs at all, deadlocking against the
            // fact that WE are what starts the server. So: no devUrl/windows
            // in tauri.conf.json; wait for readiness ourselves, then build
            // the window pointed at the backend explicitly.
            wait_for_server(PORT);

            let url = format!("http://localhost:{PORT}").parse().unwrap();
            tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::External(url))
                .title("DevAgent")
                .inner_size(1440.0, 900.0)
                .min_inner_size(960.0, 640.0)
                .build()?;

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error building tauri app")
        .run(|app_handle, event| {
            if let tauri::RunEvent::ExitRequested { .. } = event {
                if let Some(state) = app_handle.try_state::<Mutex<Option<Child>>>() {
                    if let Ok(mut guard) = state.lock() {
                        if let Some(mut child) = guard.take() {
                            let _ = child.kill();
                        }
                    }
                }
            }
        });
}
