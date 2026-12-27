/**
 * @file day-glance.tsx
 *
 * The two at-a-glance strips above the time log:
 *   MonthStrip — hours per day against the target; click a day to open it
 *   DayRibbon  — the day as a horizontal timeline; click a gap to log it, a block to edit it
 */
import { useEffect, useMemo, useRef } from "react";
import { addMonths, format, parseISO } from "date-fns";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { useGetAnalytics } from "@workspace/api-client-react/src/generated/api";
import type { TimeEntry } from "@workspace/api-client-react/src/generated/api.schemas";
import { cn } from "@/lib/utils";
import {
  LUNCH, formatMinutes, monthDays, nextMissed, place, ribbonWindow, toHHMM, toMinutes,
  type DayStatus, type Slot,
} from "@/lib/day-view";

const FOCUS = "outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background";
const HATCH = "repeating-linear-gradient(-45deg, transparent 0 5px, hsl(var(--muted-foreground) / 0.18) 5px 6px)";

// ─── Month strip ────────────────────────────────────────────────────────────

const STATUS_LABEL: Record<DayStatus, string> = {
  full: "target met", short: "under target", missed: "nothing logged", today: "today", off: "weekend", future: "upcoming",
};

interface MonthStripProps {
  date: string;
  today: string;
  targetHours: number;
  onSelect: (date: string) => void;
}

export function MonthStrip({ date, today, targetHours, onSelect }: MonthStripProps) {
  const month = date.slice(0, 7);
  const { data, isError, refetch } = useGetAnalytics({ range: "month", date: `${month}-01` });
  const days = useMemo(() => monthDays(date, today, data?.byDay ?? [], targetHours), [date, today, data, targetHours]);

  // Arrow keys move the selected day; focus has to follow it, even into another month.
  const selectedRef = useRef<HTMLButtonElement>(null);
  const followFocus = useRef(false);
  useEffect(() => {
    if (!followFocus.current) return;
    followFocus.current = false;
    selectedRef.current?.focus();
  }, [date]);

  const missed = days.filter(d => d.status === "missed").length;
  const jumpTo = nextMissed(days, date);
  const shiftMonth = (by: number) => onSelect(format(addMonths(parseISO(date), by), "yyyy-MM-dd"));
  const shiftDay = (by: number) => {
    const d = parseISO(date);
    d.setDate(d.getDate() + by);
    followFocus.current = true;
    onSelect(format(d, "yyyy-MM-dd"));
  };

  const navButton = cn("p-1 rounded text-muted-foreground hover:text-foreground hover:bg-accent/40 transition-colors", FOCUS);

  return (
    <section aria-label="Month at a glance">
      <div className="flex items-center gap-1 h-6 mb-1.5 text-xs">
        <button type="button" aria-label="Previous month" className={cn(navButton, "-ml-1")} onClick={() => shiftMonth(-1)}>
          <ChevronLeft className="w-3 h-3" />
        </button>
        <span className="font-medium text-foreground">{format(parseISO(date), "MMMM yyyy")}</span>
        <button type="button" aria-label="Next month" className={navButton} onClick={() => shiftMonth(1)}>
          <ChevronRight className="w-3 h-3" />
        </button>
        {data && <span className="ml-1 font-mono text-[11px] text-muted-foreground tabular-nums">{(data.totalHours ?? 0).toFixed(1)}h</span>}
        <span className="ml-auto text-[11px]">
          {isError ? (
            <button type="button" onClick={() => refetch()} className={cn("text-destructive underline rounded", FOCUS)}>
              Couldn't load this month. Retry
            </button>
          ) : data && jumpTo && (
            <button
              type="button"
              onClick={() => onSelect(jumpTo)}
              title="Go to the next weekday with nothing logged"
              className={cn("rounded px-1.5 py-0.5 text-amber-700 dark:text-amber-400 hover:bg-amber-500/10 transition-colors", FOCUS)}
            >
              {missed} {missed === 1 ? "day" : "days"} missing
            </button>
          )}
        </span>
      </div>

      <div
        role="group"
        aria-label="Days, use left and right arrows to move"
        className="flex gap-0.5"
        onKeyDown={e => {
          if (e.metaKey || e.ctrlKey || e.altKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
          // The page has its own arrow shortcut; stop it so the day moves once.
          e.preventDefault();
          e.stopPropagation();
          shiftDay(e.key === "ArrowLeft" ? -1 : 1);
        }}
      >
        {days.map(day => {
          const selected = day.date === date;
          const missedDay = !!data && day.status === "missed";
          const label = `${format(parseISO(day.date), "EEE d MMM")}, ${
            data ? `${day.hours.toFixed(1)}h of ${targetHours}h, ${STATUS_LABEL[day.status]}` : "hours not loaded"
          }`;
          return (
            <button
              key={day.date}
              ref={selected ? selectedRef : undefined}
              type="button"
              tabIndex={selected ? 0 : -1}
              aria-label={label}
              aria-pressed={selected}
              aria-current={day.date === today ? "date" : undefined}
              title={label}
              onClick={() => onSelect(day.date)}
              className={cn(
                "group/day flex-1 min-w-0 rounded flex flex-col items-center gap-1 pt-0.5 pb-1 hover:bg-accent/60 transition-colors",
                selected && "bg-accent",
                FOCUS,
              )}
            >
              <span
                className={cn(
                  "relative w-full max-w-4 h-6 rounded-sm overflow-hidden border border-transparent",
                  missedDay ? "border-dashed border-amber-600/70 dark:border-amber-400/60"
                    : day.status === "off" || day.status === "future" ? "bg-muted/40" : "bg-muted",
                )}
              >
                <span
                  className={cn("absolute inset-x-0 bottom-0", day.status === "full" ? "bg-emerald-500/80" : "bg-primary/60")}
                  style={{ height: `${day.fill * 100}%` }}
                />
              </span>
              <span
                className={cn(
                  "font-mono text-[9px] leading-none tabular-nums",
                  day.date === today ? "font-bold text-primary dark:text-indigo-300"
                    : missedDay ? "text-amber-700 dark:text-amber-400"
                    : selected ? "text-foreground"
                    : day.status === "off" || day.status === "future" ? "text-muted-foreground/60" : "text-muted-foreground",
                )}
              >
                {Number(day.date.slice(8))}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

// ─── Day ribbon ─────────────────────────────────────────────────────────────

/** Same hue order as TICKET_BADGE_PALETTE in daily-log.tsx, so a block matches its card's badge. */
const BLOCK_PALETTE = [
  "bg-purple-500/20 hover:bg-purple-500/35 border-purple-500/50 text-purple-800 dark:text-purple-200",
  "bg-blue-500/20 hover:bg-blue-500/35 border-blue-500/50 text-blue-800 dark:text-blue-200",
  "bg-amber-500/20 hover:bg-amber-500/35 border-amber-500/50 text-amber-800 dark:text-amber-200",
  "bg-emerald-500/20 hover:bg-emerald-500/35 border-emerald-500/50 text-emerald-800 dark:text-emerald-200",
  "bg-pink-500/20 hover:bg-pink-500/35 border-pink-500/50 text-pink-800 dark:text-pink-200",
  "bg-cyan-500/20 hover:bg-cyan-500/35 border-cyan-500/50 text-cyan-800 dark:text-cyan-200",
];

interface DayRibbonProps {
  entries: TimeEntry[];
  slots: Slot[];
  colors: Record<string, number>;
  workdayStart: string;
  targetHours: number;
  /** Minutes since midnight when viewing today, otherwise null. */
  nowMinutes: number | null;
  onEdit: (entry: TimeEntry) => void;
  onLog: (slot: Slot) => void;
}

export function DayRibbon({ entries, slots, colors, workdayStart, targetHours, nowMinutes, onEdit, onLog }: DayRibbonProps) {
  const win = ribbonWindow(entries, workdayStart, targetHours);
  const at = (start: number, end: number) => {
    const { left, width } = place(start, end, win);
    return { left: `${left}%`, width: `calc(${width}% - 2px)` };
  };
  const unlogged = slots.reduce((sum, s) => sum + s.minutes, 0);
  const hours = Array.from({ length: (win.end - win.start) / 60 + 1 }, (_, i) => win.start + i * 60);
  const labelEvery = hours.length > 13 ? 2 : 1;

  // One chronological list, so Tab walks the day from left to right.
  const items = [
    ...entries.map(entry => ({ start: toMinutes(entry.startTime), entry, slot: null })),
    ...slots.map(slot => ({ start: toMinutes(slot.startTime), entry: null, slot })),
  ].sort((a, b) => a.start - b.start);

  return (
    <section aria-label="Day timeline">
      <div className="flex items-center justify-between h-5 mb-1.5 text-xs">
        <span className="font-medium text-foreground">Day</span>
        {unlogged > 0 && (
          <span className="text-[11px] text-muted-foreground">
            <span className="font-mono tabular-nums">{formatMinutes(unlogged)}</span> unlogged
          </span>
        )}
      </div>

      <div className="relative h-11 rounded-md bg-muted/40">
        {hours.slice(1, -1).map(h => (
          <span key={h} aria-hidden className="absolute inset-y-0 w-px bg-border/60" style={{ left: `${place(win.start, h, win).width}%` }} />
        ))}

        {LUNCH.start < win.end && LUNCH.end > win.start && (
          <div
            className="absolute inset-y-0 flex items-center justify-center overflow-hidden bg-muted text-[10px] text-muted-foreground"
            style={at(LUNCH.start, LUNCH.end)}
          >
            Lunch
          </div>
        )}

        {items.map(({ entry, slot }) => {
          if (slot) {
            const label = `Log ${formatMinutes(slot.minutes)} gap, ${slot.startTime} to ${slot.endTime}`;
            return (
              <button
                key={`gap-${slot.startTime}`}
                type="button"
                aria-label={label}
                title={label}
                onClick={() => onLog(slot)}
                style={{ ...at(toMinutes(slot.startTime), toMinutes(slot.endTime)), backgroundImage: HATCH }}
                className={cn(
                  "@container absolute inset-y-1 rounded border border-dashed border-muted-foreground/40 text-muted-foreground",
                  "hover:border-primary hover:bg-primary/10 hover:text-foreground focus-visible:z-10 transition-colors",
                  FOCUS,
                )}
              >
                <span className="hidden @min-[3.5rem]:flex items-center justify-center gap-1 text-[10px] font-mono whitespace-nowrap">
                  <Plus className="w-3 h-3" />{formatMinutes(slot.minutes)}
                </span>
              </button>
            );
          }
          return (
            <button
              key={entry.id}
              type="button"
              aria-label={`Edit ${entry.ticketId}, ${entry.startTime} to ${entry.endTime}: ${entry.description}`}
              title={`${entry.startTime}–${entry.endTime}  ${entry.ticketId}\n${entry.description}`}
              onClick={() => onEdit(entry)}
              style={at(toMinutes(entry.startTime), toMinutes(entry.endTime))}
              className={cn(
                "@container absolute inset-y-1 rounded border focus-visible:z-10 transition-colors",
                BLOCK_PALETTE[colors[entry.ticketId] ?? 0],
                FOCUS,
              )}
            >
              {/* Full ticket id when it fits, just its number when it nearly does. */}
              <span className="hidden @min-[4.25rem]:block px-1 truncate font-mono text-[10px]">{entry.ticketId}</span>
              <span className="hidden @min-[2rem]:block @min-[4.25rem]:hidden truncate font-mono text-[10px]">{entry.ticketId.split("-").pop()}</span>
            </button>
          );
        })}

        {nowMinutes !== null && nowMinutes >= win.start && nowMinutes <= win.end && (
          <span
            aria-hidden
            title={`Now, ${toHHMM(nowMinutes)}`}
            className="absolute -inset-y-0.5 w-0.5 -ml-px rounded-full bg-primary pointer-events-none z-20"
            style={{ left: `${place(win.start, nowMinutes, win).width}%` }}
          />
        )}
      </div>

      <div aria-hidden className="relative h-4 mt-1 font-mono text-[9px] text-muted-foreground tabular-nums">
        {hours.map((h, i) => (i % labelEvery === 0 || i === hours.length - 1) && !(labelEvery === 2 && i === hours.length - 2) && (
          <span
            key={h}
            className={cn("absolute", i === hours.length - 1 ? "-translate-x-full" : i > 0 && "-translate-x-1/2")}
            style={{ left: `${place(win.start, h, win).width}%` }}
          >
            {String(h / 60).padStart(2, "0")}
          </span>
        ))}
      </div>
    </section>
  );
}
