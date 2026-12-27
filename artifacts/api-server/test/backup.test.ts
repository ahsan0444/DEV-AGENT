import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { backupDatabase } from "../../../lib/db/src/backup.ts";

test("one readable snapshot a day, newest 14 kept", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "devagent-"));
  const dbPath = path.join(dir, "a.sqlite3");
  const db = new Database(dbPath);
  assert.equal(backupDatabase(db, dbPath, "2026-01-01"), null); // empty database
  db.exec("CREATE TABLE t(x); INSERT INTO t VALUES (7)");
  const first = backupDatabase(db, dbPath, "2026-01-01")!;
  const copy = new Database(first);
  assert.equal(copy.prepare("SELECT x FROM t").pluck().get(), 7);
  copy.close();
  assert.equal(backupDatabase(db, dbPath, "2026-01-01"), null);
  for (let d = 2; d <= 20; d++) backupDatabase(db, dbPath, `2026-01-${String(d).padStart(2, "0")}`);
  const kept = fs.readdirSync(path.join(dir, "backups")).sort();
  assert.equal(kept.length, 14);
  assert.equal(kept.at(-1), "devagent-2026-01-20.sqlite3");
  db.close(); // Windows won't delete an open file
  fs.rmSync(dir, { recursive: true });
});
