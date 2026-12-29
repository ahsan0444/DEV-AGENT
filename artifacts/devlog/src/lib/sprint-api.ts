// The /api/sprint calls used by the Sprint screen, its settings and the QA check.
export type Config = {
  statusMap: Record<string, { to?: string; qa?: boolean }>;
  tasksEpic: string; bugsEpic: string; qaEpic: string; searchEpics: string[]; qaOwner: string;
  cmsProject: string; cmsTasksEpic: string; cmsBugsEpic: string; cmsAlpacaEpic: string;
  autoQa: boolean; logQa: boolean; syncAll: boolean;
};
export type QaMade = { key: string; issue?: string; at: string };
export type Sprint = { id: number; name: string; active: boolean };
export type Ticket = { key: string; title: string; jiraStatus: { name: string; category: string }; points?: number; estimate?: number; assignee?: string; mine: boolean };
export type Row = {
  key: string; action: "create" | "update" | "none" | "cannot";
  /** The Jira values it was worked out from. */
  from?: string;
  issue?: string; url?: string; status?: string; points?: number; setStatus?: string; setPoints?: number; setEstimate?: number; setAssignee?: string; why?: string;
};
export type Options = {
  spunStatuses: { name: string; category: string }[];
  jiraStatuses: { name: string; category: string }[];
  members: string[];
  epics: { key: string; title: string }[];
};

type Kept = { at: number; rows: Record<string, Row> };
const PREFIX = "sprint-rows ";

/** The last answers, kept on disk so the screen is filled at once and rechecked behind. */
export const seen = {
  get(sprint: number): Kept | undefined {
    try {
      return JSON.parse(localStorage.getItem(PREFIX + sprint) ?? "null") ?? undefined;
    } catch {
      return undefined;
    }
  },
  set(sprint: number, kept: Kept) {
    try { localStorage.setItem(PREFIX + sprint, JSON.stringify(kept)); } catch { /* full: only slower next time */ }
  },
  delete: (sprint: number) => localStorage.removeItem(PREFIX + sprint),
  clear() {
    for (const key of Object.keys(localStorage)) if (key.startsWith(PREFIX)) localStorage.removeItem(key);
  },
};

/** An answer from last time, shown while the real one loads. */
export function stored<T>(path: string): T | undefined {
  try {
    return JSON.parse(localStorage.getItem(`sprint-get ${path}`) ?? "null") ?? undefined;
  } catch {
    return undefined;
  }
}

/** A GET whose answer is kept for next time. */
export async function sprintKept<T>(path: string): Promise<T> {
  const reply = await sprintApi<T>(path);
  try { localStorage.setItem(`sprint-get ${path}`, JSON.stringify(reply)); } catch { /* full */ }
  return reply;
}

export async function sprintApi<T>(path: string, body?: unknown, method = body === undefined ? "GET" : "POST"): Promise<T> {
  const res = await fetch(`/api/sprint/${path}`, {
    method,
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `Request failed (${res.status})`);
  if (path === "config" && method === "PUT") seen.clear();
  return res.json();
}

/** Sync, answering one ticket at a time. */
export async function syncStream(body: unknown, signal: AbortSignal, onRow: (row: Row) => void): Promise<string | undefined> {
  const res = await fetch("/api/sprint/sync", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
  if (!res.ok || !res.body) throw new Error((await res.json().catch(() => ({}))).error ?? `Request failed (${res.status})`);
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let rest = "";
  let error: string | undefined;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return error;
    const lines = (rest + value).split("\n");
    rest = lines.pop()!;
    for (const line of lines.filter(Boolean)) {
      const message = JSON.parse(line) as { row?: Row; error?: string };
      if (message.row) onRow(message.row);
      error = message.error ?? error;
    }
  }
}
