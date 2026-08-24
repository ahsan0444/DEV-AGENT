/**
 * @file daily-log.tsx
 *
 * The main Daily Log page — the heart of DevAgent.
 *
 * Layout:
 *   Left pane  — time entries list with drag-to-reorder, date navigation, stats
 *   Right pane — "Quick Add" panel with Jira tickets and Bitbucket PRs/commits
 *                (collapsible so you get more space when you don't need it)
 *
 * Key interactions:
 *   - Click any Jira ticket or PR in the right pane → pre-fills a new entry form
 *   - Press [N] anywhere on the page → open a new entry modal
 *   - "Continue" button on last entry → chains start time from last entry's end
 *   - Drag entries to reorder them (local display only, not persisted)
 *   - Copy icon → copies the day's log as plain text to clipboard
 */

import { useState, useEffect, useCallback, useMemo } from "react";
import { Link } from "wouter";
import { format, addDays, subDays, isToday as dateFnsIsToday } from "date-fns";
import { useDebounceValue } from "usehooks-ts";
import { Layout, isTypingTarget } from "@/components/layout";
import { EntryModal } from "@/components/entry-modal";
import { SubmitDayModal } from "@/components/submit-day-modal";
import { useEntriesHooks } from "@/hooks/use-entries";
import { useIntegrationsHooks } from "@/hooks/use-integrations";
import { useAppSettings } from "@/hooks/use-app-settings";
import { useToast } from "@/hooks/use-toast";
import { ToastAction } from "@/components/ui/toast";
import { useGenerateStandup, useGenerateWeeklySummary, useGetJiraTransitions, useTransitionJiraIssue } from "@workspace/api-client-react/src/generated/api";
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent,
  DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import type { WeeklySummaryResult } from "@workspace/api-client-react/src/generated/api.schemas";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { BulkImportModal } from "@/components/bulk-import-modal";
import { BasecampSyncModal } from "@/components/basecamp-sync-modal";
import {
  ChevronLeft, ChevronRight, Plus, Calendar, Clock, Edit2, Trash,
  Send, GitCommit, Search, GripVertical, GitPullRequest, ChevronsRight,
  Copy, Check, FastForward, PanelRightClose, PanelRightOpen,
  Flame, TrendingUp, Activity, Mic2, Loader2, Wand2, FileText, RefreshCw, CalendarRange, ArrowRightLeft, MoreHorizontal,
  Circle, PlusCircle
} from "lucide-react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { TimeEntry, JiraTicketDetail, BitbucketPR, CreateTimeEntryInput, UpdateTimeEntryInput } from "@workspace/api-client-react/src/generated/api.schemas";

// Drag-and-drop imports from @dnd-kit
import {
  DndContext, closestCenter, KeyboardSensor, PointerSensor,
  useSensor, useSensors, DragEndEvent
} from "@dnd-kit/core";
import {
  arrayMove, SortableContext, sortableKeyboardCoordinates,
  verticalListSortingStrategy, useSortable
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";

// ─────────────────────────────────────────────────────────
// MoveTicketMenu — moves the entry's Jira ticket to a new status without
// tab-switching to Jira. Transitions loaded lazily on open. Writes to an
// external system, so it always shows an explicit result (never silent).
// ─────────────────────────────────────────────────────────

function MoveTicketMenu({ ticketId }: { ticketId: string }) {
  const { toast } = useToast();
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
              <Button variant="ghost" size="icon" className="h-7 w-7 text-muted-foreground hover:text-primary hover:bg-primary/10">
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
                      setOpen(false);
                    },
                    onError: (err: any) => {
                      toast({ title: "Move failed", description: err?.response?.data?.error || err?.message, variant: "destructive" });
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

const TICKET_BADGE_PALETTE = [
  "bg-purple-500/10 text-purple-600 dark:text-purple-300 border-purple-500/25",
  "bg-blue-500/10 text-blue-600 dark:text-blue-300 border-blue-500/25",
  "bg-amber-500/10 text-amber-600 dark:text-amber-300 border-amber-500/25",
  "bg-emerald-500/10 text-emerald-600 dark:text-emerald-300 border-emerald-500/25",
  "bg-pink-500/10 text-pink-600 dark:text-pink-300 border-pink-500/25",
  "bg-cyan-500/10 text-cyan-600 dark:text-cyan-300 border-cyan-500/25",
];
const TICKET_ICON_COLORS = [
  "text-purple-500 dark:text-purple-400",
  "text-blue-500 dark:text-blue-400",
  "text-amber-500 dark:text-amber-400",
  "text-emerald-500 dark:text-emerald-400",
  "text-pink-500 dark:text-pink-400",
  "text-cyan-500 dark:text-cyan-400",
];

function ticketColorIndex(ticketId: string): number {
  const prefix = ticketId.split("-")[0] || ticketId;
  let hash = 0;
  for (let i = 0; i < prefix.length; i++) hash = (hash + prefix.charCodeAt(i)) % TICKET_BADGE_PALETTE.length;
  return hash;
}
const ticketBadgeStyle = (ticketId: string) => TICKET_BADGE_PALETTE[ticketColorIndex(ticketId)];
const ticketIconColor = (ticketId: string) => TICKET_ICON_COLORS[ticketColorIndex(ticketId)];

// ─────────────────────────────────────────────────────────
// SortableEntryCard — a single draggable time log card, laid out on a
// vertical timeline (time column + dot + card) to match the Stitch mock.
// ─────────────────────────────────────────────────────────

interface SortableEntryCardProps {
  entry: TimeEntry;
  onEdit: (e: TimeEntry) => void;
  onDelete: (id: number) => void;
  /** Called with end time of this entry — used by "Continue" button on last card */
  onContinue: (endTime: string) => void;
  isLast: boolean;
}

function SortableEntryCard({ entry, onEdit, onDelete, onContinue, isLast }: SortableEntryCardProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: entry.id.toString(),
  });

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`group flex gap-3 relative z-10 animate-in fade-in slide-in-from-top-1 duration-300 ${isDragging ? "opacity-80 z-50" : ""}`}
    >
      {/* Time column */}
      <div className="w-14 sm:w-16 shrink-0 flex flex-col items-end pt-3 font-mono text-[11px] text-muted-foreground">
        <span>{entry.startTime}</span>
        <span className="opacity-50">{entry.endTime}</span>
      </div>

      {/* Timeline dot — becomes a drag handle on hover */}
      <div
        {...attributes}
        {...listeners}
        className="flex flex-col items-center mt-3 shrink-0 cursor-grab active:cursor-grabbing"
        title="Drag to reorder"
      >
        <div
          className={`w-3 h-3 rounded-full bg-background border-2 flex items-center justify-center transition-colors ${
            isDragging ? "border-primary" : "border-primary/60 group-hover:border-primary"
          }`}
        >
          <GripVertical className="w-3 h-3 -ml-[3px] text-muted-foreground/0 group-hover:text-muted-foreground/70 transition-colors" />
        </div>
      </div>

      {/* Card */}
      <div
        className={`flex-1 min-w-0 bg-card border rounded-xl p-4 transition-all duration-200 ${
          isDragging ? "shadow-xl border-primary/60 scale-[1.01]" : "border-border hover-lift hover:border-primary/30"
        }`}
      >
        <div className="flex items-center justify-between gap-2 mb-2">
          <div className="flex items-center gap-2 min-w-0 flex-wrap">
            <Badge variant="outline" className={`font-mono text-[11px] shrink-0 ${ticketBadgeStyle(entry.ticketId)}`}>
              {entry.ticketId}
            </Badge>
          </div>

          {/* Duration pill — replaced by action icons on hover (hover-only, so hidden
              on touch/mobile where they'd otherwise sit invisible but still take up
              row width and push the duration pill off-screen) */}
          <div className="shrink-0 flex items-center gap-1">
            <div className="hidden sm:flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity duration-200">
              {isLast && (
                <TooltipProvider delayDuration={200}>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        variant="ghost" size="icon"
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
              <MoveTicketMenu ticketId={entry.ticketId} />
              <Button variant="ghost" size="icon" onClick={() => onEdit(entry)} className="h-7 w-7 text-muted-foreground hover:text-foreground hover:bg-accent/40">
                <Edit2 className="w-3.5 h-3.5" />
              </Button>
              <Button variant="ghost" size="icon" onClick={() => onDelete(entry.id)} className="h-7 w-7 text-red-500/70 dark:text-red-400/60 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-500/10">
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
          {entry.basecampSynced ? (
            <span className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded text-[10px] uppercase font-bold tracking-wider">
              <Check className="w-3 h-3" /> Synced
            </span>
          ) : (
            <span className="flex items-center gap-1 text-amber-600 dark:text-amber-400 bg-amber-500/10 px-2 py-0.5 rounded text-[10px] uppercase font-bold tracking-wider">
              <RefreshCw className="w-3 h-3" /> Pending Sync
            </span>
          )}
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

// Ticks its own 1s interval in isolation, so the whole page doesn't
// re-render every second just to update this one string.
function LiveClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  return <>{format(now, "HH:mm:ss")}</>;
}

export default function DailyLog() {
  const { toast } = useToast();
  const [currentDate, setCurrentDate] = useState<Date>(new Date());
  const dateStr = format(currentDate, "yyyy-MM-dd");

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
  // Set when the last entry save failed — modal stays open, this shows why.
  const [saveError, setSaveError] = useState<string | null>(null);
  // "Suggest all" (Bitbucket commits → entries) is a real batch create, not a
  // loop of modal-opens — see onSuggestAllCommits below.
  const [isSuggestingAll, setIsSuggestingAll] = useState(false);

  // Right panel (Quick Add) visibility — collapsible for more working space
  const [rightPanelOpen, setRightPanelOpen] = useState(true);
  // Mobile Quick Add sheet (visible only on screens < md)
  const [mobileQuickAddOpen, setMobileQuickAddOpen] = useState(false);

  // Jira search
  const [jiraSearchTerm, setJiraSearchTerm] = useState("");
  const [debouncedJiraSearch] = useDebounceValue(jiraSearchTerm, 500);

  // Local reorderable entries (mirrors DB but allows drag-reorder without persisting)
  const [localEntries, setLocalEntries] = useState<TimeEntry[]>([]);

  // Bitbucket sub-tab (desktop right panel)
  const [bitbucketTab, setBitbucketTab] = useState<"prs" | "commits">("prs");
  // Bitbucket sub-tab (mobile bottom sheet — independent state)
  const [mobileBitbucketTab, setMobileBitbucketTab] = useState<"prs" | "commits">("prs");

  // Copy-to-clipboard feedback
  const [copied, setCopied] = useState(false);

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

  // Minute-granularity clock for workdayStatus below — that only ever compares
  // hour/minute, so ticking it every second (like the header's LiveClock)
  // would re-render the whole page 60x more often than the value can change.
  const [currentMinute, setCurrentMinute] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setCurrentMinute(new Date()), 60_000);
    return () => clearInterval(id);
  }, []);

  // Data hooks
  const { entries, isLoading: entriesLoading, isError: entriesError, refetchEntries, createEntry, updateEntry, deleteEntry, isCreating, isUpdating, submitDay, isSubmitting, submitResult } =
    useEntriesHooks(dateStr);

  const { settings: appSettings } = useAppSettings();
  // Was hardcoded 09:00-17:00 / 8h in three separate files — now one configurable source.
  const workdayStart: string = appSettings?.workdayStart || "09:00";
  const targetHours: number = appSettings?.targetHoursPerDay ?? 8;
  const workdayStartHour = parseInt(workdayStart.split(":")[0], 10) + parseInt(workdayStart.split(":")[1], 10) / 60;

  const {
    jiraTickets, isJiraLoading, isJiraError, refetchJira,
    myJiraTickets, isMyJiraLoading, isMyJiraError, refetchMyJira,
    bitbucketCommits, isBitbucketLoading, isBitbucketError, refetchBitbucketCommits,
    myBitbucketPRs, bitbucketPRFetchErrors, isMyBitbucketPRsLoading, isMyBitbucketPRsError,
  } = useIntegrationsHooks(dateStr, debouncedJiraSearch);

  // Keep local entries in sync when DB data refreshes — always sorted by start time
  useEffect(() => {
    if (entries) {
      setLocalEntries([...entries].sort((a, b) => a.startTime.localeCompare(b.startTime)));
    }
  }, [entries]);

  // Keyboard shortcuts (when not typing in a field) — see the "?" cheatsheet in the shell.
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;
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

  /** 0–100 percent of the configured workday target */
  const workdayProgress = Math.min((totalHours / targetHours) * 100, 100);

  /**
   * Status label shown in the header.
   * When viewing today: compare hours logged to "expected" by this hour,
   * using the configurable workday start + target from Settings.
   */
  const workdayStatus: { label: string; color: string; Icon: typeof Activity } | null = (() => {
    if (!isViewingToday || localEntries.length === 0) return null;
    if (totalHours >= targetHours) return { label: "Crushing it!", color: "text-green-500 dark:text-green-400", Icon: Flame };
    const now = currentMinute;
    const hourOfDay = now.getHours() + now.getMinutes() / 60;
    const expectedHours = Math.max(0, Math.min(targetHours, hourOfDay - workdayStartHour));
    if (expectedHours <= 0) return null;
    const ratio = totalHours / expectedHours;
    if (ratio >= 0.9) return { label: "On track", color: "text-primary", Icon: TrendingUp };
    return { label: "Behind", color: "text-amber-600 dark:text-amber-400", Icon: Activity };
  })();

  // Entries interleaved with detected gaps (>=10 min) between them, starting
  // from the configured workday start — previously a gap was only ever
  // surfaced by the end-of-day validator, after it was expensive to fix.
  type TimelineRow =
    | { type: "entry"; entry: TimeEntry }
    | { type: "gap"; startTime: string; endTime: string; minutes: number };
  const timeToMinutes = (t: string) => {
    const [h, m] = t.split(":").map(Number);
    return h * 60 + m;
  };
  const minutesToTime = (mins: number) => {
    const h = Math.floor(mins / 60) % 24;
    const m = mins % 60;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  };
  const timelineRows: TimelineRow[] = useMemo(() => {
    const rows: TimelineRow[] = [];
    let cursor = timeToMinutes(workdayStart);
    for (const entry of localEntries) {
      const startMin = timeToMinutes(entry.startTime);
      if (startMin - cursor >= 10) {
        rows.push({ type: "gap", startTime: minutesToTime(cursor), endTime: entry.startTime, minutes: startMin - cursor });
      }
      rows.push({ type: "entry", entry });
      cursor = Math.max(cursor, timeToMinutes(entry.endTime));
    }
    return rows;
  }, [localEntries, workdayStart]);

  /** Hours per unique ticket — shown in header summary */
  const hoursPerTicket = useMemo(() => localEntries.reduce<Record<string, number>>((acc, e) => {
    acc[e.ticketId] = (acc[e.ticketId] || 0) + e.durationHours;
    return acc;
  }, {}), [localEntries]);

  const groupedMyTickets = useMemo(() => myJiraTickets.reduce<Record<string, JiraTicketDetail[]>>((acc, t) => {
    const cat = t.statusCategory || "To Do";
    if (!acc[cat]) acc[cat] = [];
    acc[cat].push(t);
    return acc;
  }, {}), [myJiraTickets]);

  const groupedMyPRs = myBitbucketPRs.reduce<Record<string, BitbucketPR[]>>((acc, pr) => {
    const state = pr.state || "OPEN";
    if (!acc[state]) acc[state] = [];
    acc[state].push(pr);
    return acc;
  }, {});

  // ── Date navigation ──────────────────────────────────
  const prevDay = () => setCurrentDate(d => subDays(d, 1));
  const nextDay = () => setCurrentDate(d => addDays(d, 1));
  const goToday = () => setCurrentDate(new Date());

  // ── Entry modal helpers ──────────────────────────────
  const openNewEntry = useCallback((ticket = "", desc = "", fromTime?: string) => {
    setEditingEntry(null);
    setPrefilledTicket(ticket);
    setPrefilledDesc(desc);
    setContinuedFromTime(fromTime);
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
      await deleteEntry(id);
      if (entry && !entry.basecampSynced) {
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
        toast({ title: "Entry deleted", description: "Already synced to Basecamp — not restorable here." });
      }
    } catch {
      // deleteEntry's own onError toast already reported the failure.
    }
  };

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

  /** Adds `minutesToAdd` minutes to a HH:MM string, used to chain suggested entries. */
  const addMinutesToTime = (time: string, minutesToAdd: number): string => {
    const [h, m] = time.split(":").map(Number);
    const total = h * 60 + m + minutesToAdd;
    const newH = Math.floor(total / 60) % 24;
    const newM = total % 60;
    return `${String(newH).padStart(2, "0")}:${String(newM).padStart(2, "0")}`;
  };

  // Turns every commit for the day into its own logged entry, chained in
  // 30-minute blocks from the end of the last entry (or 09:00). Previously
  // this looped openNewEntry() per commit, which only opens a modal — React
  // batches the state writes, so it opened once, with the last commit.
  const onSuggestAllCommits = async () => {
    if (isSuggestingAll || bitbucketCommits.length === 0) return;
    setIsSuggestingAll(true);
    let cursor = localEntries.length > 0
      ? [...localEntries].sort((a, b) => a.startTime.localeCompare(b.startTime)).at(-1)!.endTime
      : "09:00";
    let created = 0;
    for (const commit of bitbucketCommits) {
      const match = commit.message.match(/\b([A-Z]+-\d+)\b/);
      const ticket = match ? match[1] : "UNSPECIFIED";
      const desc = commit.message.replace(/^[A-Z]+-\d+\s*[:\-]?\s*/i, "").trim() || commit.message;
      const startTime = cursor;
      const endTime = addMinutesToTime(startTime, 30);
      try {
        await createEntry({ date: dateStr, startTime, endTime, ticketId: ticket, description: desc });
        created += 1;
      } catch {
        // Individual failures already surface via the mutation's own error toast — keep going.
      }
      cursor = endTime;
    }
    setIsSuggestingAll(false);
    toast({
      title: created === bitbucketCommits.length ? "Entries added" : "Some entries failed",
      description: `${created} of ${bitbucketCommits.length} commits turned into entries.`,
      variant: created === bitbucketCommits.length ? undefined : "destructive",
    });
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
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  // ── DnD sensors ─────────────────────────────────────
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (active.id !== over?.id) {
      setLocalEntries(items => {
        const from = items.findIndex(i => i.id.toString() === active.id);
        const to = items.findIndex(i => i.id.toString() === over?.id);
        return arrayMove(items, from, to);
      });
    }
  };

  // ── Render ───────────────────────────────────────────
  return (
    <Layout>
      <div className="flex h-full overflow-hidden">

        {/* ══ LEFT PANE: Entries ════════════════════════ */}
        <div className="flex-1 flex flex-col min-w-0 overflow-hidden">

          {/* ─ Header ─ */}
          <header className="relative shrink-0 border-b border-border bg-background/80 backdrop-blur-md">

            {/* ── Top utility bar — slim, matches the Stitch app bar ── */}
            <div className="h-12 pl-12 pr-3 md:pl-4 flex items-center gap-2 min-w-0 border-b border-border/60">
              <div className="hidden md:flex items-center gap-2 flex-1 min-w-0 overflow-hidden">
                {/* Live clock */}
                <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-muted/30 border border-border shrink-0">
                  <Clock className="w-3 h-3 text-muted-foreground/60" />
                  <span className="font-mono text-xs text-muted-foreground tracking-widest tabular-nums">
                    <LiveClock />
                  </span>
                </div>

                {/* Workday progress — target from Settings */}
                <div className="flex items-center gap-2 px-2.5 py-1 rounded-lg bg-muted/30 border border-border shrink-0">
                  <div className="w-16 h-1.5 rounded-full bg-muted/30 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-1000 ${
                        workdayProgress >= 100
                          ? "bg-gradient-to-r from-green-400 to-emerald-500"
                          : workdayProgress >= 50
                          ? "bg-gradient-to-r from-primary to-violet-400"
                          : "bg-gradient-to-r from-primary/70 to-primary"
                      }`}
                      style={{ width: `${workdayProgress}%` }}
                    />
                  </div>
                  <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                    {totalHours.toFixed(1)}<span className="text-muted-foreground/50">/{targetHours}h</span>
                  </span>
                </div>

                {/* Status label */}
                {workdayStatus && (
                  <div className={`hidden lg:flex items-center gap-1 text-[10px] font-semibold shrink-0 ${workdayStatus.color}`}>
                    <workdayStatus.Icon className="w-3 h-3" />
                    {workdayStatus.label}
                  </div>
                )}

                {/* Per-ticket pills — in center so they overflow-hidden naturally, never push action buttons */}
                {Object.keys(hoursPerTicket).length > 0 && (
                  <div className="hidden xl:flex items-center gap-1 min-w-0 overflow-hidden">
                    {Object.entries(hoursPerTicket).slice(0, 3).map(([ticket, hours]) => (
                      <span key={ticket} className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-muted/30 border border-border text-muted-foreground flex items-center gap-1 shrink-0 max-w-[120px]">
                        <span className="truncate">{ticket}</span>
                        <span className="text-primary shrink-0">{hours.toFixed(1)}h</span>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* ── RIGHT: icon-only utility actions ── */}
              <div className="flex items-center gap-0.5 ml-auto shrink-0">
                <TooltipProvider delayDuration={200}>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        onClick={() => openNewEntry()}
                        className="text-muted-foreground hover:text-foreground transition-colors rounded-full p-1.5 hover:bg-accent/40"
                      >
                        <Plus className="w-4 h-4" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent className="text-xs">New entry <kbd className="ml-1 px-1 py-0.5 rounded bg-muted/30 font-mono text-[9px]">N</kbd></TooltipContent>
                  </Tooltip>
                </TooltipProvider>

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
                      {copied ? <Check className="w-3.5 h-3.5 text-green-600 dark:text-green-400" /> : <Copy className="w-3.5 h-3.5" />}
                      {copied ? "Copied!" : "Copy log as text"}
                    </DropdownMenuItem>
                    <DropdownMenuItem className="text-xs cursor-pointer gap-2" onClick={() => setBulkImportOpen(true)}>
                      <FileText className="w-3.5 h-3.5 text-violet-500 dark:text-violet-400" />
                      Bulk import logs
                    </DropdownMenuItem>
                    <DropdownMenuItem className="text-xs cursor-pointer gap-2" onClick={() => setBcSyncOpen(true)}>
                      <RefreshCw className="w-3.5 h-3.5 text-green-600 dark:text-green-400" />
                      Sync with Basecamp
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      className="text-xs cursor-pointer gap-2"
                      disabled={localEntries.length === 0}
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
                      <Mic2 className="w-3.5 h-3.5 text-violet-500 dark:text-violet-400" />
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
                              setWeeklySummaryError(err?.response?.data?.error || err?.message || "Couldn't generate this week's summary."),
                          }
                        );
                      }}
                    >
                      <CalendarRange className="w-3.5 h-3.5 text-violet-500 dark:text-violet-400" />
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

            {/* ── Date Header row — date nav + Today badge (left), Total Time + Add Entry + Dispatch (right) ── */}
            <div className="h-16 px-4 flex items-center justify-between gap-3 min-w-0">
              <div className="flex items-center gap-3 min-w-0">
                <div className="flex items-center bg-muted/30 border border-border rounded-lg overflow-hidden shrink-0">
                  <Button
                    variant="ghost" size="icon"
                    className="h-9 w-9 text-muted-foreground hover:text-foreground rounded-none border-r border-border"
                    onClick={prevDay}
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
                  >
                    <ChevronRight className="w-3.5 h-3.5" />
                  </Button>
                </div>
                {isViewingToday && (
                  <span className="hidden sm:inline-block text-primary bg-primary/10 px-2 py-1 rounded font-mono text-[10px] uppercase tracking-wider font-bold shrink-0">
                    Today
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2 sm:gap-4 shrink-0">
                <div className="hidden sm:flex flex-col items-end">
                  <span className="text-muted-foreground text-[10px] uppercase tracking-wide">Total Time</span>
                  <span className="font-mono text-sm font-bold text-primary tabular-nums">{totalHours.toFixed(2)}h</span>
                </div>
                <Button
                  onClick={() => openNewEntry()}
                  variant="outline"
                  className="border-border bg-transparent hover:bg-muted/30 text-foreground h-9 px-2.5 sm:px-3.5 text-xs font-medium gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5 sm:hidden" />
                  <span className="hidden sm:inline">Add Entry</span>
                </Button>
                <Button
                  onClick={() => setSubmitModalOpen(true)}
                  disabled={localEntries.length === 0 || entriesError}
                  className="bg-primary hover:bg-primary-border text-white h-9 px-3.5 text-xs font-semibold gap-1.5"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Dispatch</span>
                </Button>
              </div>
            </div>

            {/* ── Progress bar — bottom of header (8h workday tracker) ── */}
            <div className="absolute bottom-0 left-0 right-0 h-[2px] bg-muted/30">
              <div
                className={`h-full transition-all duration-1000 ease-out ${
                  workdayProgress >= 100
                    ? "bg-gradient-to-r from-green-400 to-emerald-500 shadow-[0_0_8px_rgba(74,222,128,0.5)]"
                    : "bg-gradient-to-r from-primary/80 to-violet-400"
                }`}
                style={{ width: `${workdayProgress}%` }}
              />
            </div>
          </header>

          {/* ─ Entries list ─ */}
          <ScrollArea className="flex-1">
            <div className="p-4 md:p-6 max-w-3xl mx-auto space-y-3">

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
                  <Button
                    onClick={() => openNewEntry()}
                    variant="outline"
                    size="sm"
                    className="border-border bg-muted/30 hover:bg-accent/40 text-foreground h-8 text-xs"
                  >
                    <Plus className="w-3.5 h-3.5 mr-1" /> Add Entry
                  </Button>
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
                </div>
              )}

              {/* Entries with drag-and-drop */}
              {!entriesLoading && !entriesError && localEntries.length > 0 && (
                <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
                  <SortableContext items={localEntries.map(e => e.id.toString())} strategy={verticalListSortingStrategy}>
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
                                onLog={() => openNewEntry("", "", row.startTime)}
                              />
                            );
                          }
                          entryIdx++;
                          return (
                            <SortableEntryCard
                              key={row.entry.id}
                              entry={row.entry}
                              onEdit={openEditEntry}
                              onDelete={handleDeleteEntry}
                              onContinue={(endTime) => openNewEntry("", "", endTime)}
                              isLast={entryIdx === localEntries.length - 1}
                            />
                          );
                        });
                      })()}
                    </div>
                  </SortableContext>
                </DndContext>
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
              <Tabs defaultValue="jira" className="flex-1 flex flex-col min-h-0">
                {/* Panel header — title + segmented control share the Tabs root below
                    so the control actually drives which TabsContent is shown. */}
                <div className="p-4 border-b border-border bg-card shrink-0">
                  <div className="flex items-center justify-between mb-3">
                    <h3 className="font-bold text-sm text-foreground">Quick Add</h3>
                    <button
                      onClick={() => setRightPanelOpen(false)}
                      className="p-1.5 rounded-lg hover:bg-accent/40 text-muted-foreground/40 hover:text-muted-foreground transition-colors"
                      title="Collapse panel"
                    >
                      <ChevronsRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <TabsList className="w-full bg-muted/50 border border-border p-1 h-9 rounded-lg">
                    <TabsTrigger value="jira" className="flex-1 text-xs h-7 rounded-md data-[state=active]:bg-card data-[state=active]:shadow-sm data-[state=active]:text-foreground text-muted-foreground">
                      Jira
                    </TabsTrigger>
                    <TabsTrigger value="bitbucket" className="flex-1 text-xs h-7 rounded-md data-[state=active]:bg-card data-[state=active]:shadow-sm data-[state=active]:text-foreground text-muted-foreground">
                      Bitbucket
                    </TabsTrigger>
                  </TabsList>
                </div>

                {/* ── Jira tab ── */}
                <TabsContent value="jira" className="flex-1 flex flex-col min-h-0 m-0">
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
                      isJiraLoading ? (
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
                                : statusName.includes("Review") ? "bg-purple-400"
                                : statusName.includes("QA") || statusName.includes("Test") ? "bg-cyan-400"
                                : "bg-blue-400";
                              return (
                                <div key={statusName}>
                                  <h4 className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-1.5 flex items-center gap-1.5">
                                    <span className={`w-1.5 h-1.5 rounded-full ${dot}`} /> {statusName}
                                    <span className="ml-auto text-muted-foreground/50">{items.length}</span>
                                  </h4>
                                  <div className="space-y-1.5">
                                    {items.slice(0, 8).map(ticket => (
                                      <TicketCard
                                        key={ticket.key}
                                        ticket={ticket}
                                        onClick={() => openNewEntry(ticket.key, ticket.summary)}
                                      />
                                    ))}
                                  </div>
                                </div>
                              );
                          })}
                        </div>
                      )
                    )}
                  </ScrollArea>
                </TabsContent>

                {/* ── Bitbucket tab ── */}
                <TabsContent value="bitbucket" className="flex-1 flex flex-col min-h-0 m-0">
                  {/* Sub-tabs: My PRs / Commits */}
                  <div className="px-3 py-2 border-b border-border shrink-0">
                    <div className="flex rounded-lg overflow-hidden border border-border text-[11px]">
                      {(["prs", "commits"] as const).map(tab => (
                        <button
                          key={tab}
                          onClick={() => setBitbucketTab(tab)}
                          className={`flex-1 py-1 transition-colors ${
                            bitbucketTab === tab
                              ? "bg-blue-600/20 text-blue-400 font-semibold"
                              : "text-muted-foreground hover:text-foreground hover:bg-accent/40"
                          }`}
                        >
                          {tab === "prs" ? "My PRs" : "Commits"}
                        </button>
                      ))}
                    </div>
                  </div>

                  <ScrollArea className="flex-1 px-3 py-3">
                    {bitbucketTab === "prs" ? (
                      /* ─ PRs view ─ */
                      isMyBitbucketPRsLoading ? (
                        <div className="space-y-2">
                          <Skeleton className="h-16 w-full bg-muted/30 rounded-lg" />
                          <Skeleton className="h-16 w-full bg-muted/30 rounded-lg" />
                        </div>
                      ) : isMyBitbucketPRsError ? (
                        <div className="mx-1 mt-4 p-3 rounded-lg border border-red-500/20 bg-red-500/10 text-xs text-red-400">
                          <p className="font-semibold mb-1">Could not load PRs</p>
                          <p className="text-red-400/80">Check your Bitbucket App Password has <strong>Pull requests: Read</strong> scope.</p>
                        </div>
                      ) : myBitbucketPRs.length === 0 && bitbucketPRFetchErrors.length === 0 ? (
                        <p className="text-xs text-center text-muted-foreground pt-8">No recent pull requests.</p>
                      ) : (
                        <div className="space-y-4">
                          {bitbucketPRFetchErrors.length > 0 && (
                            <div className="p-2.5 rounded-lg border border-amber-500/20 bg-amber-500/10 text-[10px] text-amber-400">
                              Some PR states failed to load. Check Bitbucket App Password scopes.
                            </div>
                          )}
                          {(["OPEN", "MERGED", "DECLINED"] as const).map(state => {
                            const items = (groupedMyPRs[state] || []).slice(0, 5);
                            if (!items.length) return null;
                            const stateStyle = state === "OPEN"
                              ? "text-green-400 border-green-500/30 bg-green-500/10"
                              : state === "DECLINED"
                              ? "text-red-400 border-red-500/30 bg-red-500/10"
                              : "text-muted-foreground border-border bg-muted/30";
                            return (
                              <div key={state}>
                                <h4 className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-1.5 flex items-center gap-1.5">
                                  <GitPullRequest className="w-3 h-3" />
                                  {state}
                                  <span className="ml-auto text-muted-foreground/50">{items.length}</span>
                                </h4>
                                <div className="space-y-1.5">
                                  {items.map(pr => (
                                    <div
                                      key={pr.id}
                                      onClick={() => openNewEntry("", `PR #${pr.id}: ${pr.title}`)}
                                      className="p-2.5 rounded-lg border border-border bg-muted/30 hover:bg-blue-600/10 hover:border-blue-600/20 cursor-pointer transition-all group"
                                    >
                                      <div className="flex justify-between items-center mb-1 gap-2">
                                        <span className="font-mono text-[11px] text-blue-400 font-bold">#{pr.id}</span>
                                        <Badge variant="outline" className={`text-[9px] px-1 h-4 border ${stateStyle}`}>{pr.state}</Badge>
                                      </div>
                                      <p className="text-xs text-foreground/90 line-clamp-2 leading-snug mb-1">{pr.title}</p>
                                      <div className="flex justify-between text-[10px] text-muted-foreground">
                                        <span className="truncate">{pr.repo}</span>
                                        {pr.sourceBranch && (
                                          <span className="font-mono shrink-0 ml-1">{pr.sourceBranch}→{pr.destBranch}</span>
                                        )}
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )
                    ) : (
                      /* ─ Commits view ─ */
                      isBitbucketLoading ? (
                        <div className="space-y-2">
                          <Skeleton className="h-14 w-full bg-muted/30 rounded-lg" />
                          <Skeleton className="h-14 w-full bg-muted/30 rounded-lg" />
                        </div>
                      ) : isBitbucketError ? (
                        <IntegrationErrorPanel label="commits" onRetry={() => refetchBitbucketCommits()} />
                      ) : bitbucketCommits.length === 0 ? (
                        <p className="text-xs text-center text-muted-foreground pt-8">No commits on {format(currentDate, "MMM d")}.</p>
                      ) : (
                        <div className="space-y-1.5">
                          <div className="flex items-center gap-2 mb-2">
                            <p className="text-[10px] text-muted-foreground flex items-center gap-1.5">
                              <GitCommit className="w-3.5 h-3.5" />
                              Commits for {format(currentDate, "MMM d")}
                            </p>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="ml-auto h-6 text-[10px] px-2 text-violet-400 hover:text-violet-300 hover:bg-violet-500/10 gap-1"
                              disabled={isSuggestingAll}
                              onClick={onSuggestAllCommits}
                            >
                              {isSuggestingAll
                                ? <Loader2 className="w-3 h-3 animate-spin" />
                                : <Wand2 className="w-3 h-3" />
                              }
                              {isSuggestingAll ? `Adding ${bitbucketCommits.length}…` : "Suggest all"}
                            </Button>
                          </div>
                          {bitbucketCommits.map(commit => (
                            <div
                              key={commit.hash}
                              className="p-2.5 rounded-lg border border-border bg-muted/30 hover:bg-accent/40 transition-colors group"
                            >
                              <div className="flex items-center gap-2 mb-0.5">
                                <code className="text-[10px] font-mono text-muted-foreground">{commit.hash}</code>
                                <span className="text-[10px] text-muted-foreground truncate">{commit.repo}</span>
                              </div>
                              <p
                                className="text-xs text-foreground/80 line-clamp-2 leading-snug cursor-pointer hover:text-foreground"
                                onClick={() => openNewEntry("", commit.message)}
                              >{commit.message}</p>
                              <button
                                onClick={() => {
                                  const match = commit.message.match(/\b([A-Z]+-\d+)\b/);
                                  const ticket = match ? match[1] : "";
                                  const desc = commit.message.replace(/^[A-Z]+-\d+\s*[:\-]?\s*/i, "").trim() || commit.message;
                                  openNewEntry(ticket, desc);
                                }}
                                className="mt-1.5 text-[9px] px-2 py-0.5 rounded-full border border-violet-500/30 bg-violet-500/10 text-violet-400 hover:bg-violet-500/20 transition-colors"
                              >
                                + Add as entry
                              </button>
                            </div>
                          ))}
                        </div>
                      )
                    )}
                  </ScrollArea>
                </TabsContent>
              </Tabs>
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

      {/* ══ Bulk Import Modal ══════════════════════════════ */}
      <BulkImportModal
        isOpen={bulkImportOpen}
        onClose={() => setBulkImportOpen(false)}
        onImported={() => {
          // Don't close here — the modal shows its own "done" summary phase
          // and closes itself (via onClose) once the user dismisses it.
          // entries will auto-refetch via react-query invalidation
        }}
      />

      {/* ══ Basecamp Sync Modal ═════════════════════════════ */}
      <BasecampSyncModal
        isOpen={bcSyncOpen}
        onClose={() => setBcSyncOpen(false)}
        date={dateStr}
      />

      {/* ══ Standup Modal ══════════════════════════════════ */}
      <Dialog open={standupOpen} onOpenChange={setStandupOpen}>
        <DialogContent className="sm:max-w-[520px] bg-popover border-border text-foreground">
          <DialogHeader>
            <DialogTitle className="text-lg font-bold tracking-tight flex items-center gap-2">
              <Mic2 className="w-4 h-4 text-violet-400" />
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
                className="bg-violet-600 hover:bg-violet-500 text-white text-xs gap-1.5"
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
              <CalendarRange className="w-4 h-4 text-violet-400" />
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
                          setWeeklySummaryError(err?.response?.data?.error || err?.message || "Couldn't generate this week's summary."),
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
                className="bg-violet-600 hover:bg-violet-500 text-white text-xs gap-1.5"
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
        className="md:hidden fixed bottom-6 right-6 z-50 h-13 w-13 flex items-center justify-center rounded-full bg-primary shadow-lg shadow-primary/30 text-white active:scale-95 transition-transform"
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

          <Tabs defaultValue="jira" className="flex-1 flex flex-col min-h-0">
            <div className="px-3 py-2.5 border-b border-border shrink-0">
              <TabsList className="w-full bg-muted/30 border border-border p-0.5 h-8">
                <TabsTrigger value="jira" className="flex-1 text-[11px] h-7 data-[state=active]:bg-primary/20 data-[state=active]:text-primary">
                  Jira
                </TabsTrigger>
                <TabsTrigger value="bitbucket" className="flex-1 text-[11px] h-7 data-[state=active]:bg-blue-600/20 data-[state=active]:text-blue-400">
                  Bitbucket
                </TabsTrigger>
              </TabsList>
            </div>

            {/* ── Mobile Jira tab ── */}
            <TabsContent value="jira" className="flex-1 flex flex-col min-h-0 m-0">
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
                  isJiraLoading ? (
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
                          const dot = statusName === "In Progress" ? "bg-amber-400" : statusName.includes("Review") ? "bg-purple-400" : statusName.includes("QA") || statusName.includes("Test") ? "bg-cyan-400" : "bg-blue-400";
                          return (
                            <div key={statusName}>
                              <h4 className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-1.5 flex items-center gap-1.5">
                                <span className={`w-1.5 h-1.5 rounded-full ${dot}`} /> {statusName}
                                <span className="ml-auto text-muted-foreground/50">{items.length}</span>
                              </h4>
                              <div className="space-y-1.5">
                                {items.slice(0, 8).map(ticket => (
                                  <TicketCard key={ticket.key} ticket={ticket} onClick={() => { openNewEntry(ticket.key, ticket.summary); setMobileQuickAddOpen(false); }} />
                                ))}
                              </div>
                            </div>
                          );
                        })}
                    </div>
                  )
                )}
              </ScrollArea>
            </TabsContent>

            {/* ── Mobile Bitbucket tab ── */}
            <TabsContent value="bitbucket" className="flex-1 flex flex-col min-h-0 m-0">
              <div className="px-3 py-2 border-b border-border shrink-0">
                <div className="flex rounded-lg overflow-hidden border border-border text-[11px]">
                  {(["prs", "commits"] as const).map(tab => (
                    <button
                      key={tab}
                      onClick={() => setMobileBitbucketTab(tab)}
                      className={`flex-1 py-1 transition-colors ${
                        mobileBitbucketTab === tab
                          ? "bg-blue-600/20 text-blue-400 font-semibold"
                          : "text-muted-foreground hover:text-foreground hover:bg-accent/40"
                      }`}
                    >
                      {tab === "prs" ? "My PRs" : "Commits"}
                    </button>
                  ))}
                </div>
              </div>
              <ScrollArea className="flex-1 px-3 py-3">
                {mobileBitbucketTab === "prs" ? (
                  isMyBitbucketPRsLoading ? (
                    <div className="space-y-2">
                      <Skeleton className="h-16 w-full bg-muted/30 rounded-lg" />
                      <Skeleton className="h-16 w-full bg-muted/30 rounded-lg" />
                    </div>
                  ) : isMyBitbucketPRsError ? (
                    <div className="mx-1 mt-4 p-3 rounded-lg border border-red-500/20 bg-red-500/10 text-xs text-red-400">
                      <p className="font-semibold mb-1">Could not load PRs</p>
                      <p className="text-red-400/80">Check Bitbucket App Password has <strong>Pull requests: Read</strong> scope.</p>
                    </div>
                  ) : myBitbucketPRs.length === 0 ? (
                    <p className="text-xs text-center text-muted-foreground pt-8">No recent pull requests.</p>
                  ) : (
                    <div className="space-y-4">
                      {(["OPEN", "MERGED", "DECLINED"] as const).map(state => {
                        const items = (groupedMyPRs[state] || []).slice(0, 5);
                        if (!items.length) return null;
                        const stateStyle = state === "OPEN" ? "text-green-400 border-green-500/30 bg-green-500/10" : state === "DECLINED" ? "text-red-400 border-red-500/30 bg-red-500/10" : "text-muted-foreground border-border bg-muted/30";
                        return (
                          <div key={state}>
                            <h4 className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-1.5 flex items-center gap-1.5">
                              <GitPullRequest className="w-3 h-3" /> {state}
                              <span className="ml-auto text-muted-foreground/50">{items.length}</span>
                            </h4>
                            <div className="space-y-1.5">
                              {items.map(pr => (
                                <div key={pr.id} onClick={() => { openNewEntry("", `PR #${pr.id}: ${pr.title}`); setMobileQuickAddOpen(false); }} className="p-2.5 rounded-lg border border-border bg-muted/30 hover:bg-blue-600/10 hover:border-blue-600/20 cursor-pointer transition-all">
                                  <div className="flex justify-between items-center mb-1 gap-2">
                                    <span className="font-mono text-[11px] text-blue-400 font-bold">#{pr.id}</span>
                                    <Badge variant="outline" className={`text-[9px] px-1 h-4 border ${stateStyle}`}>{pr.state}</Badge>
                                  </div>
                                  <p className="text-xs text-foreground/90 line-clamp-2 leading-snug mb-1">{pr.title}</p>
                                  <div className="flex justify-between text-[10px] text-muted-foreground">
                                    <span className="truncate">{pr.repo}</span>
                                    {pr.sourceBranch && <span className="font-mono shrink-0 ml-1">{pr.sourceBranch}→{pr.destBranch}</span>}
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )
                ) : (
                  isBitbucketLoading ? (
                    <div className="space-y-2">
                      <Skeleton className="h-14 w-full bg-muted/30 rounded-lg" />
                      <Skeleton className="h-14 w-full bg-muted/30 rounded-lg" />
                    </div>
                  ) : bitbucketCommits.length === 0 ? (
                    <p className="text-xs text-center text-muted-foreground pt-8">No commits on {format(currentDate, "MMM d")}.</p>
                  ) : (
                    <div className="space-y-1.5">
                      <p className="text-[10px] text-muted-foreground flex items-center gap-1.5 mb-2">
                        <GitCommit className="w-3.5 h-3.5" /> Commits for {format(currentDate, "MMM d")}
                      </p>
                      {bitbucketCommits.map(commit => (
                        <div key={commit.hash} onClick={() => { openNewEntry("", commit.message); setMobileQuickAddOpen(false); }} className="p-2.5 rounded-lg border border-border bg-muted/30 hover:bg-accent/40 cursor-pointer transition-colors">
                          <div className="flex items-center gap-2 mb-0.5">
                            <code className="text-[10px] font-mono text-muted-foreground">{commit.hash}</code>
                            <span className="text-[10px] text-muted-foreground truncate">{commit.repo}</span>
                          </div>
                          <p className="text-xs text-foreground/80 line-clamp-2 leading-snug">{commit.message}</p>
                        </div>
                      ))}
                    </div>
                  )
                )}
              </ScrollArea>
            </TabsContent>
          </Tabs>
        </SheetContent>
      </Sheet>
    </Layout>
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
          <span className="text-[9px] px-1.5 py-0.5 rounded bg-muted/50 text-muted-foreground shrink-0">{ticket.status}</span>
        </div>
        <p className="text-xs text-foreground/80 line-clamp-2 leading-snug">{ticket.summary}</p>
      </div>
      <PlusCircle className="w-4 h-4 text-muted-foreground/40 opacity-0 group-hover:opacity-100 transition-opacity shrink-0 mt-0.5" />
    </button>
  );
}

// ─────────────────────────────────────────────────────────
// IntegrationErrorPanel — shown when a Jira/Bitbucket fetch fails, so a dead
// credential reads as "can't connect", never as "you have no work".
// ─────────────────────────────────────────────────────────

function IntegrationErrorPanel({ label, onRetry }: { label: string; onRetry: () => void }) {
  return (
    <div className="mx-1 mt-2 p-3 rounded-lg border border-red-500/20 bg-red-500/10 text-xs text-red-400 space-y-2">
      <p className="font-semibold">Couldn't load {label}</p>
      <p className="text-red-400/80">Check the credential in Settings → Services, then retry.</p>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={onRetry}
          className="px-2 py-1 rounded border border-red-500/30 hover:bg-red-500/10 transition-colors"
        >
          Retry
        </button>
        <Link href="/settings" className="px-2 py-1 rounded border border-red-500/30 hover:bg-red-500/10 transition-colors">
          Open Settings
        </Link>
      </div>
    </div>
  );
}
