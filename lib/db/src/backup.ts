import fs from "node:fs";
import path from "node:path";

const KEEP = 14;

/**
 * Writes one snapshot per calendar day to `backups/` beside the database and
 * prunes all but the newest 14. Returns the new file, or null if today's exists
 * or the database is still empty.
 */
export function backupDatabase(
  sqlite: { prepare(sql: string): { get(...args: unknown[]): unknown; run(...args: unknown[]): unknown } },
  dbPath: string,
  today = new Date().toLocaleDateString("en-CA"),
): string | null {
  if (!sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table'").get()) return null;

  const dir = path.join(path.dirname(dbPath), "backups");
  const file = path.join(dir, `devagent-${today}.sqlite3`);
  if (fs.existsSync(file)) return null;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  // VACUUM INTO gives a consistent copy even with a WAL in flight. It goes to a
  // temporary name so a copy cut short is never mistaken for today's backup.
  const partial = `${file}.tmp`;
  fs.rmSync(partial, { force: true });
  sqlite.prepare("VACUUM INTO ?").run(partial);
  fs.chmodSync(partial, 0o600);
  fs.renameSync(partial, file);

  const old = fs.readdirSync(dir).filter(f => /^devagent-\d{4}-\d{2}-\d{2}\.sqlite3$/.test(f)).sort().slice(0, -KEEP);
  for (const f of old) fs.rmSync(path.join(dir, f));
  return file;
}
