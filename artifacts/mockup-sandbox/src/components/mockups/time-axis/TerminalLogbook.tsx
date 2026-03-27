/**
 * Variation B — Terminal Logbook
 *
 * Conventional choice being questioned: cards with borders, rounded corners, badges,
 * and icons as the visual language for time entries.
 *
 * This variation strips every pixel of decoration and treats entries the way a developer
 * treats git log: one line per commit, pure information, zero chrome.
 * The app IS for developers — what if it felt like their most-used tool (the terminal)?
 *
 * Mental model shift: from "productivity app" → "dev tool you live in"
 */

import { useState, useEffect } from "react";

const ENTRIES = [
  { ticketId: "OMGXI-8646", desc: "Going through updated specs", start: "08:48", end: "09:19", hours: 0.52 },
  { ticketId: "OMGXI-9507", desc: "Avatar initials fix — reproduced bug, writing unit test", start: "09:25", end: "11:10", hours: 1.75 },
  { ticketId: "OMGXI-8646", desc: "Implemented avatar fallback component", start: "11:15", end: "13:00", hours: 1.75 },
  { ticketId: "OMGXI-9263", desc: "Image quality degradation — investigated compression pipeline", start: "14:05", end: "16:30", hours: 2.42 },
  { ticketId: "OMGXI-8622", desc: "MS Teams MCP integration — Hackathon spike", start: "16:40", end: "17:30", hours: 0.83 },
];

const TOTAL = ENTRIES.reduce((s, e) => s + e.hours, 0);

const JIRA_TICKETS = [
  { key: "OMGXI-8646", summary: "User Profile || Avatar not updating after username change in profile", status: "In Progress" },
  { key: "OMGXI-9507", summary: "Avatar Initials generation error", status: "In Review" },
  { key: "OMGXI-9263", summary: "When previewing image on OMG, the color and quality seems to be degraded", status: "In Review" },
  { key: "OMGXI-8622", summary: "Hackathon: Integrating OMG functionalities into MS Teams via MCP", status: "To Do" },
];

function useTickingClock() {
  const [t, setT] = useState(new Date());
  useEffect(() => { const id = setInterval(() => setT(new Date()), 1000); return () => clearInterval(id); }, []);
  return t;
}

const pad = (n: number) => String(n).padStart(2, "0");

export function TerminalLogbook() {
  const [cmd, setCmd] = useState("");
  const [output, setOutput] = useState<string[]>([]);
  const now = useTickingClock();
  const timeStr = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  const dateStr = "2026-03-27";
  const [selected, setSelected] = useState<number | null>(null);

  const handleCmd = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      const c = cmd.trim().toLowerCase();
      if (c === "help") {
        setOutput(["Commands: log, tickets, dispatch, clear"]);
      } else if (c === "log") {
        setOutput(ENTRIES.map((e, i) => `${i+1}  ${e.start}→${e.end}  ${e.ticketId}  ${e.hours.toFixed(2)}h  ${e.desc.slice(0, 40)}`));
      } else if (c === "tickets") {
        setOutput(JIRA_TICKETS.map(t => `${t.status.padEnd(12)} ${t.key}  ${t.summary.slice(0, 45)}`));
      } else if (c === "clear") {
        setOutput([]);
      } else if (c === "dispatch") {
        setOutput(["✓ Day dispatched — email queued, Basecamp synced."]);
      } else if (c !== "") {
        setOutput([`devagent: command not found: ${cmd}. Type 'help'.`]);
      }
      setCmd("");
    }
  };

  return (
    <div className="flex h-screen bg-[#0d0d0d] font-['JetBrains_Mono',_'Fira_Code',_'Courier_New',_monospace] text-[#e0e0e0] text-[12px] leading-relaxed overflow-hidden">

      {/* ── Sidebar — terminal style ── */}
      <div className="w-40 border-r border-[#1f1f1f] flex flex-col shrink-0 bg-[#080808]">
        {/* Logo */}
        <div className="h-10 flex items-center px-3 border-b border-[#1f1f1f]">
          <span className="text-[#7c3aed] font-bold text-sm">&gt;_</span>
          <span className="ml-1.5 text-[#888] text-xs">devagent</span>
        </div>

        <nav className="p-2 space-y-0.5 flex-1">
          {["daily-log", "settings"].map((item, i) => (
            <div key={item} className={`px-2 py-1.5 rounded text-xs cursor-pointer ${i === 0 ? "text-[#a78bfa] bg-[#7c3aed]/10" : "text-[#555] hover:text-[#888]"}`}>
              {i === 0 ? "▶ " : "  "}{item}
            </div>
          ))}
        </nav>

        {/* Status */}
        <div className="p-2 border-t border-[#1f1f1f]">
          <div className="px-2 py-1 text-[10px] text-[#444]">
            <span className="text-green-500">●</span> ready
          </div>
        </div>
      </div>

      {/* ── Main terminal area ── */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">

        {/* Terminal title bar */}
        <div className="h-10 flex items-center px-4 border-b border-[#1f1f1f] bg-[#0a0a0a] shrink-0">
          <div className="flex items-center gap-1.5 mr-3">
            <div className="w-2.5 h-2.5 rounded-full bg-[#ff5f57]" />
            <div className="w-2.5 h-2.5 rounded-full bg-[#ffbd2e]" />
            <div className="w-2.5 h-2.5 rounded-full bg-[#28c840]" />
          </div>
          <span className="text-[#555] text-[11px]">devagent — daily-log — {dateStr}</span>
          <div className="ml-auto font-mono text-[11px] text-[#333]">{timeStr}</div>
        </div>

        {/* Terminal content */}
        <div className="flex-1 overflow-y-auto p-4 space-y-0 text-[12px]">

          {/* Boot banner */}
          <div className="mb-4">
            <div className="text-[#7c3aed] font-bold">DevAgent v1.0.0</div>
            <div className="text-[#444]">date: {dateStr}  total: {TOTAL.toFixed(2)}h/{ENTRIES.length} entries  type 'help' for commands</div>
            <div className="text-[#2a2a2a] mt-1">──────────────────────────────────────────────────────────</div>
          </div>

          {/* Log header */}
          <div className="text-[#555] mb-1 flex gap-4">
            <span className="w-4 text-[#333]">#</span>
            <span className="w-20">start→end</span>
            <span className="w-24">ticket</span>
            <span className="w-10 text-right">hrs</span>
            <span>description</span>
          </div>
          <div className="text-[#2a2a2a] mb-2">──────────────────────────────────────────────────────────</div>

          {/* Entries */}
          {ENTRIES.map((entry, idx) => (
            <div
              key={idx}
              onClick={() => setSelected(selected === idx ? null : idx)}
              className={`flex gap-4 py-0.5 px-1 rounded cursor-pointer transition-colors ${
                selected === idx ? "bg-[#7c3aed]/10 text-[#e0e0e0]" : "hover:bg-[#1a1a1a]"
              }`}
            >
              <span className="w-4 text-[#333]">{idx + 1}</span>
              <span className="w-20 text-[#555] shrink-0">{entry.start}→{entry.end}</span>
              <span className="w-24 text-[#a78bfa] font-bold shrink-0">{entry.ticketId}</span>
              <span className={`w-10 text-right shrink-0 ${selected === idx ? "text-[#a78bfa]" : "text-[#888]"}`}>
                {entry.hours.toFixed(2)}
              </span>
              <span className={`truncate ${selected === idx ? "text-white" : "text-[#888]"}`}>{entry.desc}</span>
            </div>
          ))}

          {/* Separator */}
          <div className="text-[#2a2a2a] mt-2 mb-2">──────────────────────────────────────────────────────────</div>

          {/* Totals */}
          <div className="flex gap-4 text-[11px]">
            <span className="w-4" />
            <span className="w-20 text-[#555]">{ENTRIES[0].start}→{ENTRIES[ENTRIES.length-1].end}</span>
            <span className="w-24 text-[#555]">{ENTRIES.length} entries</span>
            <span className="w-10 text-right text-[#a78bfa] font-bold">{TOTAL.toFixed(2)}</span>
            <span className="text-[#555]">total hours ({(8 - TOTAL).toFixed(2)}h remaining)</span>
          </div>

          {/* Progress */}
          <div className="mt-3 text-[11px]">
            <span className="text-[#444]">workday: [</span>
            <span className="text-[#7c3aed]">{"█".repeat(Math.round((TOTAL / 8) * 28))}</span>
            <span className="text-[#222]">{"░".repeat(28 - Math.round((TOTAL / 8) * 28))}</span>
            <span className="text-[#444]">]</span>
            <span className="text-[#444] ml-1">{Math.round((TOTAL / 8) * 100)}%</span>
          </div>

          {/* Separator */}
          <div className="text-[#2a2a2a] mt-3 mb-2">──────────────────────────────────────────────────────────</div>

          {/* Jira quick-add section */}
          <div className="text-[#555] mb-1 text-[11px]">$ jira tickets --assignee=me --status!=done</div>
          <div className="mb-2 space-y-0.5">
            {JIRA_TICKETS.map(t => (
              <div key={t.key} className="flex gap-3 hover:bg-[#1a1a1a] px-1 py-0.5 rounded cursor-pointer group">
                <span className="text-[#7c3aed] w-24 shrink-0 group-hover:text-[#a78bfa]">{t.key}</span>
                <span className="text-[#444] w-16 shrink-0 text-[10px]">{t.status}</span>
                <span className="text-[#555] truncate group-hover:text-[#888]">{t.summary.slice(0, 50)}</span>
                <span className="text-[#333] shrink-0 group-hover:text-[#a78bfa] text-[10px]">↵ log</span>
              </div>
            ))}
          </div>

          {/* Cmd output */}
          {output.length > 0 && (
            <div className="mt-2 mb-1">
              {output.map((line, i) => (
                <div key={i} className="text-[#888] text-[11px] px-1">{line}</div>
              ))}
            </div>
          )}

          {/* Command prompt */}
          <div className="flex items-center gap-2 mt-3 pt-2">
            <span className="text-[#7c3aed]">devagent</span>
            <span className="text-[#555]">~/daily-log</span>
            <span className="text-[#555]">$</span>
            <input
              value={cmd}
              onChange={e => setCmd(e.target.value)}
              onKeyDown={handleCmd}
              className="flex-1 bg-transparent outline-none text-[#e0e0e0] caret-[#7c3aed]"
              placeholder="type a command..."
              autoFocus
            />
            <span className="animate-pulse text-[#7c3aed]">█</span>
          </div>
        </div>
      </div>
    </div>
  );
}
