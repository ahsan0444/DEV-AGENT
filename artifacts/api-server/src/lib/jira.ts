// What a new SpunMeter issue needs to know about its Jira ticket.
import axios from "axios";
import { getCredential } from "./credentials";
import { SPRINT_FIELDS, sprintAt, sprintItems, sprintName } from "./sprint";
import type { Category } from "./status";

async function jiraApi() {
  const [rawBaseUrl, email, token] = await Promise.all([
    getCredential("jira.baseUrl", "JIRA_BASE_URL"),
    getCredential("jira.userEmail", "JIRA_USER_EMAIL"),
    getCredential("jira.apiToken", "JIRA_API_TOKEN"),
  ]);
  const base = rawBaseUrl?.replace(/\/$/, "");
  if (!base || !email || !token) throw new Error("Jira is not configured");
  return { base, options: { auth: { username: email, password: token }, timeout: 30_000 } };
}

const project = () => sprintItems[0].ticket.split("-")[0];
const category = (status: any): Category =>
  status?.statusCategory?.key === "done" ? "done" : status?.statusCategory?.key === "new" ? "todo" : "in_progress";

/** Every status a ticket of this project can be in. */
export async function jiraStatuses(board?: string) {
  const { base, options } = await jiraApi();
  const all = new Map<string, { name: string; category: Category }>();
  for (const key of [project(), board].filter(Boolean)) {
    const reply = await axios.get(`${base}/rest/api/3/project/${key}/statuses`, options)
      // Someone without the board project still gets the main project's statuses.
      .catch(err => { if (key === board) return { data: [] }; throw err; });
    for (const type of reply.data ?? []) {
      for (const s of type.statuses ?? []) all.set(s.name, { name: s.name, category: category(s) });
    }
  }
  return [...all.values()];
}

async function search(jql: string, fields: string) {
  const { base, options } = await jiraApi();
  const issues: any[] = [];
  let nextPageToken: string | undefined;
  do {
    const r = await axios.get(`${base}/rest/api/3/search/jql`, { ...options, params: { jql, fields, maxResults: 100, nextPageToken } });
    issues.push(...(r.data.issues ?? []));
    nextPageToken = r.data.nextPageToken;
    if (issues.length > 1000) throw new Error("Too many tickets in that sprint to sync safely");
  } while (nextPageToken);
  return issues;
}

/** The story point field's id differs between sites, so it is found by name. */
export async function storyPointsField(base: string, options: object): Promise<string | undefined> {
  const known = pointFields.get(base);
  if (known) return known;
  const fields = await axios.get(`${base}/rest/api/3/field`, options);
  const id: string | undefined = fields.data?.find((f: any) => /^story points$/i.test(f.name))?.id;
  if (id) pointFields.set(base, id);
  return id;
}
const pointFields = new Map<string, string>();

/** Everything in one sprint, shaped for syncing. */
export const jiraSprintTickets = (sprintId: number) => jiraTickets(`sprint = ${sprintId}`);

/** A board without sprints: whatever isn't finished. */
export const jiraOpenTickets = (project: string) => jiraTickets(`project = ${JSON.stringify(project)} AND statusCategory != Done`);

async function jiraTickets(where: string) {
  const { base, options } = await jiraApi();
  const pointsField = await storyPointsField(base, options);
  const [issues, mine] = await Promise.all([
    search(`${where} ORDER BY key`, ["summary", "issuetype", "status", "assignee", "timeoriginalestimate", SPRINT_FIELDS, pointsField].filter(Boolean).join(",")),
    search(`${where} AND assignee WAS currentUser()`, "key"),
  ]);
  const my = new Set(mine.map(i => i.key));
  return issues.map(i => {
    const { status, ...owned } = ownedFields(i.fields, pointsField);
    const type: string = i.fields?.issuetype?.name ?? "";
    return {
      key: i.key as string,
      title: `${base}/browse/${i.key} - ${i.fields?.summary ?? ""}`,
      jiraStatus: status,
      ...owned,
      sprint: sprintName(i.fields ?? {}),
      isBug: /bug/i.test(type),
      isEpic: /^epic$/i.test(type),
      mine: my.has(i.key),
    };
  });
}

/** Recent numbered sprints, newest first. */
export async function jiraSprints() {
  const all = (await sprintCalendar(new Date().toISOString().slice(0, 10))) as { id?: number; name: string; state?: string }[];
  const number = (name: string) => Number(name.match(/\d+/)?.[0] ?? 0);
  return all.filter(s => s.id && /^s\d/i.test(s.name))
    .sort((a, b) => number(b.name) - number(a.name))
    .slice(0, 6)
    .map(s => ({ id: s.id!, name: s.name, active: s.state === "active" }));
}

/** What Jira decides on a ticket. Estimates come in seconds. */
function ownedFields(fields: any, pointsField?: string) {
  const points = pointsField ? fields?.[pointsField] : undefined;
  const seconds = fields?.timeoriginalestimate;
  return {
    status: { name: String(fields?.status?.name ?? ""), category: category(fields?.status) },
    points: typeof points === "number" ? points : undefined,
    estimate: typeof seconds === "number" && seconds > 0 ? seconds / 3600 : undefined,
    assignee: fields?.assignee?.displayName as string | undefined,
  };
}

export async function jiraTicket(key: string) {
  if (!/^[A-Z][A-Z0-9]+-\d+$/i.test(key)) throw new Error("not a Jira ticket number");
  const [rawBaseUrl, email, token] = await Promise.all([
    getCredential("jira.baseUrl", "JIRA_BASE_URL"),
    getCredential("jira.userEmail", "JIRA_USER_EMAIL"),
    getCredential("jira.apiToken", "JIRA_API_TOKEN"),
  ]);
  const base = rawBaseUrl?.replace(/\/$/, "");
  if (!base || !email || !token) throw new Error("Jira is not configured");
  const options = { auth: { username: email, password: token }, timeout: 30_000 };
  const pointsField = await storyPointsField(base, options);
  const unknown = (err: any): never => {
    throw err?.response?.status === 404 ? new Error(`Jira has no ticket ${key}`) : err;
  };
  const [issue, mine] = await Promise.all([
    axios.get(`${base}/rest/api/3/issue/${key}`, { ...options, params: { fields: ["summary", "issuetype", "status", "assignee", "timeoriginalestimate", SPRINT_FIELDS, pointsField].filter(Boolean).join(",") } }).catch(unknown),
    // Is, or ever was, assigned to me: reviewing or discussing a ticket doesn't make it mine.
    axios.get(`${base}/rest/api/3/search/jql`, { ...options, params: { jql: `key = "${key}" AND assignee WAS currentUser()`, fields: "key" } }),
  ]);
  const fields = issue.data.fields ?? {};
  if (!fields.summary) throw new Error("Jira returned no summary");
  return {
    title: `${base}/browse/${key.toUpperCase()} - ${fields.summary}`,
    isBug: /bug/i.test(fields.issuetype?.name ?? ""),
    sprint: sprintName(fields),
    mine: (mine.data.issues?.length ?? 0) > 0,
    ...ownedFields(fields, pointsField),
  };
}

/** The sprint a ticket is in, "" when Jira isn't set up or the key isn't Jira's. */
export async function jiraSprint(key: string): Promise<string> {
  try {
    return (await jiraTicket(key)).sprint;
  } catch (err) {
    if (/not configured|not a Jira/.test((err as Error).message)) return "";
    throw err;
  }
}

/** Sprints with their start dates, read off recent tickets back to `since`. */
export async function sprintCalendar(since: string) {
  const [rawBaseUrl, email, token] = await Promise.all([
    getCredential("jira.baseUrl", "JIRA_BASE_URL"),
    getCredential("jira.userEmail", "JIRA_USER_EMAIL"),
    getCredential("jira.apiToken", "JIRA_API_TOKEN"),
  ]);
  const base = rawBaseUrl?.replace(/\/$/, "");
  if (!base || !email || !token) throw new Error("Jira is not configured");
  const sprints = new Map<string, { name: string; startDate?: string }>();
  let nextPageToken: string | undefined;
  for (let page = 0; page < 10; page++) {
    const r = await axios.get(`${base}/rest/api/3/search/jql`, {
      auth: { username: email, password: token }, timeout: 30_000,
      params: {
        jql: `project = ${sprintItems[0].ticket.split("-")[0]} AND sprint is not EMPTY ORDER BY updated DESC`,
        fields: SPRINT_FIELDS, maxResults: 100, nextPageToken,
      },
    });
    for (const issue of r.data.issues ?? []) {
      for (const value of Object.values(issue.fields ?? {})) {
        for (const s of Array.isArray(value) ? value : []) if (s?.name) sprints.set(s.name, s);
      }
    }
    nextPageToken = r.data.nextPageToken;
    // Old entries need sprints that today's tickets no longer mention.
    const numbered = [...sprints.values()].filter(s => /^s\d/i.test(s.name));
    const covering = sprintAt([...sprints.values()], since);
    // One old ticket's ancient sprint is no reason to read everything in between.
    const numbers = new Set(numbered.map(s => Number(s.name.match(/\d+/)![0])).filter(n => n >= (covering ?? 0)));
    // Reached back far enough, with no sprint missing in between.
    if (!nextPageToken || (covering !== undefined
      && Math.max(...numbers) - Math.min(...numbers) + 1 === numbers.size)) break;
  }
  return [...sprints.values()];
}
