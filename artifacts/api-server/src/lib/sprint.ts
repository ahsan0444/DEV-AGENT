// Jira's Sprint field id differs between sites: oliveruk uses 10006, newer sites 10020.
export const SPRINT_FIELDS = "customfield_10006,customfield_10020";

/** Name of the latest (highest-numbered) sprint a ticket has been in, or "". */
export function sprintName(fields: Record<string, any>): string {
  const all = [fields.customfield_10006, fields.customfield_10020].flatMap(v => (Array.isArray(v) ? v : []));
  const number = (name: string) => Number(name.match(/\d+/)?.[0] ?? 0);
  return all.map(s => String(s?.name ?? "")).sort((a, b) => number(b) - number(a))[0] ?? "";
}

// General work (standups, reviews, meetings) goes on the "Sprint management" item
// the TL makes each sprint. Both its ticket and its name come from Settings.
export const DEFAULT_SPRINT_TICKET = "OMGXI-6874";
export const DEFAULT_TICKET_LABELS = `${DEFAULT_SPRINT_TICKET} = Sprint management`;

export const sprintConfig = { ticket: DEFAULT_SPRINT_TICKET, name: "Sprint management" };

/** `labels` holds one "KEY = Label" per line; the sprint ticket's label is the item's name. */
export function setSprintConfig(ticket: string | null, labels: string | null) {
  sprintConfig.ticket = (ticket?.trim() || DEFAULT_SPRINT_TICKET).toUpperCase();
  const line = (labels ?? DEFAULT_TICKET_LABELS).split("\n")
    .map(l => l.split("="))
    .find(([key, name]) => key.trim().toUpperCase() === sprintConfig.ticket && name?.trim());
  sprintConfig.name = line ? line.slice(1).join("=").trim() : "Sprint management";
}

// TLs sometimes write the project key short (OMG-6874 for OMGXI-6874).
const isShortKey = (key: string) => {
  const [project, number] = key.toUpperCase().split("-");
  const [full, wanted] = sprintConfig.ticket.split("-");
  return number === wanted && !!project && full.startsWith(project);
};

export const asJiraKey = (key: string) => (isShortKey(key) ? sprintConfig.ticket : key);

export function isManagementItem(title: string) {
  const name = sprintConfig.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const key = new RegExp(`\\b([A-Z]+-\\d+)\\s*-\\s*${name}`, "i").exec(title)?.[1];
  return !!key && isShortKey(key);
}

/** Number of the sprint ("S207 (TBC)") that had last started on `date`. */
export function sprintAt(sprints: { name?: string; startDate?: string }[], date: string): number | undefined {
  const started = sprints
    .filter(s => /^s\d+\b/i.test(s.name ?? "") && s.startDate && s.startDate.slice(0, 10) <= date)
    .sort((a, b) => b.startDate!.localeCompare(a.startDate!))[0];
  return started ? Number(started.name!.match(/\d+/)![0]) : undefined;
}
