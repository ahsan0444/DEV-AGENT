// Jira status to SpunMeter status. SpunMeter's statuses are read live, so a new
// pipeline there needs no change here. No database imports: tested on its own.

export type Category = "todo" | "in_progress" | "done";
export type Status = { name: string; category: Category };
export type StatusMap = Record<string, { to?: string; qa?: boolean }>;

/** get_project lists statuses as "In Progress (in progress)". */
export function parseStatuses(list: string[]): Status[] {
  return list.flatMap(text => {
    const m = /^(.*) \((todo|in progress|done)\)$/.exec(text.trim());
    return m ? [{ name: m[1], category: m[2].replace(" ", "_") as Category }] : [];
  });
}

const plain = (name: string) => name.toLowerCase().replace(/\s+/g, "");
const ORDER: Category[] = ["todo", "in_progress", "done"];
const QA_DEFAULT = ["devtesting", "qatesting"];
/** Jira statuses that come after code review: without their own column they rest in review. */
const PAST_REVIEW = ["devtesting", "qatesting", "readyforqa", "testing", "uat", "forrelease", "readyforrelease"];

const entry = (map: StatusMap, jiraName: string) =>
  Object.entries(map).find(([name]) => plain(name) === plain(jiraName))?.[1];

/**
 * The status a ticket should move to, or undefined to leave it. The user's
 * choice wins, then the same name, then the first status of the same category.
 * Done is never written and a ticket never goes back a category.
 */
export function targetStatus(jira: Status, spun: Status[], map: StatusMap, current?: Status): string | undefined {
  if (jira.category === "done" || current?.category === "done") return;
  const open = spun.filter(s => s.category !== "done");
  const named = (name?: string) => (name ? open.find(s => plain(s.name) === plain(name)) : undefined);
  // Never back from a column that comes after review.
  const review = PAST_REVIEW.includes(plain(jira.name))
    ? open.find(s => plain(s.name).includes("review")
      && spun.findIndex(o => o.name === s.name) >= spun.findIndex(o => o.name === current?.name))
    : undefined;
  const exact = named(entry(map, jira.name)?.to) ?? named(jira.name) ?? review;
  // Only guessing by category: a ticket already in it may be further along, so leave it.
  if (!exact && current?.category === jira.category) return;
  const to = exact ?? open.find(s => s.category === jira.category);
  if (!to || to.name === current?.name) return;
  if (current && ORDER.indexOf(to.category) < ORDER.indexOf(current.category)) return;
  return to.name;
}

export const needsQa = (jiraName: string, map: StatusMap) =>
  entry(map, jiraName)?.qa ?? QA_DEFAULT.includes(plain(jiraName));
