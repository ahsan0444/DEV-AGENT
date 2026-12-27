import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { drizzle as drizzleSqlite } from "drizzle-orm/better-sqlite3";
import { migrate as migrateSqlite } from "drizzle-orm/better-sqlite3/migrator";
import pg from "pg";
import Database from "better-sqlite3";
import path from "node:path";
import { backupDatabase } from "./backup";
import * as pgSchema from "./schema/pg";
import * as sqliteSchema from "./schema/sqlite";

const { Pool } = pg;

/**
 * Dialect selection: your own dev setup keeps running on Postgres (unchanged,
 * DATABASE_URL as before). The packaged Electron build sets DB_DIALECT=sqlite
 * and SQLITE_DB_PATH to a file under the OS's per-user app-data directory —
 * see artifacts/desktop for where that gets wired up. One codebase, two
 * dialects; the schema is mirrored field-for-field in ./schema/pg and
 * ./schema/sqlite so route code (query methods, not table-builder internals)
 * doesn't need to know which one is active.
 */
const dialect = process.env.DB_DIALECT === "sqlite" ? "sqlite" : "postgres";

function createDb() {
  if (dialect === "sqlite") {
    if (!process.env.SQLITE_DB_PATH) {
      throw new Error("SQLITE_DB_PATH must be set when DB_DIALECT=sqlite.");
    }
    const sqlite = new Database(process.env.SQLITE_DB_PATH);
    sqlite.pragma("journal_mode = WAL");
    const sqliteDb = drizzleSqlite(sqlite, { schema: sqliteSchema });
    // Before migrating, then daily for an app left open. A failed backup is
    // reported but must not stop the app from starting.
    const dbPath = process.env.SQLITE_DB_PATH;
    const backup = () => {
      try {
        backupDatabase(sqlite, dbPath);
      } catch (err) {
        console.error("Database backup failed:", err);
      }
    };
    backup();
    setInterval(backup, 60 * 60 * 1000).unref();
    // Idempotent — drizzle tracks applied migrations in its own table, so this
    // is a no-op after the first run. Path defaults to this package's own
    // migrations folder (dev/test); the packaged Electron app overrides it to
    // wherever electron-builder copied migrations-sqlite/ as a resource.
    migrateSqlite(sqliteDb, {
      migrationsFolder: process.env.SQLITE_MIGRATIONS_PATH ?? path.join(import.meta.dirname, "../migrations-sqlite"),
    });
    return {
      db: sqliteDb,
      timeEntriesTable: sqliteSchema.timeEntriesTable,
      settingsTable: sqliteSchema.settingsTable,
    };
  }

  if (!process.env.DATABASE_URL) {
    throw new Error(
      "DATABASE_URL must be set. Did you forget to provision a database?",
    );
  }
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  return {
    db: drizzlePg(pool, { schema: pgSchema }),
    timeEntriesTable: pgSchema.timeEntriesTable,
    settingsTable: pgSchema.settingsTable,
  };
}

// Typed loosely at this one boundary on purpose: `db` and the table objects
// below are one of two structurally-different drizzle dialects picked at
// runtime. Every call site only uses the query-builder methods common to
// both (select/insert/update/delete/where/returning), so this doesn't cost
// real type safety in practice — see the dialect-specific schema modules for
// the actual typed column definitions.
const { db: _db, timeEntriesTable: _timeEntriesTable, settingsTable: _settingsTable } = createDb();
export const db: any = _db;
export const timeEntriesTable: any = _timeEntriesTable;
export const settingsTable: any = _settingsTable;

// Types only (the pg and sqlite variants infer to the same shape) — the table
// consts themselves are exported above as the dialect-resolved versions.
export type { InsertTimeEntry, TimeEntry } from "./schema/pg/entries";
export type { InsertSetting, Setting } from "./schema/pg/settings";
