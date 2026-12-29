/**
 * @file analytics.tsx
 *
 * Workload Analytics dashboard — charts derived entirely from local DB data.
 *
 * Sections:
 *   - Summary cards (total hours, entries, top ticket)
 *   - Hours by ticket (horizontal bar chart)
 *   - Daily hours bar chart with 8h target line
 *   - Busiest hours heatmap (0–23)
 */

import { useLocation } from "wouter";
import { useState } from "react";
import { format, startOfWeek, endOfWeek, startOfMonth, endOfMonth } from "date-fns";
import { useGetAnalytics } from "@workspace/api-client-react/src/generated/api";
import { useAppSettings } from "@/hooks/use-app-settings";
import { useTicketLabel } from "@/hooks/use-ticket-label";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  ReferenceLine,
  Cell,
} from "recharts";
import { BarChart2, Clock, Tag, Calendar, ChevronLeft, ChevronRight, WifiOff } from "lucide-react";

type Range = "week" | "month";

function SummaryCard({ label, value, sub, icon }: { label: string; value: string; sub?: string; icon: React.ReactNode }) {
  return (
    <div className="flex flex-col justify-between gap-4 p-5 rounded-lg bg-card border border-border hover-lift">
      <div className="flex items-start justify-between">
        <span className="text-xs text-muted-foreground">{label}</span>
        <span className="text-muted-foreground/50 shrink-0">{icon}</span>
      </div>
      <div>
        <span title={String(value)} className={`block truncate ${value.length > 9 ? "text-base" : "text-[22px]"} font-semibold text-foreground font-mono tabular-nums leading-8`}>{value}</span>
        {sub && <p className="mt-2 text-xs text-muted-foreground/70">{sub}</p>}
      </div>
    </div>
  );
}

// A qualitative palette for the per-ticket chart — distinguishable at a
// glance, unlike the old 12 shades of one purple (which read as nearly the
// same color side by side), and no longer hardcoded against a dark-only bg.
const CHART_COLORS = [
  "#3b82f6", "#06b6d4", "#f59e0b", "#ec4899",
  "#10b981", "#0f766e", "#f43f5e", "#14b8a6",
  "#eab308", "#3b82f6", "#0284c7", "#84cc16",
];

const AXIS_TICK = { fontSize: 10, fill: "hsl(var(--muted-foreground))" };
const GRID_STROKE = "hsl(var(--border) / 0.6)";
const TOOLTIP_STYLE = {
  background: "hsl(var(--popover))",
  color: "hsl(var(--popover-foreground))",
  border: "1px solid hsl(var(--border))",
  borderRadius: 8,
  fontSize: 11,
};

export default function AnalyticsPage() {
  const [range, setRange] = useState<Range>("week");
  const [referenceDate, setReferenceDate] = useState(() => format(new Date(), "yyyy-MM-dd"));

  const { data, isLoading, isError, refetch } = useGetAnalytics(
    { range, date: referenceDate },
    { query: { staleTime: 60_000 } }
  );

  const { settings: appSettings } = useAppSettings();
  // Was hardcoded to 8 — now the same Settings value daily-log and basecamp-sync use.
  const targetHours: number = appSettings?.targetHoursPerDay ?? 8;

  const shiftDate = (delta: number) => {
    const d = new Date(referenceDate + "T12:00:00");
    if (range === "week") {
      d.setDate(d.getDate() + delta * 7);
    } else {
      // From the 1st, so the 31st doesn't skip a shorter month.
      d.setMonth(d.getMonth() + delta, 1);
    }
    setReferenceDate(format(d, "yyyy-MM-dd"));
  };

  const rangeLabel = (() => {
    const d = new Date(referenceDate + "T12:00:00");
    if (range === "week") {
      return `${format(startOfWeek(d, { weekStartsOn: 1 }), "dd MMM")} – ${format(endOfWeek(d, { weekStartsOn: 1 }), "dd MMM yyyy")}`;
    }
    return format(startOfMonth(d), "MMMM yyyy");
  })();

  const labelOf = useTicketLabel();
  const [, navigate] = useLocation();
  const topTicket = data?.byTicket?.[0];
  const avgDaily = data && data.byDay.length > 0
    ? data.totalHours / data.byDay.filter(d => (d.hours ?? 0) > 0).length || 0
    : 0;

  const peakHour = data?.byHour.reduce<{ hour: number; count: number } | null>((best, h) => {
    if (!best || (h.count ?? 0) > (best.count ?? 0)) return h as { hour: number; count: number };
    return best;
  }, null);

  const heatmaxCount = data?.byHour.reduce((m, h) => Math.max(m, h.count ?? 0), 1) ?? 1;

  return (
    <>
      <div className="h-full overflow-y-auto">
        <div className="max-w-4xl mx-auto px-4 sm:px-8 py-8 space-y-6">

          {/* Header */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <h1 className="text-2xl font-bold tracking-tight text-foreground pl-10 lg:pl-0">Analytics</h1>

            {/* Range + navigation */}
            <div className="flex items-center gap-2 sm:gap-3 min-w-0">
              {/* Range toggle — neutral segmented control */}
              <div className="flex bg-muted/50 border border-border p-1 rounded-lg text-xs shrink-0">
                {(["week", "month"] as const).map(r => (
                  <button
                    key={r}
                    onClick={() => setRange(r)}
                    className={`px-3 py-1 rounded-md transition-colors ${
                      range === r
                        ? "bg-card text-foreground shadow-sm"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {r === "week" ? "Week" : "Month"}
                  </button>
                ))}
              </div>

              {/* Date navigation */}
              <div className="flex items-center gap-1 bg-card border border-border rounded-lg overflow-hidden min-w-0">
                <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0 rounded-none border-r border-border" onClick={() => shiftDate(-1)} aria-label="Previous period">
                  <ChevronLeft className="w-3.5 h-3.5" />
                </Button>
                <span className="px-2 text-xs font-mono text-muted-foreground whitespace-nowrap tabular-nums truncate">{rangeLabel}</span>
                <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0 rounded-none border-l border-border" onClick={() => shiftDate(1)} aria-label="Next period">
                  <ChevronRight className="w-3.5 h-3.5" />
                </Button>
              </div>
            </div>
          </div>

          {/* A failed fetch must read as "couldn't load", never as a confident 0.0h — the whole
              point of this page is to be trusted, and a server error rendering as zeros is the
              one output a metrics page can't afford to get wrong. */}
          {isError ? (
            <div className="flex flex-col items-center text-center py-16 gap-3 rounded-lg bg-card border border-destructive/20">
              <div className="w-12 h-12 rounded-2xl bg-destructive/10 border border-destructive/20 flex items-center justify-center">
                <WifiOff className="w-5 h-5 text-destructive" />
              </div>
              <div>
                <p className="text-sm font-medium text-foreground">Couldn't load analytics</p>
                <p className="text-xs text-muted-foreground mt-0.5">This isn't an empty period — the request failed.</p>
              </div>
              <Button size="sm" variant="outline" onClick={() => refetch()}>Retry</Button>
            </div>
          ) : (
          <>
          {/* Summary cards */}
          {isLoading ? (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-20 w-full rounded-xl" />)}
            </div>
          ) : (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <SummaryCard
                label="Total Hours"
                value={`${(data?.totalHours ?? 0).toFixed(1)}h`}
                sub={`${rangeLabel}`}
                icon={<Clock className="w-5 h-5" />}
              />
              <SummaryCard
                label="Avg / Day"
                value={`${avgDaily.toFixed(1)}h`}
                sub="on active days"
                icon={<Calendar className="w-5 h-5" />}
              />
              <SummaryCard
                label="Top Ticket"
                value={topTicket?.ticket ?? "—"}
                sub={topTicket ? `${(topTicket.hours ?? 0).toFixed(1)}h ${labelOf(topTicket.ticket) ?? "logged"}` : "no entries yet"}
                icon={<Tag className="w-5 h-5" />}
              />
              <SummaryCard
                label="Most Active Hour"
                value={peakHour ? `${String(peakHour.hour).padStart(2, "0")}:00` : "—"}
                sub={peakHour ? `${peakHour.count} entries active` : "no data"}
                icon={<BarChart2 className="w-5 h-5" />}
              />
            </div>
          )}

          {/* Daily hours chart */}
          <div className="rounded-lg bg-card border border-border p-5">
            <h2 className="text-sm font-semibold text-foreground mb-4">Daily Hours <span className="ml-1 text-[11px] font-normal text-muted-foreground">click a bar to open the day</span></h2>
            {isLoading ? (
              <Skeleton className="h-52 w-full rounded-lg" />
            ) : (
              <ResponsiveContainer width="100%" height={200}>
                <BarChart data={data?.byDay ?? []} barSize={20}>
                  <CartesianGrid strokeDasharray="3 3" stroke={GRID_STROKE} />
                  <XAxis
                    dataKey="date"
                    tick={AXIS_TICK}
                    tickFormatter={d => format(new Date(d + "T12:00:00"), "EEE dd")}
                  />
                  <YAxis
                    tick={AXIS_TICK}
                    tickFormatter={v => `${v}h`}
                    domain={[0, "auto"]}
                  />
                  <Tooltip
                    contentStyle={TOOLTIP_STYLE}
                    formatter={(v: number) => [`${v.toFixed(2)}h`, "Hours"]}
                    labelFormatter={d => format(new Date(d + "T12:00:00"), "EEE, dd MMM")}
                  />
                  <ReferenceLine y={targetHours} stroke="hsl(var(--primary) / 0.5)" strokeDasharray="4 4" label={{ value: `${targetHours}h`, fill: "hsl(var(--primary))", fontSize: 10 }} />
                  <Bar dataKey="hours" radius={[4, 4, 0, 0]} cursor="pointer" onClick={(d: { date?: string }) => d.date && navigate(`/?date=${d.date}`)}>
                    {(data?.byDay ?? []).map((d, i) => (
                      <Cell key={i} fill={(d.hours ?? 0) >= targetHours ? "hsl(var(--primary))" : "hsl(var(--warning, 38 92% 50%))"} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>

          {/* Time by ticket — progress-bar rows, cleaner at a glance than an axis-labeled bar chart */}
          <div className="rounded-lg bg-card border border-border p-5">
            <h2 className="text-sm font-semibold text-foreground mb-4">Hours by Ticket</h2>
            {isLoading ? (
              <Skeleton className="h-64 w-full rounded-lg" />
            ) : (data?.byTicket ?? []).length === 0 ? (
              <p className="text-xs text-center text-muted-foreground py-10">No entries in this period.</p>
            ) : (
              <div className="space-y-3">
                {(() => {
                  const byTicket = data?.byTicket ?? [];
                  const maxHours = Math.max(...byTicket.map(t => t.hours ?? 0), 1);
                  return byTicket.map((t, i) => (
                    <div key={t.ticket} className="space-y-1">
                      <div className="flex justify-between items-end gap-2">
                        <span className="text-xs truncate">
                          <span className="font-mono text-foreground">{t.ticket}</span>
                          {labelOf(t.ticket) && <span className="ml-2 text-muted-foreground">{labelOf(t.ticket)}</span>}
                        </span>
                        <span className="font-mono text-xs text-muted-foreground shrink-0">{(t.hours ?? 0).toFixed(1)}h</span>
                      </div>
                      <div className="w-full bg-muted h-2 rounded-full overflow-hidden">
                        <div
                          className="h-full rounded-full transition-all duration-500"
                          style={{ width: `${((t.hours ?? 0) / maxHours) * 100}%`, background: CHART_COLORS[i % CHART_COLORS.length] }}
                        />
                      </div>
                    </div>
                  ));
                })()}
              </div>
            )}
          </div>

          {/* Busiest hours heatmap */}
          <div className="rounded-lg bg-card border border-border p-5">
            <h2 className="text-sm font-semibold text-foreground mb-1">Busiest Hours</h2>
            <p className="text-[11px] text-muted-foreground mb-4">Entries active in each hour of the day</p>
            {isLoading ? (
              <Skeleton className="h-16 w-full rounded-lg" />
            ) : (
              <div className="grid grid-cols-12 gap-1">
                {Array.from({ length: 24 }, (_, h) => {
                  const item = data?.byHour.find(x => x.hour === h);
                  const count = item?.count ?? 0;
                  const intensity = count / heatmaxCount;
                  return (
                    <div key={h} className="flex flex-col items-center gap-0.5">
                      <div
                        className="w-full h-8 rounded-md flex items-center justify-center text-[9px] font-mono font-bold transition-colors"
                        style={{
                          background: count === 0
                            ? "hsl(var(--muted) / 0.4)"
                            : `hsl(var(--primary) / ${0.15 + intensity * 0.75})`,
                          color: count === 0 ? "hsl(var(--muted-foreground) / 0.5)" : intensity > 0.4 ? "hsl(var(--primary-foreground))" : "hsl(var(--foreground))",
                        }}
                        title={`${String(h).padStart(2, "0")}:00 — ${count} ${count === 1 ? "entry" : "entries"}`}
                      >
                        {count || ""}
                      </div>
                      <span className="text-[10px] text-muted-foreground font-mono">
                        {String(h).padStart(2, "0")}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
          </>
          )}

        </div>
      </div>
    </>
  );
}
