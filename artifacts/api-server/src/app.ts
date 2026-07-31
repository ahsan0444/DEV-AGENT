import express, { type Express } from "express";
import cors from "cors";
import path from "node:path";
import pinoHttp from "pino-http";
import router from "./routes";
import { logger } from "./lib/logger";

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
app.use(cors());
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
