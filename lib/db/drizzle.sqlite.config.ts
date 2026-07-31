import { defineConfig } from "drizzle-kit";
import path from "path";

if (!process.env.SQLITE_DB_PATH) {
  throw new Error("SQLITE_DB_PATH must be set, e.g. ./data/devagent.sqlite3");
}

export default defineConfig({
  schema: path.join(__dirname, "./src/schema/sqlite/index.ts"),
  out: path.join(__dirname, "./migrations-sqlite"),
  dialect: "sqlite",
  dbCredentials: {
    url: process.env.SQLITE_DB_PATH,
  },
});
