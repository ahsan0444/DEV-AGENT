/**
 * Variation C — Now-First Focus
 *
 * Conventional choice being questioned: all entries carry equal visual weight in the list.
 * A time tracker represents a sequence in time — but most logging apps treat the 3am entry
 * from 6 months ago the same as what you're doing RIGHT NOW.
 *
 * This variation inverts the hierarchy: the present moment is enormous and dominant.
 * What you're working on NOW fills most of the screen. The past shrinks and fades.
 * The future (Jira tickets) surfaces as "Up Next" suggestions near the current entry.
 *
 * Mental model shift: from "historical ledger" → "live session tracker"
 */

import { useState, useEffect } from "react";

function useClock() {
  const [t, setT] = useState(new Date());
  useEffect(() => { const id = setInterval(() => setT(new Date()), 1000); return () => clearInterval(id); }, []);
  return t;
}

const pad = (n: number) => String(n).padStart(2, "0");

function elapsed(startStr: string, now: Date) {
  const [sh, sm] = startStr.split(":").map(Number);
  const startMs = (sh * 60 + sm) * 60 * 1000;
  const nowMs = (now.getHours() * 60 + now.getMinutes()) * 60 * 1000 + now.getSeconds() * 1000;
  const diff = Math.max(0, nowMs - startMs);
  const h = Math.floor(diff / 3600000);
  const m = Math.floor((diff % 3600000) / 60000);
  const s = Math.floor((diff % 60000) / 1000);
  return { h, m, s, totalMins: diff / 60000 };
}

const PAST_ENTRIES = [
  { id: 2, ticketId: "OMGXI-9507", desc: "Avatar initials fix — reproduced bug, writing unit test", start: "09:25", end: "11:10", hours: 1.75 },
  { id: 3, ticketId: "OMGXI-8646", desc: "Implemented avatar fallback component", start: "11:15", end: "13:00", hours: 1.75 },
];

const CURRENT = {
  ticketId: "OMGXI-8646",
  desc: "Going through updated specs",
  start: "08:48",
};

const UP_NEXT = [
  { key: "OMGXI-9263", summary: "Image quality degradation — investigate compression", status: "In Review" },
  { key: "OMGXI-8622", summary: "MS Teams MCP Hackathon spike", status: "To Do" },
];

const TOTAL_SO_FAR = 3.5 + 1.75;

const TICKET_COLORS: Record<string, { bg: string; border: string; glow: string; text: string }> = {
  "OMGXI-8646": { bg: "#7c3aed", border: "#a78bfa", glow: "rgba(124,58,237,0.4)", text: "#e9d5ff" },
  "OMGXI-9507": { bg: "#4f46e5", border: "#818cf8", glow: "rgba(79,70,229,0.4)", text: "#c7d2fe" },
  "OMGXI-9263": { bg: "#0e7490", border: "#22d3ee", glow: "rgba(14,116,144,0.4)", text: "#a5f3fc" },
  "OMGXI-8622": { bg: "#7c3aed", border: "#a78bfa", glow: "rgba(124,58,237,0.3)", text: "#e9d5ff" },
};

export function NowFirstFocus() {
  const now = useClock();
  const timeStr = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  const el = elapsed(CURRENT.start, now);
  const currentColor = TICKET_COLORS[CURRENT.ticketId];
  const [stoppingCurrent, setStoppingCurrent] = useState(false);

  return (
    <div className="flex h-screen bg-[#06040f] text-white font-['Inter'] overflow-hidden">

      {/* ── Sidebar ── */}
      <div className="w-44 border-r border-white/5 flex flex-col shrink-0 bg-black/40">
        <div className="h-14 flex items-center gap-2 px-3.5 border-b border-white/5">
          <span className="text-[#a78bfa] font-bold">&gt;_</span>
          <span className="font-bold text-sm">Dev<span className="text-[#a78bfa]">Agent</span></span>
        </div>
        <nav className="flex-1 px-2 py-4 space-y-1">
          <div className="flex items-center gap-2.5 px-3 py-2 rounded-lg bg-[#7c3aed]/15 border border-[#7c3aed]/25 text-sm text-white font-medium">
            <span className="text-[#a78bfa] text-base">⊞</span> Daily Log
          </div>
          <div className="flex items-center gap-2.5 px-3 py-2 text-white/30 text-sm rounded-lg">
            <span>⚙</span> Settings
          </div>
        </nav>
        <div className="p-3 border-t border-white/5">
          <div className="flex items-center gap-2 px-2 py-2 bg-black/20 rounded-lg">
            <span className="relative flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-green-400 opacity-75" />
              <span className="relative inline-flex rounded-full h-2 w-2 bg-green-500" />
            </span>
            <span className="text-[11px] text-white/30">Ready</span>
          </div>
        </div>
      </div>

      {/* ── Main content ── */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">

        {/* Slim top bar */}
        <div className="h-10 px-4 flex items-center gap-3 border-b border-white/5 bg-black/20 shrink-0">
          <div className="flex items-center gap-1.5 bg-black/40 border border-white/8 rounded-lg overflow-hidden">
            <button className="px-2 h-7 text-white/30 text-xs">‹</button>
            <span className="px-1 font-mono text-xs font-semibold">27 Mar 2026</span>
            <span className="text-[8px] px-1.5 py-0.5 rounded-full bg-green-500/15 border border-green-500/25 text-green-400 font-bold uppercase">Today</span>
            <button className="px-2 h-7 text-white/30 text-xs">›</button>
          </div>
          <div className="ml-auto flex items-center gap-2">
            <span className="font-mono text-xs text-white/25">{timeStr}</span>
            <div className="px-2 py-0.5 rounded bg-[#7c3aed]/15 border border-[#7c3aed]/25">
              <span className="font-mono text-xs font-bold text-[#a78bfa]">{TOTAL_SO_FAR.toFixed(2)}h</span>
            </div>
          </div>
        </div>

        {/* Content: scroll */}
        <div className="flex-1 overflow-y-auto">

          {/* ═══ CURRENT entry — takes over the screen ═══ */}
          <div
            className="relative mx-4 mt-4 rounded-2xl overflow-hidden"
            style={{
              background: `linear-gradient(135deg, ${currentColor.bg}22, ${currentColor.bg}10)`,
              border: `1px solid ${currentColor.border}40`,
              boxShadow: `0 0 60px ${currentColor.glow}, inset 0 1px 0 ${currentColor.border}20`,
            }}
          >
            {/* Ambient background pulse */}
            <div
              className="absolute inset-0 opacity-10"
              style={{
                background: `radial-gradient(ellipse at 50% 0%, ${currentColor.bg} 0%, transparent 70%)`,
              }}
            />

            <div className="relative p-6">
              {/* NOW label */}
              <div className="flex items-center justify-between mb-5">
                <div className="flex items-center gap-2">
                  <span className="relative flex h-2 w-2">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full opacity-75" style={{ background: currentColor.border }} />
                    <span className="relative inline-flex rounded-full h-2 w-2" style={{ background: currentColor.border }} />
                  </span>
                  <span className="text-[10px] font-bold uppercase tracking-widest" style={{ color: currentColor.border }}>Now</span>
                </div>
                <span className="text-[10px] text-white/30 font-mono">Started {CURRENT.start}</span>
              </div>

              {/* Ticket */}
              <div
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-mono text-sm font-bold mb-3"
                style={{ background: `${currentColor.bg}30`, border: `1px solid ${currentColor.border}40`, color: currentColor.text }}
              >
                {CURRENT.ticketId}
              </div>

              {/* Description — big */}
              <h2 className="text-xl font-semibold text-white leading-snug mb-6 max-w-lg">
                {CURRENT.desc}
              </h2>

              {/* Live elapsed timer */}
              <div className="flex items-end gap-8 mb-6">
                <div>
                  <p className="text-[10px] text-white/30 mb-1 uppercase tracking-wider">Elapsed</p>
                  <div className="font-mono text-4xl font-bold tabular-nums" style={{ color: currentColor.text }}>
                    {pad(el.h)}:{pad(el.m)}:{pad(el.s)}
                  </div>
                </div>
                <div>
                  <p className="text-[10px] text-white/30 mb-1 uppercase tracking-wider">Hours</p>
                  <div className="font-mono text-4xl font-bold tabular-nums text-white/70">
                    {(el.totalMins / 60).toFixed(2)}<span className="text-base text-white/30">h</span>
                  </div>
                </div>
              </div>

              {/* Actions */}
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setStoppingCurrent(v => !v)}
                  className="h-9 px-5 rounded-xl text-sm font-semibold transition-all"
                  style={{
                    background: stoppingCurrent ? "rgba(239,68,68,0.2)" : `${currentColor.bg}40`,
                    border: `1px solid ${stoppingCurrent ? "rgba(239,68,68,0.4)" : currentColor.border + "50"}`,
                    color: stoppingCurrent ? "#f87171" : currentColor.text,
                  }}
                >
                  {stoppingCurrent ? "⏸ Stop & log" : "⏸ Stop"}
                </button>
                <button className="h-9 px-4 rounded-xl text-sm text-white/40 border border-white/8 hover:text-white hover:border-white/20 transition-all">
                  ✏ Edit
                </button>
              </div>
            </div>
          </div>

          {/* ═══ UP NEXT suggestions ═══ */}
          <div className="mx-4 mt-3">
            <p className="text-[10px] text-white/25 uppercase tracking-wider mb-2 px-1">Up next — from Jira</p>
            <div className="flex gap-2">
              {UP_NEXT.map(ticket => (
                <button
                  key={ticket.key}
                  className="flex-1 text-left p-3 rounded-xl border border-white/6 bg-white/3 hover:bg-white/6 hover:border-white/12 transition-all group"
                >
                  <div className="font-mono text-[10px] font-bold text-[#a78bfa] mb-1">{ticket.key}</div>
                  <p className="text-[10px] text-white/50 line-clamp-2 leading-snug group-hover:text-white/70">{ticket.summary}</p>
                  <div className="mt-2 text-[9px] text-white/25">▶ Start this next</div>
                </button>
              ))}
            </div>
          </div>

          {/* ═══ Past entries — shrunk ═══ */}
          <div className="mx-4 mt-5 mb-4">
            <p className="text-[10px] text-white/25 uppercase tracking-wider mb-2 px-1">
              Earlier today · {PAST_ENTRIES.reduce((s, e) => s + e.hours, 0).toFixed(1)}h
            </p>
            <div className="space-y-1.5">
              {PAST_ENTRIES.map(entry => {
                const c = TICKET_COLORS[entry.ticketId];
                return (
                  <div
                    key={entry.id}
                    className="flex items-center gap-3 px-3 py-2 rounded-xl border border-white/4 bg-white/2 hover:bg-white/4 hover:border-white/8 cursor-pointer transition-all group"
                  >
                    <div className="w-1.5 h-1.5 rounded-full shrink-0 opacity-60" style={{ background: c.border }} />
                    <span className="font-mono text-[10px] font-bold opacity-60" style={{ color: c.text }}>{entry.ticketId}</span>
                    <span className="flex-1 text-xs text-white/35 truncate group-hover:text-white/55">{entry.desc}</span>
                    <span className="text-[10px] text-white/20 font-mono shrink-0">{entry.start}–{entry.end}</span>
                    <span className="font-mono text-xs text-white/35 shrink-0">{entry.hours.toFixed(2)}h</span>
                  </div>
                );
              })}
            </div>

            {/* Add new */}
            <button className="mt-2 w-full py-2 rounded-xl border border-dashed border-white/8 text-[11px] text-white/25 hover:border-white/20 hover:text-white/40 transition-all">
              + New entry
            </button>
          </div>

        </div>

        {/* Bottom bar — dispatch */}
        <div className="px-4 py-3 border-t border-white/5 bg-black/20 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            {/* Mini progress */}
            <div className="w-24 h-1 rounded-full bg-white/8 overflow-hidden">
              <div className="h-full rounded-full bg-gradient-to-r from-[#7c3aed] to-[#a78bfa]" style={{ width: `${Math.min((TOTAL_SO_FAR / 8) * 100, 100)}%` }} />
            </div>
            <span className="text-[11px] font-mono text-white/25">{TOTAL_SO_FAR.toFixed(1)}/8h</span>
          </div>
          <button className="h-8 px-4 rounded-xl bg-[#7c3aed] text-white text-xs font-semibold shadow-lg shadow-[#7c3aed]/25 flex items-center gap-1.5">
            ↑ Dispatch day
          </button>
        </div>
      </div>
    </div>
  );
}
