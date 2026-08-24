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

fn load_or_create_encryption_key() -> String {
    let entry = keyring::Entry::new("com.devagent.app", "encryption-key")
        .expect("failed to access OS keychain");
    if let Ok(key) = entry.get_password() {
        return key;
    }
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    let key = hex::encode(bytes);
    entry
        .set_password(&key)
        .expect("failed to store encryption key in OS keychain");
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
            let encryption_key = load_or_create_encryption_key();

            let child = Command::new("node")
                .arg(&server_entry)
                .env("PORT", PORT.to_string())
                .env("DB_DIALECT", "sqlite")
                .env("SQLITE_DB_PATH", sqlite_path.to_string_lossy().to_string())
                .env("SQLITE_MIGRATIONS_PATH", &migrations_path)
                .env("SERVE_STATIC_DIR", &static_dir)
                .env("ENCRYPTION_KEY", &encryption_key)
                .stdout(Stdio::inherit())
                .stderr(Stdio::inherit())
                .spawn()
                .expect("failed to start backend server (is `node` on PATH?)");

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
