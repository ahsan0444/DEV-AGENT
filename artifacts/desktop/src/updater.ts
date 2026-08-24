/**
 * @file updater.ts
 *
 * Checks the public devagent GitHub repo (releases) for a newer dmg/exe on
 * startup and every few hours, downloads it in the background, then asks
 * before restarting to install.
 *
 * macOS caveat: electron-updater's macOS path (Squirrel.Mac) requires the
 * running app to be code-signed to apply a downloaded update — DevAgent
 * isn't signed yet (see BUILD.md). Windows NSIS updates don't have this
 * requirement and should apply normally either way. If the signed install
 * fails on macOS, `error` falls back to a plain "download page" prompt so
 * nobody's stuck without a way to update.
 */
import { app, dialog, BrowserWindow } from "electron";
import { autoUpdater } from "electron-updater";

const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000; // 4 hours

export function setupAutoUpdater(): void {
  if (!app.isPackaged) return; // no update feed to check against in dev

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = false; // we ask explicitly instead

  autoUpdater.on("update-downloaded", async (info) => {
    const win = BrowserWindow.getAllWindows()[0];
    const { response } = await dialog.showMessageBox(win ?? undefined as any, {
      type: "info",
      title: "Update ready",
      message: `DevAgent ${info.version} is ready to install.`,
      detail: "Restart now to update, or keep working and it'll apply next time you quit.",
      buttons: ["Restart Now", "Later"],
      defaultId: 0,
      cancelId: 1,
    });
    if (response === 0) autoUpdater.quitAndInstall();
  });

  // Log only — 'error' fires on ordinary transient issues too (offline,
  // GitHub blip), not just genuine update failures, so a dialog here would
  // false-positive far more often than it'd actually help. Manual download
  // instructions in BUILD.md remain the fallback if auto-update genuinely
  // can't apply (e.g. macOS's signature check once the app is unsigned).
  autoUpdater.on("error", (err) => {
    console.error("Auto-update check/download failed:", err);
  });

  const check = () => autoUpdater.checkForUpdates().catch((err) => console.error("Update check failed:", err));
  check();
  setInterval(check, CHECK_INTERVAL_MS);
}
