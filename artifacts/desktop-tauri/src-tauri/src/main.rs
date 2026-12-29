// Spawns the Express API server on loopback and points a native window at it.
// A release build runs entirely from files staged into the .app (see
// ../stage.mjs); a debug build (`tauri dev`) runs from this checkout.

// No console window behind the app on Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use rand::RngCore;
use std::net::TcpStream;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;
use tauri::Manager;

const PORT: u16 = 51737;

/// Where `tauri dev` finds node. GUI launches get launchd's bare PATH, and
/// spawning through the user's shell can hang without a TTY, so look in the
/// usual install locations instead.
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

/// Server output goes here; the previous run's log is kept as `.old`.
fn open_log(data_dir: &std::path::Path) -> Option<std::fs::File> {
    let log = data_dir.join("server.log");
    std::fs::rename(&log, data_dir.join("server.log.old")).ok();
    std::fs::File::create(log).ok()
}

fn spawn_backend(
    node_path: &str,
    server_entry: &str,
    port: u16,
    env_vars: &[(&str, &str)],
    log: Option<std::fs::File>,
) -> Child {
    let mut cmd = Command::new(node_path);
    // Keep Windows from opening a console for the server (CREATE_NO_WINDOW).
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut cmd, 0x0800_0000);
    cmd.arg(server_entry);
    cmd.env("PORT", port.to_string());
    // The server must stay on loopback whatever the parent's environment says.
    cmd.env_remove("HOST");
    // The pipe closes however this process ends (quit, crash, kill), and the
    // server exits with it instead of holding the port for the next launch.
    cmd.stdin(Stdio::piped()).env("EXIT_WITH_PARENT", "1");
    for (k, v) in env_vars {
        cmd.env(k, v);
    }
    match log.and_then(|f| f.try_clone().ok().map(|g| (f, g))) {
        Some((out, err)) => cmd.stdout(Stdio::from(out)).stderr(Stdio::from(err)),
        None => cmd.stdout(Stdio::inherit()).stderr(Stdio::inherit()),
    };
    cmd.spawn().expect("failed to start backend server")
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
    use std::io::Write;
    #[cfg(unix)]
    use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};

    let key_path = data_dir.join("encryption-key.txt");

    // Only a missing file may produce a new key. Replacing an unreadable or
    // damaged one would orphan every stored credential, so stop instead.
    match std::fs::read_to_string(&key_path) {
        Ok(key) => {
            let key = key.trim().to_string();
            assert!(
                key.len() == 64,
                "{} is damaged; restore it, or delete it and re-enter your credentials",
                key_path.display()
            );
            // Windows relies on the user profile's own access rules.
            #[cfg(unix)]
            std::fs::set_permissions(&key_path, std::fs::Permissions::from_mode(0o600)).ok();
            key
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            let mut bytes = [0u8; 32];
            rand::thread_rng().fill_bytes(&mut bytes);
            let key = hex::encode(bytes);
            let mut options = std::fs::OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            options.mode(0o600);
            options
                .open(&key_path)
                .and_then(|mut f| f.write_all(key.as_bytes()))
                .expect("failed to write encryption key file");
            key
        }
        Err(e) => panic!("cannot read {}: {e}", key_path.display()),
    }
}

fn wait_for_server(port: u16) -> bool {
    for _ in 0..150 {
        if TcpStream::connect(("127.0.0.1", port)).is_ok() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    eprintln!("warning: backend didn't come up within 15s");
    false
}

/// Passed as one argument, never through a shell, so a URL cannot run anything.
fn open_in_browser(url: &str) {
    let mut cmd = if cfg!(target_os = "macos") {
        std::process::Command::new("open")
    } else if cfg!(windows) {
        let mut c = std::process::Command::new("rundll32");
        c.arg("url.dll,FileProtocolHandler");
        c
    } else {
        std::process::Command::new("xdg-open")
    };
    if let Err(err) = cmd.arg(url).spawn() {
        eprintln!("warning: could not open the link: {err}");
    }
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .expect("could not resolve app data dir");
            std::fs::create_dir_all(&data_dir).ok();

            // server.mjs is built by ../build.mjs from src/server.ts, NOT
            // api-server's own dist/index.mjs, which loads .env and binds its PORT.
            let (node_path, server_entry, migrations_path, static_dir) = if cfg!(debug_assertions) {
                let manifest_dir = env!("CARGO_MANIFEST_DIR");
                (
                    resolve_node_path(),
                    format!("{manifest_dir}/../dist/server.mjs"),
                    format!("{manifest_dir}/../../../lib/db/migrations-sqlite"),
                    format!("{manifest_dir}/../../devlog/dist/public"),
                )
            } else {
                let dir = app.path().resource_dir().expect("could not resolve resource dir");
                // Node can't load scripts from Windows' `\\?\` long-path form.
                let at = |p: &str| dunce::simplified(&dir.join(p)).to_string_lossy().to_string();
                let node = if cfg!(windows) { "node.exe" } else { "node" };
                (at(node), at("server/server.mjs"), at("migrations"), at("public"))
            };
            let sqlite_path = data_dir.join("devagent.sqlite3");
            let encryption_key = load_or_create_encryption_key(&data_dir);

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
                    // Plain JSON logs: no pretty-printer worker to bundle.
                    ("NODE_ENV", "production"),
                ],
                open_log(&data_dir),
            );

            app.manage(Mutex::new(Some(child)));

            // Tauri's own dev-server-wait (devUrl) can't be used here — that
            // polls before our code runs at all, deadlocking against the
            // fact that WE are what starts the server. So: no devUrl/windows
            // in tauri.conf.json; wait for readiness ourselves, then build
            // the window pointed at the backend explicitly.
            let url = if wait_for_server(PORT) {
                format!("http://localhost:{PORT}")
            } else {
                format!(
                    "data:text/html,<body style='font:16px sans-serif;padding:3rem'><h2>DevAgent could not start</h2><p>Quit and open it again. If it keeps happening, the reason is in server.log in {}</p>",
                    data_dir.display()
                )
            };
            let url = url.parse().expect("window address");
            tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::External(url))
                .title("DevAgent")
                .inner_size(1440.0, 900.0)
                .min_inner_size(960.0, 640.0)
                // A webview drops target=_blank links, so they go to the browser.
                .on_new_window(|url, _| {
                    if url.scheme() == "https" {
                        open_in_browser(url.as_str());
                    }
                    tauri::webview::NewWindowResponse::Deny
                })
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
