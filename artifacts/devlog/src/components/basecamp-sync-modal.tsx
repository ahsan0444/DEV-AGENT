/**
 * @file basecamp-sync-modal.tsx
 *
 * Bidirectional Basecamp sync modal.
 *
 * The question a solo user opens this dialog to answer is "is my Basecamp
 * timesheet actually complete?" — so the layout is a genuinely symmetric
 * three-lane diff, always visible together:
 *
 *   ↑ Local only    — in the DB but not in Basecamp yet. Reviewable/selectable
 *                      here, but pushing is not wired up in this dialog (no
 *                      batch push endpoint exists yet) — use "Dispatch" on the
 *                      Daily Log toolbar to actually send these.
 *   ✅ Matched       — same ticket/date/duration on both sides. Informational.
 *   ↓ Basecamp only — in Basecamp but not local. Pull individually or in bulk.
 *
 * For every unmatched entry on either side we show the closest candidate on
 * the *other* side and a plain-language reason it didn't auto-match (ticket
 * mismatch, hours mismatch, or nothing parsed at all). This is a client-side
 * heuristic over the two "leftover" lists the compare endpoint already
 * returns — the server doesn't expose per-entry match diagnostics, and this
 * component intentionally does not touch server routes.
 *
 * Pulling a Basecamp-only entry requires HH:mm start/end times. Times are
 * validated for format, cross-checked against the entry's authoritative
 * `hours` field (with a mismatch chip when they diverge), and checked for
 * overlaps against local entries already logged for that date before the
 * pull is allowed to run. In-flight state is tracked per entry ID so pulling
 * one row (or a selected batch) doesn't grey out the whole list.
 */

import { useEffect, useMemo, useState } from "react";
import { format, startOfWeek, endOfWeek } from "date-fns";
import { useQueryClient, useQueries } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  useBasecampCompare,
  useBasecampPull,
  listEntries,
  getListEntriesQueryKey,
} from "@workspace/api-client-react/src/generated/api";
import type {
  BasecampEntry,
  TimeEntry,
  BulkImportResult,
} from "@workspace/api-client-react/src/generated/api.schemas";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Checkbox } from "@/components/ui/checkbox";
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip";
import {
  RefreshCw, ArrowDownToLine, ArrowUpFromLine, AlertTriangle, XCircle,
  CheckCircle2, Cloud, Loader2, Settings, Info,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { motion, AnimatePresence, useReducedMotion } from "framer-motion";

interface BasecampSyncModalProps {
  isOpen: boolean;
  onClose: () => void;
  date: string;  // YYYY-MM-DD
}

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
/** How far a pulled entry's computed duration may drift from its source `hours` before we flag it. */
const DURATION_TOLERANCE_HOURS = 1 / 60 + 0.001;
/** How close two durations must be (in hours) to count as "matched" for explanation purposes. */
const HOURS_MATCH_TOLERANCE = 0.02;

/** Estimate start/end times for a Basecamp entry that has only hours */
function estimateTimes(hours: number, prevEndTime?: string): { startTime: string; endTime: string } {
  const base = prevEndTime ?? "09:00";
  const [bh, bm] = base.split(":").map(Number);
  const startMins = bh * 60 + bm;
  const endMins = startMins + Math.round(hours * 60);
  const fmt = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  return { startTime: fmt(startMins), endTime: fmt(endMins) };
}

function timeToMinutes(t: string): number | null {
  const m = TIME_RE.exec(t.trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function rangesOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

/** Reads a JSON error body of the shape `{ error: string }` off an ApiError-like object. */
function apiErrorText(error: unknown): string | undefined {
  const anyErr = error as any;
  return anyErr?.data?.error;
}

function isNotConfiguredError(error: unknown): boolean {
  const text = apiErrorText(error) ?? (error as any)?.message ?? "";
  return typeof text === "string" && /credentials not configured/i.test(text);
}

function errorMessage(error: unknown): string {
  return apiErrorText(error) ?? (error as any)?.message ?? "Failed to connect to Basecamp";
}

interface MismatchExplanation {
  candidateLabel?: string;
  reason: string;
}

/** Best-effort explanation for why a Basecamp-only entry didn't match a local entry. */
function explainBasecampOnly(entry: BasecampEntry, localCandidates: TimeEntry[]): MismatchExplanation {
  const sameDate = localCandidates.filter(l => l.date === entry.date);
  if (sameDate.length === 0) {
    return {
      reason: entry.parsedTicketId
        ? "No local entry logged for this date at all."
        : "No ticket ID parsed from the Basecamp description, and no local entry logged for this date.",
    };
  }

  const ticketMatch = entry.parsedTicketId
    ? sameDate.find(l => l.ticketId.toLowerCase() === entry.parsedTicketId!.toLowerCase())
    : undefined;
  const candidate = ticketMatch ?? sameDate.reduce((best, l) =>
    Math.abs(l.durationHours - entry.hours) < Math.abs(best.durationHours - entry.hours) ? l : best
  , sameDate[0]);

  const hoursDiff = Math.abs(candidate.durationHours - entry.hours);
  const reasons: string[] = [];
  if (!entry.parsedTicketId) {
    reasons.push("no ticket ID parsed from the Basecamp description");
  } else if (candidate.ticketId.toLowerCase() !== entry.parsedTicketId.toLowerCase()) {
    reasons.push(`ticket differs: ${entry.parsedTicketId} in Basecamp vs ${candidate.ticketId} here`);
  }
  if (hoursDiff > HOURS_MATCH_TOLERANCE) {
    reasons.push(`hours differ: ${entry.hours.toFixed(2)}h in Basecamp vs ${candidate.durationHours.toFixed(2)}h here`);
  }
  if (reasons.length === 0) {
    reasons.push("close, but not close enough to auto-match");
  }

  return {
    candidateLabel: `${candidate.ticketId} · ${candidate.startTime}–${candidate.endTime} (${candidate.durationHours.toFixed(2)}h)`,
    reason: reasons.join("; "),
  };
}

/** Best-effort explanation for why a local-only entry didn't match a Basecamp entry. */
function explainLocalOnly(entry: TimeEntry, bcCandidates: BasecampEntry[]): MismatchExplanation {
  const sameDate = bcCandidates.filter(b => b.date === entry.date);
  if (sameDate.length === 0) {
    return { reason: "No Basecamp time entry found for this date yet." };
  }

  const ticketMatch = sameDate.find(b => b.parsedTicketId?.toLowerCase() === entry.ticketId.toLowerCase());
  const candidate = ticketMatch ?? sameDate.reduce((best, b) =>
    Math.abs(b.hours - entry.durationHours) < Math.abs(best.hours - entry.durationHours) ? b : best
  , sameDate[0]);

  const hoursDiff = Math.abs(candidate.hours - entry.durationHours);
  const reasons: string[] = [];
  if (!candidate.parsedTicketId) {
    reasons.push("no ticket ID parsed from the closest Basecamp description");
  } else if (candidate.parsedTicketId.toLowerCase() !== entry.ticketId.toLowerCase()) {
    reasons.push(`ticket differs: ${entry.ticketId} here vs ${candidate.parsedTicketId} in Basecamp`);
  }
  if (hoursDiff > HOURS_MATCH_TOLERANCE) {
    reasons.push(`hours differ: ${entry.durationHours.toFixed(2)}h here vs ${candidate.hours.toFixed(2)}h in Basecamp`);
  }
  if (reasons.length === 0) {
    reasons.push("close, but not close enough to auto-match");
  }

  return {
    candidateLabel: `${candidate.description.slice(0, 40)}${candidate.description.length > 40 ? "…" : ""} (${candidate.hours.toFixed(2)}h)`,
    reason: reasons.join("; "),
  };
}

interface EntryValidation {
  errors: string[];
  durationHours: number | null;
  durationMismatch: boolean;
  overlaps: TimeEntry[];
}

interface FailedPull {
  entry: BasecampEntry;
  message: string;
}

export function BasecampSyncModal({ isOpen, onClose, date }: BasecampSyncModalProps) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const reduceMotion = useReducedMotion();

  const [range, setRange] = useState<"day" | "week">("day");
  const [selectedPull, setSelectedPull] = useState<Set<string>>(new Set());
  const [selectedPush, setSelectedPush] = useState<Set<number>>(new Set());
  // User-entered overrides for pulled entries' times, keyed by Basecamp entry id.
  // Estimates themselves are derived separately (see `estimatedTimes` below) so
  // a refetch that changes an entry's hours re-estimates it instead of keeping
  // a stale value forever.
  const [timeOverrides, setTimeOverrides] = useState<Record<string, { startTime?: string; endTime?: string }>>({});
  const [pullingIds, setPullingIds] = useState<Set<string>>(new Set());
  const [pullResult, setPullResult] = useState<{ succeeded: number; failed: FailedPull[] } | null>(null);

  const { data, isLoading, error, refetch, isFetching } = useBasecampCompare(
    { date, range },
    { query: { enabled: isOpen, staleTime: 0 } }
  );

  const { mutate: pull } = useBasecampPull();

  useEffect(() => {
    if (!isOpen) {
      setPullResult(null);
      setPullingIds(new Set());
    }
  }, [isOpen]);

  // ── Estimated times: derived, not mutated ──────────────────────────────
  // Keyed on entry id+hours (not the array reference) so a refetch that
  // changes an entry's hours re-estimates it, but an unrelated refetch that
  // returns the same ids/hours doesn't reset in-progress edits.
  const basecampOnlyEstimateKey = useMemo(
    () => (data?.basecampOnly ?? []).map((e: BasecampEntry) => `${e.id}:${e.hours}`).join("|"),
    [data?.basecampOnly]
  );
  const estimatedTimes = useMemo(() => {
    const result: Record<string, { startTime: string; endTime: string }> = {};
    let prevEnd: string | undefined;
    for (const entry of data?.basecampOnly ?? []) {
      const est = estimateTimes(entry.hours, prevEnd);
      result[entry.id] = est;
      prevEnd = est.endTime;
    }
    return result;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [basecampOnlyEstimateKey]);

  const getTimes = (entry: BasecampEntry): { startTime: string; endTime: string } => {
    const est = estimatedTimes[entry.id] ?? { startTime: "09:00", endTime: "09:30" };
    const override = timeOverrides[entry.id];
    return {
      startTime: override?.startTime ?? est.startTime,
      endTime: override?.endTime ?? est.endTime,
    };
  };

  const setTimeOverride = (id: string, field: "startTime" | "endTime", value: string) => {
    setTimeOverrides(prev => ({ ...prev, [id]: { ...prev[id], [field]: value } }));
  };

  // ── Select-all state, keyed on the actual ID set (not just a count) ────
  const basecampOnlyIdsKey = useMemo(
    () => (data?.basecampOnly ?? []).map((e: BasecampEntry) => e.id).join(","),
    [data?.basecampOnly]
  );
  useEffect(() => {
    setSelectedPull(new Set(data?.basecampOnly?.map((e: BasecampEntry) => e.id) ?? []));
  }, [basecampOnlyIdsKey]);

  const localOnlyIdsKey = useMemo(
    () => (data?.localOnly ?? []).map((e: TimeEntry) => e.id).join(","),
    [data?.localOnly]
  );
  useEffect(() => {
    setSelectedPush(new Set(data?.localOnly?.map((e: TimeEntry) => e.id) ?? []));
  }, [localOnlyIdsKey]);

  // ── Local entries per date, for overlap-checking pulled times ──────────
  const basecampOnlyDatesKey = useMemo(
    () => Array.from(new Set((data?.basecampOnly ?? []).map((e: BasecampEntry) => e.date))).sort().join(","),
    [data?.basecampOnly]
  );
  const basecampOnlyDates = basecampOnlyDatesKey ? basecampOnlyDatesKey.split(",") : [];

  const localDayQueries = useQueries({
    queries: basecampOnlyDates.map(d => ({
      queryKey: getListEntriesQueryKey({ date: d }),
      queryFn: () => listEntries({ date: d }),
      enabled: isOpen,
      staleTime: 15_000,
    })),
  });

  const localEntriesByDate: Record<string, TimeEntry[]> = {};
  basecampOnlyDates.forEach((d, i) => {
    localEntriesByDate[d] = localDayQueries[i]?.data ?? [];
  });

  const validateEntryTimes = (entry: BasecampEntry, times: { startTime: string; endTime: string }): EntryValidation => {
    const errors: string[] = [];
    const startMin = timeToMinutes(times.startTime);
    const endMin = timeToMinutes(times.endTime);
    if (startMin === null) errors.push("Start time must be HH:mm, e.g. 09:00.");
    if (endMin === null) errors.push("End time must be HH:mm, e.g. 10:00.");

    let durationHours: number | null = null;
    let durationMismatch = false;
    const overlaps: TimeEntry[] = [];

    if (startMin !== null && endMin !== null) {
      if (endMin <= startMin) {
        errors.push("End time must be after start time.");
      } else {
        durationHours = (endMin - startMin) / 60;
        durationMismatch = Math.abs(durationHours - entry.hours) > DURATION_TOLERANCE_HOURS;

        for (const local of localEntriesByDate[entry.date] ?? []) {
          const lStart = timeToMinutes(local.startTime);
          const lEnd = timeToMinutes(local.endTime);
          if (lStart === null || lEnd === null) continue;
          if (rangesOverlap(startMin, endMin, lStart, lEnd)) overlaps.push(local);
        }
      }
    }

    return { errors, durationHours, durationMismatch, overlaps };
  };

  const handlePull = (entriesToPull: BasecampEntry[]) => {
    const validEntries = entriesToPull.filter(e => {
      const v = validateEntryTimes(e, getTimes(e));
      return v.errors.length === 0 && v.overlaps.length === 0;
    });
    if (validEntries.length === 0) return;

    const ids = validEntries.map(e => e.id);
    setPullingIds(prev => new Set([...prev, ...ids]));
    setPullResult(null);

    const withTimes = validEntries.map(e => {
      const t = getTimes(e);
      return { ...e, startTime: t.startTime, endTime: t.endTime };
    });

    pull(
      { data: { entries: withTimes } },
      {
        onSuccess: (result: BulkImportResult) => {
          const failed: FailedPull[] = (result.errors ?? []).flatMap((message: string) => {
            const entry = validEntries.find((e: BasecampEntry) => message.startsWith(`${e.date} ${e.description.slice(0, 30)}:`));
            return entry ? [{ entry, message }] : [];
          });

          if (failed.length > 0) {
            setPullResult({ succeeded: result.created, failed });
          } else {
            toast({ title: `${result.created} ${result.created === 1 ? "entry" : "entries"} pulled from Basecamp` });
          }
          queryClient.invalidateQueries({ queryKey: ["/api/entries"] });
          queryClient.invalidateQueries({ queryKey: ["/api/analytics"] });
          refetch();
        },
        onError: (err: unknown) => {
          toast({ title: "Pull failed", description: errorMessage(err), variant: "destructive" });
        },
        onSettled: () => {
          setPullingIds(prev => {
            const next = new Set(prev);
            ids.forEach(id => next.delete(id));
            return next;
          });
        },
      }
    );
  };

  const handleRetryFailed = () => {
    if (!pullResult) return;
    handlePull(pullResult.failed.map(f => f.entry));
  };

  const rangeLabel = (() => {
    const d = new Date(date + "T12:00:00");
    if (range === "week") {
      return `${format(startOfWeek(d, { weekStartsOn: 1 }), "dd MMM")} – ${format(endOfWeek(d, { weekStartsOn: 1 }), "dd MMM yyyy")}`;
    }
    return format(d, "EEE dd MMM yyyy");
  })();

  const basecampOnly: BasecampEntry[] = data?.basecampOnly ?? [];
  const localOnly: TimeEntry[] = data?.localOnly ?? [];

  const selectedPullEntries = basecampOnly.filter((e: BasecampEntry) => selectedPull.has(e.id));
  const selectedPullValid = selectedPullEntries.filter((e: BasecampEntry) => {
    const v = validateEntryTimes(e, getTimes(e));
    return v.errors.length === 0 && v.overlaps.length === 0;
  });
  const selectedPullBlocked = selectedPullEntries.length - selectedPullValid.length;
  const isBulkPulling = selectedPullEntries.some((e: BasecampEntry) => pullingIds.has(e.id));

  const selectedPushEntries = localOnly.filter((e: TimeEntry) => selectedPush.has(e.id));
  const selectedPushHours = selectedPushEntries.reduce((sum: number, e: TimeEntry) => sum + e.durationHours, 0);

  const nothingAtAll = !!data && data.synced === 0 && localOnly.length === 0 && basecampOnly.length === 0;

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="sm:max-w-[640px] max-h-[90vh] bg-popover border-border text-foreground flex flex-col">
        <DialogHeader className="shrink-0">
          <DialogTitle className="text-lg font-bold tracking-tight flex items-center gap-2">
            <Cloud className="w-4 h-4 text-green-600 dark:text-green-400" />
            Basecamp Sync
          </DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            Compare local entries with Basecamp time logs for {rangeLabel}.
          </DialogDescription>
        </DialogHeader>

        {/* Controls */}
        <div className="flex items-center gap-2 shrink-0">
          <div className="flex rounded-lg overflow-hidden border border-border text-[11px]">
            {(["day", "week"] as const).map(r => (
              <button
                key={r}
                onClick={() => setRange(r)}
                className={`px-3 py-1.5 transition-colors ${
                  range === r ? "bg-primary/20 text-primary font-semibold" : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {r === "day" ? "This day" : "This week"}
              </button>
            ))}
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground ml-auto"
            onClick={() => refetch()}
            disabled={isFetching}
            title="Refresh"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isFetching ? "animate-spin" : ""}`} />
          </Button>
        </div>

        {/* Content */}
        <ScrollArea className="flex-1 min-h-0 pr-1">
          {isLoading ? (
            <div className="space-y-3">
              {[1, 2, 3].map(i => <Skeleton key={i} className="h-14 w-full bg-muted/30 rounded-lg" />)}
            </div>
          ) : error ? (
            isNotConfiguredError(error) ? (
              <div className="p-6 rounded-lg border border-border bg-muted/20 flex flex-col items-center text-center gap-2">
                <Cloud className="w-6 h-6 text-muted-foreground" />
                <p className="text-sm font-medium text-foreground">Basecamp isn't connected</p>
                <p className="text-xs text-muted-foreground max-w-xs">
                  Add your Basecamp API token and user ID in Settings to compare and pull time entries.
                </p>
                <Link href="/settings">
                  <Button variant="outline" size="sm" className="mt-1 gap-1.5 text-xs bg-transparent">
                    <Settings className="w-3.5 h-3.5" /> Open Settings
                  </Button>
                </Link>
              </div>
            ) : (
              <div className="p-4 rounded-lg border border-destructive/20 bg-destructive/10 text-sm text-destructive flex flex-col gap-2">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{errorMessage(error)}</span>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  className="self-start gap-1.5 text-xs bg-transparent border-destructive/30 text-destructive hover:text-destructive"
                  onClick={() => refetch()}
                  disabled={isFetching}
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isFetching ? "animate-spin" : ""}`} /> Retry
                </Button>
              </div>
            )
          ) : data ? (
            nothingAtAll ? (
              <p className="text-sm text-center text-muted-foreground py-8">No entries found for this period.</p>
            ) : (
              <div className="space-y-5">

                {/* ── Lane 1: Local only → Push ─────────────────────────── */}
                <div>
                  <div className="flex items-center gap-2 mb-2 flex-wrap">
                    <h3 className="text-xs font-semibold text-amber-600 dark:text-amber-400 flex items-center gap-1.5">
                      <ArrowUpFromLine className="w-3.5 h-3.5" />
                      Local only, not pushed ({localOnly.length})
                    </h3>
                    {localOnly.length > 0 && (
                      <>
                        <button
                          onClick={() => setSelectedPush(
                            selectedPush.size === localOnly.length ? new Set() : new Set(localOnly.map(e => e.id))
                          )}
                          className="text-[10px] text-muted-foreground hover:text-foreground underline underline-offset-2"
                        >
                          {selectedPush.size === localOnly.length ? "Select none" : "Select all"}
                        </button>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <span tabIndex={0} className="ml-auto inline-block">
                              <Button
                                variant="ghost"
                                size="sm"
                                aria-disabled="true"
                                className="h-6 text-[10px] px-2 text-amber-600 dark:text-amber-400 gap-1 opacity-60 pointer-events-none"
                              >
                                <ArrowUpFromLine className="w-3 h-3" />
                                Push selected ({selectedPush.size})
                              </Button>
                            </span>
                          </TooltipTrigger>
                          <TooltipContent side="top" className="max-w-[220px] text-center text-xs">
                            Not available from this dialog yet — close it and use <strong>Dispatch</strong> on the Daily Log toolbar to push these to Basecamp.
                          </TooltipContent>
                        </Tooltip>
                      </>
                    )}
                  </div>

                  {localOnly.length === 0 ? (
                    <p className="text-xs text-muted-foreground/70 py-3 px-1">Nothing waiting to be pushed — you're caught up here.</p>
                  ) : (
                    <>
                      {selectedPush.size > 0 && (
                        <p className="text-[10px] text-muted-foreground mb-2">
                          {selectedPush.size} selected · {selectedPushHours.toFixed(2)}h would be pushed to Basecamp.
                        </p>
                      )}
                      <div className="space-y-1.5">
                        {localOnly.map(entry => {
                          const explanation = explainLocalOnly(entry, basecampOnly);
                          return (
                            <div key={entry.id} className="flex items-start gap-2 p-2.5 rounded-lg border border-amber-500/10 bg-amber-500/5">
                              <Checkbox
                                checked={selectedPush.has(entry.id)}
                                onCheckedChange={() => setSelectedPush(prev => {
                                  const next = new Set(prev);
                                  next.has(entry.id) ? next.delete(entry.id) : next.add(entry.id);
                                  return next;
                                })}
                                className="mt-0.5 shrink-0"
                              />
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-2 mb-0.5">
                                  <Badge variant="outline" className="text-[10px] font-mono border-primary/30 text-primary bg-primary/10">
                                    {entry.ticketId}
                                  </Badge>
                                  <span className="text-[10px] font-mono text-muted-foreground">{entry.startTime}–{entry.endTime}</span>
                                  <span className="text-[10px] text-amber-600 dark:text-amber-400 font-mono ml-auto">{entry.durationHours.toFixed(2)}h</span>
                                </div>
                                <p className="text-xs text-foreground/70 line-clamp-1">{entry.description}</p>
                                <p className="text-[10px] text-muted-foreground/80 flex items-start gap-1 mt-1">
                                  <Info className="w-3 h-3 shrink-0 mt-0.5" />
                                  <span>
                                    {explanation.candidateLabel && (
                                      <>Closest Basecamp entry: <span className="text-foreground/70">{explanation.candidateLabel}</span> — </>
                                    )}
                                    {explanation.reason}
                                  </span>
                                </p>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </>
                  )}
                </div>

                {/* ── Lane 2: Matched ───────────────────────────────────── */}
                <div className="flex items-center gap-3 p-3 rounded-lg border border-green-500/20 bg-green-500/5">
                  <CheckCircle2 className="w-5 h-5 text-green-600 dark:text-green-400 shrink-0" />
                  <div>
                    <p className="text-sm font-medium text-foreground">
                      {data.synced > 0 ? `${data.synced} matched` : "Nothing matched yet"}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {data.synced > 0
                        ? "Same ticket, date, and duration on both sides — nothing to do here."
                        : "Once ticket, date, and duration line up on both sides, entries show up here automatically."}
                    </p>
                  </div>
                </div>

                {/* ── Lane 3: Basecamp only → Pull ──────────────────────── */}
                <div>
                  <div className="flex items-center gap-2 mb-2 flex-wrap">
                    <h3 className="text-xs font-semibold text-blue-600 dark:text-blue-400 flex items-center gap-1.5">
                      <Cloud className="w-3.5 h-3.5" />
                      In Basecamp, not local ({basecampOnly.length})
                    </h3>
                    {basecampOnly.length > 0 && (
                      <>
                        <button
                          onClick={() => setSelectedPull(
                            selectedPull.size === basecampOnly.length ? new Set() : new Set(basecampOnly.map(e => e.id))
                          )}
                          className="text-[10px] text-muted-foreground hover:text-foreground underline underline-offset-2"
                        >
                          {selectedPull.size === basecampOnly.length ? "Select none" : "Select all"}
                        </button>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="ml-auto h-6 text-[10px] px-2 text-blue-600 dark:text-blue-400 hover:bg-blue-500/10 gap-1"
                          disabled={isBulkPulling || selectedPullValid.length === 0}
                          onClick={() => handlePull(selectedPullValid)}
                        >
                          {isBulkPulling ? <Loader2 className="w-3 h-3 animate-spin" /> : <ArrowDownToLine className="w-3 h-3" />}
                          Pull selected ({selectedPullValid.length})
                        </Button>
                      </>
                    )}
                  </div>
                  {selectedPullBlocked > 0 && (
                    <p className="text-[10px] text-amber-600 dark:text-amber-400 mb-2">
                      {selectedPullBlocked} selected {selectedPullBlocked === 1 ? "entry needs" : "entries need"} fixing (bad time or overlap) before {selectedPullBlocked === 1 ? "it" : "they"} can be pulled — skipped from the batch.
                    </p>
                  )}

                  {basecampOnly.length === 0 ? (
                    <p className="text-xs text-muted-foreground/70 py-3 px-1">Nothing to pull — Basecamp doesn't have anything new for this period.</p>
                  ) : (
                    <div className="space-y-2">
                      {basecampOnly.map(entry => {
                        const isChecked = selectedPull.has(entry.id);
                        const isRowPulling = pullingIds.has(entry.id);
                        const t = getTimes(entry);
                        const validation = validateEntryTimes(entry, t);
                        const explanation = explainBasecampOnly(entry, localOnly);
                        const startInvalid = timeToMinutes(t.startTime) === null;
                        const endInvalid = timeToMinutes(t.endTime) === null;
                        const hasBlockingIssue = validation.errors.length > 0 || validation.overlaps.length > 0;

                        return (
                          <div
                            key={entry.id}
                            className={`p-3 rounded-lg border transition-colors ${
                              isChecked ? "bg-blue-500/5 border-blue-500/20" : "bg-muted/30 border-border opacity-50"
                            }`}
                          >
                            <div className="flex items-start gap-2">
                              <Checkbox
                                checked={isChecked}
                                disabled={isRowPulling}
                                onCheckedChange={() => setSelectedPull(prev => {
                                  const next = new Set(prev);
                                  next.has(entry.id) ? next.delete(entry.id) : next.add(entry.id);
                                  return next;
                                })}
                                className="mt-0.5 shrink-0"
                              />
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-2 flex-wrap mb-1">
                                  {entry.parsedTicketId && (
                                    <Badge variant="outline" className="text-[10px] font-mono border-primary/30 text-primary bg-primary/10">
                                      {entry.parsedTicketId}
                                    </Badge>
                                  )}
                                  <span className="text-[10px] text-muted-foreground font-mono">{entry.date}</span>
                                  <Badge variant="outline" className="text-[9px] border-blue-500/20 text-blue-600 dark:text-blue-400 bg-blue-500/10 ml-auto">
                                    {entry.hours.toFixed(2)}h
                                  </Badge>
                                </div>
                                <p className="text-xs text-foreground/80 mb-1.5 line-clamp-2">{entry.description}</p>

                                <p className="text-[10px] text-muted-foreground/80 flex items-start gap-1 mb-2">
                                  <Info className="w-3 h-3 shrink-0 mt-0.5" />
                                  <span>
                                    {explanation.candidateLabel && (
                                      <>Closest local entry: <span className="text-foreground/70">{explanation.candidateLabel}</span> — </>
                                    )}
                                    {explanation.reason}
                                  </span>
                                </p>

                                {/* Editable times */}
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="text-[10px] text-muted-foreground shrink-0">Times:</span>
                                  <Input
                                    value={t.startTime}
                                    onChange={e => setTimeOverride(entry.id, "startTime", e.target.value)}
                                    className={`h-5 w-16 text-[10px] font-mono bg-muted/30 px-1.5 text-center ${
                                      startInvalid ? "border-destructive text-destructive" : "border-border"
                                    }`}
                                    placeholder="09:00"
                                  />
                                  <span className="text-[10px] text-muted-foreground">–</span>
                                  <Input
                                    value={t.endTime}
                                    onChange={e => setTimeOverride(entry.id, "endTime", e.target.value)}
                                    className={`h-5 w-16 text-[10px] font-mono bg-muted/30 px-1.5 text-center ${
                                      endInvalid ? "border-destructive text-destructive" : "border-border"
                                    }`}
                                    placeholder="10:00"
                                  />
                                  {validation.durationHours !== null && (
                                    <Badge
                                      variant="outline"
                                      className={`text-[9px] ${
                                        validation.durationMismatch
                                          ? "border-amber-500/30 text-amber-600 dark:text-amber-400 bg-amber-500/10"
                                          : "border-green-500/20 text-green-600 dark:text-green-400 bg-green-500/10"
                                      }`}
                                    >
                                      {validation.durationHours.toFixed(2)}h{validation.durationMismatch ? ` ≠ ${entry.hours.toFixed(2)}h source` : " ✓"}
                                    </Badge>
                                  )}
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    className="ml-auto h-6 text-[10px] px-2 text-blue-600 dark:text-blue-400 hover:bg-blue-500/10 gap-1"
                                    disabled={hasBlockingIssue || isRowPulling}
                                    onClick={() => handlePull([entry])}
                                  >
                                    {isRowPulling ? <Loader2 className="w-3 h-3 animate-spin" /> : <ArrowDownToLine className="w-3 h-3" />}
                                    Pull
                                  </Button>
                                </div>

                                {validation.errors.length > 0 && (
                                  <p className="text-[10px] text-destructive flex items-center gap-1 mt-1.5">
                                    <XCircle className="w-3 h-3 shrink-0" /> {validation.errors[0]}
                                  </p>
                                )}
                                {validation.overlaps.length > 0 && (
                                  <div className="mt-1.5 p-1.5 rounded border border-destructive/30 bg-destructive/10 text-[10px] text-destructive flex items-start gap-1">
                                    <AlertTriangle className="w-3 h-3 shrink-0 mt-0.5" />
                                    <span>
                                      Overlaps existing local {validation.overlaps.length === 1 ? "entry" : "entries"}: {" "}
                                      {validation.overlaps.map(o => `${o.ticketId} ${o.startTime}–${o.endTime}`).join(", ")}. Adjust the times before pulling.
                                    </span>
                                  </div>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* ── Persistent pull result panel ──────────────────────── */}
                <AnimatePresence>
                  {pullResult && (
                    <motion.div
                      key="pull-result"
                      initial={reduceMotion ? false : { opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={reduceMotion ? undefined : { opacity: 0, y: -6 }}
                      transition={{ duration: reduceMotion ? 0 : 0.18 }}
                      className="p-3 rounded-lg border border-border bg-muted/20 space-y-2"
                    >
                      <div className="flex items-center gap-2">
                        {pullResult.failed.length === 0
                          ? <CheckCircle2 className="w-4 h-4 text-green-600 dark:text-green-400 shrink-0" />
                          : <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />}
                        <p className="text-xs font-medium text-foreground">
                          {pullResult.succeeded} {pullResult.succeeded === 1 ? "entry" : "entries"} pulled
                          {pullResult.failed.length > 0 && `, ${pullResult.failed.length} failed`}
                        </p>
                        <Button variant="ghost" size="sm" className="ml-auto h-6 text-[10px] px-2" onClick={() => setPullResult(null)}>
                          Dismiss
                        </Button>
                      </div>
                      {pullResult.failed.length > 0 && (
                        <>
                          <ul className="space-y-1 pl-1">
                            {pullResult.failed.map(({ entry, message }) => (
                              <li key={entry.id} className="text-[10px] text-destructive flex items-start gap-1">
                                <XCircle className="w-3 h-3 shrink-0 mt-0.5" />
                                <span>{message}</span>
                              </li>
                            ))}
                          </ul>
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-6 text-[10px] px-2 gap-1 bg-transparent"
                            onClick={handleRetryFailed}
                          >
                            <RefreshCw className="w-3 h-3" /> Retry failed only ({pullResult.failed.length})
                          </Button>
                        </>
                      )}
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            )
          ) : null}
        </ScrollArea>

        <div className="flex justify-end shrink-0 pt-2 border-t border-border">
          <Button variant="outline" size="sm" className="bg-transparent border-border text-xs" onClick={onClose}>
            Close
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
