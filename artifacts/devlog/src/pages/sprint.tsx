// A sprint's Jira tickets beside SpunMeter's. The table is the preview; Sync writes it.
import { useLocation } from "wouter";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { seen, sprintApi, sprintKept, stored, type Config, type QaMade, type Row, type Sprint, type Ticket } from "@/lib/sprint-api";

const chunks = <T,>(list: T[], size: number) =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

function plan(row: Row | undefined) {
  if (!row) return "Not checked";
  if (row.action === "cannot") return row.why ?? "Can't sync";
  if (row.action === "none") return row.why ?? "In step";
  const parts = [
    row.action === "create" ? "Create" : "",
    row.setStatus ? `status to ${row.setStatus}` : "",
    row.setPoints !== undefined ? `points to ${row.setPoints}` : "",
    row.setEstimate !== undefined ? `estimate to ${row.setEstimate}h` : "",
    row.setAssignee ? `assignee to ${row.setAssignee}` : "",
  ].filter(Boolean).join(", ");
  return parts.charAt(0).toUpperCase() + parts.slice(1) + (row.why ? `; ${row.why}` : "");
}

const FILTERS = [
  { id: "all", label: "All" },
  { id: "create", label: "To create" },
  { id: "update", label: "To update" },
  { id: "cannot", label: "Needs you" },
  { id: "none", label: "In step" },
] as const;

const Link = ({ href, children }: { href: string; children: React.ReactNode }) => (
  <a href={href} target="_blank" rel="noreferrer" className="font-mono text-xs text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring rounded">
    {children}
  </a>
);

const FRESH_MS = 5 * 60_000;

/** A row answers for these Jira values only. */
const from = (t: Ticket) => `${t.jiraStatus.name} ${t.points ?? ""}`;

export default function SprintPage() {
  const [, navigate] = useLocation();
  const sprints = useQuery({ queryKey: ["sprint/sprints"], staleTime: FRESH_MS, queryFn: () => sprintKept<{ sprints: Sprint[] }>("sprints"), placeholderData: () => stored<{ sprints: Sprint[] }>("sprints") });
  const [chosen, setChosen] = useState<number>();
  const sprint = chosen ?? (sprints.data?.sprints.find(s => s.active) ?? sprints.data?.sprints[0])?.id;
  const tickets = useQuery({
    queryKey: ["sprint/tickets", sprint],
    queryFn: () => sprintKept<{ tickets: Ticket[] }>(`tickets?sprint=${sprint}`),
    placeholderData: () => stored<{ tickets: Ticket[] }>(`tickets?sprint=${sprint}`),
    enabled: sprint !== undefined,
  });
  const [mineOnly, setMineOnly] = useState(true);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["id"]>("all");
  const [search, setSearch] = useState("");
  const [rows, setRows] = useState<Record<string, Row>>({});
  const [error, setError] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number }>();
  const stop = useRef(false);
  const [rechecking, setRechecking] = useState(false);
  const [checkedAt, setCheckedAt] = useState<number>();
  const [round, setRound] = useState(0);

  // If Jira can't be reached, the last list stays up.
  const list = tickets.data ?? (sprint === undefined ? undefined : stored<{ tickets: Ticket[] }>(`tickets?sprint=${sprint}`));
  const shown = useMemo(() => (list?.tickets ?? []).filter(t => !mineOnly || t.mine), [list?.tickets.length, tickets.data, tickets.isError, mineOnly]);

  // Asked in small batches, so the table fills as answers arrive.
  // What has been answered belongs to one sprint, until Refresh or it grows old.
  const fetched = `${sprint} ${round}`;
  const answered = useRef("");
  useEffect(() => {
    if (sprint === undefined || syncing) return;
    const fresh = answered.current !== fetched;
    const kept = seen.get(sprint);
    const have = fresh ? kept?.rows ?? {} : rows;
    // Old answers stay on screen while they are asked for again.
    const old = fresh && !!kept && Date.now() - kept.at >= FRESH_MS;
    setCheckedAt(kept?.at);
    if (fresh) { answered.current = fetched; setRows(have); setError(""); }
    let stale = false;
    (async () => {
      const ask = shown.filter(t => old || have[t.key]?.from !== from(t)).map(t => t.key);
      setRechecking(ask.length > 0);
      for (const keys of chunks(ask, 25)) {
        try {
          const reply = await sprintApi<{ rows: Row[] }>("inspect", { sprint, keys });
          const added = Object.fromEntries(reply.rows.map(x => [x.key, { ...x, from: from(shown.find(t => t.key === x.key)!) }]));
          const before = seen.get(sprint);
          // The age is that of the oldest answer still kept; a full recheck starts it again.
          seen.set(sprint, { at: old || !before ? Date.now() : before.at, rows: { ...before?.rows, ...added } });
          if (stale) return;
          setRows(r => ({ ...r, ...added }));
        } catch (err) {
          if (!stale) { setError((err as Error).message); setRechecking(false); }
          return;
        }
      }
      if (!stale) { setRechecking(false); setCheckedAt(seen.get(sprint)?.at); }
    })();
    return () => { stale = true; };
    // `rows` is left out on purpose: each arriving batch would restart the loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetched, shown, syncing]);

  const count = (action: Row["action"]) => shown.filter(t => rows[t.key]?.action === action).length;
  const answeredCount = shown.filter(t => rows[t.key]).length;
  const checking = answeredCount < shown.length && !error;
  const words = search.trim().toLowerCase();
  const visible = shown.filter(t =>
    (filter === "all" || rows[t.key]?.action === filter) && `${t.key} ${t.title}`.toLowerCase().includes(words));

  // The button counts and writes only what is in the table right now.
  // Without the admin setting, only your own tickets are written.
  const syncAll = useQuery({ queryKey: ["sprint/config"], queryFn: () => sprintApi<{ config: Config; created: QaMade[] }>("config") }).data?.config.syncAll === true;
  const writable = visible.filter(t => syncAll || t.mine);
  const creates = writable.filter(t => rows[t.key]?.action === "create").length;
  const updates = writable.filter(t => rows[t.key]?.action === "update").length;

  const sync = async () => {
    setSyncing(true);
    setError("");
    const keys = writable.filter(t => ["create", "update"].includes(rows[t.key]?.action ?? "")).map(t => t.key);
    try {
      stop.current = false;
      setProgress({ done: 0, total: keys.length });
      for (const [n, batch] of chunks(keys, 5).entries()) {
        if (stop.current) break;
        const reply = await sprintApi<{ rows: Row[]; error?: string }>("sync", { sprint, keys: batch });
        const written = Object.fromEntries(reply.rows.map(x => [x.key, {
          ...x,
          from: from(shown.find(t => t.key === x.key)!),
          // What was just written now reads as done.
          ...(x.action === "cannot" ? {} : {
            action: "none" as const, status: x.setStatus ?? x.status, points: x.setPoints ?? x.points,
            why: x.why ?? (x.action === "none" ? undefined : "Synced"),
          }),
        }]));
        setRows(r => ({ ...r, ...written }));
        // Failed rows are left out, so the next visit looks at them again.
        const kept = seen.get(sprint!);
        if (kept) {
          for (const x of reply.rows) {
            if (x.action === "cannot") delete kept.rows[x.key];
            else kept.rows[x.key] = written[x.key];
          }
          seen.set(sprint!, kept);
        }
        if (reply.error) { setError(reply.error); break; }
        setProgress({ done: Math.min((n + 1) * 5, keys.length), total: keys.length });
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setProgress(undefined);
      setSyncing(false);
    }
  };

  const failure = error || (sprints.error as Error | null)?.message || (tickets.error as Error | null)?.message;

  return (
    <>
      <div className="h-full overflow-y-auto">
        <div className="max-w-5xl mx-auto px-4 sm:px-8 py-8 space-y-4">
          <h1 className="text-2xl font-bold tracking-tight text-foreground pl-10 lg:pl-0">Sprint</h1>

          <div className="flex flex-wrap items-center gap-3">
            <Select value={sprint === undefined ? "" : String(sprint)} onValueChange={v => setChosen(Number(v))} disabled={syncing}>
              <SelectTrigger className="w-48" aria-label="Sprint"><SelectValue placeholder="Sprint" /></SelectTrigger>
              <SelectContent>
                {sprints.data?.sprints.map(s => <SelectItem key={s.id} value={String(s.id)}>{s.name}</SelectItem>)}
              </SelectContent>
            </Select>
            <div className="flex items-center gap-2">
              <Switch id="mine" checked={mineOnly} onCheckedChange={setMineOnly} disabled={syncing} />
              <Label htmlFor="mine">Mine only</Label>
            </div>
            <div className="ml-auto flex gap-2">
              {syncing && <Button variant="ghost" onClick={() => { stop.current = true; }}>Stop</Button>}
              <Button variant="outline" disabled={syncing || tickets.isFetching} onClick={() => { if (sprint !== undefined) seen.delete(sprint); setRound(n => n + 1); tickets.refetch(); }}>
                Refresh
              </Button>
              <Button disabled={syncing || checking || !(creates + updates)} onClick={sync}>
                {(syncing || checking) && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden />}
                {syncing ? `Syncing ${progress?.done ?? 0} of ${progress?.total ?? 0}` : checking ? "Checking" : creates + updates ? `Create ${creates}, update ${updates}` : writable.length ? "All in step" : "Nothing to sync"}
              </Button>
            </div>
          </div>

          {(checking || syncing) && (
            <div role="status" className="space-y-1">
              <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
                <div className="h-full bg-primary transition-all duration-500"
                  style={{ width: `${Math.max(4, 100 * (syncing ? (progress?.done ?? 0) / (progress?.total || 1) : answeredCount / (shown.length || 1)))}%` }} />
              </div>
              <p className="text-[11px] text-muted-foreground">
                {syncing
                  ? `Writing ${progress?.done ?? 0} of ${progress?.total ?? 0} to SpunMeter. It limits requests, so large sprints pause now and then.`
                  : `Checked ${answeredCount} of ${shown.length} in SpunMeter. If it is busy this waits and carries on by itself.`}
              </p>
            </div>
          )}

          {!!shown.length && (
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex flex-wrap bg-muted/50 border border-border p-1 rounded-lg text-xs" role="group" aria-label="Show">
                {FILTERS.map(f => (
                  <button key={f.id} onClick={() => setFilter(f.id)} aria-pressed={filter === f.id}
                    className={`px-3 py-1 rounded-md transition-colors tabular-nums ${filter === f.id ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"}`}>
                    {f.label} {f.id === "all" ? shown.length : checking && !count(f.id) ? "…" : count(f.id)}
                  </button>
                ))}
              </div>
              <Input value={search} onChange={e => setSearch(e.target.value)} placeholder="Find a ticket" aria-label="Find a ticket" className="h-8 w-56 text-xs ml-auto" />
            </div>
          )}

          {rechecking && !checking && !syncing && checkedAt && (
            <p role="status" className="text-[11px] text-muted-foreground">
              Showing results from {new Date(checkedAt).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}. Checking SpunMeter again…
            </p>
          )}

          {failure && (
            <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-destructive">
              <span>{failure}{tickets.isError && shown.length ? " Showing the last copy." : ""}</span>
              <Button size="sm" variant="outline" onClick={() => { setError(""); setRound(n => n + 1); sprints.refetch(); tickets.refetch(); }}>Retry</Button>
              <a href="#/settings" className="text-xs underline" onClick={e => { e.preventDefault(); navigate("/settings"); }}>Settings</a>
            </div>
          )}

          {!failure && (sprints.isLoading || tickets.isLoading) ? (
            <div role="status" className="space-y-1">
              <p className="text-xs text-muted-foreground">Loading tickets from Jira…</p>
              {Array.from({ length: 8 }, (_, i) => (
                <div key={i} className="flex items-center gap-6 border-b border-border py-3">
                  <div className="flex-1 space-y-2">
                    <Skeleton className="h-3 w-24" />
                    <Skeleton className="h-3" style={{ width: `${55 + ((i * 17) % 40)}%` }} />
                  </div>
                  <Skeleton className="h-3 w-16" />
                  <Skeleton className="h-3 w-20" />
                  <Skeleton className="h-3 w-32" />
                </div>
              ))}
            </div>
          ) : !shown.length ? (
            !failure && <p className="text-sm text-muted-foreground">No tickets here{mineOnly ? ". Turn off Mine only to see everyone's." : "."}</p>
          ) : !visible.length ? (
            <p className="text-sm text-muted-foreground">No ticket matches.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Ticket</TableHead>
                  <TableHead>Jira</TableHead>
                  <TableHead>SpunMeter</TableHead>
                  <TableHead className="text-right">Points</TableHead>
                  <TableHead>Sync will</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visible.map(t => {
                  const row = rows[t.key];
                  return (
                    <TableRow key={t.key}>
                      <TableCell className="max-w-xs">
                        <Link href={t.title.split(" - ")[0]}>{t.key}</Link>
                        <p className="truncate text-xs text-muted-foreground" title={t.title}>{t.title.split(" - ").slice(1).join(" - ")}</p>
                      </TableCell>
                      <TableCell className="text-xs">{t.jiraStatus.name}</TableCell>
                      <TableCell className="text-xs">
                        {!row && !error ? <Skeleton className="h-3 w-16" /> : row?.issue ? (
                          <>
                            {row.status}
                            <span className="block text-muted-foreground">{row.url ? <Link href={row.url}>{row.issue}</Link> : <span className="font-mono">{row.issue}</span>}</span>
                          </>
                        ) : row ? "No ticket" : ""}
                      </TableCell>
                      <TableCell className="text-right text-xs tabular-nums">
                        {t.points ?? "–"}
                      </TableCell>
                      <TableCell className={`text-xs ${row?.action === "cannot" ? "text-destructive" : row?.action === "none" ? "text-muted-foreground" : ""}`}>
                        {!row && !error ? <><Skeleton className="h-3 w-32" /><span className="sr-only">Checking</span></> : !syncAll && !t.mine && (row?.action === "create" || row?.action === "update") ? <span className="text-muted-foreground">Not yours</span> : plan(row)}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </div>
      </div>
    </>
  );
}
