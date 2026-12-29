// Keeping SpunMeter in step with a Jira sprint, and QA's copies of its tickets.
// No database imports: tested on its own against a fake SpunMeter.
import { createIssue, findEpic, findIssue, qaCopies, type Call, type Place } from "./spunmeter.ts";
import { targetStatus, type Category, type Status, type StatusMap } from "./status.ts";

export type Ticket = {
  key: string; title: string; jiraStatus: Status; points?: number;
  sprint: string; isBug: boolean; isEpic: boolean; mine: boolean;
};
export type Ctx = {
  statuses: Status[]; map: StatusMap; me: string;
  tasksEpic?: string; bugsEpic?: string; qaEpic?: string; qaOwner: string;
  scope?: string[];
  /** Jira projects kept outside the sprint epics, by project key. */
  boards?: Record<string, Place>;
};
export type Row = {
  key: string; action: "create" | "update" | "none" | "cannot";
  issue?: string; url?: string; status?: string; points?: number;
  setStatus?: string; setPoints?: number; why?: string;
};

/** Issues the dev ticket must never be mistaken for: QA's copies that aren't yours. */
export async function notMine(call: Call, qaEpic: string | undefined, ticket: string, me: string, scope?: string[]) {
  // A search that never reaches the QA epic has nothing to skip.
  const copies = qaEpic && (!scope || scope.includes(qaEpic)) ? await qaCopies(call, qaEpic, ticket) : [];
  return new Set(copies.filter(c => c.assignee !== me).map(c => c.key));
}

/** What differs between a Jira ticket and the SpunMeter issue that exists for it. */
async function changes(call: Call, ctx: Ctx, t: Ticket, issue: string): Promise<Row> {
  const now = await call<{ status: string; statusCategory: Category; storyPoints?: number; canMoveTo?: string[]; url?: string }>(
    "get_issue", { key: issue, comments: 0 });
  let setStatus = targetStatus(t.jiraStatus, ctx.statuses, ctx.map, { name: now.status, category: now.statusCategory });
  let why: string | undefined;
  if (setStatus && now.canMoveTo && !now.canMoveTo.includes(setStatus)) {
    why = `can't move to ${setStatus}, only to ${now.canMoveTo.join(" or ") || "nothing"}`;
    setStatus = undefined;
  }
  const setPoints = t.points !== undefined && t.points !== now.storyPoints ? t.points : undefined;
  return {
    key: t.key, issue, url: now.url, status: now.status, points: now.storyPoints, setStatus, setPoints, why,
    action: setStatus || setPoints !== undefined ? "update" : why ? "cannot" : "none",
  };
}

type Plan = Row & { parent?: string };

const boardOf = (ctx: Ctx, key: string) => ctx.boards?.[key.split("-")[0]];
const scopeOf = (ctx: Ctx, key: string) => boardOf(ctx, key)?.scope ?? ctx.scope;

export async function inspect(call: Call, ctx: Ctx, t: Ticket): Promise<Plan> {
  if (t.isEpic) return { key: t.key, action: "none", why: "a Jira epic" };
  const board = boardOf(ctx, t.key);
  const scope = board?.scope ?? ctx.scope;
  const skip = await notMine(call, ctx.qaEpic, t.key, ctx.me, scope);
  const issue = await findIssue(call, t.key, ctx.me, [], async () => t.sprint, skip, scope);
  if (issue) return changes(call, ctx, t, issue);
  if (t.jiraStatus.category === "done") return { key: t.key, action: "none", why: "done in Jira, never tracked" };
  const chosen = t.isBug ? (board ?? ctx).bugsEpic : (board ?? ctx).tasksEpic;
  // A board's ticket never falls back to a sprint epic.
  const parent = board ? chosen : await findEpic(call, t.sprint, t.isBug, chosen);
  if (!parent) return { key: t.key, action: "cannot", why: `no ${t.isBug ? "Bugs" : "Tasks"} epic for ${board ? "its board" : t.sprint || "its sprint"}` };
  // The search covers recent sprints only; an older sprint's own epic is checked too.
  const there = await findIssue(call, t.key, ctx.me, [], async () => t.sprint, skip, [parent]);
  if (there) return changes(call, ctx, t, there);
  const first = ctx.statuses.find(s => s.category === "todo");
  return {
    key: t.key, action: "create", parent,
    setStatus: targetStatus(t.jiraStatus, ctx.statuses, ctx.map, first), setPoints: t.points,
  };
}

export async function apply(call: Call, ctx: Ctx, t: Ticket): Promise<Row> {
  // Looked again right before writing, so nothing is created twice.
  let row: Plan = await inspect(call, ctx, t);
  let created = false;
  if (row.action === "create") {
    const issue = await createIssue(call, {
      ticket: t.key, title: t.title, type: t.isBug ? "Bug" : "Task", parent: row.parent, mine: t.mine, sprint: t.sprint,
      find: async () => findIssue(call, t.key, ctx.me, [], async () => t.sprint,
        await notMine(call, ctx.qaEpic, t.key, ctx.me, scopeOf(ctx, t.key)), scopeOf(ctx, t.key) && [row.parent!, ...scopeOf(ctx, t.key)!]),
    });
    created = true;
    row = await changes(call, ctx, t, issue);
  }
  if (row.setStatus) await call("transition_issue", { key: row.issue, status: row.setStatus });
  if (row.setPoints !== undefined) await call("update_issue", { key: row.issue, storyPoints: row.setPoints });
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
