// Time logging in SpunMeter, alongside Basecamp. Rows keep the shape of the
// Basecamp comparison (basecampHours = hours over there) so one screen serves both.
import { Router, type Response } from "express";
import { db, timeEntriesTable } from "@workspace/db";
import { and, eq, gte, lte, inArray, isNull, or } from "drizzle-orm";
import { z } from "zod/v4";
import { getCredential } from "../lib/credentials";
import { jiraSprint, jiraTicket, sprintCalendar } from "../lib/jira";
import { rangeOf, reconcile, type LocalRow, sameTicket } from "../lib/reconcile";
import { sprintAt, sprintItem, type SprintItem } from "../lib/sprint";
import { loadConfig, turn, memo, spunmeter, type SpunmeterConfig } from "../lib/sprint-config";
import { ensureQa, followJira, notMine } from "../lib/sprint-sync";
import { hold, isEditing } from "../lib/sending";
import { parseStatuses } from "../lib/status";
import {
  attendanceAction, connect, createIssue, findAnywhere, findEpic, findIssue, findManagementIssue, cmsPlace, findQaEpic, qaCopies, ownTitle, bulkLookup, isDown, type Lookup, searchScope, pickIssue, PROJECT, isOurs, listEntries, logEntry, minutesOf, removeEntry, sendable, whoName, type Call,
} from "../lib/spunmeter";

const router = Router();
/** Set by "Mark as logged"; any other value is a time entry SpunMeter holds. */
const MARKED = "marked";

type Row = LocalRow & { spunmeterRef: string | null };

// Ticket to issue, kept briefly: a preview and its push batches ask for the same ones.
const known = new Map<string, { issue: string; at: number }>();
const KEEP_MS = 10 * 60_000;

const getToken = () => getCredential("spunmeter.apiToken", "SPUNMETER_API_TOKEN");

const client = spunmeter;
const MINUTES = 60_000;
/** Who you are, QA's epic and where to look change rarely; asking each time uses up the limit. */
const me_ = (call: Call) => memo("me", 10 * MINUTES, () => whoName(call));
const qaEpicOf = (call: Call, cfg: SpunmeterConfig) => cfg.qaEpic ? Promise.resolve(cfg.qaEpic) : memo("qa epic", 10 * MINUTES, () => findQaEpic(call));
const scopeOf = (call: Call, cfg: SpunmeterConfig) => memo(`scope ${JSON.stringify(cfg)}`, 2 * MINUTES, () => searchScope(call, cfg));

/**
 * Carries an edit or delete of a sent entry over to SpunMeter. There is no
 * update call, so an edit removes the old time entry and logs a new one.
 * Returns the ref the local row should keep; `failed` means nothing changed there.
 */
export async function resync(before: Row, after: Row | null): Promise<{ ref: string | null; warning?: string; failed?: boolean }> {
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
  let issue: string | undefined;
  try {
    call = await client();
    // Where the new entry goes is settled first, so the old one is never removed with nowhere to go.
    if (after) issue = await targetIssue(call, before, after);
    await removeEntry(call, ref, before.date);
  } catch (err) {
    return { ref, failed: true, warning: `SpunMeter was not updated: ${err instanceof Error ? err.message : err}` };
  }
  if (!after) return { ref: null };
  // No issue for it yet: the push makes one, so the edit is still saved.
  if (!issue) return { ref: null, warning: `${after.ticketId} has no SpunMeter issue yet. Push it from Sync with SpunMeter.` };
  try {
    const entry = { issue, date: after.date, minutes: minutesOf(after.durationHours), note: after.description };
    return { ref: await logEntry(call, entry, new Set()) };
  } catch (err) {
    return { ref: null, warning: `Removed from SpunMeter but not logged again (${err instanceof Error ? err.message : err}). Push it from Sync with SpunMeter.` };
  }
}

async function targetIssue(call: Call, before: Row, after: Row): Promise<string | undefined> {
  const item = sprintItem(after.ticketId);
  // The same ticket stays on the issue it is on, unless general work moved to another day.
  if (before.ticketId === after.ticketId && (!item || before.date === after.date)) {
    const { list = [] } = await call<{ list?: { id: string; issue?: string }[] }>("get_time_entries", { from: before.date, to: before.date, limit: 500 });
    const current = list.find(e => e.id === before.spunmeterRef)?.issue?.split(" ")[0];
    if (current) return current;
  }
  if (item) return managementIssue(call, sprintAt(await sprintCalendar(after.date), after.date), item);
  // MISC and the like have no Jira ticket to look up.
  if (!/^[A-Z][A-Z0-9]+-\d+$/i.test(after.ticketId)) return;
  const [cfg, me] = await Promise.all([loadConfig(), whoName(call)]);
  const qaEpic = await qaEpicOf(call, cfg);
  let issue = await issueFor(call, cfg, qaEpic, after.ticketId, me, [], await scopeOf(call, cfg));
  if (issue) return issue;
  const jira = await jiraTicket(after.ticketId);
  if (cfg.logQa) {
    // In turn, so the automatic QA check can't make a second copy meanwhile.
    const done = await turn();
    try { return (await qaTicket(call, cfg, qaEpic, me, after.ticketId, jira.title)).key; }
    finally { done(); }
  }
  // It may sit in the epic of a sprint older than the search reaches.
  const parent = await findEpic(call, jira.sprint, jira.isBug);
  return parent ? findIssue(call, after.ticketId, me, [], async () => jira.sprint, new Set(), [parent]) : undefined;
}

/**
 * The issue a ticket's time belongs on. A ticket has a dev issue and may have
 * QA's copy: "I log QA time" picks the copy, otherwise it is never picked.
 */
async function issueFor(
  call: Call, cfg: SpunmeterConfig, qaEpic: string | undefined, ticket: string, me: string, recent: string[], scope: string[], lookup?: Lookup,
) {
  // Time logged on a SpunMeter key itself needs no looking up.
  if (ticket.toUpperCase().startsWith(`${PROJECT}-`)) return ticket.toUpperCase();
  const board = await boardFor(call, cfg, ticket);
  if (board) scope = [...new Set([...board.scope, ...scope])];
  if (cfg.logQa) {
    if (!qaEpic) throw new Error("SpunMeter has no QA Testing epic; pick one in Settings");
    const copies = await qaCopies(call, qaEpic, ticket);
    return pickIssue(ticket, copies, me, recent) ?? (copies.find(c => c.assignee === me) ?? copies[0])?.key;
  }
  return findIssue(call, ticket, me, recent, () => jiraSprint(ticket), await notMine(call, qaEpic, ticket, me, scope), scope, lookup);
}

const qaTicket = (call: Call, cfg: SpunmeterConfig, qaEpic: string | undefined, me: string, ticket: string, title: string) =>
  ensureQa(call, { statuses: [], map: {}, me, qaEpic, qaOwner: cfg.qaOwner },
    { key: ticket, title, jiraStatus: { name: "", category: "in_progress" }, sprint: "", isBug: false, isEpic: false, mine: false }, false);

async function boardFor(call: Call, cfg: SpunmeterConfig, ticket: string) {
  if (!cfg.cmsProject || !ticket.toUpperCase().startsWith(`${cfg.cmsProject}-`)) return;
  const place = await cmsPlace(call, cfg);
  return place;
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
  const taken = new Set(local.map(l => l.spunmeterRef));
  for (const l of local) {
    if (l.spunmeterRef) continue;
    const copy = remote.find(r => !taken.has(r.id) && r.date === l.date && r.ticketId === l.ticketId
      && r.description === l.description.slice(0, 2000) && minutesOf(r.hours) === minutesOf(l.durationHours));
    if (!copy) continue;
    taken.add(copy.id);
    l.spunmeterRef = copy.id;
    await db.update(timeEntriesTable).set({ spunmeterRef: copy.id }).where(eq(timeEntriesTable.id, l.id));
  }
  // An entry we sent is matched to its own ticket, even if the issue's title names none.
  const sentTickets = new Map(local.filter(l => isOurs(l.spunmeterRef)).map(l => [l.spunmeterRef!, l.ticketId]));
  const rows = reconcile(local.map(l => ({ ...l, basecampSynced: l.spunmeterRef === MARKED, basecampTimeEntryId: null })),
    remote.map(r => ({ ...r, ticketId: sentTickets.get(r.id) ?? r.ticketId })));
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

router.post("/push", async (req, res) => {
  const parsed = z.object({
    ids: z.array(z.number().int()).min(1).max(500),
    dryRun: z.boolean().default(false),
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid input" });
  const done = parsed.data.dryRun ? () => {} : await turn();
  // Held before they are read, so what is sent is what the app still holds.
  const saving = parsed.data.dryRun ? [] : parsed.data.ids.filter(isEditing);
  const free = parsed.data.ids.filter(id => !saving.includes(id));
  const release = parsed.data.dryRun ? () => {} : hold([...free]);
  try {
    const { dryRun } = parsed.data;
    const ids = free;
    const wanted: Row[] = await db.select().from(timeEntriesTable).where(inArray(timeEntriesTable.id, ids));
    if (!wanted.length) return res.json({ pushed: 0, plan: [], notes: saving.length ? ["Still saving; push again in a moment."] : [] });
    const dates = wanted.map(e => e.date).sort();
    const call = await client();
    // Compared again here, so a stale screen cannot send the same time twice.
    const past = new Date(Date.parse(dates[0]) - 90 * 86_400_000).toISOString().slice(0, 10);
    const [{ rows, remote, sent }, me, history] = await Promise.all([
      compare(call, dates[0], dates.at(-1)!),
      me_(call),
      call<{ list?: { issue?: string }[] }>("get_time_entries", { from: past, to: dates.at(-1), limit: 500 }),
    ]);
    // Old rows spell tickets "OMGXI - 8646"; everything below needs the key itself.
    const safe = sendable(rows, sent).filter(l => ids.includes(l.id)).map(l => ({ ...l, ticketId: sameTicket(l.ticketId) }));
    const recent = [...remote.map(r => r.issueKey), ...(history.list ?? []).map(e => (e.issue ?? "").split(" ")[0])];

    const cfg = await loadConfig();
    const qaEpic = await qaEpicOf(call, cfg);
    const scope = await scopeOf(call, cfg);
    const mode = cfg.logQa ? `qa ${qaEpic}` : `dev ${scope.join()} ${cfg.cmsProject} ${cfg.cmsTasksEpic} ${cfg.cmsBugsEpic} ${cfg.cmsAlpacaEpic}`;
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
    // Several tickets are looked up together, to stay inside SpunMeter's request limit.
    const unknown = tickets.filter(t => Date.now() - (known.get(`${mode} ${t}`)?.at ?? 0) >= KEEP_MS);
    const lookup = !cfg.logQa && unknown.length > 2 ? await bulkLookup(call, unknown, scope) : undefined;
    for (let i = 0; i < tickets.length; i += 5) {
      await Promise.all(tickets.slice(i, i + 5).map(async ticket => {
        const hit = known.get(`${mode} ${ticket}`);
        if (hit && Date.now() - hit.at < KEEP_MS) return void issues.set(ticket, hit.issue);
        try {
          const issue = await issueFor(call, cfg, qaEpic, ticket, me, recent, scope, lookup);
          issues.set(ticket, issue);
          if (issue) known.set(`${mode} ${ticket}`, { issue, at: Date.now() });
        } catch (err) {
          if (isDown(err)) throw err;
          failed.set(ticket, err instanceof Error ? err.message : String(err));
        }
      }));
    }
    const plan: { entryId: number; date: string; ticketId: string; hours: number; issue: string; todo: "existing" | "new" }[] = [];
    const notes: string[] = [];
    const created: string[] = [];
    // A ticket with no issue gets one. A preview only says which.
    const fresh = new Set<string>();
    for (const ticket of tickets) {
      if (issues.get(ticket) || failed.has(ticket)) continue;
      try {
        const jira = await jiraTicket(ticket);
        // "new" only when there is none anywhere we would look.
        let issue: string;
        let made = true;
        if (cfg.logQa) {
          if (dryRun) { fresh.add(ticket); continue; }
          issue = (await qaTicket(call, cfg, qaEpic, me, ticket, jira.title)).key!;
        } else {
          const board = await boardFor(call, cfg, ticket);
          // A board's ticket goes to the board's epic, never a sprint's.
          const parent = board
            ? (jira.isBug ? board.bugsEpic : board.tasksEpic)
            : await findEpic(call, jira.sprint, jira.isBug, jira.isBug ? cfg.bugsEpic : cfg.tasksEpic);
          if (!parent && board?.missing.length) throw new Error(`can't find the ${board.missing.join(", ")} epic; pick it in Settings`);
          if (!parent) throw new Error(`no ${jira.isBug ? "Bugs" : "Tasks"} epic for ${board ? "its board" : jira.sprint || "its sprint"} yet`);
          const places = board ? [...new Set([...board.scope, ...scope])] : scope;
          const skip = await notMine(call, qaEpic, ticket, me, places);
          const find = () => findIssue(call, ticket, me, [], async () => jira.sprint, skip, [parent, ...places]);
          // The search covers recent sprints only; an older sprint's own epic is checked too.
          const older = (places.includes(parent) ? undefined : await find())
            ?? (board ? await findAnywhere(call, ticket, me, qaEpic) : undefined);
          made = !older;
          if (dryRun && made) { fresh.add(ticket); continue; }
          issue = older ?? await createIssue(call, {
            ticket, title: jira.title, type: jira.isBug ? "Bug" : "Task", parent, mine: jira.mine, sprint: jira.sprint, find,
          });
        }
        if (made) fresh.add(ticket);
        issues.set(ticket, issue);
        known.set(`${mode} ${ticket}`, { issue, at: Date.now() });
        if (made) created.push(`${issue} for ${ticket}`);
      } catch (err) {
        failed.set(ticket, `no issue, and one could not be created (${err instanceof Error ? err.message : err})`);
      }
    }
    if (saving.length) notes.push(`${saving.length} still saving; push again in a moment.`);
    const skipped = wanted.length - safe.length;
    if (skipped) notes.push(`${skipped} left out: SpunMeter may already hold that time.`);
    let pushed = 0;
    let stopped = false;
    const taken = new Set(remote.map(r => r.id));
    const logged = new Map<string, string>();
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
        if (!isGeneral(e)) logged.set(e.ticketId, issue);
      } catch (err) {
        // The issue may be gone: look it up afresh next time.
        known.delete(`${mode} ${e.ticketId}`);
        // A refusal is about this entry only.
        if ((err as Error).name === "ToolError") {
          notes.push(`${e.date} ${e.ticketId}: ${(err as Error).message}.`);
          continue;
        }
        // Stop here: if it did arrive, the next comparison shows it.
        notes.push(`${e.date} ${e.ticketId}: ${err instanceof Error ? err.message : err}. Stopped; refresh before retrying.`);
        stopped = true;
        break;
      }
    }
    // Time logged on a ticket brings its Jira fields with it. QA's copies are theirs.
    if (!cfg.logQa && !stopped && logged.size) {
      const skipped = (what: string, err: unknown) =>
        notes.push(`${what}: time logged, but status, assignee, estimate and points not updated (${err instanceof Error ? err.message : err}).`);
      // Nothing here may turn a finished push into a failed one.
      try {
        const info = await memo("project info", 10 * MINUTES, () => call<{ statuses: string[]; members: string[] }>("get_project", { project: PROJECT, templates: false }));
        const ctx = { statuses: parseStatuses(info.statuses), map: cfg.statusMap, members: info.members };
        for (const [ticket, issue] of logged) {
          if (ticket.startsWith(`${PROJECT}-`)) continue;
          try {
            const jira = await jiraTicket(ticket);
            // Time on someone else's ticket is yours to log; its fields are not yours to change.
            if (!cfg.syncAll && !jira.mine) continue;
            const why = await followJira(call, ctx, ticket, issue, jira);
            if (why) notes.push(`${ticket}: ${why}.`);
          } catch (err) {
            skipped(ticket, err);
            if (isDown(err)) break;
          }
        }
      } catch (err) {
        skipped("Logged tickets", err);
      }
    }
    for (const [ticket, why] of failed) notes.push(`${ticket} not sent: ${why}.`);
    res.json({ pushed, plan, notes, created, stopped });
  } catch (err) {
    req.log.error(err);
    fail(res, err);
  } finally {
    release();
    done();
  }
});

export default router;
