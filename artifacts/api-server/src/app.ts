import express, { type Express } from "express";
import path from "node:path";
import pinoHttp from "pino-http";
import axios from "axios";
import router from "./routes";
import { logger } from "./lib/logger";
import { HOST, isAllowedRequest } from "./lib/security";

// Basecamp and Jira calls must give up rather than hang a dispatch forever.
axios.defaults.timeout = 30_000;

const app: Express = express();

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
// No CORS headers on purpose: the UI is always same-origin.
app.use((req, res, next) => {
  if (isAllowedRequest(req.headers.host, req.headers.origin, HOST !== "127.0.0.1")) return next();
  res.status(403).json({ error: "Forbidden" });
});
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use("/api", router);

// Only set by the packaged Electron app (artifacts/desktop), which bundles the
// built devlog frontend alongside the server and serves both from one origin
// so the frontend's relative `/api/...` fetches just work — same as they do
// against the Vite dev server's proxy. Unset (and therefore a no-op) for the
// normal standalone dev/deploy path.
if (process.env.SERVE_STATIC_DIR) {
  const staticDir = process.env.SERVE_STATIC_DIR;
  app.use(express.static(staticDir));
  app.get(/^(?!\/api).*/, (_req, res) => {
    res.sendFile(path.join(staticDir, "index.html"));
  });
}

export default app;
