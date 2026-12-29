// Keeping SpunMeter in step with a Jira sprint, and QA's copies of its tickets.
// No database imports: tested on its own against a fake SpunMeter.
import { about, bulkLookup, createIssue, isDown, ownTitle, findAnywhere, findEpic, findIssue, qaCopies, searchAll, type Call, type Lookup, type Place, PROJECT } from "./spunmeter.ts";
import { fieldChanges } from "./fields.ts";
import { targetStatus, type Category, type Status, type StatusMap } from "./status.ts";

export type Ticket = {
  key: string; title: string; jiraStatus: Status; points?: number;
  sprint: string; isBug: boolean; isEpic: boolean; mine: boolean;
  estimate?: number; assignee?: string;
};
export type Ctx = {
  statuses: Status[]; map: StatusMap; me: string; members?: string[];
  tasksEpic?: string; bugsEpic?: string; qaEpic?: string; qaOwner: string;
  scope?: string[];
  /** Jira projects kept outside the sprint epics, by project key. */
  boards?: Record<string, Place>;
  /** Filled for previews only, from bulk reads. */
  lookup?: Lookup;
  /** Sprint epics already found during one preview. */
  epics?: Map<string, Promise<string | undefined>>;
  known?: (issue: string, t: Ticket) => Now | undefined;
  /** Board tickets named by some issue anywhere; unset means ask about each. */
  elsewhere?: Set<string>;
};
type Now = { status: string; statusCategory: Category; storyPoints?: number; estimate?: number | string; assignee?: string; canMoveTo?: string[]; url?: string; title?: string };
export type Row = {
  key: string; action: "create" | "update" | "none" | "cannot";
  issue?: string; url?: string; status?: string; points?: number;
  setStatus?: string; setPoints?: number; setEstimate?: number; setAssignee?: string; why?: string;
};

/** Issues the dev ticket must never be mistaken for: QA's copies that aren't yours. */
export async function notMine(call: Call, qaEpic: string | undefined, ticket: string, me: string, scope?: string[]) {
  // A search that never reaches the QA epic has nothing to skip.
  const copies = qaEpic && (!scope || scope.includes(qaEpic)) ? await qaCopies(call, qaEpic, ticket) : [];
  return new Set(copies.filter(c => c.assignee !== me).map(c => c.key));
}

/** The move Jira's status asks for, or why the pipeline won't allow it. */
function statusMove(jira: Status, statuses: Status[], map: StatusMap, now: Pick<Now, "status" | "statusCategory" | "canMoveTo">) {
  const to = targetStatus(jira, statuses, map, { name: now.status, category: now.statusCategory });
  return to && now.canMoveTo && !now.canMoveTo.includes(to)
    ? { why: `can't move to ${to}, only to ${now.canMoveTo.join(" or ") || "nothing"}` }
    : { setStatus: to };
}

/** Time logged on a ticket brings its Jira assignee, estimate, points and status with it. */
export async function followJira(
  call: Call, ctx: Pick<Ctx, "statuses" | "map" | "members">, ticket: string, issue: string,
  jira: Parameters<typeof fieldChanges>[0],
): Promise<string | undefined> {
  const now = await call<Now>("get_issue", { key: issue, comments: 0 });
  if (now.title && !ownTitle(now.title, ticket)) return;
  const fields = fieldChanges(jira, now, ctx.members ?? [], ctx.map);
  const { setStatus, why } = statusMove(jira.status, ctx.statuses, ctx.map, now);
  // Fields first: a move the pipeline refuses must not cost them.
  if (Object.keys(fields).length) await call("update_issue", { key: issue, ...fields });
  if (setStatus) await call("transition_issue", { key: issue, status: setStatus });
  return why;
}

/** What differs between a Jira ticket and the SpunMeter issue that exists for it. */
async function changes(call: Call, ctx: Ctx, t: Ticket, issue: string, had?: Now): Promise<Row> {
  const now = had ?? ctx.known?.(issue, t) ?? await call<Now>("get_issue", { key: issue, comments: 0 });
  // Another ticket's issue that only mentions this one is left as it is.
  if (now.title && !ownTitle(now.title, t.key)) {
    return { key: t.key, issue, url: now.url, status: now.status, action: "none", why: `${issue} is another ticket's, only mentioning this one` };
  }
  const { setStatus, why } = statusMove(t.jiraStatus, ctx.statuses, ctx.map, now);
  const fields = fieldChanges({ status: t.jiraStatus, points: t.points, estimate: t.estimate, assignee: t.assignee }, now, ctx.members ?? [], ctx.map);
  const { storyPoints: setPoints, estimateHours: setEstimate, assignee: setAssignee } = fields;
  return {
    key: t.key, issue, url: now.url, status: now.status, points: now.storyPoints, setStatus, setPoints, setEstimate, setAssignee, why,
    action: setStatus || Object.keys(fields).length ? "update" : why ? "cannot" : "none",
  };
}

type Plan = Row & { parent?: string };

/**
 * Reads many tickets in a handful of requests, and gives each the context that
 * answers from that reading.
 */
export async function prepare(call: Call, ctx: Ctx, tickets: Ticket[]): Promise<(t: Ticket) => Ctx> {
  const groups = new Map<string, Ticket[]>();
  for (const t of tickets) {
    const scope = (scopeOf(ctx, t.key) ?? []).join();
    groups.set(scope, [...(groups.get(scope) ?? []), t]);
  }
  const contexts = new Map<string, Ctx>();
  const boarded = tickets.filter(t => boardOf(ctx, t.key)).map(t => t.key);
  const elsewhere = new Set<string>();
  for (let i = 0; i < boarded.length; i += 25) {
    const keys = boarded.slice(i, i + 25);
    for (const issue of await searchAll(call, `project = ${PROJECT} AND (${keys.map(k => `text ~ ${JSON.stringify(k)}`).join(" OR ")})`)) {
      for (const k of keys) if (ownTitle(issue.title, k)) elsewhere.add(k);
    }
  }
  const epics = new Map<string, Promise<string | undefined>>();
  await Promise.all([...groups].map(async ([scope, group]) => {
    const lookup = await bulkLookup(call, group.map(t => t.key), scope ? scope.split(",") : []);
    const found = new Map(lookup.found.map(i => [i.key, i]));
    // Search results carry no story points, so ask which already have Jira's value.
    const right = new Set<string>();
    const points = [...new Set(group.map(t => t.points).filter((p): p is number => p !== undefined))];
    const keys = [...found.keys()];
    if (keys.length) {
      await Promise.all(points.map(async p => {
        for (const i of await searchAll(call, `key IN (${keys.join(", ")}) AND storyPoints = ${p}`)) right.add(`${i.key} ${p}`);
      }));
    }
    const known = (issue: string, t: Ticket): Now | undefined => {
      const hit = found.get(issue);
      const status = ctx.statuses.find(s => s.name === hit?.status);
      return hit && status && t.estimate === undefined
        ? { status: status.name, statusCategory: status.category, url: hit.url, title: hit.title, assignee: hit.assignee, storyPoints: right.has(`${issue} ${t.points}`) ? t.points : undefined }
        : undefined;
    };
    for (const t of group) contexts.set(t.key, { ...ctx, lookup, known, epics, elsewhere });
  }));
  return t => contexts.get(t.key) ?? ctx;
}

/** The same answers as `inspect`, for many tickets. Nothing is written. */
export async function inspectAll(call: Call, ctx: Ctx, tickets: Ticket[]): Promise<Row[]> {
  const of = await prepare(call, ctx, tickets);
  return Promise.all(tickets.map(t => inspect(call, of(t), t).catch(err => {
    if (isDown(err)) throw err; // Not this ticket's fault: stop rather than wait for each.
    return { key: t.key, action: "cannot" as const, why: (err as Error).message };
  })));
}

/** Which of these tickets have no QA copy yet, asked in a few queries. */
export async function withoutQa(call: Call, ctx: Ctx, tickets: Ticket[]) {
  if (!ctx.qaEpic) throw new Error("SpunMeter has no QA Testing epic; pick one in Settings");
  const lookup = await bulkLookup(call, tickets.map(t => t.key), [ctx.qaEpic], { unfiled: false, details: false });
  const missing: Ticket[] = [];
  for (const t of tickets) if (!(await lookup.inEpics(t.key, [ctx.qaEpic])).some(i => about(i, t.key))) missing.push(t);
  return missing;
}

const boardOf = (ctx: Ctx, key: string) => ctx.boards?.[key.split("-")[0]];
/** A board's epics first, then the usual ones: older tickets of it were filed under sprint epics. */
const scopeOf = (ctx: Ctx, key: string) => {
  const board = boardOf(ctx, key);
  return board ? [...new Set([...board.scope, ...(ctx.scope ?? [])])] : ctx.scope;
};

export async function inspect(call: Call, ctx: Ctx, t: Ticket): Promise<Plan> {
  if (t.isEpic) return { key: t.key, action: "none", why: "a Jira epic" };
  const board = boardOf(ctx, t.key);
  const scope = scopeOf(ctx, t.key);
  const skip = await notMine(call, ctx.qaEpic, t.key, ctx.me, scope);
  const issue = await findIssue(call, t.key, ctx.me, [], async () => t.sprint, skip, scope, ctx.lookup);
  const found = issue ?? (board && ctx.elsewhere?.has(t.key) !== false ? await findAnywhere(call, t.key, ctx.me, ctx.qaEpic) : undefined);
  if (found) return changes(call, ctx, t, found);
  if (t.jiraStatus.category === "done") return { key: t.key, action: "none", why: "done in Jira, never tracked" };
  const chosen = t.isBug ? (board ?? ctx).bugsEpic : (board ?? ctx).tasksEpic;
  // A board's ticket never falls back to a sprint epic.
  const epicKey = `${t.sprint} ${t.isBug}`;
  let epic = ctx.epics?.get(epicKey);
  if (!board && !epic) ctx.epics?.set(epicKey, epic = findEpic(call, t.sprint, t.isBug, chosen));
  const parent = board ? chosen : await (epic ?? findEpic(call, t.sprint, t.isBug, chosen));
  // A missing epic matters only now that one is needed.
  if (!parent && board?.missing.length) return { key: t.key, action: "cannot", why: `can't find the ${board.missing.join(", ")} epic; pick it in Settings` };
  if (!parent) return { key: t.key, action: "cannot", why: `no ${t.isBug ? "Bugs" : "Tasks"} epic for ${board ? "its board" : t.sprint || "its sprint"}` };
  // The search covers recent sprints only; an older sprint's own epic is checked too.
  // (The search above covered the scope, so only an older sprint's epic is left.)
  const there = scope?.includes(parent)
    ? undefined : await findIssue(call, t.key, ctx.me, [], async () => t.sprint, skip, [parent]);
  if (there) return changes(call, ctx, t, there);
  const first = ctx.statuses.find(s => s.category === "todo");
  return {
    key: t.key, action: "create", parent,
    setStatus: targetStatus(t.jiraStatus, ctx.statuses, ctx.map, first), setPoints: t.points, setEstimate: t.estimate,
  };
}

export async function apply(call: Call, ctx: Ctx, t: Ticket): Promise<Row> {
  // Looked again right before writing, so nothing is created twice.
  // Asked afresh, not from the bulk reading, before anything is made.
  let row: Plan = await inspect(call, { ...ctx, elsewhere: undefined }, t);
  let created = false;
  if (row.action === "create") {
    const issue = await createIssue(call, {
      ticket: t.key, title: t.title, type: t.isBug ? "Bug" : "Task", parent: row.parent, mine: t.mine, sprint: t.sprint,
      find: async () => findIssue(call, t.key, ctx.me, [], async () => t.sprint,
        await notMine(call, ctx.qaEpic, t.key, ctx.me, scopeOf(ctx, t.key)), scopeOf(ctx, t.key) && [row.parent!, ...scopeOf(ctx, t.key)!]),
    });
    created = true;
    // What a new issue holds is known, so it isn't read back.
    const first = ctx.statuses.find(s => s.category === "todo");
    row = await changes(call, ctx, t, issue, first && { status: first.name, statusCategory: "todo", assignee: t.mine ? ctx.me : undefined });
  }
  // Fields first: a move the pipeline refuses must not cost them.
  const fields = {
    ...(row.setPoints !== undefined ? { storyPoints: row.setPoints } : {}),
    ...(row.setEstimate !== undefined ? { estimateHours: row.setEstimate } : {}),
    ...(row.setAssignee ? { assignee: row.setAssignee } : {}),
  };
  if (Object.keys(fields).length) await call("update_issue", { key: row.issue, ...fields });
  if (row.setStatus) await call("transition_issue", { key: row.issue, status: row.setStatus });
  return created ? { ...row, action: "create" } : row;
}

/** QA's copy of a ticket, made if there is none. Once made it is QA's: nothing here changes it. */
export async function ensureQa(call: Call, ctx: Ctx, t: Ticket, dryRun: boolean): Promise<{ created: boolean; key?: string }> {
  const epic = ctx.qaEpic;
  if (!epic) throw new Error("SpunMeter has no QA Testing epic; pick one in Settings");
  const find = async () => (await qaCopies(call, epic, t.key))[0]?.key;
  const existing = await find();
  if (existing) return { created: false, key: existing };
  if (dryRun) return { created: true };
  const key = await createIssue(call, {
    ticket: t.key, title: t.title, type: "Task", parent: epic, mine: false, assignee: ctx.qaOwner, find,
  });
  return { created: true, key };
}
