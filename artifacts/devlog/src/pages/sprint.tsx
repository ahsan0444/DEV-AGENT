// A sprint's Jira tickets beside SpunMeter's. The table is the preview; Sync writes it.
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Layout } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { sprintApi, type Row, type Sprint, type Ticket } from "@/lib/sprint-api";

const chunks = <T,>(list: T[], size: number) =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

function plan(row: Row | undefined) {
  if (!row) return "Checking…";
  if (row.action === "cannot") return row.why ?? "Can't sync";
  if (row.action === "none") return row.why ?? "In step";
  const parts = [
    row.action === "create" ? "Create" : "",
    row.setStatus ? `status to ${row.setStatus}` : "",
    row.setPoints !== undefined ? `points to ${row.setPoints}` : "",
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

export default function SprintPage() {
  const sprints = useQuery({ queryKey: ["sprint/sprints"], queryFn: () => sprintApi<{ sprints: Sprint[] }>("sprints") });
  const [chosen, setChosen] = useState<number>();
  const sprint = chosen ?? (sprints.data?.sprints.find(s => s.active) ?? sprints.data?.sprints[0])?.id;
  const tickets = useQuery({
    queryKey: ["sprint/tickets", sprint],
    queryFn: () => sprintApi<{ tickets: Ticket[] }>(`tickets?sprint=${sprint}`),
    enabled: sprint !== undefined,
  });
  const [mineOnly, setMineOnly] = useState(true);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["id"]>("all");
  const [search, setSearch] = useState("");
  const [rows, setRows] = useState<Record<string, Row>>({});
  const [error, setError] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [round, setRound] = useState(0);

  const shown = useMemo(() => (tickets.data?.tickets ?? []).filter(t => !mineOnly || t.mine), [tickets.data, mineOnly]);

  // Asked in small batches, so the table fills as answers arrive.
  // What has been answered belongs to one fetch of one sprint's tickets.
  const fetched = `${sprint} ${tickets.dataUpdatedAt} ${round}`;
  const answered = useRef("");
  useEffect(() => {
    if (sprint === undefined || syncing) return;
    const fresh = answered.current !== fetched;
    if (fresh) { answered.current = fetched; setRows({}); setError(""); }
    let stale = false;
    (async () => {
      for (const keys of chunks(shown.filter(t => fresh || !rows[t.key]).map(t => t.key), 10)) {
        try {
          const reply = await sprintApi<{ rows: Row[] }>("inspect", { sprint, keys });
          if (stale) return;
          setRows(r => ({ ...r, ...Object.fromEntries(reply.rows.map(x => [x.key, x])) }));
        } catch (err) {
          if (!stale) setError((err as Error).message);
          return;
        }
      }
    })();
    return () => { stale = true; };
    // `rows` is left out on purpose: each arriving batch would restart the loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetched, shown, syncing]);

  const count = (action: Row["action"]) => shown.filter(t => rows[t.key]?.action === action).length;
  const creates = count("create");
  const updates = count("update");
  const answeredCount = shown.filter(t => rows[t.key]).length;
  const checking = answeredCount < shown.length && !error;
  const words = search.trim().toLowerCase();
  const visible = shown.filter(t =>
    (filter === "all" || rows[t.key]?.action === filter) && `${t.key} ${t.title}`.toLowerCase().includes(words));

  const sync = async () => {
    setSyncing(true);
    setError("");
    const keys = shown.filter(t => ["create", "update"].includes(rows[t.key]?.action ?? "")).map(t => t.key);
    try {
      for (const batch of chunks(keys, 5)) {
        const reply = await sprintApi<{ rows: Row[] }>("sync", { sprint, keys: batch });
        setRows(r => ({ ...r, ...Object.fromEntries(reply.rows.map(x => [x.key, {
          ...x,
          // What was just written now reads as done.
          ...(x.action === "cannot" ? {} : {
            action: "none" as const, status: x.setStatus ?? x.status, points: x.setPoints ?? x.points,
            why: x.why ?? (x.action === "none" ? undefined : "Synced"),
          }),
        }])) }));
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSyncing(false);
    }
  };

  const failure = error || (sprints.error as Error | null)?.message || (tickets.error as Error | null)?.message;

  return (
    <Layout>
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
              <Button variant="outline" disabled={syncing || tickets.isFetching} onClick={() => { setRound(n => n + 1); tickets.refetch(); }}>
                Refresh
              </Button>
              <Button disabled={syncing || checking || !(creates + updates)} onClick={sync}>
                {syncing ? "Syncing…" : checking ? `Checking ${answeredCount} of ${shown.length}` : creates + updates ? `Create ${creates}, update ${updates}` : "All in step"}
              </Button>
            </div>
          </div>

          {!!shown.length && (
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex flex-wrap bg-muted/50 border border-border p-1 rounded-lg text-xs" role="group" aria-label="Show">
                {FILTERS.map(f => (
                  <button key={f.id} onClick={() => setFilter(f.id)} aria-pressed={filter === f.id}
                    className={`px-3 py-1 rounded-md transition-colors tabular-nums ${filter === f.id ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"}`}>
                    {f.label} {f.id === "all" ? shown.length : count(f.id)}
                  </button>
                ))}
              </div>
              <Input value={search} onChange={e => setSearch(e.target.value)} placeholder="Find a ticket" aria-label="Find a ticket" className="h-8 w-56 text-xs ml-auto" />
            </div>
          )}

          {failure && <p role="alert" className="text-sm text-destructive">{failure}</p>}

          {sprints.isLoading || tickets.isLoading ? (
            <Skeleton className="h-40 w-full" />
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
                        {row?.issue ? (
                          <>
                            {row.status}
                            <span className="block text-muted-foreground">{row.url ? <Link href={row.url}>{row.issue}</Link> : <span className="font-mono">{row.issue}</span>}</span>
                          </>
                        ) : row ? "No ticket" : ""}
                      </TableCell>
                      <TableCell className="text-right text-xs tabular-nums">
                        {t.points ?? "–"}{row?.issue && row.points !== t.points ? ` (${row.points ?? "–"} there)` : ""}
                      </TableCell>
                      <TableCell className={`text-xs ${row?.action === "cannot" ? "text-destructive" : row?.action === "none" ? "text-muted-foreground" : ""}`}>
                        {plan(row)}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </div>
      </div>
    </Layout>
  );
}
