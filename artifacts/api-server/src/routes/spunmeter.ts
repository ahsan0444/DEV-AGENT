// Time logging in SpunMeter, alongside Basecamp. Rows keep the shape of the
// Basecamp comparison (basecampHours = hours over there) so one screen serves both.
import { Router, type Response } from "express";
import { db, timeEntriesTable } from "@workspace/db";
import { and, eq, gte, lte, inArray, isNull, or } from "drizzle-orm";
import { z } from "zod/v4";
import { getCredential } from "../lib/credentials";
import { jiraSprint, jiraTicket, sprintCalendar } from "../lib/jira";
import { rangeOf, reconcile, type LocalRow } from "../lib/reconcile";
import { sprintAt, sprintItem, type SprintItem } from "../lib/sprint";
import {
  attendanceAction, connect, createIssue, findEpic, findIssue, findManagementIssue, isOurs, listEntries, logEntry, minutesOf, removeEntry, sendable, whoName, type Call,
} from "../lib/spunmeter";

const router = Router();
/** Set by "Mark as logged"; any other value is a time entry SpunMeter holds. */
const MARKED = "marked";

type Row = LocalRow & { spunmeterRef: string | null };

// Ticket to issue, kept briefly: a preview and its push batches ask for the same ones.
const known = new Map<string, { issue: string; at: number }>();
const KEEP_MS = 10 * 60_000;

const getToken = () => getCredential("spunmeter.apiToken", "SPUNMETER_API_TOKEN");

async function client(): Promise<Call> {
  const token = await getToken();
  if (!token) throw new Error("SpunMeter credentials not configured");
  return connect(token);
}

/**
 * Carries an edit or delete of a sent entry over to SpunMeter. There is no
 * update call, so an edit removes the old time entry and logs a new one.
 * Returns the ref the local row should keep.
 */
export async function resync(before: Row, after: Row | null): Promise<{ ref: string | null; warning?: string }> {
  const same = !!after && before.date === after.date && before.ticketId === after.ticketId &&
    before.description === after.description && minutesOf(before.durationHours) === minutesOf(after.durationHours);
  const ref = before.spunmeterRef;
  if (same) return { ref };
  if (!isOurs(ref)) {
    // A hand mark no longer vouches for changed values.
    return ref === "sent"
      ? { ref, warning: "SpunMeter still has the old values; check it there." }
      : { ref: null };
  }
  let call: Call;
  try {
    call = await client();
    await removeEntry(call, ref);
  } catch (err) {
    return { ref, warning: `SpunMeter was not updated: ${err instanceof Error ? err.message : err}` };
  }
  if (!after) return { ref: null };
  try {
    const item = sprintItem(after.ticketId);
    const issue = item
      ? await managementIssue(call, sprintAt(await sprintCalendar(after.date), after.date), item)
      : await findIssue(call, after.ticketId, await whoName(call), [], () => jiraSprint(after.ticketId));
    if (!issue) throw new Error(`no SpunMeter issue for ${after.ticketId}`);
    const entry = { issue, date: after.date, minutes: minutesOf(after.durationHours), note: after.description };
    return { ref: await logEntry(call, entry, new Set()) };
  } catch (err) {
    return { ref: null, warning: `Removed from SpunMeter but not logged again (${err instanceof Error ? err.message : err}). Push it from Sync with SpunMeter.` };
  }
}

async function managementIssue(call: Call, sprint: number | undefined, item: SprintItem) {
  if (!sprint) throw new Error("no sprint covers that date");
  const issue = await findManagementIssue(call, sprint, item);
  if (!issue) throw new Error(`SpunMeter has no "${item.name}" item for s${sprint} yet, ask your TL`);
  return issue;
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

// Today's check-in state, and the buttons that change it.
router.get("/attendance", async (req, res) => {
  if (!(await getToken())) return res.json({ configured: false });
  try {
    const day = await (await client())<{ attendance?: Record<string, string> }>("my_day");
    res.json({ configured: true, ...day.attendance });
  } catch (err) {
    req.log.warn(err);
    res.json({ configured: true, error: err instanceof Error ? err.message : "SpunMeter request failed" });
  }
});

const ACTIONS = {
  "check-in-office": ["/attendance/check-in", { mode: "office", platform: "desktop" }],
  "check-in-wfh": ["/attendance/check-in", { mode: "wfh", platform: "desktop" }],
  "check-out": ["/attendance/check-out", { platform: "desktop" }],
  "break-start": ["/attendance/break/start", {}],
  "break-end": ["/attendance/break/end", {}],
} as const;

router.post("/attendance", async (req, res) => {
  const parsed = z.object({ action: z.enum(Object.keys(ACTIONS) as [keyof typeof ACTIONS]) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid input" });
  try {
    const token = await getToken();
    if (!token) throw new Error("SpunMeter credentials not configured");
    const [path, body] = ACTIONS[parsed.data.action];
    await attendanceAction(token, path, body);
    res.json({ ok: true });
  } catch (err) {
    req.log.error(err);
    fail(res, err);
  }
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
    const past = new Date(Date.parse(dates[0]) - 90 * 86_400_000).toISOString().slice(0, 10);
    const [{ rows, remote, sent }, me, history] = await Promise.all([
      compare(call, dates[0], dates.at(-1)!),
      whoName(call),
      call<{ list?: { issue?: string }[] }>("get_time_entries", { from: past, to: dates.at(-1), limit: 500 }),
    ]);
    const safe = sendable(rows, sent).filter(l => ids.includes(l.id));
    const recent = [...remote.map(r => r.issueKey), ...(history.list ?? []).map(e => (e.issue ?? "").split(" ")[0])];

    const issues = new Map<string, string | undefined>();
    const failed = new Map<string, string>();
    const isGeneral = (e: LocalRow) => !!sprintItem(e.ticketId);
    const sprints = safe.some(isGeneral) ? await sprintCalendar(dates[0]) : [];
    const keyOf = (e: LocalRow) => (isGeneral(e) ? `${sprintItem(e.ticketId)!.ticket} s${sprintAt(sprints, e.date) ?? "?"}` : e.ticketId);
    for (const key of new Set(safe.filter(isGeneral).map(keyOf))) {
      try {
        const [ticket, sprint] = key.split(" s");
        issues.set(key, await managementIssue(call, Number(sprint) || undefined, sprintItem(ticket)!));
      } catch (err) {
        failed.set(key, err instanceof Error ? err.message : String(err));
      }
    }
    const tickets = [...new Set(safe.filter(e => !isGeneral(e)).map(e => e.ticketId))];
    for (let i = 0; i < tickets.length; i += 5) {
      await Promise.all(tickets.slice(i, i + 5).map(async ticket => {
        const hit = known.get(ticket);
        if (hit && Date.now() - hit.at < KEEP_MS) return void issues.set(ticket, hit.issue);
        try {
          const issue = await findIssue(call, ticket, me, recent, () => jiraSprint(ticket));
          issues.set(ticket, issue);
          if (issue) known.set(ticket, { issue, at: Date.now() });
        } catch (err) {
          failed.set(ticket, err instanceof Error ? err.message : String(err));
        }
      }));
    }
    const plan: { entryId: number; date: string; ticketId: string; hours: number; issue: string; todo: "existing" | "new" }[] = [];
    const notes: string[] = [];
    // A ticket with no issue gets one. A preview only says which.
    const fresh = new Set<string>();
    for (const ticket of tickets) {
      if (issues.get(ticket) || failed.has(ticket)) continue;
      try {
        const jira = await jiraTicket(ticket);
        fresh.add(ticket);
        if (dryRun) continue;
        const parent = await findEpic(call, jira.sprint, jira.isBug);
        const issue = await createIssue(call, { ticket, title: jira.title, type: jira.isBug ? "Bug" : "Task", parent, mine: jira.mine, sprint: jira.sprint });
        issues.set(ticket, issue);
        known.set(ticket, { issue, at: Date.now() });
        notes.push(`Created ${issue} for ${ticket}${parent ? "" : " (no sprint epic found)"}`);
      } catch (err) {
        failed.set(ticket, `no issue, and one could not be created (${err instanceof Error ? err.message : err})`);
      }
    }
    const skipped = wanted.length - safe.length;
    if (skipped) notes.push(`${skipped} left out: SpunMeter may already hold that time.`);
    let pushed = 0;
    let stopped = false;
    const taken = new Set(remote.map(r => r.id));
    for (const e of safe) {
      const key = keyOf(e);
      if (failed.has(key)) continue;
      const issue = issues.get(key) ?? "";
      plan.push({ entryId: e.id, date: e.date, ticketId: e.ticketId, hours: e.durationHours, issue, todo: fresh.has(key) ? "new" : "existing" });
      if (dryRun) continue;
      try {
        const ref = await logEntry(call, { issue, date: e.date, minutes: minutesOf(e.durationHours), note: e.description }, taken);
        taken.add(ref);
        await db.update(timeEntriesTable).set({ spunmeterRef: ref }).where(eq(timeEntriesTable.id, e.id));
        pushed++;
      } catch (err) {
        // Stop here: if it did arrive, the next comparison shows it.
        notes.push(`${e.date} ${e.ticketId}: ${err instanceof Error ? err.message : err}. Stopped; refresh before retrying.`);
        stopped = true;
        break;
      }
    }
    for (const [ticket, why] of failed) notes.push(`${ticket} not sent: ${why}.`);
    res.json({ pushed, plan, notes, stopped });
  } catch (err) {
    req.log.error(err);
    fail(res, err);
  } finally {
    pushing = false;
  }
});

export default router;
