/**
 * "Draft my day": paste attendance, review what the evidence suggests, save.
 * Nothing is written until the review is confirmed.
 */
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getListEntriesQueryKey } from "@workspace/api-client-react";
import { AlertTriangle, Loader2, Plus, Trash2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";

interface Row { id: number; startTime: string; endTime: string; ticketId: string; description: string; sources: string[] }
interface Gap { startTime: string; endTime: string; hint: string }
interface Draft {
  entries: Omit<Row, "id">[];
  gaps: Gap[];
  warnings: string[];
  scanned: { roots: string[]; repos: number; git: number; claude: number };
}

async function post<T>(url: string, body: unknown): Promise<T> {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `Request failed (${r.status})`);
  return data as T;
}

function rowProblem(row: Row, rows: Row[]): string | null {
  if (!row.startTime || !row.endTime || row.endTime <= row.startTime) return "End must be after start";
  if (!row.ticketId.trim()) return "Add a ticket";
  if (!row.description.trim()) return "Add a description";
  if (rows.some(o => o.id !== row.id && row.startTime < o.endTime && o.startTime < row.endTime)) return "Overlaps another row";
  return null;
}

export function DraftDayModal({ isOpen, onClose, date }: { isOpen: boolean; onClose: () => void; date: string }) {
  const [attendance, setAttendance] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nextId = useRef(0);
  const queryClient = useQueryClient();
  const { toast } = useToast();

  // A different day is a different draft.
  useEffect(() => {
    setAttendance("");
    setDraft(null);
    setRows([]);
    setError(null);
  }, [date]);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  };

  const generate = () => run(async () => {
    const result = await post<Draft>("/api/entries/draft-day", { date, attendance });
    setDraft(result);
    setRows(result.entries.map(e => ({ ...e, id: nextId.current++ })));
  });

  const save = () => run(async () => {
    const result = await post<{ created: number; skipped: string[]; errors: string[] }>("/api/entries/bulk-import", {
      entries: rows.map(({ startTime, endTime, ticketId, description }) => ({ date, startTime, endTime, ticketId, description })),
    });
    queryClient.invalidateQueries({ queryKey: getListEntriesQueryKey({ date }) });
    queryClient.invalidateQueries({ queryKey: ["/api/analytics"] });
    const problems = [...result.errors, ...result.skipped.map(s => `${s}: already saved`)];
    toast({ title: `Saved ${result.created} ${result.created === 1 ? "entry" : "entries"}` });
    // Keep what was not saved, with the user's edits, so it can be fixed.
    const left = rows.filter(r => problems.some(p => p.startsWith(`${date} ${r.startTime}–${r.endTime}`)));
    setRows(left);
    if (problems.length) setError(`Not saved: ${problems.join("; ")}`);
    else {
      setDraft(null);
      onClose();
    }
  });

  const update = (id: number, patch: Partial<Row>) => setRows(rs => rs.map(r => (r.id === id ? { ...r, ...patch } : r)));

  const addGap = (gap: Gap) => {
    setRows(rs => [...rs, { id: nextId.current++, startTime: gap.startTime, endTime: gap.endTime, ticketId: "", description: gap.hint, sources: [] }]
      .sort((a, b) => a.startTime.localeCompare(b.startTime)));
    setDraft(d => d && { ...d, gaps: d.gaps.filter(g => g !== gap) });
  };

  const hours = rows.reduce((sum, r) => {
    const [sh, sm] = r.startTime.split(":").map(Number);
    const [eh, em] = r.endTime.split(":").map(Number);
    return sum + Math.max(0, eh * 60 + em - sh * 60 - sm) / 60;
  }, 0);
  const blocked = rows.some(r => rowProblem(r, rows));

  return (
    <Dialog open={isOpen} onOpenChange={open => !open && onClose()}>
      <DialogContent
        className="sm:max-w-3xl max-h-[90vh] overflow-y-auto"
        // A stray click must not throw away a reviewed draft.
        onInteractOutside={e => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>Draft my day: {date}</DialogTitle>
          <DialogDescription>
            Built from your git activity and Claude Code sessions. Review every row; nothing is saved until you confirm.
          </DialogDescription>
        </DialogHeader>

        <label className="text-sm font-medium" htmlFor="attendance">Attendance (optional)</label>
        <Textarea
          id="attendance"
          value={attendance}
          onChange={e => setAttendance(e.target.value)}
          placeholder={"Paste your on desk / off posts with their times, or ranges:\n09:00-13:00\n14:00-18:00"}
          className="font-mono text-xs min-h-24"
        />
        <Button onClick={generate} disabled={busy} variant={draft ? "outline" : "default"} className="self-start">
          {busy && <Loader2 className="w-4 h-4 animate-spin" />}
          {draft ? "Draft again" : "Draft"}
        </Button>

        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}

        {draft && (
          <>
            <p className="text-xs text-muted-foreground">
              Scanned {draft.scanned.repos} repo(s) under {draft.scanned.roots.join(", ")}: {draft.scanned.git} git
              records, {draft.scanned.claude} prompts.
              {draft.scanned.repos < 2 && " To include more repos, set the parent folder in Settings."}
            </p>
            {draft.warnings.map(w => (
              <p key={w} className="flex gap-2 text-sm text-amber-600 dark:text-amber-400">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" /> {w}
              </p>
            ))}

            <ul className="space-y-2">
              {rows.map(row => {
                const problem = rowProblem(row, rows);
                return (
                  <li key={row.id} className="rounded-lg border border-border p-3 space-y-2">
                    <div className="flex flex-wrap gap-2 items-center">
                      <Input aria-label="Start time" type="time" value={row.startTime} onChange={e => update(row.id, { startTime: e.target.value })} className="w-28" />
                      <Input aria-label="End time" type="time" value={row.endTime} onChange={e => update(row.id, { endTime: e.target.value })} className="w-28" />
                      <Input aria-label="Ticket" value={row.ticketId} onChange={e => update(row.id, { ticketId: e.target.value })} className="w-40 font-mono" placeholder="Ticket" />
                      <span className="text-xs text-muted-foreground">{row.sources.join(" + ") || "added by you"}</span>
                      <Button aria-label="Remove row" variant="ghost" size="icon" className="ml-auto" onClick={() => setRows(rs => rs.filter(r => r.id !== row.id))}>
                        <Trash2 className="w-4 h-4" />
                      </Button>
                    </div>
                    <Input aria-label="Description" value={row.description} onChange={e => update(row.id, { description: e.target.value })} placeholder="What did you do?" />
                    {problem && <p className="text-xs text-destructive">{problem}</p>}
                  </li>
                );
              })}
            </ul>

            {draft.gaps.length > 0 && (
              <div className="space-y-1">
                <p className="text-sm font-medium">Unexplained time</p>
                {draft.gaps.map(gap => (
                  <button key={gap.startTime} type="button" onClick={() => addGap(gap)} className="w-full flex items-center gap-2 rounded-lg border border-dashed border-border px-3 py-2 text-left text-sm hover:bg-primary/5">
                    <Plus className="w-4 h-4 shrink-0" />
                    <span className="font-mono">{gap.startTime}–{gap.endTime}</span>
                    <span className="truncate text-muted-foreground">{gap.hint || "no activity found"}</span>
                  </button>
                ))}
              </div>
            )}

            <Button onClick={save} disabled={busy || blocked || rows.length === 0}>
              Save {rows.length} {rows.length === 1 ? "entry" : "entries"} ({hours.toFixed(2)}h)
            </Button>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
