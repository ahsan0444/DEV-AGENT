// Basecamp is compared by hours per day and ticket, so time logged there by hand
// (merged, split or reworded) still counts.

import { asJiraKey } from "./sprint.ts";

export type LocalRow = {
  id: number; date: string; startTime: string; endTime: string; ticketId: string;
  description: string; durationHours: number; basecampSynced: boolean | null;
  basecampTimeEntryId?: string | null;
};
export type RemoteRow = { id: string; date: string; hours: number; description: string; ticketId?: string };

export type SyncStatus = "synced" | "missing" | "partial" | "extra" | "remote";
export type SyncRow = {
  date: string; ticketId: string; status: SyncStatus;
  localHours: number; basecampHours: number;
  local: LocalRow[]; basecamp: RemoteRow[];
};

/** Basecamp keeps two decimals per entry. The cap keeps a short unsent entry from passing as drift. */
const close = (a: number, b: number, parts: number) => Math.abs(a - b) <= Math.min(0.006 * Math.max(1, parts), 0.04) + 1e-9;
/** A Basecamp id that can be read back and deleted. Older rows hold the word "synced". */
export const realId = (id: string | null | undefined): id is string => /^\d+$/.test(id ?? "");
/** One spelling for a ticket, however it was typed. */
export const sameTicket = (ticket: string) => asJiraKey(ticket.trim().toUpperCase().replace(/\s*-\s*/g, "-"));
const round = (n: number) => Math.round(n * 100) / 100;

export function reconcile(local: LocalRow[], remote: RemoteRow[]): SyncRow[] {
  const rows = new Map<string, SyncRow>();
  const row = (date: string, ticketId: string) => {
    const key = `${date} ${ticketId}`;
    let found = rows.get(key);
    if (!found) rows.set(key, found = { date, ticketId, status: "synced", localHours: 0, basecampHours: 0, local: [], basecamp: [] });
    return found;
  };
  for (const l of local) {
    const r = row(l.date, sameTicket(l.ticketId));
    r.local.push(l);
    r.localHours += l.durationHours;
  }
  for (const b of remote) {
    const r = row(b.date, sameTicket(b.ticketId ?? ""));
    r.basecamp.push(b);
    r.basecampHours += b.hours;
  }
  for (const r of rows.values()) {
    const matches = close(r.localHours, r.basecampHours, r.local.length + r.basecamp.length);
    // Rows marked by hand count as done however Basecamp holds them. A linked row must match.
    const marked = r.local.length > 0 && r.local.every(l => l.basecampSynced && !realId(l.basecampTimeEntryId));
    r.status =
      r.local.length === 0 ? "remote" :
      matches || marked ? "synced" :
      r.basecamp.length === 0 ? "missing" :
      r.basecampHours < r.localHours ? "partial" : "extra";
    r.localHours = round(r.localHours);
    r.basecampHours = round(r.basecampHours);
    r.local.sort((a, b) => a.startTime.localeCompare(b.startTime));
  }
  return [...rows.values()].sort((a, b) => a.date.localeCompare(b.date) || a.ticketId.localeCompare(b.ticketId));
}

/** First and last day of the day, week (Monday first) or month holding `date`. */
export function rangeOf(date: string, range: string): [string, string] {
  const d = new Date(`${date}T00:00:00Z`);
  const iso = (x: Date) => x.toISOString().slice(0, 10);
  const shift = (days: number) => { const x = new Date(d); x.setUTCDate(x.getUTCDate() + days); return iso(x); };
  if (range === "week") {
    const monday = (d.getUTCDay() + 6) % 7;
    return [shift(-monday), shift(6 - monday)];
  }
  if (range === "month") {
    return [`${date.slice(0, 7)}-01`, iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)))];
  }
  return [date, date];
}
