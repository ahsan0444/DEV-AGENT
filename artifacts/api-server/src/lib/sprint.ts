// Jira's Sprint field id differs between sites: oliveruk uses 10006, newer sites 10020.
export const SPRINT_FIELDS = "customfield_10006,customfield_10020";

/** Name of the latest (highest-numbered) sprint a ticket has been in, or "". */
export function sprintName(fields: Record<string, any>): string {
  const all = [fields.customfield_10006, fields.customfield_10020].flatMap(v => (Array.isArray(v) ? v : []));
  const number = (name: string) => Number(name.match(/\d+/)?.[0] ?? 0);
  return all.map(s => String(s?.name ?? "")).sort((a, b) => number(b) - number(a))[0] ?? "";
}

// General work (standups, reviews, meetings) goes on an item the TL makes each
// sprint, such as "Sprint management". The tickets and names come from Settings.
export const DEFAULT_SPRINT_TICKET = "OMGXI-6874";
export const DEFAULT_TICKET_LABELS = `${DEFAULT_SPRINT_TICKET} = Sprint management`;

export type SprintItem = { ticket: string; name: string };
export const sprintItems: SprintItem[] = [];

/** `tickets` is comma-separated; `labels` holds one "KEY = Label" per line, naming each item. */
export function setSprintConfig(tickets: string | null, labels: string | null) {
  const names = new Map((labels ?? DEFAULT_TICKET_LABELS).split("\n").map(line => {
    const [key, ...name] = line.split("=");
    return [key.trim().toUpperCase(), name.join("=").trim()] as const;
  }));
  const listed = (tickets?.trim() || DEFAULT_SPRINT_TICKET).toUpperCase().split(/[\s,]+/).filter(Boolean);
  // Without a label, only the default has a name; any other then finds no item and is held.
  sprintItems.splice(0, sprintItems.length, ...listed.map(ticket => ({
    ticket, name: names.get(ticket) || (ticket === DEFAULT_SPRINT_TICKET ? "Sprint management" : ticket),
  })));
}
setSprintConfig(null, null);

/** The sprint item a key stands for. TLs sometimes write the project short (OMG-6874 for OMGXI-6874). */
export function sprintItem(key: string): SprintItem | undefined {
  const [project, number] = key.toUpperCase().split("-");
  return sprintItems.find(i => i.ticket === key.toUpperCase()) ?? sprintItems.find(i => {
    const [full, wanted] = i.ticket.split("-");
    return number === wanted && !!project && full.startsWith(project);
  });
}

/** The item typed by its name rather than its key. */
export const itemNamed = (text: string) => {
  const plain = (s: string) => s.toLowerCase().replace(/[\s_-]+/g, "");
  return sprintItems.find(i => plain(i.name) === plain(text) || i.ticket.split("-")[1] === text.trim());
};

/** Items a ticket search should offer: Jira knows nothing of their names. */
export function itemsMatching(query: string): SprintItem[] {
  const q = query.trim().toLowerCase();
  return sprintItems.filter(i => i.name.toLowerCase().includes(q) || i.ticket.toLowerCase().includes(q) || sprintItem(q.replace(/\s+/g, "-")) === i);
}

export const asJiraKey = (key: string) => sprintItem(key)?.ticket ?? key;

export function isManagementItem(title: string, item: SprintItem = sprintItems[0]) {
  const name = item.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const key = new RegExp(`\\b([A-Z]+-\\d+)\\s*-\\s*${name}`, "i").exec(title)?.[1];
  // By ticket: every request reloads the settings and replaces the objects.
  return !!key && sprintItem(key)?.ticket === item.ticket;
}

/** Number of the sprint ("S207 (TBC)") that had last started on `date`. */
export function sprintAt(sprints: { name?: string; startDate?: string; state?: string }[], date: string): number | undefined {
  const started = sprints
    .filter(s => /^s\d+\b/i.test(s.name ?? "") && s.state !== "future" && s.startDate && s.startDate.slice(0, 10) <= date)
    .sort((a, b) => b.startDate!.localeCompare(a.startDate!))[0];
  return started ? Number(started.name!.match(/\d+/)![0]) : undefined;
}

/** A ticket key, or a label such as MISC. A bare number or a key with words after it is neither. */
export const usableTicket = (ticket: string) => /^[A-Z][A-Z0-9_]*(-\d+)?$/.test(ticket);
