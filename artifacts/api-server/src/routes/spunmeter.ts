// Time logging in SpunMeter, alongside Basecamp. Rows keep the shape of the
// Basecamp comparison (basecampHours = hours over there) so one screen serves both.
import { Router, type Response } from "express";
import { db, timeEntriesTable } from "@workspace/db";
import { and, eq, gte, lte, inArray, isNull, or } from "drizzle-orm";
import { z } from "zod/v4";
import { getCredential } from "../lib/credentials";
import { rangeOf, reconcile, type LocalRow } from "../lib/reconcile";
import { connect, findIssue, listEntries, minutesOf, sendable, type Call } from "../lib/spunmeter";

const router = Router();
/** Set by "Mark as logged"; any other value is a time entry SpunMeter holds. */
const MARKED = "marked";

type Row = LocalRow & { spunmeterRef: string | null };

async function client(): Promise<Call> {
  const token = await getCredential("spunmeter.apiToken", "SPUNMETER_API_TOKEN");
  if (!token) throw new Error("SpunMeter credentials not configured");
  return connect(token);
}

async function compare(call: Call, from: string, to: string) {
  const local: Row[] = await db.select().from(timeEntriesTable)
    .where(and(gte(timeEntriesTable.date, from), lte(timeEntriesTable.date, to)));
  const remote = await listEntries(call, from, to);
  const rows = reconcile(local.map(l => ({ ...l, basecampSynced: l.spunmeterRef === MARKED })), remote);
  const refs = new Map(local.map(l => [l.id, l.spunmeterRef]));
  return { rows, remote, sent: (l: LocalRow) => !!refs.get(l.id) };
}

const fail = (res: Response, err: unknown) =>
  res.status(500).json({ error: err instanceof Error ? err.message : "SpunMeter request failed" });

router.get("/compare", async (req, res) => {
  const date = String(req.query.date ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: "Invalid date" });
  const [fromDate, toDate] = rangeOf(date, String(req.query.range ?? "day"));
  try {
    const { rows, sent } = await compare(await client(), fromDate, toDate);
    res.json({
      fromDate,
      toDate,
      rows: rows.map(r => ({
        ...r,
        local: r.local.map(l => ({
          id: l.id, date: l.date, startTime: l.startTime, endTime: l.endTime, ticketId: l.ticketId,
          description: l.description, durationHours: l.durationHours, basecampSynced: sent(l),
        })),
      })),
    });
  } catch (err) {
    req.log.error(err);
    fail(res, err);
  }
});

router.post("/mark", async (req, res) => {
  const parsed = z.object({ ids: z.array(z.number().int()).min(1).max(500), logged: z.boolean() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid input" });
  const { ids, logged } = parsed.data;
  // Taking a mark back never forgets a real send.
  await db.update(timeEntriesTable).set({ spunmeterRef: logged ? MARKED : null }).where(and(
    inArray(timeEntriesTable.id, ids),
    or(isNull(timeEntriesTable.spunmeterRef), eq(timeEntriesTable.spunmeterRef, MARKED)),
  ));
  res.json({ ok: true });
});

let pushing = false;

router.post("/push", async (req, res) => {
  const parsed = z.object({
    ids: z.array(z.number().int()).min(1).max(500),
    dryRun: z.boolean().default(false),
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid input" });
  if (pushing) return res.status(409).json({ error: "A push to SpunMeter is already running" });
  pushing = true;
  try {
    const { ids, dryRun } = parsed.data;
    const wanted: Row[] = await db.select().from(timeEntriesTable).where(inArray(timeEntriesTable.id, ids));
    if (!wanted.length) return res.json({ pushed: 0, plan: [], notes: [] });
    const dates = wanted.map(e => e.date).sort();
    const call = await client();
    // Compared again here, so a stale screen cannot send the same time twice.
    const { rows, remote, sent } = await compare(call, dates[0], dates.at(-1)!);
    const safe = sendable(rows, sent).filter(l => ids.includes(l.id));
    const me = String((await call<{ you: string }>("whoami")).you).split(" <")[0];
    const past = new Date(Date.parse(dates[0]) - 90 * 86_400_000).toISOString().slice(0, 10);
    const history = await call<{ list?: { issue?: string }[] }>("get_time_entries", { from: past, to: dates.at(-1), limit: 500 });
    const recent = [...remote.map(r => r.issueKey), ...(history.list ?? []).map(e => (e.issue ?? "").split(" ")[0])];

    const issues = new Map<string, string | undefined>();
    const plan: { entryId: number; date: string; ticketId: string; hours: number; issue: string }[] = [];
    const notes: string[] = [];
    const skipped = wanted.length - safe.length;
    if (skipped) notes.push(`${skipped} left out: SpunMeter may already hold that time.`);
    const unknown: string[] = [];
    let pushed = 0;
    for (const e of safe) {
      if (!issues.has(e.ticketId)) issues.set(e.ticketId, await findIssue(call, e.ticketId, me, recent));
      const issue = issues.get(e.ticketId);
      if (!issue) {
        unknown.push(e.ticketId);
        continue;
      }
      plan.push({ entryId: e.id, date: e.date, ticketId: e.ticketId, hours: e.durationHours, issue });
      if (dryRun) continue;
      try {
        const reply = await call<any>("log_time", {
          issue, date: e.date, duration: `${minutesOf(e.durationHours)}m`, note: e.description.slice(0, 2000),
        });
        await db.update(timeEntriesTable)
          .set({ spunmeterRef: String(reply?.id ?? reply?.entry?.id ?? "sent") })
          .where(eq(timeEntriesTable.id, e.id));
        pushed++;
      } catch (err) {
        // Stop here: if it did arrive, the next comparison shows it.
        notes.push(`${e.date} ${e.ticketId}: ${err instanceof Error ? err.message : err}. Stopped; refresh before retrying.`);
        break;
      }
    }
    if (unknown.length) {
      notes.push(`No SpunMeter issue for ${[...new Set(unknown)].join(", ")}: ${unknown.length} ${unknown.length === 1 ? "entry" : "entries"} not sent.`);
    }
    res.json({ pushed, plan, notes });
  } catch (err) {
    req.log.error(err);
    fail(res, err);
  } finally {
    pushing = false;
  }
});

export default router;
