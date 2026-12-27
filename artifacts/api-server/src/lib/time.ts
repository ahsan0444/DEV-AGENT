// HH:MM and YYYY-MM-DD rules shared by every route that writes entries.

export function toMinutes(hhmm: string): number {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
}

export function toHHMM(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

export interface Span { date: string; startTime: string; endTime: string }

/** Why this span can't be saved next to `others`, or null if it can. */
export function spanError(span: Span, others: Span[]): string | null {
  const day = new Date(`${span.date}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(span.date) || Number.isNaN(day.getTime()) || !day.toISOString().startsWith(span.date)) {
    return "Date must be a real YYYY-MM-DD date";
  }
  const start = toMinutes(span.startTime);
  const end = toMinutes(span.endTime);
  if (Number.isNaN(start) || Number.isNaN(end)) return "Times must be HH:MM (24 hour)";
  if (end <= start) return "End time must be after start time";
  const clash = others.find(
    o => o.date === span.date && start < toMinutes(o.endTime) && toMinutes(o.startTime) < end,
  );
  return clash ? `Overlaps the ${clash.startTime}–${clash.endTime} entry` : null;
}

/** First and last day of the week (Monday start) or month containing `date`. */
export function dateRange(range: "week" | "month", date: string): { startDate: string; endDate: string } {
  // All arithmetic in UTC, so the machine's time zone can't shift a day.
  const d = new Date(`${date}T00:00:00Z`);
  const y = d.getUTCFullYear(), m = d.getUTCMonth(), day = d.getUTCDate();
  const monday = day - ((d.getUTCDay() + 6) % 7);
  const [first, last] = range === "week"
    ? [Date.UTC(y, m, monday), Date.UTC(y, m, monday + 6)]
    : [Date.UTC(y, m, 1), Date.UTC(y, m + 1, 0)];
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  return { startDate: iso(first), endDate: iso(last) };
}
