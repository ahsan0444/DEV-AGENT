// The Sprint screen: Jira tickets beside SpunMeter's, syncing, and QA's copies.
import { Router, type Response } from "express";
import { z } from "zod/v4";
import { jiraOpenTickets, jiraSprints, jiraSprintTickets, jiraStatuses } from "../lib/jira";
import { sprintItem } from "../lib/sprint";
import { configSchema, loadConfig, readSetting, writeSetting, turn, writes, forget, memo, spunmeter, type SpunmeterConfig } from "../lib/sprint-config";
import { apply, ensureQa, inspectAll, prepare, withoutQa, type Ctx, type Ticket } from "../lib/sprint-sync";
import { cmsPlace, findQaEpic, isDown, PROJECT, searchScope, whoName, type Call } from "../lib/spunmeter";
import { needsQa, parseStatuses } from "../lib/status";

const router = Router();
const CREATED = "spunmeterQaCreated";
const CMS = 0;

const project = (call: Call) =>
  call<{ statuses: string[]; members: string[] }>("get_project", { project: PROJECT, templates: false });

async function context(call: Call, cfg: SpunmeterConfig) {
  const key = `context ${JSON.stringify(cfg)}`;
  const ctx = await memo(key, 2 * 60_000, () => freshContext(call, cfg));
  if (!ctx.qaEpic) forget(key);
  return ctx;
}

async function freshContext(call: Call, cfg: SpunmeterConfig): Promise<Ctx> {
  const [{ statuses, members }, me, qaEpic, scope, cms] = await Promise.all([
    project(call), whoName(call), cfg.qaEpic || findQaEpic(call), searchScope(call, cfg), cmsPlace(call, cfg),
  ]);
  const parsed = parseStatuses(statuses);
  // Guessing without them could reopen or close tickets.
  if (!parsed.length) throw new Error("Could not read SpunMeter's statuses");
  return { statuses: parsed, map: cfg.statusMap, me, members, qaEpic, qaOwner: cfg.qaOwner, scope, boards: cfg.cmsProject ? { [cfg.cmsProject]: cms } : {}, tasksEpic: cfg.tasksEpic, bugsEpic: cfg.bugsEpic };
}

// One screen asks in batches, so the Jira list is kept for a minute.
const cache = new Map<number, { at: number; tickets: Ticket[] }>();
async function ticketsOf(sprint: number, fresh = false): Promise<Ticket[]> {
  const hit = cache.get(sprint);
  if (!fresh && hit && Date.now() - hit.at < 60_000) return hit.tickets;
  // General work has its own item per sprint, which is the TL's to create.
  // Sprint 0 stands for the CMS board, which has none.
  const found = sprint === CMS ? await jiraOpenTickets((await loadConfig()).cmsProject) : await jiraSprintTickets(sprint);
  const tickets = found.filter(t => !sprintItem(t.key));
  cache.set(sprint, { at: Date.now(), tickets });
  return tickets;
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
const fail = (res: Response, err: unknown) => res.status(500).json({ error: message(err) });

router.get("/config", async (req, res) => {
  try {
    res.json({ config: await loadConfig(), created: JSON.parse((await readSetting(CREATED)) ?? "[]") });
  } catch (err) {
    req.log.error(err);
    fail(res, err);
  }
});

router.put("/config", async (req, res) => {
  const parsed = configSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid input" });
  await writeSetting("spunmeterConfig", JSON.stringify(parsed.data));
  forget();
  res.json({ config: parsed.data });
});

/** What the pickers offer, read live from both sides. */
router.get("/options", async (req, res) => {
  try {
    const call = await spunmeter();
    const [info, epics, jira] = await Promise.all([
      project(call),
      call<{ epics: { key: string; title: string }[] }>("list_epics", { project: PROJECT }),
      jiraStatuses((await loadConfig()).cmsProject),
    ]);
    res.json({
      spunStatuses: parseStatuses(info.statuses),
      members: info.members.map(m => m.replace(/ \(lead\)$/, "")),
      epics: epics.epics.map(({ key, title }) => ({ key, title })),
      jiraStatuses: jira,
    });
  } catch (err) {
    req.log.error(err);
    fail(res, err);
  }
});

router.get("/sprints", async (req, res) => {
  try {
    const board = (await loadConfig()).cmsProject ? [{ id: CMS, name: "CMS board (open)", active: false }] : [];
    res.json({ sprints: [...await jiraSprints(), ...board] });
  } catch (err) {
    req.log.error(err);
    fail(res, err);
  }
});

router.get("/tickets", async (req, res) => {
  const sprint = Number(req.query.sprint);
  if (!req.query.sprint || !Number.isInteger(sprint) || sprint < 0) return res.status(400).json({ error: "Invalid sprint" });
  try {
    res.json({ tickets: await ticketsOf(sprint, true) });
  } catch (err) {
    req.log.error(err);
    fail(res, err);
  }
});

const batch = (max: number) =>
  z.object({ sprint: z.number().int().nonnegative(), keys: z.array(z.string()).min(1).max(max) });

const chosen = async (sprint: number, keys: string[]) => {
  const wanted = new Set(keys);
  return (await ticketsOf(sprint)).filter(t => wanted.has(t.key));
};

router.post("/inspect", async (req, res) => {
  const parsed = batch(200).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid input" });
  try {
    const call = await spunmeter();
    const ctx = await context(call, await loadConfig());
    res.json({ rows: await inspectAll(call, ctx, await chosen(parsed.data.sprint, parsed.data.keys)) });
  } catch (err) {
    req.log.error(err);
    fail(res, err);
  }
});

// Answers line by line as each ticket is written, so the screen can follow along.
router.post("/sync", async (req, res) => {
  const parsed = batch(500).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid input" });
  let done = await turn();
  let gone = false;
  res.on("close", () => (gone = true));
  const send = (line: object) => void res.write(`${JSON.stringify(line)}\n`);
  // Something on the line while SpunMeter makes us wait, or the window gives up.
  let beat: NodeJS.Timeout | undefined;
  try {
    const call = await spunmeter();
    const cfg = await loadConfig();
    const ctx = await context(call, cfg);
    const tickets = await chosen(parsed.data.sprint, parsed.data.keys);
    res.setHeader("content-type", "application/x-ndjson");
    res.flushHeaders();
    beat = setInterval(() => res.write("\n"), 15_000);
    // Checked here too, not only hidden in the screen.
    const allowed = tickets.filter(t => cfg.syncAll || t.mine);
    for (const t of tickets) if (!allowed.includes(t)) send({ row: { key: t.key, action: "cannot", why: "not assigned to you" } });
    const read = await prepare(call, ctx, allowed);
    let seen = writes;
    let stale = false;
    for (const t of allowed) {
      // Let a log push in between tickets. If one ran, what was read may be out of date.
      done();
      done = await turn();
      stale ||= writes !== seen + 1;
      seen = writes;
      if (gone) break;
      try {
        send({ row: await apply(call, stale ? ctx : read(t), t) });
      } catch (err) {
        if (isDown(err)) throw err;
        send({ row: { key: t.key, action: "cannot", why: message(err) } });
      }
    }
    res.end();
  } catch (err) {
    req.log.error(err);
    if (!res.headersSent) fail(res, err);
    else {
      send({ error: message(err) });
      res.end();
    }
  } finally {
    clearInterval(beat);
    done();
  }
});

/** Makes the QA tickets the active sprint is missing. A dry run only names them. */
router.post("/qa", async (req, res) => {
  // A dry run may try choices that aren't saved yet.
  const parsed = z.object({ dryRun: z.boolean().default(false), config: configSchema.optional() }).safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: "Invalid input" });
  const { dryRun } = parsed.data;
  const done = dryRun ? () => {} : await turn();
  try {
    const cfg = (dryRun && parsed.data.config) || await loadConfig();
    // The automatic check does nothing until it is switched on.
    if (!dryRun && !cfg.autoQa) return res.json({ created: [], errors: [] });
    const sprint = (await jiraSprints()).find(s => s.active);
    if (!sprint) throw new Error("Jira has no active sprint");
    const due = (await ticketsOf(sprint.id, true)).filter(t => !t.isEpic && needsQa(t.jiraStatus.name, cfg.statusMap) && (cfg.syncAll || t.mine));
    const call = await spunmeter();
    const ctx = await context(call, cfg);
    const created: { key: string; issue?: string; at: string }[] = [];
    const errors: string[] = [];
    // Those that have a copy are ruled out together; only the rest are looked at one by one.
    const missing = due.length ? await withoutQa(call, ctx, due) : [];
    if (dryRun) created.push(...missing.map(t => ({ key: t.key, at: new Date().toISOString() })));
    for (const t of dryRun ? [] : missing) {
      try {
        const made = await ensureQa(call, ctx, t, dryRun);
        if (made.created) created.push({ key: t.key, issue: made.key, at: new Date().toISOString() });
      } catch (err) {
        errors.push(`${t.key}: ${message(err)}`);
        // One ticket's refusal is its own; a connection in trouble will fail them all.
        if (/too many|rejected the token|in time|answered 5/.test(message(err))) break;
      }
    }
    if (!dryRun && created.length) {
      const before = JSON.parse((await readSetting(CREATED)) ?? "[]");
      await writeSetting(CREATED, JSON.stringify([...created, ...before].slice(0, 50)));
    }
    res.json({ created, errors });
  } catch (err) {
    req.log.error(err);
    fail(res, err);
  } finally {
    done();
  }
});

export default router;
