// SpunMeter is read and written through its MCP endpoint (JSON-RPC over HTTP):
// the tools take issue keys and plain durations, and their answers are stable JSON.
// Keep this file free of database imports so it can be tested on its own.
import type { RemoteRow, SyncRow, LocalRow } from "./reconcile.ts";
import { asJiraKey, isManagementItem, sprintItems, type SprintItem } from "./sprint.ts";

const endpoint = () => process.env.SPUNMETER_URL ?? "https://spunmeter.com/api/mcp";

export type Call = <T = any>(tool: string, args?: Record<string, unknown>) => Promise<T>;

const timedOut = (err: unknown) => (err as Error | null)?.name === "TimeoutError";
const READS = /^(initialize$|notifications\/|get_|search_|whoami$|my_day$)/;

export async function connect(token: string, timeoutMs = 30_000): Promise<Call> {
  let session: string | null = null;
  let id = 0;
  const send = async (method: string, params: unknown, notify = false) => {
    const mine = notify ? undefined : ++id;
    const ask = () => fetch(endpoint(), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(session ? { "Mcp-Session-Id": session } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", method, params, ...(notify ? {} : { id: mine }) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    // Turned away for asking too often: nothing was done, so asking again is safe, writes too.
    let res = await ask();
    for (let attempt = 1; res.status === 429 && attempt <= 4; attempt++) {
      const after = Number(res.headers.get("retry-after") ?? NaN);
      await new Promise(done => setTimeout(done, Math.min(Number.isFinite(after) ? after : 2 ** attempt, 20) * 1000));
      res = await ask();
    }
    if (res.status === 429) throw new Error("SpunMeter is busy (too many requests); try again in a minute");
    if (res.status === 401) throw new Error("SpunMeter rejected the token");
    if (!res.ok) throw new Error(`SpunMeter answered ${res.status}`);
    session = res.headers.get("mcp-session-id") ?? session;
    if (notify) return undefined;
    const body = await res.text();
    // Either plain JSON or a server-sent event stream carrying the reply.
    const message = res.headers.get("content-type")?.includes("text/event-stream")
      ? body.split("\n").filter(l => l.startsWith("data:")).map(l => JSON.parse(l.slice(5))).find(m => m.id === mine)
      : JSON.parse(body);
    if (!message || message.error) throw new Error(message?.error?.message ?? "No reply from SpunMeter");
    return message.result;
  };

  // SpunMeter sometimes stalls. A read is safe to ask again; a write is not.
  const post = async (method: string, params: any, notify = false) => {
    const what: string = params?.name ?? method;
    for (let attempt = 1; ; attempt++) {
      try {
        return await send(method, params, notify);
      } catch (err) {
        if (!timedOut(err)) throw err;
        if (attempt === 1 && READS.test(what)) continue;
        throw Object.assign(new Error(`SpunMeter did not answer in time (${what})`), { name: "TimeoutError" });
      }
    }
  };

  await post("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "DevAgent", version: "0.1.0" } });
  await post("notifications/initialized", {}, true);

  return async (tool, args = {}) => {
    const result = await post("tools/call", { name: tool, arguments: args });
    const text: string = result.content?.find((c: any) => c.type === "text")?.text ?? "";
    // SpunMeter understood and said no: nothing is wrong with the connection.
    if (result.isError) throw Object.assign(new Error(text || `SpunMeter could not run ${tool}`), { name: "ToolError" });
    try { return JSON.parse(text); } catch { return text as any; }
  };
}

type Entry = { id: string; date: string; minutes: number; issue?: string; note?: string };
type Issue = { key: string; title: string; assignee?: string; updated?: string; status?: string };

const JIRA_KEY = /\b[A-Z][A-Z0-9]+-\d+\b/g;
const mentions = (text: string, ticket: string) => (text.toUpperCase().match(JIRA_KEY) ?? ([] as string[])).includes(ticket.toUpperCase());

/** `issue` reads "OA-12 https://…/browse/OMGXI-7363 - Title": the Jira key is what we log by. */
export function remoteRow(e: Entry): RemoteRow & { issueKey: string } {
  const [issueKey = "", ...title] = (e.issue ?? "").split(" ");
  const jira = `${title.join(" ")} ${e.note ?? ""}`.match(/\b[A-Z][A-Z0-9]+-\d+\b/)?.[0];
  return { id: e.id, date: e.date, hours: e.minutes / 60, description: e.note ?? "", ticketId: asJiraKey(jira ?? issueKey), issueKey };
}

export async function listEntries(call: Call, from: string, to: string) {
  const reply = await call<{ list?: Entry[] }>("get_time_entries", { from, to, limit: 500 });
  const list = reply.list ?? [];
  // A cut-off list would make logged time look missing, and it would be sent again.
  if (list.length >= 500) throw new Error("Too many entries to compare safely. Pick a shorter range.");
  return list.map(remoteRow);
}

/**
 * One Jira ticket can have several SpunMeter issues. Prefer the one time was
 * last logged on, then one assigned to you, then the most recently updated.
 */
export function pickIssue(ticket: string, issues: Issue[], me: string, recent: string[]): string | undefined {
  const matching = issues.filter(i => i.key.toUpperCase() === ticket.toUpperCase() || mentions(i.title, ticket));
  const used = recent.find(k => matching.some(i => i.key === k));
  if (used) return used;
  return matching.sort((a, b) =>
    Number(b.assignee === me) - Number(a.assignee === me) || (b.updated ?? "").localeCompare(a.updated ?? ""))[0]?.key;
}

/** Closed work of an earlier sprint than the ticket is in now: it takes no more time. */
async function isStale(call: Call, issue: Issue, sprintOf: () => Promise<string>) {
  // Asked by category, so a renamed or added done status still counts.
  const { parent, statusCategory } = await call<{ parent?: string; statusCategory?: string }>("get_issue", { key: issue.key, comments: 0 });
  if (statusCategory !== "done") return false;
  const had = parent?.match(/\bs(\d+) Sprint (?:Bugs|Tasks)/i)?.[1];
  const now = had ? (await sprintOf()).match(/\d+/)?.[0] : undefined;
  return !!had && !!now && Number(had) < Number(now);
}

/**
 * `sprintOf` names the ticket's Jira sprint; without it any issue will do. `skip`
 * holds keys never to pick. With `epics`, only issues under them count, and an
 * earlier epic in the list beats a later one.
 */
export async function findIssue(
  call: Call, ticket: string, me: string, recent: string[], sprintOf?: () => Promise<string>,
  skip = new Set<string>(), epics?: string[],
) {
  if (epics && !epics.length) return;
  const reply = await call<{ issues?: Issue[] }>("search_issues", {
    ...(epics ? { query: `parent IN (${epics.join(", ")}) AND text ~ ${JSON.stringify(ticket)}` } : { text: ticket }),
    status: "any", limit: 100,
  });
  const found = (reply.issues ?? []).filter(i => !skip.has(i.key));
  let groups = [found];
  if (epics && found.length > 1) {
    const ranked = await Promise.all(found.map(async issue => {
      const { parent = "" } = await call<{ parent?: string }>("get_issue", { key: issue.key, comments: 0 });
      return { issue, rank: epics.indexOf(parent.split(" ")[0]) };
    }));
    groups = epics.map((_, n) => ranked.filter(r => r.rank === n).map(r => r.issue));
  }
  const first = async (lists: Issue[][]) => {
    for (let left of lists) {
      for (;;) {
        const key = pickIssue(ticket, left, me, recent);
        if (!key) break;
        if (!sprintOf || !(await isStale(call, left.find(i => i.key === key)!, sprintOf))) return key;
        left = left.filter(i => i.key !== key);
      }
    }
  };
  const inScope = await first(groups);
  return inScope ?? (epics ? first([await loose(call, ticket, skip)]) : undefined);
}

/** A ticket's issues that sit under no epic at all: looked at last, so they aren't made twice. */
async function loose(call: Call, ticket: string, skip: Set<string>) {
  const reply = await call<{ issues?: Issue[] }>("search_issues", { text: ticket, status: "any", limit: 100 });
  const found: Issue[] = [];
  for (const issue of reply.issues ?? []) {
    if (!issue.key.startsWith(`${PROJECT}-`) || skip.has(issue.key) || !mentions(issue.title, ticket)) continue;
    const { parent } = await call<{ parent?: string }>("get_issue", { key: issue.key, comments: 0 });
    if (!parent) found.push(issue);
  }
  return found;
}

/**
 * Where a ticket's time and status may go, in the order to look: the chosen
 * Tasks and Bugs epics, the last three sprints' epics newest first, then the
 * epics picked in Settings. Nowhere else.
 */
export async function searchScope(call: Call, chosen: { tasksEpic?: string; bugsEpic?: string; searchEpics?: string[] }) {
  const reply = await call<{ issues?: Issue[] }>("search_issues", {
    query: `project = ${PROJECT} AND type = Epic AND text ~ "Sprint" ORDER BY created DESC`, status: "any", limit: 100,
  });
  const numbered = (reply.issues ?? [])
    .map(e => ({ key: e.key, title: e.title, n: Number(e.title.match(/^s(\d+) Sprint (?:Tasks|Bugs)/i)?.[1] ?? 0) }))
    .filter(e => e.n);
  const newest = Math.max(0, ...numbered.map(e => e.n));
  const recent = numbered.filter(e => e.n > newest - 3).sort((a, b) => b.n - a.n || b.title.localeCompare(a.title));
  return [...new Set([chosen.tasksEpic, chosen.bugsEpic, ...recent.map(e => e.key), ...(chosen.searchEpics ?? [])])]
    .filter((key): key is string => !!key);
}

/**
 * The entries safe to send: those of a ticket-day SpunMeter lacks, or lacks enough
 * of that all the unsent ones fit in the gap. Anything else could double-log.
 */
export function sendable(rows: SyncRow[], sent: (l: LocalRow) => boolean): LocalRow[] {
  return rows.flatMap(r => {
    const unsent = r.local.filter(l => !sent(l));
    const hours = unsent.reduce((s, l) => s + l.durationHours, 0);
    const fits = r.status === "missing" || (r.status === "partial" && hours <= r.localHours - r.basecampHours + 0.03);
    return fits ? unsent : [];
  });
}

export const minutesOf = (hours: number) => Math.max(1, Math.round(hours * 60));

/** A ref that names a time entry this app can delete. */
export const isOurs = (ref: string | null | undefined): ref is string => !!ref && ref !== "marked" && ref !== "sent";

/** Logs one entry and returns its id, looking it up if the reply doesn't carry one. */
export async function logEntry(
  call: Call, e: { issue: string; date: string; minutes: number; note: string }, taken: Set<string>,
): Promise<string> {
  const note = e.note.slice(0, 2000);
  const lookUp = async () => {
    const { list = [] } = await call<{ list?: Entry[] }>("get_time_entries", { from: e.date, to: e.date, limit: 500 });
    return list.find(x => !taken.has(x.id) && x.minutes === e.minutes && (x.note ?? "") === note && x.issue?.split(" ")[0] === e.issue)?.id;
  };
  let reply: any;
  try {
    reply = await call<any>("log_time", { issue: e.issue, date: e.date, duration: `${e.minutes}m`, note });
  } catch (err) {
    // No answer doesn't mean not logged: look before calling it a failure.
    const arrived = timedOut(err) ? await lookUp().catch(() => undefined) : undefined;
    if (arrived) return arrived;
    throw err;
  }
  const id = reply?.id ?? reply?.entry?.id;
  if (id) return String(id);
  try {
    return (await lookUp()) ?? "sent";
  } catch {
    return "sent"; // It was logged; only the lookup failed.
  }
}

/** Deletes a time entry. One already removed by hand counts as deleted. */
export async function removeEntry(call: Call, id: string): Promise<void> {
  try {
    await call("delete_time_entry", { id, confirm: true });
  } catch (err) {
    if (!/not found|no such/i.test(err instanceof Error ? err.message : "")) throw err;
  }
}

export async function whoName(call: Call) {
  return String((await call<{ you: string }>("whoami")).you).split(" <")[0];
}

/** Attendance can only be changed through the REST API; the MCP tools just read it. */
export async function attendanceAction(token: string, path: string, body: unknown) {
  const res = await fetch(endpoint().replace(/\/mcp$/, "") + path, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "x-org": "jintech", "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  if (res.ok) return;
  const message = (await res.json().catch(() => null) as any)?.message;
  throw new Error(typeof message === "string" ? message : `SpunMeter answered ${res.status}`);
}

/** The company project new issues go in. */
export const PROJECT = "OA";

/** QA's own copies of a ticket: the issues under the QA epic that are about it. */
export async function qaCopies(call: Call, epic: string, ticket: string) {
  const reply = await call<{ issues?: Issue[] }>("search_issues", {
    query: `parent = ${epic} AND text ~ ${JSON.stringify(ticket)}`, status: "any", limit: 100,
  });
  // A title naming another ticket is about that one; one naming none matched in its description.
  return (reply.issues ?? []).filter(i => mentions(i.title, ticket) || !i.title.match(JIRA_KEY));
}

export async function findQaEpic(call: Call): Promise<string | undefined> {
  const reply = await call<{ issues?: Issue[] }>("search_issues", {
    query: `project = ${PROJECT} AND type = Epic AND text ~ "QA Testing"`, status: "any", limit: 20,
  });
  return reply.issues?.find(i => i.title.trim().toLowerCase() === "qa testing")?.key;
}

/** Where a board without sprints keeps its tickets. */
export type Place = { tasksEpic?: string; bugsEpic?: string; scope: string[] };

/** The CMS board's epics: the ones picked in Settings, else found by their names. */
export async function cmsPlace(call: Call, chosen: { cmsTasksEpic?: string; cmsBugsEpic?: string; cmsAlpacaEpic?: string }): Promise<Place> {
  const reply = await call<{ issues?: Issue[] }>("search_issues", {
    query: `project = ${PROJECT} AND type = Epic AND text ~ "FE"`, status: "any", limit: 100,
  });
  const named = (title: string) => reply.issues?.find(i => i.title.trim().toLowerCase() === title)?.key;
  const tasksEpic = chosen.cmsTasksEpic || named("fe cms tasks");
  const bugsEpic = chosen.cmsBugsEpic || named("fe cms bugs");
  const alpaca = chosen.cmsAlpacaEpic || named("fe alpaca tasks");
  return { tasksEpic, bugsEpic, scope: [tasksEpic, bugsEpic, alpaca].filter((k): k is string => !!k) };
}

/**
 * Sprint epics are named like "s207 Sprint Bugs". A ticket in a sprint goes
 * under that sprint's epic or nowhere; one in no sprint takes the newest open one.
 */
export function pickEpic(epics: { key: string; title: string; status?: string }[], sprint: string, isBug: boolean): string | undefined {
  const named = epics
    .map(e => ({ ...e, n: e.title.match(new RegExp(`^s(\\d+) Sprint ${isBug ? "Bugs" : "Tasks"}`, "i"))?.[1] }))
    .filter(e => e.n)
    .sort((a, b) => Number(b.n) - Number(a.n));
  const wanted = sprint.match(/\d+/)?.[0];
  return (wanted ? named.find(e => e.n === wanted) : named[0])?.key;
}

const sprintEpics = async (call: Call, isBug: boolean, status = "any") => {
  const reply = await call<{ issues?: { key: string; title: string; status?: string }[] }>("search_issues", {
    query: `project = ${PROJECT} AND type = Epic AND text ~ "Sprint ${isBug ? "Bugs" : "Tasks"}" ORDER BY created DESC`,
    status, limit: 100,
  });
  return reply.issues ?? [];
};

export async function findEpic(call: Call, sprint: string, isBug: boolean, chosen?: string) {
  return chosen || pickEpic(await sprintEpics(call, isBug, /\d/.test(sprint) ? "any" : "open"), sprint, isBug);
}

/** The TL's issue of that sprint for general work, e.g. "Sprint management". Theirs to create, never ours. */
export async function findManagementIssue(call: Call, sprint: number, item: SprintItem = sprintItems[0]): Promise<string | undefined> {
  const epic = (await sprintEpics(call, false)).find(e => new RegExp(`^s${sprint} Sprint Tasks`, "i").test(e.title))?.key;
  if (!epic) return;
  const reply = await call<{ issues?: Issue[] }>("search_issues", {
    query: `parent = ${epic} AND text ~ ${JSON.stringify(item.name)}`, status: "any", limit: 100,
  });
  return reply.issues?.find(i => isManagementItem(i.title, item))?.key;
}

export async function createIssue(
  call: Call, issue: {
    ticket: string; title: string; type: string; parent?: string; mine: boolean; sprint?: string;
    assignee?: string; find?: () => Promise<string | undefined>;
  },
): Promise<string> {
  try {
    const reply = await call<{ key?: string }>("create_issue", {
      project: PROJECT, title: issue.title.slice(0, 300), type: issue.type,
      ...(issue.parent ? { parent: issue.parent } : {}),
      ...(issue.assignee || issue.mine ? { assignee: issue.assignee || "me" } : {}),
    });
    if (!reply?.key) throw new Error("SpunMeter did not say which issue it created");
    return reply.key;
  } catch (err) {
    // No answer doesn't mean not created: look before anyone tries again.
    const find = issue.find ?? (() => findIssue(call, issue.ticket, "", [], async () => issue.sprint ?? ""));
    const arrived = timedOut(err) ? await find().catch(() => undefined) : undefined;
    if (arrived) return arrived;
    throw err;
  }
}
