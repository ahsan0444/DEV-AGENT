// The /api/sprint calls used by the Sprint screen, its settings and the QA check.
export type Config = {
  statusMap: Record<string, { to?: string; qa?: boolean }>;
  tasksEpic: string; bugsEpic: string; qaEpic: string; searchEpics: string[]; qaOwner: string;
  cmsProject: string; cmsTasksEpic: string; cmsBugsEpic: string; cmsAlpacaEpic: string;
  autoQa: boolean; logQa: boolean;
};
export type QaMade = { key: string; issue?: string; at: string };
export type Sprint = { id: number; name: string; active: boolean };
export type Ticket = { key: string; title: string; jiraStatus: { name: string }; points?: number; mine: boolean };
export type Row = {
  key: string; action: "create" | "update" | "none" | "cannot";
  /** The Jira values it was worked out from. */
  from?: string;
  issue?: string; url?: string; status?: string; points?: number; setStatus?: string; setPoints?: number; why?: string;
};
export type Options = {
  spunStatuses: { name: string; category: string }[];
  jiraStatuses: { name: string; category: string }[];
  members: string[];
  epics: { key: string; title: string }[];
};

/** Answers kept while the app is open, so the screen doesn't ask SpunMeter again. */
export const seen = new Map<number, { at: number; rows: Record<string, Row> }>();

export async function sprintApi<T>(path: string, body?: unknown, method = body === undefined ? "GET" : "POST"): Promise<T> {
  const res = await fetch(`/api/sprint/${path}`, {
    method,
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `Request failed (${res.status})`);
  if (path === "config" && method === "PUT") seen.clear();
  return res.json();
}
