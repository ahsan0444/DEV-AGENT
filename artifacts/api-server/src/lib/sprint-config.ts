// The SpunMeter choices made in Settings, kept as one JSON row.
import { db, settingsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { z } from "zod/v4";
import { getCredential } from "./credentials";
import { connect, type Call } from "./spunmeter";

const issueKey = z.string().regex(/^([A-Z]+-\d+)?$/);

export const configSchema = z.object({
  statusMap: z.record(z.string(), z.object({ to: z.string().optional(), qa: z.boolean().optional() })).default({}),
  tasksEpic: issueKey.default(""),
  bugsEpic: issueKey.default(""),
  qaEpic: issueKey.default(""),
  searchEpics: z.array(z.string().regex(/^[A-Z]+-\d+$/)).max(30).default([]),
  // The CMS board has no sprints: its tickets live in their own epics.
  cmsProject: z.string().regex(/^([A-Z][A-Z0-9]*)?$/).default("OMGCMS"),
  cmsTasksEpic: issueKey.default(""),
  cmsBugsEpic: issueKey.default(""),
  cmsAlpacaEpic: issueKey.default(""),
  qaOwner: z.string().trim().min(1).max(200).default("Hamed Farouk"),
  autoQa: z.boolean().default(false),
  logQa: z.boolean().default(false),
  // Off: syncing and QA creation act only on your own tickets.
  syncAll: z.boolean().default(false),
});
export type SpunmeterConfig = z.infer<typeof configSchema>;

export async function readSetting(key: string): Promise<string | null> {
  return (await db.select().from(settingsTable).where(eq(settingsTable.key, key)))[0]?.value ?? null;
}

export async function writeSetting(key: string, value: string) {
  await db.insert(settingsTable).values({ key, value }).onConflictDoUpdate({ target: settingsTable.key, set: { value } });
}

export async function loadConfig(): Promise<SpunmeterConfig> {
  let stored: unknown = {};
  try { stored = JSON.parse((await readSetting("spunmeterConfig")) ?? "{}"); } catch { /* unreadable: defaults */ }
  return configSchema.safeParse(stored).data ?? configSchema.parse({});
}

let tail = Promise.resolve();
/** How many writers have had a turn, so one can tell whether another went in between. */
export let writes = 0;
/** One writer to SpunMeter at a time, in turn, so two actions never create the same ticket. */
export async function turn(): Promise<() => void> {
  let done!: () => void;
  const before = tail;
  tail = new Promise<void>(resolve => (done = resolve));
  await before;
  writes++;
  return done;
}

const remembered = new Map<string, { at: number; value: Promise<unknown> }>();
/** Reuses an answer for a while; a failure is never kept. */
export function memo<T>(key: string, ms: number, work: () => Promise<T>): Promise<T> {
  const hit = remembered.get(key);
  if (hit && Date.now() - hit.at < ms) return hit.value as Promise<T>;
  const value = work();
  remembered.set(key, { at: Date.now(), value });
  value.catch(() => remembered.delete(key));
  // "Not there" is not kept either: it may be created any moment.
  value.then(v => v === undefined && remembered.delete(key), () => {});
  return value;
}
export const forget = (key?: string) => void (key === undefined ? remembered.clear() : remembered.delete(key));

/** One connection for a few minutes: each new one costs two requests of SpunMeter's limit. */
export async function spunmeter(): Promise<Call> {
  const token = await getCredential("spunmeter.apiToken", "SPUNMETER_API_TOKEN");
  if (!token) throw new Error("SpunMeter credentials not configured");
  const call = await memo(`session ${token}`, 5 * 60_000, () => connect(token));
  return (async (tool, args) => {
    try {
      return await call(tool, args);
    } catch (err) {
      // A dropped session would otherwise fail until it aged out.
      if (/answered (401|404)|rejected the token/.test((err as Error).message)) forget();
      throw err;
    }
  }) as Call;
}
