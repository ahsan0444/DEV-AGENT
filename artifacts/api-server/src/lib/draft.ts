/**
 * Turns a day's evidence into draft time entries. Pure: no disk, no clock.
 * Rules: inside attendance, never across 13:00–14:00, never over a saved entry,
 * one entry per ticket per stretch of work, and unexplained time is reported as
 * a gap rather than filled.
 */
import { toHHMM, toMinutes } from "./time.ts";

export interface Signal {
  at: number; // minutes since local midnight
  ticket: string | null;
  source: "commit" | "reflog" | "claude";
  summary?: string; // commit subject or session title, used for the description
}
export interface Interval { start: number; end: number }
export interface Attendance { start: number; end: number | null } // null: never signed off
export interface DraftEntry { startTime: string; endTime: string; ticketId: string; description: string; sources: string[] }
export interface Gap { startTime: string; endTime: string; hint: string }
export interface Draft { entries: DraftEntry[]; gaps: Gap[]; warnings: string[] }

const LUNCH: Interval = { start: 13 * 60, end: 14 * 60 };
const IDLE = 45; // silence longer than this ends a stretch of work
const TAIL = 15; // time credited after the last signal of a stretch
const SNAP = 30; // stretch edges this close to an attendance edge move to it
const SHORT = 15; // shorter entries and gaps are noise
const NEAR = 10; // signals this close vote on which ticket had the attention

// Words that look like a ticket prefix but aren't one.
const NOT_TICKETS = new Set(["UTF", "SHA", "ISO", "RFC", "GPT", "PR", "AES", "MD", "HTTP"]);

/** "OMGXI-12" from a subject, branch or prompt. Spaces around the dash are only taken after capitals. */
export function ticketIn(text: string): string | null {
  for (const m of text.matchAll(/(?<![A-Za-z0-9])([A-Z]{2,10}\s*-\s*|[a-z]{2,10}-)(\d+)(?!\d)/g)) {
    const prefix = m[1].replace(/[\s-]/g, "").toUpperCase();
    if (!NOT_TICKETS.has(prefix)) return `${prefix}-${m[2]}`;
  }
  return null;
}

/** Drops tickets whose prefix never appears in `logged`; an empty log trusts all. */
export function withKnownPrefixes(signals: Signal[], logged: string[]): Signal[] {
  const prefix = (t: string) => t.split("-")[0];
  const known = new Set(logged.filter(t => /^[A-Z]+-\d+$/.test(t)).map(prefix));
  if (!known.size) return signals;
  return signals.map(s => (s.ticket && !known.has(prefix(s.ticket)) ? { ...s, ticket: null } : s));
}

// ─── Attendance ──────────────────────────────────────────

const TIME = /\b([01]?\d|2[0-3])[:.]([0-5]\d)(?:\s*([ap])\.?m\.?)?/i;
const RANGE = new RegExp(`^\\D*?${TIME.source}\\s*(?:-|–|—|to)\\s*${TIME.source}\\D*$`, "i");
const OFF = /\b(off(?!\s+tomorrow)|away|afk|back at|signing out|signed out|clock(?:ed)? out)\b/i;
const ON = /\b(on[- ]?desk|signing in|signed in|clock(?:ed)? in)\b|^\W*back\b(?!\s+at)/i;

function clock(h: string, m: string, ap?: string): number {
  let hour = Number(h);
  if (ap) hour = (hour % 12) + (ap.toLowerCase() === "p" ? 12 : 0);
  else if (hour < 7) hour += 12; // "2:05" in an office log is the afternoon
  return hour * 60 + Number(m);
}

/**
 * Accepts ranges ("9:00-13:00") or chat posts ("9:02 on desk", or a
 * "Name, 9:02 AM" header with the message on the next line).
 */
export function parseAttendance(text: string): { intervals: Attendance[]; warnings: string[] } {
  const intervals: Attendance[] = [];
  const warnings: string[] = [];
  let open: number | null = null;
  let pending: number | null = null; // time from a header line

  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const range = RANGE.exec(line);
    if (range) {
      const start = clock(range[1], range[2], range[3]), end = clock(range[4], range[5], range[6]);
      if (end > start) intervals.push({ start, end });
      else warnings.push(`Ignored "${line}": end is not after start`);
      continue;
    }
    const time = TIME.exec(line);
    // Strip the time first, so the "4:00" in "back at 4:00" isn't the post time.
    const words = time ? line.replace(time[0], "").replace(/^[\s,\-–:\]\[]+/, "") : line;
    const off = OFF.test(words), on = !off && ON.test(words);
    if (!on && !off) {
      pending = time ? clock(time[1], time[2], time[3]) : null;
      continue;
    }
    const at: number | null = pending ?? (time ? clock(time[1], time[2], time[3]) : null);
    pending = null;
    if (at === null) {
      warnings.push(`No time found for "${line}"`);
    } else if (on) {
      open ??= at;
    } else if (open !== null && at > open) {
      intervals.push({ start: open, end: at });
      open = null;
    } else {
      warnings.push(`"${line}" at ${toHHMM(at)} has no matching "on desk"`);
    }
  }
  if (open !== null) {
    intervals.push({ start: open, end: null });
    warnings.push(`No "off" after ${toHHMM(open)}: the day ends at the last activity`);
  }
  return { intervals: intervals.sort((a, b) => a.start - b.start), warnings };
}

// ─── Draft ───────────────────────────────────────────────

function subtract(from: Interval[], cut: Interval): Interval[] {
  return from.flatMap(i =>
    cut.end <= i.start || cut.start >= i.end
      ? [i]
      : [{ start: i.start, end: cut.start }, { start: cut.end, end: i.end }].filter(p => p.end > p.start),
  );
}

interface Block { start: number; end: number; ticket: string; signals: Signal[] }

/**
 * Parallel sessions make tickets alternate every few minutes. Each signal goes
 * to whichever ticket dominates around it; a commit outweighs a prompt.
 */
function settle(signals: Signal[]): Signal[] {
  const weight = (s: Signal) => (s.source === "commit" ? 3 : 1);
  return signals.map(s => {
    const votes = new Map<string, number>();
    for (const o of signals) {
      if (Math.abs(o.at - s.at) <= NEAR) votes.set(o.ticket!, (votes.get(o.ticket!) ?? 0) + weight(o));
    }
    const [ticket, count] = [...votes].sort((a, b) => b[1] - a[1])[0];
    // A tie leaves the signal where it was. A moved one drops its own wording.
    return count > votes.get(s.ticket!)! ? { ...s, ticket, summary: undefined } : s;
  });
}

function blocksIn(free: Interval, signals: Signal[]): Block[] {
  const ticketed = settle(signals.filter(s => s.ticket && s.at >= free.start && s.at < free.end));
  const blocks: Block[] = [];
  for (const s of ticketed) {
    const last = blocks.at(-1);
    const quiet = last ? s.at - last.signals.at(-1)!.at : Infinity;
    if (last && last.ticket === s.ticket && quiet <= IDLE) {
      last.signals.push(s);
      last.end = s.at + TAIL;
    } else {
      // Switching tickets without a break: the previous one ran until now.
      if (last && quiet <= IDLE) last.end = s.at;
      blocks.push({ start: s.at, end: s.at + TAIL, ticket: s.ticket!, signals: [s] });
    }
  }
  if (!blocks.length) return [];

  const first = blocks[0], final = blocks.at(-1)!;
  if (first.start - free.start <= SNAP) first.start = free.start;
  if (free.end - final.signals.at(-1)!.at <= SNAP) final.end = free.end;
  for (const b of blocks) {
    b.start = Math.max(free.start, Math.floor(b.start / 5) * 5);
    b.end = Math.min(free.end, Math.ceil(b.end / 5) * 5);
  }
  for (let i = 1; i < blocks.length; i++) blocks[i].start = Math.max(blocks[i].start, blocks[i - 1].end);

  // Fold slivers into the neighbour they touch, then rejoin the same ticket.
  const out: Block[] = [];
  for (const b of blocks) {
    const prev = out.at(-1);
    if (b.end <= b.start) { prev?.signals.push(...b.signals); continue; }
    const touches = prev && b.start <= prev.end;
    if (touches && (prev.ticket === b.ticket || b.end - b.start < SHORT)) {
      prev.end = b.end;
      if (prev.ticket === b.ticket) prev.signals.push(...b.signals);
    } else if (touches && prev.end - prev.start < SHORT) {
      out[out.length - 1] = { ...b, start: prev.start };
    } else {
      out.push({ ...b, signals: [...b.signals] });
    }
  }
  return out;
}

function describe(block: Block): string {
  const text = (source: (s: Signal) => boolean) => [...new Set(
    block.signals.filter(source)
      .map(s => (s.summary ?? "").replace(/^\s*\[?[A-Za-z]+\s*-\s*\d+\]?\s*[:\-–]?\s*/, "").trim())
      .filter(t => t && !/^merge /i.test(t)),
  )];
  const commits = text(s => s.source !== "claude");
  const all = commits.length ? commits : text(s => s.source === "claude").slice(0, 1);
  const joined = all.join("; ");
  return joined.length > 200 ? `${joined.slice(0, 197)}...` : joined;
}

export function buildDraft(input: { signals: Signal[]; attendance: Attendance[]; existing: { startTime: string; endTime: string }[] }): Draft {
  const signals = [...input.signals].sort((a, b) => a.at - b.at);
  const warnings: string[] = [];
  if (!signals.length) warnings.push("No git or Claude Code activity found for this day");

  const lastAt = signals.at(-1)?.at;
  let present: Interval[] = input.attendance.map(a => ({
    start: a.start,
    end: a.end ?? Math.min(24 * 60 - 1, Math.max(a.start, (lastAt ?? a.start) + TAIL)),
  })).filter(i => i.end > i.start);
  if (!input.attendance.length && signals.length) {
    warnings.push("No attendance given: the day runs from the first to the last activity");
    present = [{ start: signals[0].at, end: Math.min(24 * 60 - 1, lastAt! + TAIL) }];
  }

  const outside = signals.filter(s => !present.some(i => s.at >= i.start && s.at < i.end)).length;
  if (input.attendance.length && outside) warnings.push(`${outside} activity record(s) fall outside attendance and were left out`);

  // Merge overlapping attendance, then remove lunch and what is already saved.
  present.sort((a, b) => a.start - b.start);
  let free: Interval[] = [];
  for (const i of present) {
    const last = free.at(-1);
    if (last && i.start <= last.end) last.end = Math.max(last.end, i.end);
    else free.push({ ...i });
  }
  free = subtract(free, LUNCH);
  for (const e of input.existing) free = subtract(free, { start: toMinutes(e.startTime), end: toMinutes(e.endTime) });

  const entries: DraftEntry[] = [];
  const gaps: Gap[] = [];
  const gap = (start: number, end: number) => {
    if (end - start < SHORT) return;
    const hints = [...new Set(signals.filter(s => !s.ticket && s.summary && s.at >= start && s.at < end).map(s => s.summary))];
    gaps.push({ startTime: toHHMM(start), endTime: toHHMM(end), hint: hints.slice(0, 3).join("; ") });
  };
  for (const interval of free) {
    let cursor = interval.start;
    for (const b of blocksIn(interval, signals)) {
      gap(cursor, b.start);
      entries.push({
        startTime: toHHMM(b.start),
        endTime: toHHMM(b.end),
        ticketId: b.ticket,
        description: describe(b),
        sources: [...new Set(b.signals.map(s => s.source))],
      });
      cursor = b.end;
    }
    gap(cursor, interval.end);
  }
  return { entries, gaps, warnings };
}
