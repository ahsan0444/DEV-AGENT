// What a new SpunMeter issue needs to know about its Jira ticket.
import axios from "axios";
import { getCredential } from "./credentials";
import { SPRINT_FIELDS, SPRINT_MANAGEMENT, sprintName } from "./sprint";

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
  const [issue, mine] = await Promise.all([
    axios.get(`${base}/rest/api/3/issue/${key}`, { ...options, params: { fields: `summary,issuetype,${SPRINT_FIELDS}` } }),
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
        jql: `project = ${SPRINT_MANAGEMENT.split("-")[0]} AND sprint is not EMPTY ORDER BY updated DESC`,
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
    if (!nextPageToken || [...sprints.values()].some(s => /^s\d/i.test(s.name) && (s.startDate?.slice(0, 10) ?? "9") <= since)) break;
  }
  return [...sprints.values()];
}
