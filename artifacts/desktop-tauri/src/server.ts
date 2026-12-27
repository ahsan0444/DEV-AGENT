/**
 * @file server.ts
 *
 * Bundled by build.mjs into dist/server.mjs — this is what the Tauri Rust
 * shell (src-tauri/src/main.rs) spawns via `node`, instead of pointing at
 * api-server's own dist/index.mjs (that's the dev CLI entry, loads .env,
 * always binds the .env's PORT — see start.ts's own comment for why this
 * separate entry exists, same reason Electron's main.ts needed it).
 */
const { startServer } = await import("@workspace/api-server/start");
await startServer(Number(process.env.PORT));

// The app holds the other end of stdin; when it goes, so does the server.
if (process.env.EXIT_WITH_PARENT) {
  process.stdin.on("end", () => process.exit(0)).resume();
}
