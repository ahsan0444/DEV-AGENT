import { config } from "dotenv";
import { resolve } from "path";

// Load .env from the repo root (two levels up from artifacts/api-server/).
// This runs before any other code so all env vars — including quoted values
// like GMAIL_APP_PASSWORD="xxxx xxxx xxxx xxxx" — are parsed correctly
// by dotenv rather than the shell's xargs (which truncates on spaces).
// override:true ensures values from .env always win over any shell-exported
// vars that may have been incorrectly parsed (e.g. xargs truncating quoted passwords).
config({ path: resolve(import.meta.dirname, "../../../.env"), override: true });

import app from "./app";
import { logger } from "./lib/logger";
import { HOST } from "./lib/security";

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

app.listen(port, HOST, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port }, "Server listening");
});
