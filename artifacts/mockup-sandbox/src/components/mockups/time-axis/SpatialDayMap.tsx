/**
 * Variation A — Spatial Day Map
 *
 * The most conventional choice in a time tracker is to show entries as list items.
 * This variation asks: what if time entries WERE time — mapped spatially onto a 24h axis?
 *
 * Mental model shift: from "ledger of records" → "map of your day"
 * You can see gaps, the shape of your day, and how far through the workday you are —
 * all at a glance, without reading any numbers.
 */

import { useState } from "react";

// ─── Realistic data ───────────────────────────────────────────────────────────

const ENTRIES = [
  { id: 1, ticketId: "OMGXI-8646", desc: "Going through updated specs", start: "08:48", end: "09:19", color: "#7c3aed" },
  { id: 2, ticketId: "OMGXI-9507", desc: "Avatar initials fix — reproduced bug, writing unit test", start: "09:25", end: "11:10", color: "#4f46e5" },
  { id: 3, ticketId: "OMGXI-8646", desc: "Implemented avatar fallback component", start: "11:15", end: "13:00", color: "#7c3aed" },
  { id: 4, ticketId: "", desc: "Lunch", start: "13:00", end: "14:00", color: "#374151" },
  { id: 5, ticketId: "OMGXI-9263", desc: "Image quality degradation — investigated compression pipeline", start: "14:05", end: "16:30", color: "#0e7490" },
  { id: 6, ticketId: "OMGXI-8622", desc: "MS Teams MCP integration — Hackathon spike", start: "16:40", end: "17:30", color: "#7c3aed" },
];

const NOW = "09:32"; // simulated current time

// ─── Helpers ─────────────────────────────────────────────────────────────────

const DAY_START = 8;  // 8am
const DAY_END   = 18; // 6pm
const TOTAL_MINS = (DAY_END - DAY_START) * 60;

function timeToMins(t: string) {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
}

function pct(mins: number) {
  return ((mins - DAY_START * 60) / TOTAL_MINS) * 100;
}

function durationHours(start: string, end: string) {
  return (timeToMins(end) - timeToMins(start)) / 60;
}

// Hour ticks
const HOUR_TICKS = Array.from({ length: DAY_END - DAY_START + 1 }, (_, i) => {
  const h = DAY_START + i;
  return { label: `${h}:00`, pct: ((h * 60 - DAY_START * 60) / TOTAL_MINS) * 100 };
});

const TOTAL_HOURS = ENTRIES
  .filter(e => e.ticketId)
  .reduce((s, e) => s + durationHours(e.start, e.end), 0);

const TICKET_COLORS: Record<string, string> = {
  "OMGXI-8646": "#7c3aed",
  "OMGXI-9507": "#4f46e5",
  "OMGXI-9263": "#0e7490",
  "OMGXI-8622": "#7c3aed",
};

export function SpatialDayMap() {
  const [hovered, setHovered] = useState<number | null>(null);
  const nowPct = pct(timeToMins(NOW));

  return (
    <div className="flex h-screen bg-[#080813] text-white font-['Inter'] overflow-hidden">

      {/* ── Sidebar ── */}
      <div className="w-48 border-r border-white/5 flex flex-col shrink-0">
        <div className="h-14 flex items-center gap-2 px-4 border-b border-white/5">
          <span className="text-lg font-bold text-[#a78bfa]">&gt;_</span>
          <span className="font-bold text-sm">Dev<span className="text-[#a78bfa]">Agent</span></span>
        </div>
        <nav className="flex-1 px-2 py-4 space-y-1">
          <div className="flex items-center gap-2.5 px-3 py-2 rounded-lg bg-[#7c3aed]/15 border border-[#7c3aed]/25 text-white text-sm font-medium">
            <span className="text-[#a78bfa]">⊞</span> Daily Log
          </div>
          <div className="flex items-center gap-2.5 px-3 py-2 rounded-lg text-white/40 text-sm">
            <span>⚙</span> Settings
          </div>
        </nav>
        <div className="p-3 border-t border-white/5">
          <div className="flex items-center gap-2 px-3 py-2 bg-black/30 rounded-lg">
            <span className="relative flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-green-400 opacity-75" />
              <span className="relative inline-flex rounded-full h-2 w-2 bg-green-500" />
            </span>
            <span className="text-[11px] text-white/40">Ready</span>
          </div>
        </div>
      </div>

      {/* ── Main: Day Map ── */}
      <div className="flex-1 flex flex-col min-w-0">

        {/* Header */}
        <div className="h-14 px-5 flex items-center gap-4 border-b border-white/5 bg-black/20 shrink-0">
          <div className="flex items-center gap-2 bg-black/40 border border-white/10 rounded-lg overflow-hidden">
            <button className="px-2 h-8 text-white/40 hover:text-white text-sm">‹</button>
            <div className="px-2 flex items-center gap-2">
              <span className="text-[#a78bfa] text-sm">📅</span>
              <span className="font-mono text-sm font-semibold">27 Mar 2026</span>
              <span className="text-[9px] px-1.5 py-0.5 rounded-full bg-green-500/15 border border-green-500/25 text-green-400 font-semibold uppercase">Today</span>
            </div>
            <button className="px-2 h-8 text-white/40 hover:text-white text-sm">›</button>
          </div>

          <div className="flex items-center gap-1.5 px-3 py-1 rounded-lg bg-black/30 border border-white/8 ml-auto">
            <span className="font-mono text-xs text-white/40">⏱</span>
            <span className="font-mono text-xs text-white/50">{NOW}</span>
          </div>

          <div className="px-3 py-1 rounded-lg bg-[#7c3aed]/15 border border-[#7c3aed]/25">
            <span className="font-mono text-xs font-bold text-[#a78bfa]">{TOTAL_HOURS.toFixed(2)}h</span>
          </div>

          <button className="h-8 px-3 rounded-lg bg-[#7c3aed] text-white text-xs font-semibold shadow-lg shadow-[#7c3aed]/25 flex items-center gap-1.5">
            ↑ Dispatch
          </button>
        </div>

        {/* Timeline area */}
        <div className="flex-1 overflow-y-auto px-5 py-6">

          {/* Legend */}
          <div className="flex items-center justify-between mb-5">
            <h2 className="text-sm font-bold text-white/80 tracking-tight">
              Day Map
              <span className="ml-2 text-xs font-normal text-white/30">
                {ENTRIES.filter(e => e.ticketId).length} entries · {TOTAL_HOURS.toFixed(1)}h logged
              </span>
            </h2>
            <button className="text-xs text-[#a78bfa]/60 hover:text-[#a78bfa] transition-colors flex items-center gap-1">
              + Add Entry
            </button>
          </div>

          {/* The timeline */}
          <div className="relative">

            {/* Hour ticks on top */}
            <div className="relative h-7 mb-1">
              {HOUR_TICKS.map(tick => (
                <div
                  key={tick.label}
                  className="absolute top-0 flex flex-col items-center"
                  style={{ left: `${tick.pct}%`, transform: "translateX(-50%)" }}
                >
                  <span className="text-[9px] font-mono text-white/25">{tick.label}</span>
                </div>
              ))}
            </div>

            {/* Grid lines */}
            <div className="relative h-2 mb-2">
              {HOUR_TICKS.map(tick => (
                <div
                  key={tick.label}
                  className="absolute top-0 bottom-0 w-px bg-white/5"
                  style={{ left: `${tick.pct}%` }}
                />
              ))}
            </div>

            {/* Track container */}
            <div className="relative bg-white/3 rounded-xl border border-white/5 overflow-hidden" style={{ height: "120px" }}>

              {/* Hour grid lines inside track */}
              {HOUR_TICKS.map(tick => (
                <div
                  key={tick.label}
                  className="absolute top-0 bottom-0 w-px bg-white/5"
                  style={{ left: `${tick.pct}%` }}
                />
              ))}

              {/* NOW line */}
              {nowPct >= 0 && nowPct <= 100 && (
                <div
                  className="absolute top-0 bottom-0 w-0.5 bg-red-400/70 z-20"
                  style={{ left: `${nowPct}%` }}
                >
                  <div className="w-2 h-2 rounded-full bg-red-400 -translate-x-0.5 mt-1" />
                </div>
              )}

              {/* Entry blocks */}
              {ENTRIES.map(entry => {
                const startPct = pct(timeToMins(entry.start));
                const widthPct = ((timeToMins(entry.end) - timeToMins(entry.start)) / TOTAL_MINS) * 100;
                const isHovered = hovered === entry.id;
                const isLunch = !entry.ticketId;

                return (
                  <div
                    key={entry.id}
                    onMouseEnter={() => setHovered(entry.id)}
                    onMouseLeave={() => setHovered(null)}
                    className="absolute top-4 bottom-4 rounded-lg cursor-pointer transition-all duration-200 flex items-center px-2 overflow-hidden group"
                    style={{
                      left: `${startPct}%`,
                      width: `${widthPct}%`,
                      background: isLunch
                        ? "rgba(55,65,81,0.4)"
                        : `${entry.color}${isHovered ? "e0" : "90"}`,
                      borderLeft: `2px solid ${entry.color}`,
                      boxShadow: isHovered ? `0 0 16px ${entry.color}60` : "none",
                      zIndex: isHovered ? 10 : 1,
                    }}
                  >
                    {widthPct > 6 && (
                      <span className="text-[10px] font-mono text-white/80 truncate font-semibold">
                        {isLunch ? "☕ Lunch" : entry.ticketId}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Hover detail card */}
            {hovered !== null && (
              <div className="mt-4 p-4 rounded-xl bg-black/50 border border-white/10 backdrop-blur-md">
                {(() => {
                  const e = ENTRIES.find(x => x.id === hovered)!;
                  const dur = durationHours(e.start, e.end);
                  return (
                    <div className="flex items-start justify-between gap-4">
                      <div>
                        {e.ticketId && (
                          <span className="inline-block mb-1.5 px-2 py-0.5 rounded font-mono text-xs font-bold bg-[#7c3aed]/20 text-[#a78bfa] border border-[#7c3aed]/30">
                            {e.ticketId}
                          </span>
                        )}
                        <p className="text-sm text-white/90 leading-relaxed">{e.desc}</p>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="font-mono text-[11px] text-white/40">{e.start}–{e.end}</div>
                        <div className="font-mono text-xl font-bold text-white">{dur.toFixed(2)}<span className="text-white/40 text-sm">h</span></div>
                      </div>
                    </div>
                  );
                })()}
              </div>
            )}

            {/* Empty state hint when not hovering */}
            {hovered === null && (
              <p className="mt-3 text-[11px] text-white/25 text-center">Hover any block to see details</p>
            )}
          </div>

          {/* Compact entry list below the map */}
          <div className="mt-8">
            <h3 className="text-[10px] font-semibold text-white/30 uppercase tracking-wider mb-3">Entry list</h3>
            <div className="space-y-1.5">
              {ENTRIES.filter(e => e.ticketId).map(entry => {
                const dur = durationHours(entry.start, entry.end);
                return (
                  <div
                    key={entry.id}
                    onMouseEnter={() => setHovered(entry.id)}
                    onMouseLeave={() => setHovered(null)}
                    className={`flex items-center gap-3 px-3 py-2 rounded-lg border transition-all cursor-pointer ${
                      hovered === entry.id
                        ? "bg-white/5 border-white/15"
                        : "border-transparent hover:border-white/8 hover:bg-white/3"
                    }`}
                  >
                    <div className="w-2 h-2 rounded-full shrink-0" style={{ background: entry.color }} />
                    <span className="font-mono text-[10px] text-[#a78bfa] font-bold shrink-0 w-24">{entry.ticketId}</span>
                    <span className="text-xs text-white/60 flex-1 truncate">{entry.desc}</span>
                    <span className="font-mono text-[10px] text-white/30 shrink-0">{entry.start}–{entry.end}</span>
                    <span className="font-mono text-xs font-bold text-white/70 shrink-0 w-10 text-right">{dur.toFixed(2)}h</span>
                  </div>
                );
              })}
            </div>

            {/* Day total bar */}
            <div className="mt-4 pt-3 border-t border-white/5 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="w-48 h-1.5 rounded-full bg-white/8 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-[#7c3aed] to-[#a78bfa]"
                    style={{ width: `${Math.min((TOTAL_HOURS / 8) * 100, 100)}%` }}
                  />
                </div>
                <span className="text-[11px] text-white/30 font-mono">{TOTAL_HOURS.toFixed(1)}/8h</span>
              </div>
              <span className="text-xs text-white/40">
                {TOTAL_HOURS >= 8 ? "🎉 Day complete" : `${(8 - TOTAL_HOURS).toFixed(1)}h to go`}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* ── Quick Add Panel ── */}
      <div className="w-64 border-l border-white/5 bg-black/20 flex flex-col shrink-0">
        <div className="h-14 flex items-center justify-between px-4 border-b border-white/5">
          <div>
            <p className="text-[10px] font-semibold text-white/40 uppercase tracking-wider">Quick Add</p>
            <p className="text-[9px] text-white/20 mt-0.5">Click to prefill entry</p>
          </div>
        </div>

        {/* Tabs */}
        <div className="px-3 py-2 border-b border-white/5">
          <div className="flex rounded-lg overflow-hidden bg-black/30 border border-white/8 p-0.5 h-7">
            <div className="flex-1 text-[10px] flex items-center justify-center text-[#a78bfa] bg-[#7c3aed]/20 rounded-md font-semibold">Jira</div>
            <div className="flex-1 text-[10px] flex items-center justify-center text-white/30 rounded-md">Bitbucket</div>
          </div>
        </div>

        {/* Tickets */}
        <div className="flex-1 overflow-y-auto px-3 py-3 space-y-3">
          {[
            { status: "IN PROGRESS", dot: "bg-amber-400", items: [{ key: "OMGXI-8646", title: "User Profile || Avatar not updating after username change" }] },
            { status: "IN REVIEW", dot: "bg-purple-400", items: [{ key: "OMGXI-9507", title: "Avatar Initials generation error" }, { key: "OMGXI-9263", title: "When previewing image on OMG, color and quality degraded" }] },
            { status: "TO DO", dot: "bg-blue-400", items: [{ key: "OMGXI-8622", title: "Hackathon: Integrating OMG functionalities into MS Teams via MCP" }] },
          ].map(group => (
            <div key={group.status}>
              <h4 className="text-[9px] font-semibold text-white/30 uppercase tracking-wider mb-1.5 flex items-center gap-1.5">
                <span className={`w-1.5 h-1.5 rounded-full ${group.dot}`} />
                {group.status}
                <span className="ml-auto text-white/20">{group.items.length}</span>
              </h4>
              <div className="space-y-1">
                {group.items.map(item => (
                  <div key={item.key} className="p-2 rounded-lg border border-white/5 bg-white/3 hover:bg-[#7c3aed]/10 hover:border-[#7c3aed]/20 cursor-pointer transition-all">
                    <div className="font-mono text-[10px] font-bold text-[#a78bfa] mb-0.5">{item.key}</div>
                    <p className="text-[10px] text-white/60 line-clamp-2 leading-snug">{item.title}</p>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
