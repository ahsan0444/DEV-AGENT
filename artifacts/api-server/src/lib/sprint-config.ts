// The SpunMeter choices made in Settings, kept as one JSON row.
import { db, settingsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { z } from "zod/v4";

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
/** One writer to SpunMeter at a time, in turn, so two actions never create the same ticket. */
export async function turn(): Promise<() => void> {
  let done!: () => void;
  const before = tail;
  tail = new Promise<void>(resolve => (done = resolve));
  await before;
  return done;
}
