/**
 * @file day-view.ts
 * Pure maths behind the day ribbon and month strip. No imports, so node can
 * test it directly (see test/day-view.test.ts).
 */

export interface Span { startTime: string; endTime: string }
export interface Slot extends Span { minutes: number }

/** Same lunch break the day drafter keeps free (api-server/src/lib/draft.ts). */
export const LUNCH = { start: 13 * 60, end: 14 * 60 };
/** Shorter gaps than this are not worth flagging. */
const MIN_GAP = 10;
const LAST_MINUTE = 24 * 60 - 1;

export function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

export function toHHMM(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/** HH:MM plus some minutes, never past midnight. */
export const addMinutes = (time: string, minutes: number) => toHHMM(Math.min(toMinutes(time) + minutes, LAST_MINUTE));

/** The Jira key an entry's ticket names, or undefined for MISC, SpunMeter keys and the like. */
export function jiraKey(ticketId: string): string | undefined {
  const key = ticketId.trim().replace(/\s*-\s*/g, "-");
  return /^[A-Z][A-Z0-9]+-\d+$/.test(key) && !key.startsWith("OA-") ? key : undefined;
}

/** 90 → "1h 30m" */
export function formatMinutes(minutes: number): string {
  const h = Math.floor(minutes / 60), m = minutes % 60;
  return [h && `${h}h`, (m || !h) && `${m}m`].filter(Boolean).join(" ");
}

/** When a full day ends: start + target, plus lunch if the day runs through it. */
export function plannedEnd(workdayStart: string, targetHours: number): number {
  const start = toMinutes(workdayStart);
  const end = start + Math.round(targetHours * 60);
  const lunch = start < LUNCH.end && end > LUNCH.start ? LUNCH.end - LUNCH.start : 0;
  return Math.min(end + lunch, LAST_MINUTE);
}

export function isWeekend(date: string): boolean {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return day === 0 || day === 6;
}

export interface DayOptions {
  date: string;
  today: string;
  nowMinutes: number;
  workdayStart: string;
  targetHours: number;
}

/**
 * Unlogged working time. Lunch never counts. Time after the last entry counts
 * only once it has passed, and only on a weekday that is still under target.
 */
export function unloggedSlots(entries: Span[], o: DayOptions): Slot[] {
  const busy = entries
    .map(e => ({ start: toMinutes(e.startTime), end: toMinutes(e.endTime) }))
    .sort((a, b) => a.start - b.start);
  const lastEnd = Math.max(0, ...busy.map(b => b.end));
  const logged = busy.reduce((sum, b) => sum + b.end - b.start, 0);
  const weekend = isWeekend(o.date);

  let horizon = lastEnd;
  if (!weekend && o.date <= o.today && logged < o.targetHours * 60) {
    const elapsed = o.date === o.today ? Math.floor(o.nowMinutes / 5) * 5 : LAST_MINUTE;
    horizon = Math.max(lastEnd, Math.min(plannedEnd(o.workdayStart, o.targetHours), elapsed));
  }

  const slots: Slot[] = [];
  let cursor = weekend ? (busy[0]?.start ?? 0) : toMinutes(o.workdayStart);
  const blocks = [...busy, LUNCH, { start: horizon, end: horizon }].sort((a, b) => a.start - b.start);
  for (const block of blocks) {
    const end = Math.min(block.start, horizon);
    if (end - cursor >= MIN_GAP) {
      slots.push({ startTime: toHHMM(cursor), endTime: toHHMM(end), minutes: end - cursor });
    }
    cursor = Math.max(cursor, block.end);
  }
  return slots;
}

/** Whole-hour window that fits the planned day and every entry. */
export function ribbonWindow(entries: Span[], workdayStart: string, targetHours: number): { start: number; end: number } {
  const start = Math.min(toMinutes(workdayStart), ...entries.map(e => toMinutes(e.startTime)));
  const end = Math.max(plannedEnd(workdayStart, targetHours), ...entries.map(e => toMinutes(e.endTime)));
  return { start: Math.floor(start / 60) * 60, end: Math.ceil(end / 60) * 60 };
}

/** Left edge and width of a span, as percentages of the window. */
export function place(start: number, end: number, win: { start: number; end: number }): { left: number; width: number } {
  const scale = 100 / (win.end - win.start);
  const from = Math.max(start, win.start), to = Math.min(end, win.end);
  return { left: (from - win.start) * scale, width: Math.max(0, to - from) * scale };
}

/**
 * Colour index per ticket. A ticket keeps its hashed colour from day to day
 * unless another ticket that day already took it.
 */
export function ticketColors(ticketIds: string[], paletteSize: number): Record<string, number> {
  const colors: Record<string, number> = {};
  const used = new Set<number>();
  for (const id of [...new Set(ticketIds)].sort()) {
    let color = 0;
    for (const ch of id) color = (color * 31 + ch.charCodeAt(0)) % paletteSize;
    while (used.size < paletteSize && used.has(color)) color = (color + 1) % paletteSize;
    used.add(color);
    colors[id] = color;
  }
  return colors;
}

export type DayStatus = "full" | "short" | "missed" | "today" | "off" | "future";
export interface MonthDay { date: string; hours: number; fill: number; status: DayStatus }

/** Every day of `date`'s month. "missed" is a past weekday with nothing logged. */
export function monthDays(
  date: string,
  today: string,
  byDay: Array<{ date?: string; hours?: number }>,
  targetHours: number,
): MonthDay[] {
  const hoursOn = new Map(byDay.map(d => [d.date, d.hours ?? 0]));
  const [year, month] = date.split("-").map(Number);
  const count = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return Array.from({ length: count }, (_, i) => {
    const day = `${date.slice(0, 7)}-${String(i + 1).padStart(2, "0")}`;
    const hours = hoursOn.get(day) ?? 0;
    const status: DayStatus =
      hours > 0 && hours >= targetHours - 0.01 ? "full"
      : isWeekend(day) ? "off"
      : day > today ? "future"
      : day === today ? "today"
      : hours > 0 ? "short"
      : "missed";
    return { date: day, hours, fill: targetHours > 0 ? Math.min(hours / targetHours, 1) : 0, status };
  });
}

/** The missed day after `current`, wrapping to the first one. */
export function nextMissed(days: MonthDay[], current: string): string | null {
  const missed = days.filter(d => d.status === "missed").map(d => d.date);
  return missed.find(d => d > current) ?? missed[0] ?? null;
}
