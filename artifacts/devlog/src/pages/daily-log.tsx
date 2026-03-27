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

import { useState, useEffect, useCallback } from "react";
import { format, addDays, subDays, isToday as dateFnsIsToday } from "date-fns";
import { useDebounceValue } from "usehooks-ts";
import { Layout } from "@/components/layout";
import { EntryModal } from "@/components/entry-modal";
import { SubmitDayModal } from "@/components/submit-day-modal";
import { useEntriesHooks } from "@/hooks/use-entries";
import { useIntegrationsHooks } from "@/hooks/use-integrations";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  ChevronLeft, ChevronRight, Plus, Calendar, Clock, Edit2, Trash,
  Send, GitCommit, Search, GripVertical, GitPullRequest, ChevronsRight,
  Copy, Check, FastForward, PanelRightClose, PanelRightOpen,
  Flame, TrendingUp, Activity
} from "lucide-react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import type { TimeEntry, JiraTicketDetail, BitbucketPR } from "@workspace/api-client-react/src/generated/api.schemas";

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
// SortableEntryCard — a single draggable time log card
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
      className={`group flex gap-3 p-4 rounded-xl bg-card border transition-all duration-200 relative overflow-hidden ${
        isDragging
          ? "opacity-80 shadow-xl border-primary/60 scale-[1.01] z-50"
          : "border-white/5 hover:border-white/20 hover:shadow-md"
      }`}
    >
      {/* Left colour strip */}
      <div className="absolute left-0 top-0 bottom-0 w-0.5 bg-gradient-to-b from-primary/70 to-purple-500/50" />

      {/* Drag handle — only visible on hover */}
      <div
        {...attributes}
        {...listeners}
        className="self-center cursor-grab active:cursor-grabbing text-muted-foreground/20 hover:text-muted-foreground/60 transition-colors ml-1 shrink-0"
        title="Drag to reorder"
      >
        <GripVertical className="w-4 h-4" />
      </div>

      {/* Main content */}
      <div className="flex-1 min-w-0 pl-1">
        <div className="flex items-center gap-2 mb-1.5 flex-wrap">
          <Badge variant="outline" className="font-mono text-xs border-primary/30 text-primary bg-primary/10 shrink-0">
            {entry.ticketId}
          </Badge>
          {entry.basecampSynced && (
            <Badge variant="outline" className="text-[10px] border-green-500/30 text-green-400 bg-green-500/10 uppercase tracking-widest shrink-0">
              Synced
            </Badge>
          )}
        </div>
        <p className="text-sm text-foreground/90 leading-relaxed line-clamp-2">{entry.description}</p>
      </div>

      {/* Right: time + hours + actions */}
      <div className="flex flex-col items-end justify-between gap-1 shrink-0">
        <div className="text-right">
          <div className="flex items-center gap-1 text-[11px] text-muted-foreground font-mono mb-0.5">
            <Clock className="w-3 h-3" />
            <span>{entry.startTime}–{entry.endTime}</span>
          </div>
          <span className="font-mono text-base font-bold text-foreground">
            {entry.durationHours.toFixed(2)}<span className="text-muted-foreground text-xs">h</span>
          </span>
        </div>

        {/* Action buttons — faded until hover */}
        <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity duration-200">
          {/* Continue from this entry's end time */}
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
          <Button variant="ghost" size="icon" onClick={() => onEdit(entry)} className="h-7 w-7 text-muted-foreground hover:text-white hover:bg-white/10">
            <Edit2 className="w-3.5 h-3.5" />
          </Button>
          <Button variant="ghost" size="icon" onClick={() => onDelete(entry.id)} className="h-7 w-7 text-red-400/60 hover:text-red-400 hover:bg-red-500/10">
            <Trash className="w-3.5 h-3.5" />
          </Button>
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────
// Main DailyLog page
// ─────────────────────────────────────────────────────────

export default function DailyLog() {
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

  // Right panel (Quick Add) visibility — collapsible for more working space
  const [rightPanelOpen, setRightPanelOpen] = useState(true);

  // Jira search
  const [jiraSearchTerm, setJiraSearchTerm] = useState("");
  const [debouncedJiraSearch] = useDebounceValue(jiraSearchTerm, 500);

  // Local reorderable entries (mirrors DB but allows drag-reorder without persisting)
  const [localEntries, setLocalEntries] = useState<TimeEntry[]>([]);

  // Bitbucket sub-tab
  const [bitbucketTab, setBitbucketTab] = useState<"prs" | "commits">("prs");

  // Copy-to-clipboard feedback
  const [copied, setCopied] = useState(false);

  // Live clock — ticks every second
  const [currentTime, setCurrentTime] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setCurrentTime(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  // Data hooks
  const { entries, isLoading: entriesLoading, createEntry, updateEntry, deleteEntry, isCreating, isUpdating, submitDay, isSubmitting } =
    useEntriesHooks(dateStr);

  const { jiraTickets, isJiraLoading, myJiraTickets, isMyJiraLoading, bitbucketCommits, isBitbucketLoading, myBitbucketPRs, isMyBitbucketPRsLoading } =
    useIntegrationsHooks(dateStr, debouncedJiraSearch);

  // Keep local entries in sync when DB data refreshes
  useEffect(() => {
    if (entries) setLocalEntries(entries);
  }, [entries]);

  // Keyboard shortcut: press N (when not typing) to open a new entry modal
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "n" || e.key === "N") {
        e.preventDefault();
        openNewEntry();
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, []);

  // ── Derived state ────────────────────────────────────
  const totalHours = localEntries.reduce((s, e) => s + e.durationHours, 0);
  const isViewingToday = dateFnsIsToday(currentDate);

  /** 0–100 percent of the 8-hour workday */
  const workdayProgress = Math.min((totalHours / 8) * 100, 100);

  /**
   * Status label shown in the header.
   * When viewing today: compare hours logged to "expected" by this hour.
   * A standard 9-to-5 = 8 hours starting at 09:00.
   */
  const workdayStatus: { label: string; color: string; Icon: typeof Activity } | null = (() => {
    if (!isViewingToday || localEntries.length === 0) return null;
    if (totalHours >= 8) return { label: "Crushing it!", color: "text-green-400", Icon: Flame };
    const now = currentTime;
    const hourOfDay = now.getHours() + now.getMinutes() / 60;
    const expectedHours = Math.max(0, Math.min(8, hourOfDay - 9)); // 9am–5pm window
    if (expectedHours <= 0) return null;
    const ratio = totalHours / expectedHours;
    if (ratio >= 0.9) return { label: "On track", color: "text-primary", Icon: TrendingUp };
    return { label: "Behind", color: "text-amber-400", Icon: Activity };
  })();

  /** Hours per unique ticket — shown in header summary */
  const hoursPerTicket = localEntries.reduce<Record<string, number>>((acc, e) => {
    acc[e.ticketId] = (acc[e.ticketId] || 0) + e.durationHours;
    return acc;
  }, {});

  const groupedMyTickets = myJiraTickets.reduce<Record<string, JiraTicketDetail[]>>((acc, t) => {
    const cat = t.statusCategory || "To Do";
    if (!acc[cat]) acc[cat] = [];
    acc[cat].push(t);
    return acc;
  }, {});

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
    setEntryModalOpen(true);
  }, []);

  const openEditEntry = (entry: TimeEntry) => {
    setEditingEntry(entry);
    setContinuedFromTime(undefined);
    setEntryModalOpen(true);
  };

  const onSaveEntry = (data: Record<string, unknown>) => {
    if (editingEntry) {
      updateEntry(editingEntry.id, data as Parameters<typeof updateEntry>[1]);
    } else {
      createEntry(data as Parameters<typeof createEntry>[0]);
    }
    setEntryModalOpen(false);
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
          <header className="relative shrink-0 border-b border-white/5 bg-black/20 backdrop-blur-md">
            <div className="h-14 px-4 md:px-5 flex items-center gap-3">

              {/* ── LEFT: Date navigator ── */}
              <div className="flex items-center bg-black/40 border border-white/10 rounded-lg overflow-hidden shrink-0">
                <Button
                  variant="ghost" size="icon"
                  className="h-8 w-8 text-muted-foreground hover:text-white rounded-none border-r border-white/5"
                  onClick={prevDay}
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </Button>
                <button
                  onClick={goToday}
                  className="px-3 h-8 flex items-center gap-2 hover:bg-white/5 transition-colors group"
                  title="Click to jump to today"
                >
                  <Calendar className="w-3.5 h-3.5 text-primary shrink-0" />
                  <span className="font-mono text-sm font-semibold tracking-tight hidden sm:block">
                    {format(currentDate, "dd MMM yyyy")}
                  </span>
                  <span className="font-mono text-sm font-semibold sm:hidden">
                    {format(currentDate, "dd/MM")}
                  </span>
                  {isViewingToday && (
                    <span className="flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-green-500/15 border border-green-500/25 text-green-400 text-[9px] font-semibold uppercase tracking-wider hidden sm:flex">
                      <span className="w-1 h-1 rounded-full bg-green-400 animate-pulse" />
                      Today
                    </span>
                  )}
                </button>
                <Button
                  variant="ghost" size="icon"
                  className="h-8 w-8 text-muted-foreground hover:text-white rounded-none border-l border-white/5"
                  onClick={nextDay}
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </Button>
              </div>

              {/* ── CENTER: Live clock + status (hidden on small screens) ── */}
              <div className="hidden md:flex items-center gap-3 flex-1 justify-center">
                {/* Live clock */}
                <div className="flex items-center gap-1.5 px-3 py-1 rounded-lg bg-black/30 border border-white/8">
                  <Clock className="w-3 h-3 text-muted-foreground/60" />
                  <span className="font-mono text-xs text-muted-foreground tracking-widest tabular-nums">
                    {format(currentTime, "HH:mm:ss")}
                  </span>
                </div>

                {/* Workday progress — 8h target */}
                <div className="flex items-center gap-2 px-3 py-1 rounded-lg bg-black/30 border border-white/8">
                  <div className="w-20 h-1.5 rounded-full bg-white/10 overflow-hidden">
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
                    {totalHours.toFixed(1)}<span className="text-muted-foreground/50">/8h</span>
                  </span>
                </div>

                {/* Status label */}
                {workdayStatus && (
                  <div className={`flex items-center gap-1 text-[10px] font-semibold ${workdayStatus.color}`}>
                    <workdayStatus.Icon className="w-3 h-3" />
                    {workdayStatus.label}
                  </div>
                )}
              </div>

              {/* ── RIGHT: Actions ── */}
              <div className="flex items-center gap-1.5 ml-auto shrink-0">

                {/* Total hours — bold pill */}
                <div className="hidden sm:flex items-center gap-1 px-2.5 py-1 rounded-lg bg-primary/10 border border-primary/20 shrink-0">
                  <span className="font-mono text-xs font-bold text-primary tabular-nums">{totalHours.toFixed(2)}</span>
                  <span className="text-[10px] text-primary/60">h</span>
                </div>

                {/* Per-ticket pills — compact, only on wide screens */}
                {Object.keys(hoursPerTicket).length > 0 && (
                  <div className="hidden lg:flex items-center gap-1 overflow-hidden max-w-[200px]">
                    {Object.entries(hoursPerTicket).slice(0, 3).map(([ticket, hours]) => (
                      <span key={ticket} className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-black/40 border border-white/10 text-muted-foreground whitespace-nowrap">
                        {ticket} <span className="text-primary">{hours.toFixed(1)}h</span>
                      </span>
                    ))}
                  </div>
                )}

                {/* Divider */}
                <div className="hidden sm:block w-px h-5 bg-white/10 mx-0.5" />

                {/* Add Entry */}
                <TooltipProvider delayDuration={200}>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        onClick={() => openNewEntry()}
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-muted-foreground hover:text-white hover:bg-white/8"
                      >
                        <Plus className="w-4 h-4" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent className="text-xs">New entry <kbd className="ml-1 px-1 py-0.5 rounded bg-white/10 font-mono text-[9px]">N</kbd></TooltipContent>
                  </Tooltip>
                </TooltipProvider>

                {/* Copy log */}
                <TooltipProvider delayDuration={200}>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        variant="ghost" size="icon"
                        className="h-8 w-8 text-muted-foreground hover:text-white hover:bg-white/8"
                        onClick={copyLogAsText}
                        disabled={localEntries.length === 0}
                      >
                        {copied ? <Check className="w-4 h-4 text-green-400" /> : <Copy className="w-4 h-4" />}
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent className="text-xs">{copied ? "Copied!" : "Copy log as text"}</TooltipContent>
                  </Tooltip>
                </TooltipProvider>

                {/* Dispatch Day */}
                <Button
                  onClick={() => setSubmitModalOpen(true)}
                  disabled={localEntries.length === 0}
                  className="bg-primary hover:bg-primary/90 text-white shadow-lg shadow-primary/25 h-8 px-3 text-xs font-semibold gap-1.5"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Dispatch</span>
                </Button>

                {/* Toggle right panel */}
                <TooltipProvider delayDuration={200}>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        variant="ghost" size="icon"
                        className="h-8 w-8 text-muted-foreground hover:text-white hover:bg-white/8 hidden md:flex"
                        onClick={() => setRightPanelOpen(o => !o)}
                      >
                        {rightPanelOpen
                          ? <PanelRightClose className="w-4 h-4" />
                          : <PanelRightOpen className="w-4 h-4" />}
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent className="text-xs">{rightPanelOpen ? "Hide panel" : "Show panel"}</TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              </div>
            </div>

            {/* ── Progress bar — bottom of header (8h workday tracker) ── */}
            <div className="absolute bottom-0 left-0 right-0 h-[2px] bg-white/5">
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
                    Press <kbd className="px-1.5 py-0.5 rounded bg-white/10 border border-white/10 font-mono text-[9px]">N</kbd> for new entry
                  </span>
                  <Button
                    onClick={() => openNewEntry()}
                    variant="outline"
                    size="sm"
                    className="border-white/10 bg-white/5 hover:bg-white/10 text-white h-8 text-xs"
                  >
                    <Plus className="w-3.5 h-3.5 mr-1" /> Add Entry
                  </Button>
                </div>
              </div>

              {/* Loading skeletons */}
              {entriesLoading && (
                <div className="space-y-3">
                  {[1, 2, 3].map(i => <Skeleton key={i} className="h-20 w-full bg-white/5 rounded-xl" />)}
                </div>
              )}

              {/* Empty state */}
              {!entriesLoading && localEntries.length === 0 && (
                <div className="flex flex-col items-center justify-center py-16 text-center border border-dashed border-white/10 rounded-2xl bg-black/20">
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
              {!entriesLoading && localEntries.length > 0 && (
                <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
                  <SortableContext items={localEntries.map(e => e.id.toString())} strategy={verticalListSortingStrategy}>
                    <div className="space-y-2">
                      {localEntries.map((entry, idx) => (
                        <SortableEntryCard
                          key={entry.id}
                          entry={entry}
                          onEdit={openEditEntry}
                          onDelete={deleteEntry}
                          onContinue={(endTime) => openNewEntry("", "", endTime)}
                          isLast={idx === localEntries.length - 1}
                        />
                      ))}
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
            border-l border-white/5 bg-black/30 flex-col z-10
            transition-all duration-300 ease-in-out overflow-hidden
            hidden md:flex
            ${rightPanelOpen ? "w-72 lg:w-80 opacity-100" : "w-0 opacity-0 border-l-0"}
          `}
        >
          {rightPanelOpen && (
            <>
              {/* Panel header */}
              <div className="h-14 px-4 flex items-center justify-between border-b border-white/5 bg-black/20 shrink-0">
                <div>
                  <h3 className="font-semibold text-xs text-foreground/80 uppercase tracking-wider">Quick Add</h3>
                  <p className="text-[10px] text-muted-foreground mt-0.5">Click any item to prefill an entry</p>
                </div>
                <ChevronsRight className="w-3.5 h-3.5 text-muted-foreground/40" />
              </div>

              <Tabs defaultValue="jira" className="flex-1 flex flex-col min-h-0">
                {/* Tab selectors */}
                <div className="px-3 py-2.5 border-b border-white/5 shrink-0">
                  <TabsList className="w-full bg-black/40 border border-white/10 p-0.5 h-8">
                    <TabsTrigger value="jira" className="flex-1 text-[11px] h-7 data-[state=active]:bg-primary/20 data-[state=active]:text-primary">
                      Jira
                    </TabsTrigger>
                    <TabsTrigger value="bitbucket" className="flex-1 text-[11px] h-7 data-[state=active]:bg-blue-600/20 data-[state=active]:text-blue-400">
                      Bitbucket
                    </TabsTrigger>
                  </TabsList>
                </div>

                {/* ── Jira tab ── */}
                <TabsContent value="jira" className="flex-1 flex flex-col min-h-0 m-0">
                  {/* Search bar */}
                  <div className="px-3 py-2.5 border-b border-white/5 shrink-0">
                    <div className="relative">
                      <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-muted-foreground" />
                      <Input
                        placeholder="Search tickets..."
                        value={jiraSearchTerm}
                        onChange={e => setJiraSearchTerm(e.target.value)}
                        className="pl-8 h-8 bg-black/40 text-xs border-white/10 focus-visible:ring-primary/50"
                      />
                    </div>
                  </div>

                  <ScrollArea className="flex-1 px-3 py-3">
                    {jiraSearchTerm.length > 2 ? (
                      /* ─ Search results ─ */
                      isJiraLoading ? (
                        <div className="space-y-2">
                          <Skeleton className="h-14 w-full bg-white/5 rounded-lg" />
                          <Skeleton className="h-14 w-full bg-white/5 rounded-lg" />
                        </div>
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
                          <Skeleton className="h-14 w-full bg-white/5 rounded-lg" />
                          <Skeleton className="h-14 w-full bg-white/5 rounded-lg" />
                          <Skeleton className="h-14 w-full bg-white/5 rounded-lg" />
                        </div>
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
                  <div className="px-3 py-2 border-b border-white/5 shrink-0">
                    <div className="flex rounded-lg overflow-hidden border border-white/10 text-[11px]">
                      {(["prs", "commits"] as const).map(tab => (
                        <button
                          key={tab}
                          onClick={() => setBitbucketTab(tab)}
                          className={`flex-1 py-1 transition-colors ${
                            bitbucketTab === tab
                              ? "bg-blue-600/20 text-blue-400 font-semibold"
                              : "text-muted-foreground hover:text-white hover:bg-white/5"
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
                          <Skeleton className="h-16 w-full bg-white/5 rounded-lg" />
                          <Skeleton className="h-16 w-full bg-white/5 rounded-lg" />
                        </div>
                      ) : myBitbucketPRs.length === 0 ? (
                        <p className="text-xs text-center text-muted-foreground pt-8">No recent pull requests.</p>
                      ) : (
                        <div className="space-y-4">
                          {(["OPEN", "MERGED", "DECLINED"] as const).map(state => {
                            const items = (groupedMyPRs[state] || []).slice(0, 5);
                            if (!items.length) return null;
                            const stateStyle = state === "OPEN"
                              ? "text-green-400 border-green-500/30 bg-green-500/10"
                              : state === "DECLINED"
                              ? "text-red-400 border-red-500/30 bg-red-500/10"
                              : "text-muted-foreground border-white/10 bg-white/5";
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
                                      className="p-2.5 rounded-lg border border-white/5 bg-white/5 hover:bg-blue-600/10 hover:border-blue-600/20 cursor-pointer transition-all group"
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
                          <Skeleton className="h-14 w-full bg-white/5 rounded-lg" />
                          <Skeleton className="h-14 w-full bg-white/5 rounded-lg" />
                        </div>
                      ) : bitbucketCommits.length === 0 ? (
                        <p className="text-xs text-center text-muted-foreground pt-8">No commits on {format(currentDate, "MMM d")}.</p>
                      ) : (
                        <div className="space-y-1.5">
                          <p className="text-[10px] text-muted-foreground flex items-center gap-1.5 mb-2">
                            <GitCommit className="w-3.5 h-3.5" />
                            Commits for {format(currentDate, "MMM d")}
                          </p>
                          {bitbucketCommits.map(commit => (
                            <div
                              key={commit.hash}
                              onClick={() => openNewEntry("", commit.message)}
                              className="p-2.5 rounded-lg border border-white/5 bg-white/5 hover:bg-white/10 cursor-pointer transition-colors group"
                            >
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
            </>
          )}
        </div>
      </div>

      {/* ══ Modals ════════════════════════════════════════ */}
      <EntryModal
        isOpen={isEntryModalOpen}
        onClose={() => setEntryModalOpen(false)}
        date={dateStr}
        initialData={editingEntry}
        prefilledTicket={prefilledTicket}
        prefilledDesc={prefilledDesc}
        continuedFromTime={continuedFromTime}
        onSave={onSaveEntry as (d: Parameters<typeof onSaveEntry>[0]) => void}
        isSaving={isCreating || isUpdating}
      />

      <SubmitDayModal
        isOpen={isSubmitModalOpen}
        onClose={() => setSubmitModalOpen(false)}
        date={dateStr}
        entries={localEntries}
        onSubmit={submitDay}
        isSubmitting={isSubmitting}
      />
    </Layout>
  );
}

// ─────────────────────────────────────────────────────────
// TicketCard — reusable Jira ticket card for the Quick Add panel
// ─────────────────────────────────────────────────────────

function TicketCard({ ticket, onClick }: { ticket: JiraTicketDetail; onClick: () => void }) {
  return (
    <div
      onClick={onClick}
      className="p-2.5 rounded-lg border border-white/5 bg-white/5 hover:bg-primary/10 hover:border-primary/20 cursor-pointer transition-all group"
    >
      <div className="flex items-start justify-between gap-1 mb-0.5">
        <span className="font-mono text-[11px] font-bold text-primary">{ticket.key}</span>
        <span className="text-[9px] px-1.5 py-0.5 rounded bg-black/40 text-muted-foreground shrink-0">{ticket.status}</span>
      </div>
      <p className="text-xs text-foreground/80 line-clamp-2 leading-snug">{ticket.summary}</p>
    </div>
  );
}
