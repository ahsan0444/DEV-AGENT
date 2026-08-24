/**
 * @file bulk-import-modal.tsx
 *
 * Two-phase modal for bulk-importing time log entries from pasted text.
 *
 * Phase 1 — Paste:  Large textarea + "Parse" button
 * Phase 2 — Review: Editable table of parsed entries + "Import" button
 * Phase 3 — Done:   Import summary (imported / skipped / failed) + Close
 *
 * The parser handles:
 *   - Date headers: **11/03/25**, 11/03/25, 2025-03-11
 *   - Entry lines:  09:26 10:14 OMGXI-9299 – description
 *   - Markdown bold stripped, dashes/em-dashes as separators
 *
 * Design note: this modal exists because the real time log lives in a text
 * file or chat and gets pasted in periodically. Silent line-dropping or a
 * stale duration badge means hours quietly go missing from the DB, analytics,
 * and the daily email — so nothing here fails silently. Unparsed lines and
 * invalid rows are always shown and always actionable.
 */

import { useState, useEffect, useMemo } from "react";
import { useBulkParseEntries, useBulkImportEntries } from "@workspace/api-client-react/src/generated/api";
import type { ParsedBulkEntry, BulkParseResult, BulkImportResult } from "@workspace/api-client-react/src/generated/api.schemas";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Loader2, FileText, Check, AlertTriangle, ChevronLeft,
  ChevronDown, ChevronRight, Trash2, Wrench,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";

interface BulkImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  onImported: () => void;
  /**
   * Pre-drafted entries (e.g. from "Reconstruct Day") to review immediately —
   * skips the paste phase and opens straight into the review grid.
   */
  initialEntries?: ParsedBulkEntry[];
}

// ─────────────────────────────────────────────────────────
// Local types
//
// The backend's /api/entries/bulk-parse response was extended with an
// additive `unparsed` array (see artifacts/api-server/src/routes/entries.ts).
// The generated client types haven't been regenerated from the OpenAPI spec
// yet, so we read it via a local shape here rather than touching generated
// files.
// ─────────────────────────────────────────────────────────
interface UnparsedLine {
  line: number;
  text: string;
  reason: string;
}

/**
 * A row in the review grid — a parsed entry plus a stable client-side id.
 *
 * Deliberately not `extends ParsedBulkEntry`: this repo's generated API
 * client types resolve against a project-reference build that isn't always
 * up to date (pre-existing TS6305 issue), and an `extends` clause on a type
 * that resolves poorly can silently drop the inherited members. Spelling the
 * fields out here keeps this component's typing solid regardless of that.
 */
interface DraftRow {
  date: string;
  startTime: string;
  endTime: string;
  ticketId: string;
  description: string;
  durationHours: number;
  id: string;
  /** True if this row was created via "Fix manually" on an unparsed line. */
  isManualFix?: boolean;
}

/** Fields on a row that can be directly edited via the review-grid inputs. */
type EditableField = "date" | "startTime" | "endTime" | "ticketId" | "description";

let rowIdCounter = 0;
const nextRowId = () => `row-${++rowIdCounter}`;

const SAMPLE_TEXT = `11/03/25

09:26 10:14 OMGXI-9299 – Reviewed ticket and identified hardcoded labels
10:14 11:31 OMGXI-9299 – Traced strings in gantt.tt

12/03/25

09:34 10:29 OMGXI-9299 – Fixed Reply button localisation`;

const TIME_RE = /^([01]?\d|2[0-3]):[0-5]\d$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Computes decimal hours between two HH:MM strings, or NaN if either is malformed. */
function computeDuration(start: string, end: string): number {
  if (!TIME_RE.test(start) || !TIME_RE.test(end)) return NaN;
  const [sh, sm] = start.split(":").map(Number);
  const [eh, em] = end.split(":").map(Number);
  return (eh * 60 + em - (sh * 60 + sm)) / 60;
}

interface RowIssues {
  badStartTime: boolean;
  badEndTime: boolean;
  endBeforeStart: boolean;
  noTicket: boolean;
  noDate: boolean;
  overlap: boolean;
  valid: boolean;
}

/** Validates a single row against itself and against every other row (for overlap detection). */
function validateRow(row: DraftRow, all: DraftRow[]): RowIssues {
  const badStartTime = !TIME_RE.test(row.startTime);
  const badEndTime = !TIME_RE.test(row.endTime);
  const duration = computeDuration(row.startTime, row.endTime);
  const endBeforeStart = !badStartTime && !badEndTime && duration <= 0;
  const noTicket = !row.ticketId.trim();
  const noDate = !DATE_RE.test(row.date);

  const overlap = !badStartTime && !badEndTime && !endBeforeStart && !noDate && all.some(other => {
    if (other.id === row.id || other.date !== row.date) return false;
    if (!TIME_RE.test(other.startTime) || !TIME_RE.test(other.endTime)) return false;
    return row.startTime < other.endTime && other.startTime < row.endTime;
  });

  return {
    badStartTime, badEndTime, endBeforeStart, noTicket, noDate, overlap,
    valid: !badStartTime && !badEndTime && !endBeforeStart && !noTicket && !noDate && !overlap,
  };
}

/** Builds the same "date start–end ticket" key the server uses in bulk-import's `skipped` list. */
function rowKey(row: Pick<DraftRow, "date" | "startTime" | "endTime" | "ticketId">): string {
  return `${row.date} ${row.startTime}–${row.endTime} ${row.ticketId}`;
}

export function BulkImportModal({ isOpen, onClose, onImported, initialEntries }: BulkImportModalProps) {
  const { toast } = useToast();
  const [phase, setPhase] = useState<"paste" | "review" | "done">("paste");
  const [text, setText] = useState("");
  const [rows, setRows] = useState<DraftRow[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [unparsedLines, setUnparsedLines] = useState<UnparsedLine[]>([]);
  const [formatPanelOpen, setFormatPanelOpen] = useState(true);
  const [importResult, setImportResult] = useState<BulkImportResult | null>(null);
  const [expandedResult, setExpandedResult] = useState<"created" | "skipped" | "errors" | null>(null);
  const [fromReconstruction, setFromReconstruction] = useState(false);

  // Pre-drafted entries (from "Reconstruct Day") skip straight to review.
  useEffect(() => {
    if (!isOpen || !initialEntries) return;
    const newRows: DraftRow[] = initialEntries.map(e => ({ ...e, id: nextRowId() }));
    setRows(newRows);
    setSelected(new Set(newRows.filter(r => validateRow(r, newRows).valid).map(r => r.id)));
    setUnparsedLines([]);
    setFromReconstruction(true);
    setPhase("review");
  }, [isOpen, initialEntries]);

  const { mutate: parse, isPending: isParsing } = useBulkParseEntries();
  const { mutate: importEntries, isPending: isImporting } = useBulkImportEntries();

  // Re-validated on every render off current row state — duration and
  // validity always reflect what's actually in the inputs right now, never
  // a stale value from the initial parse.
  const validations = useMemo(() => {
    const map = new Map<string, RowIssues>();
    for (const row of rows) map.set(row.id, validateRow(row, rows));
    return map;
  }, [rows]);

  const invalidCount = rows.reduce((n, r) => n + (validations.get(r.id)?.valid ? 0 : 1), 0);

  // Invalid rows can never stay selected for import — this runs after every
  // edit so fixing a row doesn't silently leave it deselected forever, but
  // breaking one immediately drops it from the batch.
  useEffect(() => {
    setSelected(prev => {
      let changed = false;
      const next = new Set(prev);
      for (const row of rows) {
        if (!validations.get(row.id)?.valid && next.has(row.id)) {
          next.delete(row.id);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [rows, validations]);

  const handleParse = () => {
    parse(
      { data: { text } },
      {
        onSuccess: (result: BulkParseResult & { unparsed?: UnparsedLine[] }) => {
          const unparsed = result.unparsed ?? [];
          if (!result.entries.length && !unparsed.length) {
            toast({ title: "Nothing found", description: "No valid log entries were detected in the pasted text.", variant: "destructive" });
            return;
          }
          const newRows: DraftRow[] = result.entries.map((e: ParsedBulkEntry) => ({ ...e, id: nextRowId() }));
          setRows(newRows);
          setUnparsedLines(unparsed);
          setSelected(new Set(newRows.filter(r => validateRow(r, newRows).valid).map(r => r.id)));
          setPhase("review");
        },
        onError: () => toast({ title: "Parse failed", variant: "destructive" }),
      }
    );
  };

  const handleImport = () => {
    const toImport = rows
      .filter(r => selected.has(r.id))
      .map(({ id, isManualFix, ...rest }) => rest);
    if (!toImport.length) return;
    importEntries(
      { data: { entries: toImport } },
      {
        onSuccess: (result: BulkImportResult) => {
          setImportResult(result);
          setExpandedResult(null);
          setPhase("done");
          onImported();
        },
        onError: () => toast({ title: "Import failed", variant: "destructive" }),
      }
    );
  };

  const handleClose = () => {
    setPhase("paste");
    setText("");
    setRows([]);
    setSelected(new Set());
    setUnparsedLines([]);
    setImportResult(null);
    setExpandedResult(null);
    setFormatPanelOpen(true);
    setFromReconstruction(false);
    onClose();
  };

  const toggleRow = (id: string) => {
    if (!validations.get(id)?.valid) return; // invalid rows can't be (re)selected
    setSelected(prev => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const updateRow = (id: string, field: EditableField, value: string) => {
    setRows(prev => prev.map(r => {
      if (r.id !== id) return r;
      const updated: DraftRow = { ...r, [field]: value };
      // Recompute duration immediately so the badge never shows a stale value.
      if (field === "startTime" || field === "endTime") {
        const d = computeDuration(updated.startTime, updated.endTime);
        updated.durationHours = Number.isFinite(d) ? d : 0;
      }
      return updated;
    }));
  };

  const removeRow = (id: string) => {
    setRows(prev => prev.filter(r => r.id !== id));
    setSelected(prev => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  };

  /** Turns a dropped/unparsed line into an editable blank row, pre-filled with its raw text. */
  const fixManually = (u: UnparsedLine) => {
    const newRow: DraftRow = {
      id: nextRowId(),
      date: rows.find(r => DATE_RE.test(r.date))?.date ?? "",
      startTime: "",
      endTime: "",
      ticketId: "",
      description: u.text,
      durationHours: 0,
      isManualFix: true,
    };
    setRows(prev => [...prev, newRow]);
    setUnparsedLines(prev => prev.filter(x => x !== u));
  };

  /** Copies the date so the user can jump there via the date navigator — this modal has no route to navigate directly. */
  const goToDate = (date: string) => {
    if (!date) return;
    navigator.clipboard.writeText(date).then(() => {
      toast({ title: "Date copied", description: `${date} — paste into the date navigator to jump there.` });
    });
  };

  // Cmd/Ctrl+Enter triggers the primary action for the current phase.
  useEffect(() => {
    if (!isOpen) return;
    const handler = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key !== "Enter") return;
      if (phase === "paste" && text.trim() && !isParsing) {
        e.preventDefault();
        handleParse();
      } else if (phase === "review" && selected.size > 0 && !isImporting) {
        e.preventDefault();
        handleImport();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, phase, text, isParsing, isImporting, selected, rows]);

  // Group parsed rows by date; rows created via "Fix manually" (which may
  // have no date yet) are shown separately so they don't vanish from view.
  const manualRows = rows.filter(r => r.isManualFix);
  const dateRows = rows.filter(r => !r.isManualFix);
  const byDate = dateRows.reduce<Record<string, DraftRow[]>>((acc, r) => {
    (acc[r.date] ??= []).push(r);
    return acc;
  }, {});

  // ── "Done" phase derived data ──────────────────────────────────────────
  const submittedRows = rows.filter(r => importResult && selected.has(r.id));
  const skippedKeySet = new Set(importResult?.skipped ?? []);
  const errorRows = importResult?.errors ?? [];
  const skippedRows = submittedRows.filter(r => skippedKeySet.has(rowKey(r)));
  const createdRows = submittedRows.filter(r =>
    !skippedKeySet.has(rowKey(r)) && !errorRows.some((e: string) => e.startsWith(`${r.date} ${r.startTime}:`))
  );
  const affectedDates = [...new Set(submittedRows.map(r => r.date))].sort();

  return (
    <Dialog open={isOpen} onOpenChange={handleClose}>
      <DialogContent className="sm:max-w-[740px] max-h-[90vh] p-0 gap-0 bg-card border-border text-foreground flex flex-col overflow-hidden">
        <DialogHeader className="shrink-0 px-6 py-4 border-b border-border space-y-0.5">
          <DialogTitle className="text-lg font-bold tracking-tight flex items-center gap-2">
            <FileText className="w-4 h-4 text-violet-600 dark:text-violet-400" />
            {fromReconstruction ? "Reconstructed Day" : "Bulk Import Logs"}
          </DialogTitle>
          <DialogDescription className="text-muted-foreground text-xs">
            {phase === "paste"
              ? "Paste your time log text below. Supports any date/time format."
              : phase === "review"
              ? fromReconstruction
                ? `Drafted ${rows.length} entr${rows.length === 1 ? "y" : "ies"} from today's git commits — review before importing.`
                : `Review ${rows.length} parsed row${rows.length === 1 ? "" : "s"} — uncheck any you don't want to import.`
              : "Import complete."}
          </DialogDescription>
        </DialogHeader>

        {/* ── Phase 1: Paste ── */}
        {phase === "paste" && (
          <div className="flex flex-col gap-3 flex-1 min-h-0 px-6 py-4">
            {/* Persistent, collapsible format guide — stays visible while typing, unlike a placeholder. */}
            <div className="shrink-0 rounded-lg border border-border bg-muted/20">
              <div className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium text-muted-foreground">
                <button
                  type="button"
                  onClick={() => setFormatPanelOpen(o => !o)}
                  className="flex items-center gap-2 hover:text-foreground transition-colors"
                >
                  {formatPanelOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                  Expected format
                </button>
                <button
                  type="button"
                  onClick={() => setText(SAMPLE_TEXT)}
                  className="ml-auto text-[11px] font-normal text-violet-600 dark:text-violet-400 hover:underline"
                >
                  Load sample
                </button>
              </div>
              {formatPanelOpen && (
                <div className="px-3 pb-3">
                  <pre className="text-[11px] font-mono text-muted-foreground bg-muted/30 rounded-md p-2.5 overflow-x-auto whitespace-pre-wrap leading-relaxed">
{SAMPLE_TEXT}
                  </pre>
                </div>
              )}
            </div>

            <Textarea
              placeholder="Paste your log here…"
              value={text}
              onChange={e => setText(e.target.value)}
              className="flex-1 min-h-[220px] bg-muted/30 border-border text-sm font-mono resize-none focus-visible:ring-primary/50"
            />
            <div className="flex items-center justify-between gap-2 shrink-0">
              <span className="text-[10px] text-muted-foreground hidden sm:inline">
                <kbd className="px-1.5 py-0.5 rounded bg-muted/30 border border-border font-mono text-[9px]">⌘/Ctrl</kbd>{" "}
                +{" "}
                <kbd className="px-1.5 py-0.5 rounded bg-muted/30 border border-border font-mono text-[9px]">Enter</kbd>{" "}
                to parse
              </span>
              <div className="flex gap-2">
                <Button variant="outline" size="sm" className="bg-transparent border-border text-xs" onClick={handleClose}>
                  Cancel
                </Button>
                <Button
                  size="sm"
                  disabled={!text.trim() || isParsing}
                  onClick={handleParse}
                  className="bg-violet-600 hover:bg-violet-500 text-white text-xs gap-1.5"
                >
                  {isParsing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileText className="w-3.5 h-3.5" />}
                  Parse Log
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* ── Phase 2: Review ── */}
        {phase === "review" && (
          <div className="flex flex-col gap-3 flex-1 min-h-0 px-6 pt-4">
            <div className="flex items-center gap-2 shrink-0">
              <Button
                variant="ghost"
                size="sm"
                className="text-muted-foreground text-xs gap-1 hover:text-foreground"
                onClick={() => setPhase("paste")}
              >
                <ChevronLeft className="w-3.5 h-3.5" /> Back
              </Button>
              <div className="flex gap-2 ml-auto">
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-xs text-muted-foreground"
                  onClick={() => setSelected(new Set(rows.filter(r => validations.get(r.id)?.valid).map(r => r.id)))}
                >
                  Select all
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-xs text-muted-foreground"
                  onClick={() => setSelected(new Set())}
                >
                  Deselect all
                </Button>
              </div>
            </div>

            {/* Unparsed lines — the highest-priority fix: nothing from the paste vanishes silently. */}
            {unparsedLines.length > 0 && (
              <div className="shrink-0 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 space-y-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-amber-600 dark:text-amber-400">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  {unparsedLines.length} {unparsedLines.length === 1 ? "line" : "lines"} couldn't be parsed
                </div>
                <div className="space-y-1.5 max-h-32 overflow-y-auto pr-1">
                  {unparsedLines.map((u) => (
                    <div key={u.line} className="flex items-center justify-between gap-2 rounded-md bg-background/60 border border-amber-500/20 px-2 py-1.5">
                      <div className="min-w-0">
                        <span className="font-mono text-[10px] text-muted-foreground mr-2">L{u.line}</span>
                        <span className="font-mono text-[11px] text-foreground/80 break-all">{u.text}</span>
                        <p className="text-[10px] text-muted-foreground mt-0.5">{u.reason}</p>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-6 text-[10px] shrink-0 gap-1 border-amber-500/30 bg-transparent text-amber-600 dark:text-amber-400 hover:bg-amber-500/10"
                        onClick={() => fixManually(u)}
                      >
                        <Wrench className="w-3 h-3" /> Fix manually
                      </Button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex-1 min-h-0 overflow-y-auto pr-1">
              <div className="space-y-4 pb-2">
                {manualRows.length > 0 && (
                  <div>
                    <div className="text-[10px] font-semibold text-amber-600 dark:text-amber-400 uppercase tracking-wider mb-2 flex items-center gap-2">
                      <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                      Needs review
                    </div>
                    <div className="space-y-1.5">
                      {manualRows.map(row => (
                        <EntryRow
                          key={row.id}
                          row={row}
                          showDateField
                          isChecked={selected.has(row.id)}
                          issues={validations.get(row.id)!}
                          onToggle={() => toggleRow(row.id)}
                          onChange={(field, value) => updateRow(row.id, field, value)}
                          onRemove={() => removeRow(row.id)}
                        />
                      ))}
                    </div>
                  </div>
                )}

                {Object.entries(byDate).map(([date, dateRowsForDate]) => (
                  <div key={date}>
                    <div className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-2 flex items-center gap-2">
                      <span className="w-1.5 h-1.5 rounded-full bg-violet-400" />
                      {new Date(date + "T12:00:00").toLocaleDateString("en-GB", { weekday: "short", day: "2-digit", month: "short", year: "numeric" })}
                      <span className="text-muted-foreground/50 ml-auto">
                        {dateRowsForDate.length} entries · {dateRowsForDate.reduce((s, r) => {
                          const d = computeDuration(r.startTime, r.endTime);
                          return s + (Number.isFinite(d) ? d : 0);
                        }, 0).toFixed(1)}h
                      </span>
                    </div>
                    <div className="space-y-1.5">
                      {dateRowsForDate.map(row => (
                        <EntryRow
                          key={row.id}
                          row={row}
                          showDateField={false}
                          isChecked={selected.has(row.id)}
                          issues={validations.get(row.id)!}
                          onToggle={() => toggleRow(row.id)}
                          onChange={(field, value) => updateRow(row.id, field, value)}
                          onRemove={() => removeRow(row.id)}
                        />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between shrink-0 pt-2 border-t border-border gap-2 flex-wrap">
              <div className="flex items-center gap-3">
                <span className="text-xs text-muted-foreground">
                  {selected.size} of {rows.length} entries selected
                </span>
                {invalidCount > 0 && (
                  <span className="text-[10px] text-amber-600 dark:text-amber-400 flex items-center gap-1">
                    <AlertTriangle className="w-3 h-3" /> {invalidCount} row{invalidCount === 1 ? "" : "s"} need fixing
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[10px] text-muted-foreground hidden sm:inline">
                  <kbd className="px-1.5 py-0.5 rounded bg-muted/30 border border-border font-mono text-[9px]">⌘/Ctrl</kbd>
                  +
                  <kbd className="px-1.5 py-0.5 rounded bg-muted/30 border border-border font-mono text-[9px]">Enter</kbd>
                </span>
                <Button variant="outline" size="sm" className="bg-transparent border-border text-xs" onClick={handleClose}>
                  Cancel
                </Button>
                <Button
                  size="sm"
                  disabled={selected.size === 0 || isImporting}
                  onClick={handleImport}
                  className="bg-violet-600 hover:bg-violet-500 text-white text-xs gap-1.5"
                >
                  {isImporting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                  Import {selected.size} {selected.size === 1 ? "entry" : "entries"}
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* ── Phase 3: Done ── */}
        {phase === "done" && importResult && (
          <div className="flex flex-col gap-4 flex-1 min-h-0 px-6 py-4">
            <div className="flex flex-col items-center text-center gap-2 shrink-0">
              <div className={`w-12 h-12 rounded-full flex items-center justify-center border ${
                importResult.errors.length > 0
                  ? "bg-destructive/10 border-destructive/20"
                  : "bg-green-500/10 border-green-500/20"
              }`}>
                {importResult.errors.length > 0
                  ? <AlertTriangle className="w-6 h-6 text-destructive" />
                  : <Check className="w-6 h-6 text-green-600 dark:text-green-400" />}
              </div>
              <p className="text-sm text-foreground font-medium">
                {importResult.created} imported
                {importResult.skipped.length > 0 && ` · ${importResult.skipped.length} skipped (already logged)`}
                {importResult.errors.length > 0 && ` · ${importResult.errors.length} failed`}
              </p>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto space-y-2.5 px-1">
              {importResult.created > 0 && (
                <ResultSection
                  label={`${importResult.created} imported`}
                  tone="ok"
                  expanded={expandedResult === "created"}
                  onToggle={() => setExpandedResult(s => (s === "created" ? null : "created"))}
                  items={createdRows.map(r => `${r.date} ${r.startTime}–${r.endTime} ${r.ticketId} – ${r.description}`)}
                />
              )}
              {importResult.skipped.length > 0 && (
                <ResultSection
                  label={`${importResult.skipped.length} skipped (already logged)`}
                  tone="warn"
                  expanded={expandedResult === "skipped"}
                  onToggle={() => setExpandedResult(s => (s === "skipped" ? null : "skipped"))}
                  items={importResult.skipped}
                />
              )}
              {importResult.errors.length > 0 && (
                <ResultSection
                  label={`${importResult.errors.length} failed`}
                  tone="error"
                  expanded={expandedResult === "errors"}
                  onToggle={() => setExpandedResult(s => (s === "errors" ? null : "errors"))}
                  items={importResult.errors}
                />
              )}

              {affectedDates.length > 0 && (
                <div className="rounded-lg border border-border bg-muted/20 p-3 space-y-1.5">
                  <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-1">Dates affected</p>
                  {affectedDates.map(date => {
                    const forDate = submittedRows.filter(r => r.date === date);
                    const createdForDate = forDate.filter(r => createdRows.includes(r)).length;
                    const skippedForDate = forDate.filter(r => skippedRows.includes(r)).length;
                    return (
                      <div key={date} className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-mono text-foreground/80">
                          {new Date(date + "T12:00:00").toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" })}
                        </span>
                        <span className="text-muted-foreground text-[10px]">
                          {createdForDate} imported{skippedForDate > 0 ? `, ${skippedForDate} skipped` : ""} of {forDate.length}
                        </span>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-6 text-[10px] px-2 text-violet-600 dark:text-violet-400 hover:bg-violet-500/10 gap-1"
                          onClick={() => goToDate(date)}
                        >
                          Go to date <ChevronRight className="w-3 h-3" />
                        </Button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <Button size="sm" onClick={handleClose} className="self-center shrink-0">Close</Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ─────────────────────────────────────────────────────────
// EntryRow — one editable row in the review grid
// ─────────────────────────────────────────────────────────
interface EntryRowProps {
  row: DraftRow;
  showDateField: boolean;
  isChecked: boolean;
  issues: RowIssues;
  onToggle: () => void;
  onChange: (field: EditableField, value: string) => void;
  onRemove: () => void;
}

function EntryRow({ row, showDateField, isChecked, issues, onToggle, onChange, onRemove }: EntryRowProps) {
  const liveDuration = computeDuration(row.startTime, row.endTime);
  const hasDuration = Number.isFinite(liveDuration) && liveDuration > 0;
  const fieldClass = (bad: boolean, extra = "") =>
    `h-6 text-[11px] font-mono px-1.5 ${bad ? "border-destructive text-destructive bg-destructive/10" : `bg-muted/30 border-border ${extra}`}`;

  return (
    <div
      className={`rounded-lg border p-2.5 transition-all ${
        isChecked
          ? "bg-muted/30 border-border"
          : issues.valid
          ? "bg-transparent border-transparent opacity-40"
          : "bg-destructive/5 border-destructive/20"
      }`}
    >
      <div className="flex items-start gap-2">
        <input
          type="checkbox"
          checked={isChecked}
          disabled={!issues.valid}
          onChange={onToggle}
          className="mt-1.5 accent-violet-500 w-3.5 h-3.5 shrink-0 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
        />
        {/* Below sm: horizontal scroll instead of overlapping (fixed column widths,
            bounded description). At sm+: description flexes to fill the row. */}
        <div className="flex-1 min-w-0 overflow-x-auto sm:overflow-visible">
          <div className="flex items-center gap-2 min-w-max sm:min-w-0">
            <div
              className={`grid gap-1.5 items-center flex-1 min-w-0 ${
                showDateField ? "grid-cols-[6rem_5rem_5rem_7rem_10rem] sm:grid-cols-[6rem_5rem_5rem_7rem_1fr]" : "grid-cols-[5rem_5rem_7rem_10rem] sm:grid-cols-[5rem_5rem_7rem_1fr]"
              }`}
            >
              {showDateField && (
                <Input
                  value={row.date}
                  placeholder="YYYY-MM-DD"
                  onChange={ev => onChange("date", ev.target.value)}
                  className={fieldClass(issues.noDate, "text-center")}
                />
              )}
              <Input
                value={row.startTime}
                placeholder="HH:MM"
                onChange={ev => onChange("startTime", ev.target.value)}
                className={fieldClass(issues.badStartTime, "text-center")}
              />
              <Input
                value={row.endTime}
                placeholder="HH:MM"
                onChange={ev => onChange("endTime", ev.target.value)}
                className={fieldClass(issues.badEndTime || issues.endBeforeStart, "text-center")}
              />
              <Input
                value={row.ticketId}
                onChange={ev => onChange("ticketId", ev.target.value)}
                className={
                  issues.noTicket
                    ? fieldClass(true)
                    : "h-6 text-[11px] font-mono bg-muted/30 border-primary/20 px-1.5 text-primary"
                }
              />
              <Input
                value={row.description}
                onChange={ev => onChange("description", ev.target.value)}
                className="h-6 text-[11px] bg-muted/30 border-border px-1.5"
              />
            </div>
            <Badge
              variant="outline"
              className={`text-[9px] shrink-0 font-mono ${
                hasDuration ? "border-border text-muted-foreground" : "border-destructive/30 text-destructive"
              }`}
            >
              {hasDuration ? `${liveDuration.toFixed(2)}h` : "—"}
            </Badge>
            <Button
              variant="ghost"
              size="icon"
              className="h-5 w-5 text-red-500/60 dark:text-red-400/50 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-500/10 shrink-0"
              onClick={onRemove}
            >
              <Trash2 className="w-3 h-3" />
            </Button>
          </div>
        </div>
      </div>
      {!issues.valid && (
        <div className="flex flex-wrap gap-x-3 gap-y-0.5 mt-1.5 pl-6 text-[10px] text-destructive">
          {issues.noDate && <span>Date required (YYYY-MM-DD)</span>}
          {issues.badStartTime && <span>Invalid start time</span>}
          {issues.badEndTime && <span>Invalid end time</span>}
          {issues.endBeforeStart && <span>End must be after start</span>}
          {issues.noTicket && <span>Ticket ID required</span>}
          {issues.overlap && <span>Overlaps another entry on this date</span>}
        </div>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────
// ResultSection — expandable count → specific entries (done phase)
// ─────────────────────────────────────────────────────────
interface ResultSectionProps {
  label: string;
  tone: "ok" | "warn" | "error";
  expanded: boolean;
  onToggle: () => void;
  items: string[];
}

function ResultSection({ label, tone, expanded, onToggle, items }: ResultSectionProps) {
  const toneClass = {
    ok: "text-green-600 dark:text-green-400 border-green-500/20 bg-green-500/10",
    warn: "text-amber-600 dark:text-amber-400 border-amber-500/20 bg-amber-500/10",
    error: "text-destructive border-destructive/20 bg-destructive/10",
  }[tone];

  return (
    <div className={`rounded-lg border p-2.5 ${toneClass}`}>
      <button type="button" onClick={onToggle} className="w-full flex items-center gap-2 text-xs font-semibold">
        {expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
        {label}
      </button>
      {expanded && items.length > 0 && (
        <div className="mt-2 space-y-1 max-h-32 overflow-y-auto pr-1">
          {items.map((item, i) => (
            <p key={i} className="text-[11px] font-mono text-foreground/70 break-all">{item}</p>
          ))}
        </div>
      )}
    </div>
  );
}
