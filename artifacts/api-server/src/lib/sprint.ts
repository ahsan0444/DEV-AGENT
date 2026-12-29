// Jira's Sprint field id differs between sites: oliveruk uses 10006, newer sites 10020.
export const SPRINT_FIELDS = "customfield_10006,customfield_10020";

/** Name of the latest (highest-numbered) sprint a ticket has been in, or "". */
export function sprintName(fields: Record<string, any>): string {
  const all = [fields.customfield_10006, fields.customfield_10020].flatMap(v => (Array.isArray(v) ? v : []));
  const number = (name: string) => Number(name.match(/\d+/)?.[0] ?? 0);
  return all.map(s => String(s?.name ?? "")).sort((a, b) => number(b) - number(a))[0] ?? "";
}

// General work (standups, reviews, meetings) goes on the "Sprint management" item
// the TL makes each sprint. They write its key as OMG-6874, without the XI.
export const SPRINT_MANAGEMENT = "OMGXI-6874";

export const asJiraKey = (key: string) => (key.toUpperCase() === "OMG-6874" ? SPRINT_MANAGEMENT : key);

export const isManagementItem = (title: string) => /\bOMG(?:XI)?-6874\s*-\s*Sprint management/i.test(title);

/** Number of the sprint ("S207 (TBC)") that had last started on `date`. */
export function sprintAt(sprints: { name?: string; startDate?: string }[], date: string): number | undefined {
  const started = sprints
    .filter(s => /^s\d+\b/i.test(s.name ?? "") && s.startDate && s.startDate.slice(0, 10) <= date)
    .sort((a, b) => b.startDate!.localeCompare(a.startDate!))[0];
  return started ? Number(started.name!.match(/\d+/)![0]) : undefined;
}
