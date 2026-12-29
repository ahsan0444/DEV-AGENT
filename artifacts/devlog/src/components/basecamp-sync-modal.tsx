/**
 * @file basecamp-sync-modal.tsx
 *
 * Answers "what is missing from my Basecamp timesheet?" for a day, week or month,
 * and fixes it: push missing hours (after a preview of the to-dos they go to),
 * mark hand-logged ones as done, or pull Basecamp-only time into the log.
 * Comparison is by hours per day and ticket, so merged or reworded entries count.
 * The same screen serves SpunMeter (`service`), whose rows have the same shape.
 */

import { useTicketLabel } from "@/hooks/use-ticket-label";
import { useEffect, useState } from "react";
import { addDays, addMonths, addWeeks, format, parseISO } from "date-fns";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  useBasecampCompare,
  useBasecampPull,
} from "@workspace/api-client-react/src/generated/api";
import type { BasecampCompareResult, BasecampSyncRow } from "@workspace/api-client-react/src/generated/api.schemas";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { ChevronLeft, ChevronRight, Loader2, RefreshCw } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { seen } from "@/lib/sprint-api";

interface BasecampSyncModalProps {
  isOpen: boolean;
  onClose: () => void;
  date: string;  // YYYY-MM-DD
  service?: "basecamp" | "spunmeter";
}

type Range = "day" | "week" | "month";
type Planned = { entryId: number; date: string; ticketId: string; hours: number; todo: "existing" | "new" | "logged"; assign: boolean; issue?: string };
type DispatchReply = { error?: string; basecampPushed: number; basecampErrors: string[]; basecampNotes?: string[]; plan: Planned[] };

const STEP = { day: addDays, week: addWeeks, month: addMonths };

const STATUS: Record<BasecampSyncRow["status"], { label: string; dot: string }> = {
  missing: { label: "Not in Basecamp", dot: "bg-amber-500" },
  partial: { label: "Partly in Basecamp", dot: "bg-amber-500" },
  extra: { label: "Basecamp has more", dot: "bg-primary" },
  remote: { label: "Only in Basecamp", dot: "bg-primary" },
  synced: { label: "In sync", dot: "bg-green-500" },
};

const hours = (n: number) => `${n.toFixed(2)}h`;
const keyOf = (r: BasecampSyncRow) => `${r.date} ${r.ticketId}`;
const unsynced = (r: BasecampSyncRow) => r.local.filter(l => !l.basecampSynced);

async function post<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data as T;
}

const errorText = (e: unknown) => (e as any)?.data?.error ?? (e as Error)?.message ?? "Request failed";

export function BasecampSyncModal({ isOpen, onClose, date, service = "basecamp" }: BasecampSyncModalProps) {
  const ticketLabel = useTicketLabel();
  const spun = service === "spunmeter";
  const name = spun ? "SpunMeter" : "Basecamp";
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [range, setRange] = useState<Range>("month");
  const [anchor, setAnchor] = useState(date);
  const [showSynced, setShowSynced] = useState(false);
  // Rows the user ticked or unticked; missing rows start ticked if they name a ticket.
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [plan, setPlan] = useState<Planned[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [report, setReport] = useState<{ pushed: number; notes: string[] } | null>(null);

  const reset = () => { setPicked({}); setPlan(null); setReport(null); };

  useEffect(() => {
    if (isOpen) { setAnchor(date); reset(); }
  }, [isOpen, date]);

  const basecamp = useBasecampCompare(
    { date: anchor, range },
    { query: { enabled: isOpen && !spun, staleTime: 0, refetchOnWindowFocus: false } },
  );
  const spunmeter = useQuery<BasecampCompareResult>({
    queryKey: ["/api/spunmeter/compare", anchor, range],
    queryFn: async () => {
      const res = await fetch(`/api/spunmeter/compare?date=${anchor}&range=${range}`);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
      return body;
    },
    enabled: isOpen && spun, staleTime: 0, refetchOnWindowFocus: false, retry: false,
  });
  const { data, isLoading, error, refetch, isFetching } = spun ? spunmeter : basecamp;
  const { mutateAsync: pull } = useBasecampPull();

  const rows = data?.rows ?? [];
  const isPicked = (r: BasecampSyncRow) => picked[keyOf(r)] ?? (r.status === "missing" && !/^(misc)?$/i.test(r.ticketId.trim()));
  // A partly logged row is safe only if the unlogged entries fit in the gap, or hours get logged twice.
  const pushable = (r: BasecampSyncRow) => unsynced(r).length > 0 && (r.status === "missing" ||
    (r.status === "partial" && unsynced(r).reduce((s, l) => s + l.durationHours, 0) <= r.localHours - r.basecampHours + 0.03));
  const chosen = rows.filter(r => pushable(r) && isPicked(r));
  const chosenEntries = chosen.flatMap(unsynced);
  const chosenHours = chosenEntries.reduce((s, e) => s + e.durationHours, 0);
  const localTotal = rows.reduce((s, r) => s + r.localHours, 0);
  const remoteTotal = rows.reduce((s, r) => s + r.basecampHours, 0);
  const missingTotal = rows.reduce((s, r) => s + Math.max(0, r.status === "synced" ? 0 : r.localHours - r.basecampHours), 0);
  const shown = rows.filter(r => showSynced || r.status !== "synced");
  const days = [...new Set(shown.map(r => r.date))];

  const changed = async () => {
    await queryClient.invalidateQueries({ queryKey: ["/api/entries"] });
    queryClient.invalidateQueries({ queryKey: ["/api/analytics"] });
    await refetch();
  };

  const run = async (label: string, work: () => Promise<void>) => {
    setBusy(label);
    try { await work(); }
    catch (e) { toast({ title: name, description: errorText(e), variant: "destructive" }); }
    finally { setBusy(null); }
  };

  /** One dispatch call per day: same duplicate checks as the Dispatch button, never any email. */
  const dispatch = async (dryRun: boolean, ids: { date: string; id: number }[]) => {
    const byDate = new Map<string, number[]>();
    for (const e of ids) byDate.set(e.date, [...(byDate.get(e.date) ?? []), e.id]);
    const total = { pushed: 0, notes: [] as string[], plan: [] as Planned[] };
    let done = 0;
    for (const [day, entryIds] of byDate) {
      setBusy(`${dryRun ? "Checking" : "Pushing"} ${format(parseISO(day), "d MMM")} (${++done}/${byDate.size})`);
      try {
        const r = await post<DispatchReply>("/api/entries/submit-day", { date: day, entryIds, sendEmail: false, pushToBasecamp: true, dryRun });
        total.pushed += r.basecampPushed;
        total.plan.push(...r.plan);
        total.notes.push(...[...r.basecampErrors, ...(r.basecampNotes ?? [])].map(n => `${day}: ${n}`));
      } catch (e) {
        total.notes.push(`${day}: ${errorText(e)}`);
      }
    }
    return total;
  };

  const send = async (dryRun: boolean, ids: { date: string; id: number }[]) => {
    if (!spun) return dispatch(dryRun, ids);
    setBusy(dryRun ? `Checking ${ids.length} entries with ${name}` : `Sending ${ids.length} entries to ${name}`);
    type Reply = { pushed: number; plan: Planned[]; notes: string[]; created?: string[]; stopped?: boolean };
    const all = ids.map(e => e.id);
    // In batches, so a month is not one request that outlives the window's time limit.
    const total = { pushed: 0, plan: [] as Planned[], notes: [] as string[] };
    for (let i = 0; i < all.length; i += 20) {
      setBusy(`${dryRun ? "Checking" : "Sending"} ${i + 1}–${Math.min(i + 20, all.length)} of ${all.length} to ${name}`);
      try {
        const r = await post<Reply>("/api/spunmeter/push", { ids: all.slice(i, i + 20), dryRun });
        total.pushed += r.pushed;
        total.plan.push(...r.plan);
        total.notes.push(...r.notes, ...(r.created ?? []).map(c => `Created ${c}`));
        if (r.stopped) break;
      } catch (e) {
        total.notes.push(`${errorText(e)}. Stopped; refresh before retrying.`);
        break;
      }
    }
    if (!dryRun) seen.clear();
    return total;
  };

  const preview = () => run("Checking", async () => {
    setReport(null);
    const r = await send(true, chosenEntries);
    setPlan(r.plan);
    if (r.notes.length) setReport({ pushed: 0, notes: r.notes });
  });

  // Push exactly what was previewed.
  const push = () => run("Pushing", async () => {
    const r = await send(false, plan!.map(p => ({ date: p.date, id: p.entryId })));
    setReport({ pushed: r.pushed, notes: r.notes });
    setPlan(null);
    setPicked({});
    await changed();
  });

  const mark = (row: BasecampSyncRow) => run("Saving", async () => {
    const ids = unsynced(row).map(l => l.id);
    await post(`/api/${spun ? "spunmeter/mark" : "entries/basecamp-mark"}`, { ids, logged: true });
    await changed();
    toast({
      title: `${row.ticketId} marked as logged`,
      action: (
        <Button size="sm" variant="outline" onClick={() => post(`/api/${spun ? "spunmeter/mark" : "entries/basecamp-mark"}`, { ids, logged: false }).then(changed)}>
          Undo
        </Button>
      ),
    });
  });

  const pullRow = (row: BasecampSyncRow) => run("Pulling", async () => {
    const result = await pull({ data: { entries: row.basecamp.map(b => ({ ...b, parsedTicketId: row.ticketId })) } });
    if (result.errors.length) setReport({ pushed: 0, notes: result.errors });
    await changed();
  });

  const move = (by: number) => { setAnchor(format(STEP[range](parseISO(anchor), by), "yyyy-MM-dd")); reset(); };
  const label = !data ? anchor
    : range === "month" ? format(parseISO(data.fromDate), "MMMM yyyy")
    : range === "week" ? `${format(parseISO(data.fromDate), "d MMM")} – ${format(parseISO(data.toDate), "d MMM yyyy")}`
    : format(parseISO(data.fromDate), "EEE d MMM yyyy");
  const notConfigured = /credentials not configured/i.test(errorText(error));
  // Reading the other side and writing to it both take seconds: say so where people look.
  const working = busy ?? (isFetching ? `Reading ${name}` : null);
  const todoCount = (todo: Planned["todo"]) => plan?.filter(p => p.todo === todo) ?? [];

  return (
    <Dialog open={isOpen} onOpenChange={open => { if (!open && !busy) onClose(); }}>
      <DialogContent className="sm:max-w-[680px] h-[85vh] bg-popover border-border text-foreground flex flex-col gap-3">
        <DialogHeader className="shrink-0">
          <DialogTitle className="text-lg font-semibold tracking-tight">{name} timesheet</DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            What you logged here against what {name} has, by day and ticket.
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          <div className="flex rounded-md border border-border overflow-hidden text-xs">
            {(["day", "week", "month"] as const).map(r => (
              <button key={r} type="button" aria-pressed={range === r} disabled={!!busy}
                onClick={() => { setRange(r); reset(); }}
                className={`px-3 py-1.5 capitalize ${range === r ? "bg-primary text-primary-foreground font-medium" : "text-muted-foreground hover:text-foreground"}`}>
                {r}
              </button>
            ))}
          </div>
          <Button variant="ghost" size="sm" className="h-7 w-7 p-0" aria-label={`Previous ${range}`} disabled={!!busy} onClick={() => move(-1)}>
            <ChevronLeft className="w-4 h-4" />
          </Button>
          <span className="text-sm font-medium">{label}</span>
          <Button variant="ghost" size="sm" className="h-7 w-7 p-0" aria-label={`Next ${range}`} disabled={!!busy} onClick={() => move(1)}>
            <ChevronRight className="w-4 h-4" />
          </Button>
          <Button variant="ghost" size="sm" className="h-7 w-7 p-0 ml-auto" aria-label="Refresh" disabled={isFetching || !!busy} onClick={() => refetch()}>
            <RefreshCw className={`w-3.5 h-3.5 ${isFetching ? "animate-spin" : ""}`} />
          </Button>
        </div>

        {data && (
          <dl className="grid grid-cols-3 gap-2 shrink-0">
            {[["Logged here", localTotal], [`In ${name}`, remoteTotal], ["Still to log", missingTotal]].map(([title, value]) => (
              <div key={title} className="rounded-lg border border-border bg-card px-3 py-2">
                <dt className="text-[11px] text-muted-foreground">{title}</dt>
                <dd className="text-lg font-semibold tabular-nums">{hours(value as number)}</dd>
              </div>
            ))}
          </dl>
        )}

        {working && (
          <div role="status" className="shrink-0 flex items-center gap-3 rounded-lg border border-primary/40 bg-primary/10 px-3 py-2.5 text-sm font-medium">
            <Loader2 aria-hidden className="w-5 h-5 shrink-0 animate-spin text-primary" />
            {working}…
          </div>
        )}

        <div className="flex-1 min-h-0 overflow-y-auto pr-1 space-y-3">
          {report && (
            <div role="status" className="rounded-lg border border-border bg-card p-3 text-xs space-y-1">
              {report.pushed > 0 && <p className="font-medium">{report.pushed} {report.pushed === 1 ? "entry" : "entries"} pushed to {name}.</p>}
              {report.notes.map(n => <p key={n} className="text-muted-foreground">{n}</p>)}
            </div>
          )}

          {isLoading ? (
            [1, 2, 3].map(i => <Skeleton key={i} className="h-12 w-full bg-muted/30 rounded-lg" />)
          ) : error ? (
            <div className="rounded-lg border border-border bg-card p-4 text-sm space-y-2">
              <p className="font-medium">{notConfigured ? `${name} isn't connected` : `Couldn't read ${name}`}</p>
              <p className="text-xs text-muted-foreground">{notConfigured ? spun ? "Add your API token in Settings." : "Add your API token and user ID in Settings." : errorText(error)}</p>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" onClick={() => refetch()}>Retry</Button>
                {notConfigured && <Link href="/settings"><Button size="sm" variant="outline">Open Settings</Button></Link>}
              </div>
            </div>
          ) : plan ? (
            <div className="space-y-2 text-sm">
              <p className="font-medium">
                {plan.length} {plan.length === 1 ? "entry" : "entries"} ready.
                {todoCount("new").length > 0 && ` New ${spun ? "issues" : "to-dos"} will be created for ${[...new Set(todoCount("new").map(p => p.ticketId))].join(", ")}.`}
                {todoCount("logged").length > 0 && ` ${todoCount("logged").length} already there will only be linked.`}
              </p>
              <ul className="divide-y divide-border rounded-lg border border-border bg-card text-xs">
                {plan.map(p => (
                  <li key={p.entryId} className="flex gap-3 px-3 py-1.5">
                    <span className="w-14 text-muted-foreground">{format(parseISO(p.date), "d MMM")}</span>
                    <span className="font-mono font-medium">{p.ticketId}</span>
                    <span className="text-muted-foreground">{p.issue || (p.todo === "new" ? (spun ? "new issue" : "new to-do") : p.todo === "logged" ? "already logged" : "existing to-do")}{p.assign && ", assign to you"}</span>
                    <span className="ml-auto tabular-nums">{hours(p.hours)}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : rows.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">Nothing logged here or in {name} for this {range}.</p>
          ) : shown.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">Everything is in sync.</p>
          ) : (
            days.map(day => (
              <section key={day}>
                <h3 className="mb-1 text-xs font-semibold text-muted-foreground">{format(parseISO(day), "EEEE d MMMM")}</h3>
                <ul className="divide-y divide-border rounded-lg border border-border bg-card">
                  {shown.filter(r => r.date === day).map(row => (
                    <li key={keyOf(row)} className="flex items-center gap-3 px-3 py-2">
                      <Checkbox
                        aria-label={`Push ${row.ticketId} on ${day}`}
                        checked={pushable(row) && isPicked(row)}
                        disabled={!pushable(row) || !!busy}
                        onCheckedChange={v => setPicked(p => ({ ...p, [keyOf(row)]: v === true }))}
                      />
                      <div className="min-w-0 flex-1">
                        <p className="flex items-center gap-2 text-xs">
                          <span className="font-mono font-semibold">{row.ticketId || "No ticket"}</span>
                          {ticketLabel(row.ticketId) && <span className="rounded border border-border px-1.5 py-px font-sans text-[10px] font-medium text-muted-foreground shrink-0">{ticketLabel(row.ticketId)}</span>}
                          <span aria-hidden className={`w-1.5 h-1.5 rounded-full ${STATUS[row.status].dot}`} />
                          <span className="text-muted-foreground">{STATUS[row.status].label.replace("Basecamp", name)}</span>
                        </p>
                        <p className="truncate text-xs text-muted-foreground">
                          {(row.local.length ? row.local : row.basecamp).map(e => e.description).join("; ")}
                        </p>
                      </div>
                      <p className="text-right text-xs tabular-nums shrink-0">
                        <span className="font-medium">{hours(row.localHours)}</span>
                        <span className="text-muted-foreground"> here · {hours(row.basecampHours)} there</span>
                      </p>
                      {(row.status === "missing" || row.status === "partial") && (
                        <Button variant="outline" size="sm" className="h-7 px-2 text-xs" disabled={!!busy} onClick={() => mark(row)}>
                          Mark as logged
                        </Button>
                      )}
                      {row.status === "remote" && !spun && (
                        <Button variant="outline" size="sm" className="h-7 px-2 text-xs" disabled={!!busy || !row.ticketId} onClick={() => pullRow(row)}>
                          Add to log
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            ))
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0 border-t border-border pt-3">
          {!plan && rows.some(r => r.status === "synced") && (
            <button type="button" className="text-xs text-muted-foreground hover:text-foreground underline underline-offset-2" onClick={() => setShowSynced(v => !v)}>
              {showSynced ? "Hide" : "Show"} {rows.filter(r => r.status === "synced").length} in sync
            </button>
          )}
          <Button variant="outline" size="sm" className="ml-auto bg-transparent" disabled={!!busy} onClick={plan ? () => setPlan(null) : onClose}>
            {plan ? "Back" : "Close"}
          </Button>
          {plan ? (
            <Button size="sm" disabled={!!busy || plan.length === 0} onClick={push}>
              Push {plan.length} to {name}
            </Button>
          ) : (
            <Button size="sm" disabled={!!busy || chosenEntries.length === 0} onClick={preview}>
              Review push ({hours(chosenHours)})
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
