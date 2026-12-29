/**
 * @file daily-log.tsx
 *
 * The main Daily Log page — the heart of DevAgent.
 *
 * Layout:
 *   Left pane  — time entries list with drag-to-reorder, date navigation, stats
 *   Right pane — "Quick Add" panel with your assigned Jira tickets
 *                (collapsible so you get more space when you don't need it)
 *
 * Key interactions:
 *   - Click any Jira ticket or PR in the right pane → pre-fills a new entry form
 *   - Press [N] anywhere on the page → open a new entry modal
 *   - "Continue" button on last entry → chains start time from last entry's end
 *   - Drag entries to reorder them (local display only, not persisted)
 *   - Month strip → hours per day against the target; click a day to open it
 *   - Day ribbon → click a hatched gap to log it, or a block to edit it
 *   - Copy icon → copies the day's log as plain text to clipboard
 */

import { useIsSprintItem, useTicketLabel } from "@/hooks/use-ticket-label";
import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useJiraUrl } from "@/hooks/use-jira-url";
import { format, addDays, subDays, parseISO, isToday as dateFnsIsToday } from "date-fns";
import { useDebounceValue } from "usehooks-ts";
import { isTypingTarget } from "@/components/layout";
import { EntryModal } from "@/components/entry-modal";
import { SubmitDayModal } from "@/components/submit-day-modal";
import { useEntriesHooks } from "@/hooks/use-entries";
import { useIntegrationsHooks } from "@/hooks/use-integrations";
import { useAppSettings } from "@/hooks/use-app-settings";
import { useToast } from "@/hooks/use-toast";
import { ToastAction } from "@/components/ui/toast";
import { getGetMyJiraTicketsQueryKey, useGenerateStandup, useGenerateWeeklySummary, useGetJiraTransitions, useTransitionJiraIssue } from "@workspace/api-client-react/src/generated/api";
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent,
  DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import type { WeeklySummaryResult } from "@workspace/api-client-react/src/generated/api.schemas";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { BulkImportModal } from "@/components/bulk-import-modal";
import { DraftDayModal } from "@/components/draft-day-modal";
import { DayRibbon, MonthStrip } from "@/components/day-glance";
import { TICKET_COLORS } from "@/lib/ticket-colors";
import { jiraKey, ticketColors, unloggedSlots, type Slot, formatMinutes, toMinutes } from "@/lib/day-view";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useSpunmeter } from "@/hooks/use-spunmeter";
import { BasecampSyncModal } from "@/components/basecamp-sync-modal";
import {
  ChevronLeft, ChevronRight, Plus, Calendar, Clock, Edit2, Trash,
  Send, Search, ChevronsRight, GitCommit,
  Copy, Check, FastForward, PanelRightClose, PanelRightOpen,
  Activity, Mic2, Loader2, FileText, RefreshCw, CalendarRange, ArrowRightLeft, MoreHorizontal,
  Circle, PlusCircle
} from "lucide-react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { TimeEntry, JiraTicketDetail, CreateTimeEntryInput, UpdateTimeEntryInput } from "@workspace/api-client-react/src/generated/api.schemas";

// Drag-and-drop imports from @dnd-kit

// ─────────────────────────────────────────────────────────
// MoveTicketMenu — moves the entry's Jira ticket to a new status without
// tab-switching to Jira. Transitions loaded lazily on open. Writes to an
// external system, so it always shows an explicit result (never silent).
// ─────────────────────────────────────────────────────────

function MoveTicketMenu({ ticketId }: { ticketId: string }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const { data, isLoading, isError } = useGetJiraTransitions(ticketId, { query: { enabled: open } });
  const { mutate: transition, isPending } = useTransitionJiraIssue();

  const transitions = data?.transitions ?? [];

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <TooltipProvider delayDuration={200}>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" aria-label={`Move ${ticketId} in Jira`} className="h-7 w-7 text-muted-foreground hover:text-primary hover:bg-primary/10">
                <ArrowRightLeft className="w-3.5 h-3.5" />
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent side="bottom" className="text-xs">Move {ticketId} in Jira</TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel className="text-[10px] uppercase tracking-wider text-muted-foreground">
          Move {ticketId} to…
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {isLoading ? (
          <div className="flex items-center justify-center py-4 text-muted-foreground">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          </div>
        ) : isError ? (
          <p className="text-xs text-destructive px-2 py-2">Couldn't load transitions for {ticketId}.</p>
        ) : transitions.length === 0 ? (
          <p className="text-xs text-muted-foreground px-2 py-2">No transitions available.</p>
        ) : (
          transitions.map(t => (
            <DropdownMenuItem
              key={t.id}
              disabled={isPending}
              onClick={() => {
                transition(
                  { key: ticketId, data: { transitionId: t.id } },
                  {
                    onSuccess: () => {
                      toast({ title: `${ticketId} moved`, description: `Now: ${t.toStatus}` });
                      queryClient.invalidateQueries({ queryKey: getGetMyJiraTicketsQueryKey() });
                      setOpen(false);
                    },
                    onError: (err: any) => {
                      toast({ title: "Move failed", description: err?.data?.error || err?.message, variant: "destructive" });
                    },
                  }
                );
              }}
              className="text-xs cursor-pointer"
            >
              {t.name}
              <span className="ml-auto text-muted-foreground">{t.toStatus}</span>
            </DropdownMenuItem>
          ))
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// ─────────────────────────────────────────────────────────
// Ticket badge colors — deterministic hash on the ticket prefix, so the same
// project reads as the same color every time without a lookup table to maintain.
// ─────────────────────────────────────────────────────────

function ticketColorIndex(ticketId: string): number {
  const prefix = ticketId.split("-")[0] || ticketId;
  let hash = 0;
  for (let i = 0; i < prefix.length; i++) hash = (hash + prefix.charCodeAt(i)) % TICKET_COLORS.length;
  return hash;
}
const ticketIconColor = (ticketId: string) => TICKET_COLORS[ticketColorIndex(ticketId)].icon;

// ─────────────────────────────────────────────────────────
// EntryCard — a single time log card, laid out on a
// vertical timeline (time column + dot + card) to match the Stitch mock.
// ─────────────────────────────────────────────────────────

interface EntryCardProps {
  entry: TimeEntry;
  onEdit: (e: TimeEntry) => void;
  onDelete: (id: number) => void;
  /** Called with end time of this entry — used by "Continue" button on last card */
  onContinue: (endTime: string) => void;
  isLast: boolean;
  /** Palette index shared with the entry's block in the day ribbon */
  color: number;
}

function EntryCard({ entry, onEdit, onDelete, onContinue, isLast, color }: EntryCardProps) {
  const label = useTicketLabel();
  const spunmeter = useSpunmeter().data?.configured;
  const jira = useJiraUrl();
  const isSprintItem = useIsSprintItem();
  const found = jiraKey(entry.ticketId);
  const key = found && !isSprintItem(found) ? found : undefined;

  return (
    <div className="group flex gap-3 relative z-10 animate-in fade-in slide-in-from-top-1 duration-300">
      {/* Time column */}
      <div className="w-14 sm:w-16 shrink-0 flex flex-col items-end pt-3 font-mono text-[11px] text-muted-foreground">
        <span>{entry.startTime}</span>
        <span>{entry.endTime}</span>
      </div>

      {/* Timeline dot */}
      <div className="flex flex-col items-center mt-3 shrink-0">
        <div className="w-3 h-3 rounded-full bg-background border-2 border-border group-hover:border-primary transition-colors" />
      </div>

      {/* Card: a click anywhere but a control edits it */}
      <div
        onClick={e => { if (!(e.target as HTMLElement).closest("button, a, [role=menu], [role=menuitem]") && !window.getSelection()?.toString()) onEdit(entry); }}
        className="flex-1 min-w-0 bg-card border border-border rounded-xl p-4 cursor-pointer transition-colors hover:border-primary/40"
      >
        <div className="flex items-center justify-between gap-2 mb-2">
          <div className="flex items-center gap-2 min-w-0 flex-wrap">
            <span className="flex items-center gap-2 font-mono text-xs font-semibold text-foreground shrink-0">
              <span aria-hidden className={`w-2.5 h-2.5 rounded-sm ${TICKET_COLORS[color].fill}`} />
              {jira && key ? (
                <a href={`${jira}/browse/${key}`} target="_blank" rel="noreferrer" className="hover:text-primary hover:underline">{entry.ticketId}</a>
              ) : entry.ticketId}
            </span>
            {label(entry.ticketId) && <span className="rounded border border-border px-1.5 py-px font-sans text-[10px] font-medium text-muted-foreground shrink-0">{label(entry.ticketId)}</span>}
          </div>

          {/* Duration pill — replaced by action icons on hover (hover-only, so hidden
              on touch/mobile where they'd otherwise sit invisible but still take up
              row width and push the duration pill off-screen) */}
          <div className="shrink-0 flex items-center gap-1">
            <div className="flex items-center gap-1 opacity-60 group-hover:opacity-100 focus-within:opacity-100 transition-opacity duration-200">
              {isLast && (
                <TooltipProvider delayDuration={200}>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        variant="ghost" size="icon"
                        aria-label={`Continue from ${entry.endTime}`}
                        onClick={() => onContinue(entry.endTime)}
                        className="h-7 w-7 text-primary/70 hover:text-primary hover:bg-primary/10"
                      >
                        <FastForward className="w-3.5 h-3.5" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="bottom" className="text-xs">Continue from {entry.endTime}</TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              )}
              {key && <MoveTicketMenu ticketId={key} />}
              <Button variant="ghost" size="icon" aria-label="Edit entry" onClick={() => onEdit(entry)} className="h-7 w-7 text-muted-foreground hover:text-foreground hover:bg-accent/40">
                <Edit2 className="w-3.5 h-3.5" />
              </Button>
              <Button variant="ghost" size="icon" aria-label="Delete entry" onClick={() => onDelete(entry.id)} className="h-7 w-7 text-red-500/70 dark:text-red-400/60 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-500/10">
                <Trash className="w-3.5 h-3.5" />
              </Button>
            </div>
            <span className="font-mono text-[12px] text-muted-foreground bg-muted/50 px-2 py-1 rounded">
              {entry.durationHours.toFixed(2)}h
            </span>
          </div>
        </div>

        <p className="text-sm text-foreground/90 leading-relaxed line-clamp-2 mb-3">{entry.description}</p>

        <div className="flex items-center gap-2">
          {[["Basecamp", entry.basecampSynced], ...(spunmeter ? [["SpunMeter", entry.spunmeterSynced]] : [])].map(([name, done]) => (
            <span key={String(name)} className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <span aria-hidden className={`w-1.5 h-1.5 rounded-full ${done ? "bg-emerald-500" : "bg-amber-500"}`} />
              {done ? `In ${name}` : `Not in ${name}`}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────
// GapRow — unlogged time between entries. Previously the only way to notice a
// gap was the end-of-day validator; this surfaces it while it's still cheap to fix.
// ─────────────────────────────────────────────────────────

function GapRow({ startTime, endTime, minutes, onLog }: { startTime: string; endTime: string; minutes: number; onLog: () => void }) {
  const label = minutes >= 60 ? `${(minutes / 60).toFixed(1)}h` : `${minutes}m`;
  return (
    <div className="flex gap-3 relative z-10">
      <div className="w-14 sm:w-16 shrink-0" />
      <div className="flex flex-col items-center py-1 shrink-0">
        <span className="w-px h-full border-l border-dashed border-border" />
      </div>
      <button
        type="button"
        onClick={onLog}
        className="flex-1 min-w-0 flex items-center gap-2.5 py-2.5 px-4 rounded-xl border border-dashed border-border hover:border-primary/40 hover:bg-primary/5 transition-colors text-left group/gap"
      >
        <Clock className="w-3.5 h-3.5 text-muted-foreground/60 shrink-0" />
        <span className="text-xs text-muted-foreground italic flex-1">{minutes >= 60 ? label : `${label}`} unlogged ({startTime}–{endTime})</span>
        <span className="text-[11px] text-primary opacity-0 group-hover/gap:opacity-100 transition-opacity flex items-center gap-1 shrink-0">
          <Plus className="w-3 h-3" /> Log this
        </span>
      </button>
    </div>
  );
}

// ─────────────────────────────────────────────────────────
// Main DailyLog page
// ─────────────────────────────────────────────────────────

/** The day last looked at, when it wasn't today. */
let lastDay: Date | undefined;
function dayAsked(search: string): Date | undefined {
  const value = new URLSearchParams(search).get("date");
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const date = parseISO(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

export default function DailyLog() {
  const { toast } = useToast();
  const [currentDate, setCurrentDate] = useState<Date>(() => dayAsked(window.location.search) ?? lastDay ?? new Date());
  useEffect(() => { lastDay = dateFnsIsToday(currentDate) ? undefined : currentDate; }, [currentDate]);
  const dateStr = format(currentDate, "yyyy-MM-dd");

  const nextSpan = useRef<{ startTime: string; endTime?: string }>({ startTime: "09:00" });

  // Modal & form state
  const [isEntryModalOpen, setEntryModalOpen] = useState(false);
  const [isSubmitModalOpen, setSubmitModalOpen] = useState(false);
  const [editingEntry, setEditingEntry] = useState<TimeEntry | null>(null);
  const [prefilledTicket, setPrefilledTicket] = useState("");
  const [prefilledDesc, setPrefilledDesc] = useState("");
  /**
   * When the user clicks "Continue" on the last entry, we store that entry's
   * end time here so the new entry modal pre-fills startTime with it.
   */
  const [continuedFromTime, setContinuedFromTime] = useState<string | undefined>(undefined);
  const [prefilledEnd, setPrefilledEnd] = useState<string | undefined>(undefined);
  // Set when the last entry save failed — modal stays open, this shows why.
  const [saveError, setSaveError] = useState<string | null>(null);

  // Right panel (Quick Add) visibility — collapsible for more working space
  const [rightPanelOpen, setRightPanelOpen] = useState(true);
  // Mobile Quick Add sheet (visible only on screens < md)
  const [mobileQuickAddOpen, setMobileQuickAddOpen] = useState(false);

  // Jira search
  const [dismissed, setDismissed] = useState("");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [jiraSearchTerm, setJiraSearchTerm] = useState("");
  const [debouncedJiraSearch] = useDebounceValue(jiraSearchTerm, 500);

  // Local reorderable entries (mirrors DB but allows drag-reorder without persisting)
  const [localEntries, setLocalEntries] = useState<TimeEntry[]>([]);

  // Standup modal
  const [standupOpen, setStandupOpen] = useState(false);
  const [standupText, setStandupText] = useState("");
  const [standupCopied, setStandupCopied] = useState(false);
  const [standupError, setStandupError] = useState<string | null>(null);
  const { mutate: generateStandup, isPending: isGeneratingStandup } = useGenerateStandup();

  // Weekly summary modal — server endpoint already existed, this UI didn't.
  const [weeklySummaryOpen, setWeeklySummaryOpen] = useState(false);
  const [weeklySummaryResult, setWeeklySummaryResult] = useState<WeeklySummaryResult | null>(null);
  const [weeklySummaryError, setWeeklySummaryError] = useState<string | null>(null);
  const [weeklySummaryCopied, setWeeklySummaryCopied] = useState(false);
  const { mutate: generateWeeklySummary, isPending: isGeneratingWeeklySummary } = useGenerateWeeklySummary();

  // Bulk import + Basecamp sync modals
  const [bulkImportOpen, setBulkImportOpen] = useState(false);
  const [bcSyncOpen, setBcSyncOpen] = useState(false);
  const [spSyncOpen, setSpSyncOpen] = useState(false);

  const [draftDayOpen, setDraftDayOpen] = useState(false);

  // Minute-granularity clock for workdayStatus below — that only ever compares
  // hour/minute, so ticking it every second 
  // would re-render the whole page 60x more often than the value can change.
  const [currentMinute, setCurrentMinute] = useState(() => new Date());
  useEffect(() => {
    let today = new Date();
    const id = setInterval(() => {
      const now = new Date();
      setCurrentMinute(now);
      if (now.toDateString() === today.toDateString()) return;
      // Left open overnight: follow "today", unless a dialog is mid-edit.
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      const previous = today.toDateString();
      today = now;
      setCurrentDate(d => (d.toDateString() === previous ? now : d));
    }, 60_000);
    return () => clearInterval(id);
  }, []);

  // Data hooks
  const { entries, isLoading: entriesLoading, isError: entriesError, refetchEntries, createEntry, updateEntry, deleteEntry, isCreating, isUpdating, submitDay, isSubmitting, submitResult } =
    useEntriesHooks(dateStr);

  const { settings: appSettings } = useAppSettings();
  // Was hardcoded 09:00-17:00 / 8h in three separate files — now one configurable source.
  const workdayStart: string = appSettings?.workdayStart || "09:00";
  const targetHours: number = appSettings?.targetHoursPerDay ?? 8;

  const {
    jiraTickets, isJiraLoading, isJiraError, refetchJira,
    myJiraTickets, isMyJiraLoading, isMyJiraError, refetchMyJira,
  } = useIntegrationsHooks(debouncedJiraSearch);

  // Typed but not asked yet counts as waiting, not as nothing found.
  const jiraWaiting = isJiraLoading || (jiraSearchTerm !== debouncedJiraSearch && jiraTickets.length === 0);

  // Keep local entries in sync when DB data refreshes — always sorted by start time
  useEffect(() => {
    if (entries) {
      setLocalEntries([...entries].sort((a, b) => a.startTime.localeCompare(b.startTime)));
    }
  }, [entries]);

  // Asked for from the command palette, here or from another page.
  const asked = new URLSearchParams(useSearch()).get("do");
  const askedDate = dayAsked(useSearch());
  const [, navigate] = useLocation();
  useEffect(() => {
    if (askedDate) setCurrentDate(askedDate);
    if (!asked && !askedDate) return;
    if (entriesLoading) return;
    if (asked === "new" && entries && localEntries.length !== entries.length) return;
    if (asked) ({
      new: () => openNewEntry(),
      dispatch: () => (localEntries.length ? setSubmitModalOpen(true) : toast({ title: "Nothing to dispatch", description: "This day has no entries." })),
      draft: () => setDraftDayOpen(true),
      import: () => setBulkImportOpen(true),
      basecamp: () => setBcSyncOpen(true),
      spunmeter: () => setSpSyncOpen(true),
    } as Record<string, () => void>)[asked]?.();
    // Used once, so leaving and coming back doesn't jump again.
    navigate("/", { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per request
  }, [asked, askedDate?.getTime(), entriesLoading, localEntries]);

  // Keyboard shortcuts (when not typing in a field) — see the "?" cheatsheet in the shell.
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      // Keys belong to whatever dialog or menu is open, not the page behind it.
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return;
      const key = e.key.toLowerCase();
      if (key === "n") {
        e.preventDefault();
        openNewEntry();
      } else if (key === "d") {
        if (localEntries.length === 0 || entriesError) return;
        e.preventDefault();
        setSubmitModalOpen(true);
      } else if (key === "t") {
        e.preventDefault();
        goToday();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        prevDay();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        nextDay();
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- openNewEntry/prevDay/nextDay/goToday are
    // stable (useCallback([]) or functional setState updaters) and declared later in this component;
    // referencing them in the closure body is safe, they just can't appear in this array (TDZ).
  }, [localEntries.length, entriesError]);

  // ── Derived state ────────────────────────────────────
  const totalHours = localEntries.reduce((s, e) => s + e.durationHours, 0);
  const isViewingToday = dateFnsIsToday(currentDate);


  // Entries interleaved with detected gaps (>=10 min) between them, starting
  // from the configured workday start — previously a gap was only ever
  // surfaced by the end-of-day validator, after it was expensive to fix.
  // The ribbon shows the same gaps, plus any time left after the last entry.
  const todayStr = format(currentMinute, "yyyy-MM-dd");
  const nowMinutes = currentMinute.getHours() * 60 + currentMinute.getMinutes();
  const slots = useMemo(
    () => unloggedSlots(localEntries, { date: dateStr, today: todayStr, nowMinutes, workdayStart, targetHours }),
    [localEntries, dateStr, todayStr, nowMinutes, workdayStart, targetHours],
  );
  const colors = useMemo(() => ticketColors(localEntries.map(e => e.ticketId), TICKET_COLORS.length), [localEntries]);

  const sent = useQuery({
    queryKey: ["/api/entries/sent", dateStr, isSubmitting],
    queryFn: async (): Promise<{ sentAt: string | null }> => (await fetch(`/api/entries/sent?date=${dateStr}`)).json(),
  });
  const sentAt = sent.data?.sentAt;
  const unlogged = slots.reduce((total, slot) => total + slot.minutes, 0);
  const remind = dateStr === todayStr && dismissed !== dateStr && sent.data && !sentAt && localEntries.length > 0 &&
    nowMinutes >= toMinutes(appSettings?.workdayEnd || "17:00");

  // The latest unlogged stretch; failing that, on from the last entry.
  const free = slots[slots.length - 1];
  const lastEnd = localEntries.map(e => e.endTime).sort().at(-1);
  nextSpan.current = free
    ? { startTime: free.startTime, endTime: free.endTime }
    : { startTime: lastEnd ?? workdayStart, endTime: undefined };

  type TimelineRow = { type: "entry"; entry: TimeEntry } | ({ type: "gap" } & Slot);
  const timelineRows: TimelineRow[] = useMemo(() => {
    const rows: TimelineRow[] = [];
    const pending = [...slots];
    for (const entry of localEntries) {
      while (pending.length && pending[0].endTime <= entry.startTime) {
        rows.push({ type: "gap", ...pending.shift()! });
      }
      rows.push({ type: "entry", entry });
    }
    // Time left after the last entry gets its own row, not only a block in the ribbon.
    rows.push(...pending.map(slot => ({ type: "gap" as const, ...slot })));
    return rows;
  }, [localEntries, slots]);


  const groupedMyTickets = useMemo(() => myJiraTickets.reduce<Record<string, JiraTicketDetail[]>>((acc, t) => {
    const cat = t.statusCategory || "To Do";
    if (!acc[cat]) acc[cat] = [];
    acc[cat].push(t);
    return acc;
  }, {}), [myJiraTickets]);

  // ── Date navigation ──────────────────────────────────
  const prevDay = () => setCurrentDate(d => subDays(d, 1));
  const nextDay = () => setCurrentDate(d => addDays(d, 1));
  const goToday = () => setCurrentDate(new Date());

  // ── Entry modal helpers ──────────────────────────────
  const openNewEntry = useCallback((ticket = "", desc = "", fromTime?: string, toTime?: string) => {
    setEditingEntry(null);
    setPrefilledTicket(ticket);
    setPrefilledDesc(desc);
    const span = fromTime ? { startTime: fromTime, endTime: toTime } : nextSpan.current;
    setContinuedFromTime(span.startTime);
    setPrefilledEnd(span.endTime);
    setSaveError(null);
    setEntryModalOpen(true);
  }, []);

  const openEditEntry = (entry: TimeEntry) => {
    setEditingEntry(entry);
    setContinuedFromTime(undefined);
    setSaveError(null);
    setEntryModalOpen(true);
  };

  // Delete is otherwise the only irreversible one-click action on the page — give it
  // an Undo. Entries already synced to Basecamp are excluded: re-creating locally
  // wouldn't restore the Basecamp link, so "undo" would be a lie for those.
  const handleDeleteEntry = async (id: number) => {
    const entry = localEntries.find(e => e.id === id);
    try {
      const { warning } = (await deleteEntry(id)) as { warning?: string };
      if (warning) {
        toast({ title: "Entry deleted here only", description: warning, variant: "destructive" });
      } else if (entry && !entry.basecampSynced && !entry.spunmeterSynced) {
        toast({
          title: "Entry deleted",
          action: (
            <ToastAction
              altText="Undo delete"
              onClick={() => {
                createEntry({
                  date: entry.date,
                  startTime: entry.startTime,
                  endTime: entry.endTime,
                  ticketId: entry.ticketId,
                  description: entry.description,
                  restore: true,
                }).catch(() => {
                  toast({ title: "Couldn't restore the entry", variant: "destructive" });
                });
              }}
            >
              Undo
            </ToastAction>
          ),
        });
      } else if (entry) {
        toast({ title: "Entry deleted", description: "Already logged elsewhere, so it can't be restored here." });
      }
    } catch {
      // deleteEntry's own onError toast already reported the failure.
    }
  };

  const [pendingDelete, setPendingDelete] = useState<TimeEntry | null>(null);

  const closeEntryModal = () => {
    setEntryModalOpen(false);
    setSaveError(null);
  };

  // Awaits the save so the modal can stay open — and the user's typed text
  // stays intact — if it fails, instead of closing unconditionally.
  const onSaveEntry = async (data: CreateTimeEntryInput | UpdateTimeEntryInput) => {
    setSaveError(null);
    try {
      if (editingEntry) {
        await updateEntry(editingEntry.id, data as UpdateTimeEntryInput);
      } else {
        await createEntry(data as CreateTimeEntryInput);
      }
      setEntryModalOpen(false);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "Failed to save entry — try again.");
    }
  };

  // ── Copy log as text ─────────────────────────────────
  const copyLogAsText = () => {
    const sortedEntries = [...localEntries].sort((a, b) => a.startTime.localeCompare(b.startTime));
    const lines = [
      `Daily Log – ${format(currentDate, "dd/MM/yyyy")}`,
      "",
      ...sortedEntries.map(e => `${e.startTime} ${e.endTime}  ${e.ticketId} – ${e.description}`),
      "",
      `Total: ${totalHours.toFixed(2)}h`,
    ];
    navigator.clipboard.writeText(lines.join("\n")).then(() => {
      toast({ title: "Log copied" });
    }, () => toast({ title: "Couldn't copy the log", variant: "destructive" }));
  };

  // ── Render ───────────────────────────────────────────
  return (
    <>
      <div className="flex h-full overflow-hidden">

        {/* ══ LEFT PANE: Entries ════════════════════════ */}
        <div className="flex-1 flex flex-col min-w-0 overflow-hidden">

          {/* ─ Header ─ */}
          <header className="relative shrink-0 border-b border-border bg-background/80 backdrop-blur-md">

            {/* ── Date Header row — date nav + Today badge (left), Total Time + Add Entry + Dispatch (right) ── */}
            <div className="h-16 pl-12 pr-3 lg:pl-4 flex items-center justify-between gap-2 xl:gap-3 min-w-0">
              <div className="flex items-center gap-3 min-w-0">
                <div className="flex items-center bg-muted/30 border border-border rounded-lg overflow-hidden shrink-0">
                  <Button
                    variant="ghost" size="icon"
                    className="h-9 w-9 text-muted-foreground hover:text-foreground rounded-none border-r border-border"
                    onClick={prevDay}
                    aria-label="Previous day"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </Button>
                  <button
                    onClick={goToday}
                    className="px-3 h-9 flex items-center gap-1.5 hover:bg-accent/40 transition-colors"
                    title="Click to jump to today"
                  >
                    <Calendar className="w-3.5 h-3.5 text-primary shrink-0" />
                    <span className="font-mono text-sm font-semibold tracking-tight hidden sm:block">
                      {format(currentDate, "dd MMM yyyy")}
                    </span>
                    <span className="font-mono text-sm font-semibold sm:hidden">
                      {format(currentDate, "dd/MM")}
                    </span>
                  </button>
                  <Button
                    variant="ghost" size="icon"
                    className="h-9 w-9 text-muted-foreground hover:text-foreground rounded-none border-l border-border"
                    onClick={nextDay}
                    aria-label="Next day"
                  >
                    <ChevronRight className="w-3.5 h-3.5" />
                  </Button>
                </div>
                {isViewingToday && (
                  <span className="hidden xl:inline-block text-primary bg-primary/10 px-2 py-1 rounded font-mono text-[10px] uppercase tracking-wider font-bold shrink-0">
                    Today
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1 xl:gap-2 shrink-0">
                <Button
                  onClick={() => openNewEntry()}
                  variant="outline"
                  className="border-border bg-transparent hover:bg-muted/30 text-foreground h-9 px-2.5 xl:px-3.5 text-xs font-medium gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span className="hidden xl:inline">Add Entry</span>
                  <span className="sr-only xl:hidden">Add Entry</span>
                </Button>
                {sentAt && (
                  <span title={`Sent ${format(parseISO(sentAt), "HH:mm")}`} className="hidden sm:inline-flex items-center gap-1 rounded-md border border-emerald-600/40 px-2 py-1 text-[11px] text-emerald-700 dark:text-emerald-400">
                    <Check className="w-3 h-3" />
                    <span className="sr-only xl:not-sr-only">Sent {format(parseISO(sentAt), "HH:mm")}</span>
                  </span>
                )}
                <Button
                  onClick={() => setSubmitModalOpen(true)}
                  disabled={localEntries.length === 0 || entriesError}
                  className="bg-primary hover:bg-primary-border text-primary-foreground h-9 px-2.5 xl:px-3.5 text-xs font-semibold gap-1.5"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Dispatch</span>
                </Button>
                <div className="flex items-center gap-0.5 shrink-0">
                {/* More actions — was 5 identically-styled unlabeled icons (6 after
                    adding weekly summary), distinguishable only by hover tooltip.
                    Consolidated into one labelled menu. */}
                <DropdownMenu>
                  <TooltipProvider delayDuration={200}>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <DropdownMenuTrigger asChild>
                          <button className="text-muted-foreground hover:text-foreground transition-colors rounded-full p-1.5 hover:bg-accent/40">
                            <MoreHorizontal className="w-4 h-4" />
                          </button>
                        </DropdownMenuTrigger>
                      </TooltipTrigger>
                      <TooltipContent className="text-xs">More actions</TooltipContent>
                    </Tooltip>
                  </TooltipProvider>
                  <DropdownMenuContent align="end" className="w-56">
                    <DropdownMenuItem
                      className="text-xs cursor-pointer gap-2"
                      disabled={localEntries.length === 0 || entriesError}
                      onClick={copyLogAsText}
                    >
                      <Copy className="w-3.5 h-3.5" />
                      Copy log as text
                    </DropdownMenuItem>
                    <DropdownMenuItem className="text-xs cursor-pointer gap-2" onClick={() => setBulkImportOpen(true)}>
                      <FileText className="w-3.5 h-3.5 text-primary text-primary" />
                      Bulk import logs
                    </DropdownMenuItem>
                    <DropdownMenuItem className="text-xs cursor-pointer gap-2" onClick={() => setDraftDayOpen(true)}>
                      <GitCommit className="w-3.5 h-3.5 text-primary text-primary" />
                      Draft my day
                    </DropdownMenuItem>
                    <DropdownMenuItem className="text-xs cursor-pointer gap-2" onClick={() => setBcSyncOpen(true)}>
                      <RefreshCw className="w-3.5 h-3.5 text-green-600 dark:text-green-400" />
                      Sync with Basecamp
                    </DropdownMenuItem>
                    <DropdownMenuItem className="text-xs cursor-pointer gap-2" onClick={() => setSpSyncOpen(true)}>
                      <RefreshCw className="w-3.5 h-3.5 text-primary" />
                      Sync with SpunMeter
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      className="text-xs cursor-pointer gap-2"
                      onClick={() => {
                        setStandupOpen(true);
                        setStandupText("");
                        setStandupError(null);
                        generateStandup(
                          { data: { date: dateStr } },
                          {
                            onSuccess: (d) => setStandupText(d.standup || ""),
                            onError: (err: any) => setStandupError(err?.message || "Couldn't generate the standup — try again."),
                          }
                        );
                      }}
                    >
                      <Mic2 className="w-3.5 h-3.5 text-primary text-primary" />
                      Generate standup
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      className="text-xs cursor-pointer gap-2"
                      onClick={() => {
                        setWeeklySummaryOpen(true);
                        setWeeklySummaryResult(null);
                        setWeeklySummaryError(null);
                        generateWeeklySummary(
                          { data: { date: dateStr } },
                          {
                            onSuccess: (d) => setWeeklySummaryResult(d),
                            onError: (err: any) =>
                              setWeeklySummaryError(err?.data?.error || err?.message || "Couldn't generate this week's summary."),
                          }
                        );
                      }}
                    >
                      <CalendarRange className="w-3.5 h-3.5 text-primary text-primary" />
                      Weekly summary
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>

                {/* Toggle right panel (md+ only — panel is hidden on mobile anyway) */}
                <TooltipProvider delayDuration={200}>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        className="text-muted-foreground hover:text-foreground transition-colors rounded-full p-1.5 hover:bg-accent/40 hidden md:flex"
                        onClick={() => setRightPanelOpen(o => !o)}
                      >
                        {rightPanelOpen
                          ? <PanelRightClose className="w-4 h-4" />
                          : <PanelRightOpen className="w-4 h-4" />}
                      </button>
                    </TooltipTrigger>
                    <TooltipContent className="text-xs">{rightPanelOpen ? "Hide panel" : "Show panel"}</TooltipContent>
                  </Tooltip>
                </TooltipProvider>
                </div>
              </div>
            </div>

          </header>

          {/* ─ Entries list ─ */}
          <ScrollArea className="flex-1">
            <div className="p-4 md:p-6 max-w-3xl mx-auto space-y-3">

              <div className="space-y-4 pb-3">
                <MonthStrip
                  date={dateStr}
                  today={todayStr}
                  targetHours={targetHours}
                  onSelect={d => setCurrentDate(parseISO(d))}
                />
                {/* Hidden on error: a failed fetch must never look like an empty day */}
                {!entriesError && (
                  <DayRibbon
                    entries={entriesLoading ? [] : localEntries}
                    slots={entriesLoading ? [] : slots}
                    colors={colors}
                    workdayStart={workdayStart}
                    targetHours={targetHours}
                    nowMinutes={dateStr === todayStr ? nowMinutes : null}
                    onEdit={openEditEntry}
                    onLog={slot => openNewEntry("", "", slot.startTime, slot.endTime)}
                  />
                )}
              </div>

              {remind && (
                <div role="status" className="flex flex-wrap items-center gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-foreground">
                  <span className="flex-1">The workday is over and today isn't sent{unlogged ? `; ${formatMinutes(unlogged)} unlogged` : ""}.</span>
                  <Button size="sm" className="h-7 text-xs" onClick={() => setSubmitModalOpen(true)}>Review and dispatch</Button>
                  <button type="button" className="text-muted-foreground hover:text-foreground" onClick={() => setDismissed(dateStr)}>Dismiss</button>
                </div>
              )}

              {/* Section header */}
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-base font-bold text-foreground tracking-tight">
                  Time Log
                  {localEntries.length > 0 && (
                    <span className="ml-2 text-xs font-normal text-muted-foreground">
                      {localEntries.length} {localEntries.length === 1 ? "entry" : "entries"}
                    </span>
                  )}
                </h2>
                <div className="flex items-center gap-2">
                  {/* Hint: keyboard shortcut */}
                  <span className="text-[10px] text-muted-foreground hidden sm:inline">
                    Press <kbd className="px-1.5 py-0.5 rounded bg-muted/30 border border-border font-mono text-[9px]">N</kbd> for new entry
                  </span>
                </div>
              </div>

              {/* Loading skeletons */}
              {entriesLoading && (
                <div className="space-y-3">
                  {[1, 2, 3].map(i => <Skeleton key={i} className="h-20 w-full bg-muted/30 rounded-xl" />)}
                </div>
              )}

              {/* Error state — a failed fetch must never look like an empty day */}
              {!entriesLoading && entriesError && (
                <div className="flex flex-col items-center justify-center py-16 text-center border border-dashed border-destructive/30 rounded-2xl bg-destructive/5">
                  <div className="w-14 h-14 rounded-2xl bg-destructive/10 border border-destructive/20 flex items-center justify-center mb-4">
                    <Activity className="w-6 h-6 text-destructive" />
                  </div>
                  <h3 className="text-base font-semibold text-foreground mb-1">Couldn't load {format(currentDate, "d MMM")}</h3>
                  <p className="text-sm text-muted-foreground max-w-xs mb-5">
                    The entries for this day failed to load. This isn't an empty day — try again.
                  </p>
                  <Button onClick={() => refetchEntries()} size="sm" variant="outline" className="border-border bg-muted/30 hover:bg-accent/40">
                    Retry
                  </Button>
                </div>
              )}

              {/* Empty state */}
              {!entriesLoading && !entriesError && localEntries.length === 0 && (
                <div className="flex flex-col items-center justify-center py-16 text-center border border-dashed border-border rounded-2xl bg-muted/30">
                  <div className="w-14 h-14 rounded-2xl bg-primary/10 border border-primary/20 flex items-center justify-center mb-4">
                    <Clock className="w-6 h-6 text-primary" />
                  </div>
                  <h3 className="text-base font-semibold text-foreground mb-1">No entries yet</h3>
                  <p className="text-sm text-muted-foreground max-w-xs mb-5">
                    Start by adding an entry manually, or click a ticket in the Quick Add panel.
                  </p>
                  <Button onClick={() => openNewEntry()} size="sm" className="bg-primary/20 hover:bg-primary/30 text-primary border border-primary/20">
                    <Plus className="w-4 h-4 mr-1.5" /> Add First Entry
                  </Button>
                  <div className="mt-3 flex gap-2">
                    <Button size="sm" variant="outline" onClick={() => setDraftDayOpen(true)}>
                      <GitCommit className="w-3.5 h-3.5 mr-1.5" /> Draft my day
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => setBulkImportOpen(true)}>
                      <FileText className="w-3.5 h-3.5 mr-1.5" /> Paste a log
                    </Button>
                  </div>
                </div>
              )}

              {/* Entries with drag-and-drop */}
              {!entriesLoading && !entriesError && localEntries.length > 0 && (
                    <div className="space-y-4 relative">
                      {/* Vertical line connecting timeline dots */}
                      <div className="hidden sm:block absolute left-[82px] top-4 bottom-4 w-px bg-border/60 z-0" />
                      {(() => {
                        let entryIdx = -1;
                        return timelineRows.map((row, i) => {
                          if (row.type === "gap") {
                            return (
                              <GapRow
                                key={`gap-${i}`}
                                startTime={row.startTime}
                                endTime={row.endTime}
                                minutes={row.minutes}
                                onLog={() => openNewEntry("", "", row.startTime, row.endTime)}
                              />
                            );
                          }
                          entryIdx++;
                          return (
                            <EntryCard
                              key={row.entry.id}
                              entry={row.entry}
                              onEdit={openEditEntry}
                              onDelete={(id) => setPendingDelete(localEntries.find(e => e.id === id) ?? null)}
                              onContinue={(endTime) => openNewEntry("", "", endTime)}
                              isLast={entryIdx === localEntries.length - 1}
                              color={colors[row.entry.ticketId] ?? 0}
                            />
                          );
                        });
                      })()}
                    </div>
              )}
            </div>
          </ScrollArea>
        </div>

        {/* ══ RIGHT PANE: Quick Add ═════════════════════ */}
        {/* Collapsible — toggled by the panel button in the header */}
        <div
          className={`
            border-l border-border bg-muted/30 flex-col z-10
            transition-all duration-300 ease-in-out overflow-hidden
            hidden md:flex
            ${rightPanelOpen ? "w-72 lg:w-80 opacity-100" : "w-0 opacity-0 border-l-0"}
          `}
        >
          {rightPanelOpen && (
            <>
              <div className="flex-1 flex flex-col min-h-0">
                <div className="p-4 border-b border-border bg-card shrink-0">
                  <div className="flex items-center justify-between">
                    <h3 className="font-bold text-sm text-foreground">Quick Add</h3>
                    <button
                      onClick={() => setRightPanelOpen(false)}
                      className="p-1.5 rounded-lg hover:bg-accent/40 text-muted-foreground/40 hover:text-muted-foreground transition-colors"
                      title="Collapse panel"
                    >
                      <ChevronsRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div className="flex-1 flex flex-col min-h-0">
                  {/* Search bar */}
                  <div className="px-3 py-2.5 border-b border-border shrink-0">
                    <div className="relative">
                      <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-muted-foreground" />
                      <Input
                        placeholder="Search tickets..."
                        value={jiraSearchTerm}
                        onChange={e => setJiraSearchTerm(e.target.value)}
                        className="pl-8 h-8 bg-muted/30 text-xs border-border focus-visible:ring-primary/50"
                      />
                    </div>
                  </div>

                  <ScrollArea className="flex-1 px-3 py-3">
                    {jiraSearchTerm.length > 2 ? (
                      /* ─ Search results ─ */
                      jiraWaiting ? (
                        <div className="space-y-2">
                          <Skeleton className="h-14 w-full bg-muted/30 rounded-lg" />
                          <Skeleton className="h-14 w-full bg-muted/30 rounded-lg" />
                        </div>
                      ) : isJiraError ? (
                        <IntegrationErrorPanel label="Jira search" onRetry={() => refetchJira()} />
                      ) : jiraTickets.length === 0 ? (
                        <p className="text-xs text-center text-muted-foreground pt-8">No tickets found.</p>
                      ) : (
                        <div className="space-y-1.5">
                          {jiraTickets.map(ticket => (
                            <TicketCard
                              key={ticket.key}
                              ticket={ticket}
                              onClick={() => openNewEntry(ticket.key, ticket.summary)}
                            />
                          ))}
                        </div>
                      )
                    ) : (
                      /* ─ Default: My Assigned Tickets ─ */
                      isMyJiraLoading ? (
                        <div className="space-y-2">
                          <Skeleton className="h-14 w-full bg-muted/30 rounded-lg" />
                          <Skeleton className="h-14 w-full bg-muted/30 rounded-lg" />
                          <Skeleton className="h-14 w-full bg-muted/30 rounded-lg" />
                        </div>
                      ) : isMyJiraError ? (
                        <IntegrationErrorPanel label="your Jira tickets" onRetry={() => refetchMyJira()} />
                      ) : myJiraTickets.length === 0 ? (
                        <p className="text-xs text-center text-muted-foreground pt-8">No active tickets assigned to you.</p>
                      ) : (
                        <div className="space-y-4">
                          {/* Group by actual status name — backend already excludes Done tickets.
                              Sort: "In Progress" family first, then "In Review", then "To Do" etc. */}
                          {Object.entries(
                            myJiraTickets.reduce<Record<string, typeof myJiraTickets>>((acc, t) => {
                              const s = t.status || "To Do";
                              if (!acc[s]) acc[s] = [];
                              acc[s].push(t);
                              return acc;
                            }, {})
                          )
                            .sort(([a], [b]) => {
                              const rank = (s: string) =>
                                s === "In Progress" ? 0
                                : s.includes("Review") ? 1
                                : s.includes("QA") || s.includes("Test") ? 2
                                : s === "In Development" ? 3
                                : 9;
                              return rank(a) - rank(b);
                            })
                            .map(([statusName, items]) => {
                              const dot =
                                statusName === "In Progress" ? "bg-amber-400"
                                : statusName.includes("Review") ? "bg-primary"
                                : statusName.includes("QA") || statusName.includes("Test") ? "bg-cyan-400"
                                : "bg-blue-400";
                              return (
                                <div key={statusName}>
                                  <h4 className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-1.5 flex items-center gap-1.5">
                                    <span className={`w-1.5 h-1.5 rounded-full ${dot}`} /> {statusName}
                                    <span className="ml-auto text-muted-foreground/50">{items.length}</span>
                                  </h4>
                                  <div className="space-y-1.5">
                                    {items.slice(0, expanded[statusName] ? undefined : 8).map(ticket => (
                                      <TicketCard
                                        key={ticket.key}
                                        ticket={ticket}
                                        onClick={() => openNewEntry(ticket.key, ticket.summary)}
                                      />
                                    ))}
                                  </div>
                                  {items.length > 8 && (
                                    <button type="button" className="mt-1.5 text-[11px] text-primary hover:underline"
                                      onClick={() => setExpanded(x => ({ ...x, [statusName]: !x[statusName] }))}>
                                      {expanded[statusName] ? "Show fewer" : `Show ${items.length - 8} more`}
                                    </button>
                                  )}
                                </div>
                              );
                          })}
                        </div>
                      )
                    )}
                  </ScrollArea>
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {/* ══ Modals ════════════════════════════════════════ */}
      <EntryModal
        isOpen={isEntryModalOpen}
        onClose={closeEntryModal}
        date={dateStr}
        initialData={editingEntry}
        prefilledTicket={prefilledTicket}
        prefilledDesc={prefilledDesc}
        continuedFromTime={continuedFromTime}
        prefilledEnd={prefilledEnd}
        onSave={onSaveEntry}
        isSaving={isCreating || isUpdating}
        error={saveError}
      />

      <SubmitDayModal
        isOpen={isSubmitModalOpen}
        onClose={() => setSubmitModalOpen(false)}
        date={dateStr}
        entries={localEntries}
        onSubmit={submitDay}
        isSubmitting={isSubmitting}
        submitResult={submitResult}
      />

      <AlertDialog open={!!pendingDelete} onOpenChange={open => !open && setPendingDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this entry?</AlertDialogTitle>
            <AlertDialogDescription>
              {pendingDelete && `${pendingDelete.startTime}–${pendingDelete.endTime} ${pendingDelete.ticketId}`}
              {(pendingDelete?.basecampSynced || pendingDelete?.spunmeterSynced) &&
                ". Its time entry in Basecamp or SpunMeter is removed too. One you marked as logged by hand stays there."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => pendingDelete && handleDeleteEntry(pendingDelete.id)}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* ══ Bulk Import Modal ═══════════════════════════════ */}
      <BulkImportModal isOpen={bulkImportOpen} onClose={() => setBulkImportOpen(false)} />

      <DraftDayModal isOpen={draftDayOpen} onClose={() => setDraftDayOpen(false)} date={dateStr} />

      {/* ══ Basecamp Sync Modal ═════════════════════════════ */}
      <BasecampSyncModal
        isOpen={bcSyncOpen}
        onClose={() => setBcSyncOpen(false)}
        date={dateStr}
      />

      <BasecampSyncModal
        service="spunmeter"
        isOpen={spSyncOpen}
        onClose={() => setSpSyncOpen(false)}
        date={dateStr}
      />

      {/* ══ Standup Modal ══════════════════════════════════ */}
      <Dialog open={standupOpen} onOpenChange={setStandupOpen}>
        <DialogContent className="sm:max-w-[520px] bg-popover border-border text-foreground">
          <DialogHeader>
            <DialogTitle className="text-lg font-bold tracking-tight flex items-center gap-2">
              <Mic2 className="w-4 h-4 text-primary" />
              Daily Standup
            </DialogTitle>
            <DialogDescription className="text-muted-foreground text-sm">
              Yesterday / Today / Blockers — generated from your time log.
            </DialogDescription>
          </DialogHeader>
          <div className="mt-4 space-y-3">
            {isGeneratingStandup ? (
              <div className="flex items-center justify-center py-10 gap-2 text-muted-foreground text-sm">
                <Loader2 className="w-4 h-4 animate-spin" />
                Generating standup…
              </div>
            ) : standupError ? (
              <div className="flex items-start gap-2 p-3 rounded-lg border border-destructive/30 bg-destructive/10 text-xs text-destructive">
                <span className="flex-1">{standupError}</span>
                <button
                  type="button"
                  className="underline shrink-0"
                  onClick={() => {
                    setStandupError(null);
                    generateStandup(
                      { data: { date: dateStr } },
                      {
                        onSuccess: (d) => setStandupText(d.standup || ""),
                        onError: (err: any) => setStandupError(err?.message || "Couldn't generate the standup — try again."),
                      }
                    );
                  }}
                >
                  Retry
                </button>
              </div>
            ) : (
              <Textarea
                value={standupText}
                onChange={e => setStandupText(e.target.value)}
                rows={10}
                className="bg-muted/30 border-border focus-visible:ring-primary/50 text-sm font-mono resize-none"
              />
            )}
            <div className="flex justify-end gap-2">
              <Button
                variant="outline"
                size="sm"
                className="bg-transparent border-border hover:bg-accent/40 text-xs"
                onClick={() => setStandupOpen(false)}
              >
                Close
              </Button>
              <Button
                size="sm"
                disabled={!standupText || isGeneratingStandup}
                className="bg-primary hover:bg-primary text-primary-foreground text-xs gap-1.5"
                onClick={() => {
                  navigator.clipboard.writeText(standupText).then(() => {
                    setStandupCopied(true);
                    setTimeout(() => setStandupCopied(false), 2000);
                  });
                }}
              >
                {standupCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {standupCopied ? "Copied!" : "Copy"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* ══ Weekly Summary Modal ═══════════════════════════ */}
      <Dialog open={weeklySummaryOpen} onOpenChange={setWeeklySummaryOpen}>
        <DialogContent className="sm:max-w-[560px] bg-popover border-border text-foreground">
          <DialogHeader>
            <DialogTitle className="text-lg font-bold tracking-tight flex items-center gap-2">
              <CalendarRange className="w-4 h-4 text-primary" />
              Weekly Summary
            </DialogTitle>
            <DialogDescription className="text-muted-foreground text-sm">
              What you shipped this week, by ticket — generated from your time log.
            </DialogDescription>
          </DialogHeader>
          <div className="mt-4 space-y-3">
            {isGeneratingWeeklySummary ? (
              <div className="flex items-center justify-center py-10 gap-2 text-muted-foreground text-sm">
                <Loader2 className="w-4 h-4 animate-spin" />
                Generating summary…
              </div>
            ) : weeklySummaryError ? (
              <div className="flex flex-col items-center text-center py-8 gap-3">
                <div className="w-12 h-12 rounded-2xl bg-muted/50 border border-border flex items-center justify-center">
                  <CalendarRange className="w-5 h-5 text-muted-foreground" />
                </div>
                <p className="text-sm text-muted-foreground max-w-xs">{weeklySummaryError}</p>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setWeeklySummaryError(null);
                    generateWeeklySummary(
                      { data: { date: dateStr } },
                      {
                        onSuccess: (d) => setWeeklySummaryResult(d),
                        onError: (err: any) =>
                          setWeeklySummaryError(err?.data?.error || err?.message || "Couldn't generate this week's summary."),
                      }
                    );
                  }}
                >
                  Retry
                </Button>
              </div>
            ) : weeklySummaryResult ? (
              <>
                <div className="flex items-center justify-between text-xs text-muted-foreground border-b border-border pb-2">
                  <span>{weeklySummaryResult.weekStart} – {weeklySummaryResult.weekEnd}</span>
                  <span className="font-mono tabular-nums">{weeklySummaryResult.totalHours.toFixed(1)}h total</span>
                </div>
                <Textarea
                  value={weeklySummaryResult.summary}
                  readOnly
                  rows={8}
                  className="bg-muted/30 border-border text-sm resize-none"
                />
                {weeklySummaryResult.ticketBreakdown.length > 0 && (
                  <div className="space-y-1 max-h-32 overflow-y-auto">
                    {weeklySummaryResult.ticketBreakdown.map((t, i) => (
                      <div key={i} className="flex items-center justify-between text-xs px-2 py-1 rounded bg-muted/20">
                        <span className="font-mono text-primary">{t.ticket}</span>
                        <span className="text-muted-foreground tabular-nums">{(t.hours ?? 0).toFixed(2)}h</span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            ) : null}
            <div className="flex justify-end gap-2">
              <Button
                variant="outline"
                size="sm"
                className="bg-transparent border-border hover:bg-accent/40 text-xs"
                onClick={() => setWeeklySummaryOpen(false)}
              >
                Close
              </Button>
              <Button
                size="sm"
                disabled={!weeklySummaryResult || isGeneratingWeeklySummary}
                className="bg-primary hover:bg-primary text-primary-foreground text-xs gap-1.5"
                onClick={() => {
                  if (!weeklySummaryResult) return;
                  navigator.clipboard.writeText(weeklySummaryResult.summary).then(() => {
                    setWeeklySummaryCopied(true);
                    setTimeout(() => setWeeklySummaryCopied(false), 2000);
                  });
                }}
              >
                {weeklySummaryCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {weeklySummaryCopied ? "Copied!" : "Copy"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* ══ Mobile Quick Add FAB (hidden on md+) ═══════════ */}
      <button
        onClick={() => setMobileQuickAddOpen(true)}
        className="md:hidden fixed bottom-6 right-6 z-50 h-13 w-13 flex items-center justify-center rounded-full bg-primary shadow-lg shadow-primary/30 text-primary-foreground active:scale-95 transition-transform"
        aria-label="Open Quick Add"
      >
        <Search className="w-5 h-5" />
      </button>

      {/* ══ Mobile Quick Add Bottom Sheet ══════════════════ */}
      <Sheet open={mobileQuickAddOpen} onOpenChange={setMobileQuickAddOpen}>
        <SheetContent side="bottom" className="h-[80vh] bg-popover border-t border-border p-0 flex flex-col">
          <SheetHeader className="px-4 py-3 border-b border-border shrink-0">
            <SheetTitle className="text-sm font-semibold text-foreground/80 uppercase tracking-wider">
              Quick Add
            </SheetTitle>
          </SheetHeader>

          <div className="flex-1 flex flex-col min-h-0">
              <div className="px-3 py-2.5 border-b border-border shrink-0">
                <div className="relative">
                  <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-muted-foreground" />
                  <Input
                    placeholder="Search tickets..."
                    value={jiraSearchTerm}
                    onChange={e => setJiraSearchTerm(e.target.value)}
                    className="pl-8 h-8 bg-muted/30 text-xs border-border focus-visible:ring-primary/50"
                  />
                </div>
              </div>
              <ScrollArea className="flex-1 px-3 py-3">
                {jiraSearchTerm.length > 2 ? (
                  jiraWaiting ? (
                    <div className="space-y-2">
                      <Skeleton className="h-14 w-full bg-muted/30 rounded-lg" />
                      <Skeleton className="h-14 w-full bg-muted/30 rounded-lg" />
                    </div>
                  ) : isJiraError ? (
                    <IntegrationErrorPanel label="Jira search" onRetry={() => refetchJira()} />
                  ) : jiraTickets.length === 0 ? (
                    <p className="text-xs text-center text-muted-foreground pt-8">No tickets found.</p>
                  ) : (
                    <div className="space-y-1.5">
                      {jiraTickets.map(ticket => (
                        <TicketCard key={ticket.key} ticket={ticket} onClick={() => { openNewEntry(ticket.key, ticket.summary); setMobileQuickAddOpen(false); }} />
                      ))}
                    </div>
                  )
                ) : (
                  isMyJiraLoading ? (
                    <div className="space-y-2">
                      <Skeleton className="h-14 w-full bg-muted/30 rounded-lg" />
                      <Skeleton className="h-14 w-full bg-muted/30 rounded-lg" />
                      <Skeleton className="h-14 w-full bg-muted/30 rounded-lg" />
                    </div>
                  ) : isMyJiraError ? (
                    <IntegrationErrorPanel label="your Jira tickets" onRetry={() => refetchMyJira()} />
                  ) : myJiraTickets.length === 0 ? (
                    <p className="text-xs text-center text-muted-foreground pt-8">No active tickets assigned to you.</p>
                  ) : (
                    <div className="space-y-4">
                      {Object.entries(
                        myJiraTickets.reduce<Record<string, typeof myJiraTickets>>((acc, t) => {
                          const s = t.status || "To Do";
                          if (!acc[s]) acc[s] = [];
                          acc[s].push(t);
                          return acc;
                        }, {})
                      )
                        .sort(([a], [b]) => {
                          const rank = (s: string) =>
                            s === "In Progress" ? 0 : s.includes("Review") ? 1 : s.includes("QA") || s.includes("Test") ? 2 : s === "In Development" ? 3 : 9;
                          return rank(a) - rank(b);
                        })
                        .map(([statusName, items]) => {
                          const dot = statusName === "In Progress" ? "bg-amber-400" : statusName.includes("Review") ? "bg-primary" : statusName.includes("QA") || statusName.includes("Test") ? "bg-cyan-400" : "bg-blue-400";
                          return (
                            <div key={statusName}>
                              <h4 className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-1.5 flex items-center gap-1.5">
                                <span className={`w-1.5 h-1.5 rounded-full ${dot}`} /> {statusName}
                                <span className="ml-auto text-muted-foreground/50">{items.length}</span>
                              </h4>
                              <div className="space-y-1.5">
                                {items.slice(0, expanded[statusName] ? undefined : 8).map(ticket => (
                                  <TicketCard key={ticket.key} ticket={ticket} onClick={() => { openNewEntry(ticket.key, ticket.summary); setMobileQuickAddOpen(false); }} />
                                ))}
                              </div>
                              {items.length > 8 && (
                                <button type="button" className="mt-1.5 text-[11px] text-primary hover:underline"
                                  onClick={() => setExpanded(x => ({ ...x, [statusName]: !x[statusName] }))}>
                                  {expanded[statusName] ? "Show fewer" : `Show ${items.length - 8} more`}
                                </button>
                              )}
                            </div>
                          );
                        })}
                    </div>
                  )
                )}
              </ScrollArea>
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}

// ─────────────────────────────────────────────────────────
// TicketCard — reusable Jira ticket card for the Quick Add panel
// ─────────────────────────────────────────────────────────

function TicketCard({ ticket, onClick }: { ticket: Pick<JiraTicketDetail, "key" | "status" | "summary">; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full text-left p-2 rounded-lg hover:bg-accent/40 transition-colors flex items-start gap-3 group"
    >
      <Circle className={`w-2.5 h-2.5 mt-1.5 shrink-0 fill-current ${ticketIconColor(ticket.key)}`} />
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 mb-0.5">
          <span className={`font-mono text-[10px] font-bold ${ticketIconColor(ticket.key)}`}>{ticket.key}</span>
          {ticket.status && <span className="text-[9px] px-1.5 py-0.5 rounded bg-muted/50 text-muted-foreground shrink-0">{ticket.status}</span>}
        </div>
        <p className="text-xs text-foreground/80 line-clamp-2 leading-snug">{ticket.summary}</p>
      </div>
      <PlusCircle className="w-4 h-4 text-muted-foreground/40 opacity-0 group-hover:opacity-100 transition-opacity shrink-0 mt-0.5" />
    </button>
  );
}

// ─────────────────────────────────────────────────────────
// IntegrationErrorPanel — shown when a Jira fetch fails, so a dead
// credential reads as "can't connect", never as "you have no work".
// ─────────────────────────────────────────────────────────

function IntegrationErrorPanel({ label, onRetry }: { label: string; onRetry: () => void }) {
  return (
    <div className="mx-1 mt-2 p-3 rounded-lg border border-border bg-card text-xs space-y-2">
      <p className="flex items-center gap-1.5 font-semibold text-foreground">
        <span aria-hidden className="w-1.5 h-1.5 rounded-full bg-destructive" />
        Couldn't load {label}
      </p>
      <p className="text-muted-foreground">Check the credential in Settings → Services, then retry.</p>
      <div className="flex gap-2">
        <button type="button" onClick={onRetry} className="px-2.5 py-1 rounded-md border border-border text-foreground font-medium hover:bg-accent transition-colors">
          Retry
        </button>
        <Link href="/settings" className="px-2.5 py-1 rounded-md border border-border text-foreground font-medium hover:bg-accent transition-colors">
          Open Settings
        </Link>
      </div>
    </div>
  );
}
