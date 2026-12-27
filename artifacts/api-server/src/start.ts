/**
 * @file start.ts
 *
 * Embeddable entrypoint for the API server — used by the Electron desktop
 * shell (see artifacts/desktop/src/main.ts), which sets every required env
 * var (PORT, DB_DIALECT, SQLITE_DB_PATH, ENCRYPTION_KEY, ...) itself before
 * calling this, instead of loading a .env file from a repo path that won't
 * exist in a packaged app.
 *
 * The plain CLI/dev entrypoint (./index.ts, `pnpm dev`) is unaffected — it
 * still loads .env and calls app.listen() directly.
 */
import app from "./app";
import { logger } from "./lib/logger";
import { HOST } from "./lib/security";

export function startServer(port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    app.listen(port, HOST, (err?: Error) => {
      if (err) {
        logger.error({ err }, "Error listening on port");
        return reject(err);
      }
      logger.info({ port }, "Server listening");
      resolve();
    });
  });
}
