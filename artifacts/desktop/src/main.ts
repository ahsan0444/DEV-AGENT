/**
 * @file main.ts
 *
 * Electron main process for the packaged DevAgent desktop app.
 *
 * Runs the existing Express API server in-process (same Node runtime, no
 * child process) and points the BrowserWindow at it — the server serves both
 * `/api/*` and the built devlog frontend from one origin (see
 * artifacts/api-server/src/app.ts's SERVE_STATIC_DIR branch), so the
 * frontend's relative `/api/...` fetches work unchanged from dev.
 *
 * All the env vars the server needs (DB_DIALECT, SQLITE_DB_PATH, PORT,
 * ENCRYPTION_KEY, ...) are set here, before the server module is imported —
 * there's no .env file in a packaged app.
 */
import { app, BrowserWindow, shell } from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadOrCreateEncryptionKey } from "./encryption-key";
import { setupAutoUpdater } from "./updater";

// package.json's "name" is "@workspace/desktop" (the pnpm workspace package
// name) — without this, Electron uses that as app.getPath('userData')'s
// folder name instead of the product name.
app.setName("DevAgent");

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const isDev = !app.isPackaged;
const PORT = 51737;

function configureEnv(): void {
  const userDataPath = app.getPath("userData");

  process.env.PORT = String(PORT);
  process.env.DB_DIALECT = "sqlite";
  process.env.SQLITE_DB_PATH = path.join(userDataPath, "devagent.sqlite3");
  process.env.ENCRYPTION_KEY = loadOrCreateEncryptionKey(userDataPath);

  // Bundled resources — see artifacts/desktop/electron-builder.yml's
  // extraResources. In dev (unpackaged), fall back to the repo paths so
  // `pnpm --filter @workspace/desktop dev` works without a full package step.
  process.env.SQLITE_MIGRATIONS_PATH = isDev
    ? path.resolve(__dirname, "../../../lib/db/migrations-sqlite")
    : path.join(process.resourcesPath, "migrations-sqlite");
  process.env.SERVE_STATIC_DIR = isDev
    ? path.resolve(__dirname, "../../devlog/dist/public")
    : path.join(process.resourcesPath, "devlog-dist");
}

async function startBackend(): Promise<void> {
  const { startServer } = await import("@workspace/api-server/start");
  await startServer(PORT);
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    title: "DevAgent",
    backgroundColor: "#131315",
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
    },
  });

  // Anything the app tries to open in a new window (e.g. "here" links to
  // Jira/Bitbucket token pages) opens in the OS's real browser instead of a
  // second Electron window.
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });

  win.loadURL(`http://localhost:${PORT}`);
}

app.whenReady().then(async () => {
  configureEnv();
  await startBackend();
  createWindow();
  setupAutoUpdater();

  // Launch at login, same as the existing macOS-only shell-script setup in
  // MAC_SETUP.md — this is the cross-platform Electron equivalent.
  app.setLoginItemSettings({ openAtLogin: true });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
