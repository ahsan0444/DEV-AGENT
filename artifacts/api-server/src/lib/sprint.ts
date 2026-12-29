// Jira's Sprint field id differs between sites: oliveruk uses 10006, newer sites 10020.
export const SPRINT_FIELDS = "customfield_10006,customfield_10020";

/** Name of the latest (highest-numbered) sprint a ticket has been in, or "". */
export function sprintName(fields: Record<string, any>): string {
  const all = [fields.customfield_10006, fields.customfield_10020].flatMap(v => (Array.isArray(v) ? v : []));
  const number = (name: string) => Number(name.match(/\d+/)?.[0] ?? 0);
  return all.map(s => String(s?.name ?? "")).sort((a, b) => number(b) - number(a))[0] ?? "";
}
