// The fields Jira owns on a SpunMeter ticket: story points, estimate, assignee.
// No database imports: tested on its own.
import { needsQa, type Category, type StatusMap } from "./status.ts";

export type JiraFields = { status: { name: string; category: Category }; points?: number; estimate?: number; assignee?: string };
export type HeldFields = { storyPoints?: number; estimate?: number | string; assignee?: string };
export type FieldChanges = { storyPoints?: number; estimateHours?: number; assignee?: string };

const plain = (name: string) => name.toLowerCase().replace(/\s+/g, "");
/** Once here the Jira assignee is usually a tester, so the dev ticket keeps its own. */
const HANDED_OVER = ["devtesting", "qatesting", "readyforqa", "testing", "uat", "forrelease", "readyforrelease", "qafailed"];

export const assigneeFollows = (status: JiraFields["status"], map: StatusMap) =>
  status.category !== "done" && !HANDED_OVER.includes(plain(status.name)) && !needsQa(status.name, map);

/** get_issue answers "48h" or "2h 30m". */
export function hours(value: number | string | undefined): number | undefined {
  if (typeof value === "number" || value === undefined) return value;
  const h = Number(/([\d.]+)\s*h/.exec(value)?.[1] ?? 0);
  const m = Number(/([\d.]+)\s*m/.exec(value)?.[1] ?? 0);
  return h || m ? h + m / 60 : undefined;
}

/** The one SpunMeter member a Jira name means, by full name or first and last word. */
export function memberFor(name: string | undefined, members: string[]): string | undefined {
  if (!name) return;
  const clean = members.map(m => m.replace(/ \(lead\)$/, ""));
  const ends = (n: string) => { const w = n.toLowerCase().split(/[\s.]+/).filter(Boolean); return `${w[0]} ${w.at(-1)}`; };
  const exact = clean.filter(m => plain(m) === plain(name));
  // A middle name may be missing on one side, never different.
  const words = (n: string) => n.toLowerCase().split(/[\s.]+/).filter(Boolean);
  const within = (a: string[], b: string[]) => a.every(w => b.includes(w));
  const close = exact.length ? exact : clean.filter(m =>
    ends(m) === ends(name) && (within(words(m), words(name)) || within(words(name), words(m))));
  return close.length === 1 ? close[0] : undefined;
}

/** Only what differs. Nothing is ever cleared. */
export function fieldChanges(jira: JiraFields, held: HeldFields, members: string[], map: StatusMap): FieldChanges {
  const changes: FieldChanges = {};
  if (jira.points !== undefined && jira.points !== held.storyPoints) changes.storyPoints = jira.points;
  const now = hours(held.estimate);
  if (jira.estimate !== undefined && (now === undefined || Math.abs(now - jira.estimate) > 0.01)) changes.estimateHours = jira.estimate;
  const person = assigneeFollows(jira.status, map) ? memberFor(jira.assignee, members) : undefined;
  if (person && person !== held.assignee) changes.assignee = person;
  return changes;
}
