/**
 * @file layout.tsx
 *
 * Main application shell with a collapsible sidebar navigation.
 *
 * Responsive behavior:
 *   - On large screens (lg+): full sidebar with labels
 *   - On medium screens (md): icon-only sidebar (collapsed)
 *   - On small screens: sidebar hidden, accessible via hamburger menu
 */

import { Attendance } from "@/components/attendance";
import { useState, useEffect, Fragment } from "react";
import { Link, useLocation } from "wouter";
import { useTheme } from "next-themes";
import { motion, useReducedMotion } from "framer-motion";
import {
  LayoutDashboard, Settings, BarChart2, Menu, X,
  CheckCircle2, AlertTriangle, XCircle, Loader2, Sun, Moon, Keyboard, RefreshCw,
} from "lucide-react";
import { useGetServicesStatus } from "@workspace/api-client-react";
import { cn, MOD } from "@/lib/utils";
import {
  CommandDialog, CommandInput, CommandList, CommandEmpty,
  CommandGroup, CommandItem, CommandShortcut,
} from "@/components/ui/command";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";

interface LayoutProps {
  children: React.ReactNode;
}

const NAV_ITEMS = [
  { href: "/", icon: LayoutDashboard, label: "Daily Log" },
  { href: "/sprint", icon: RefreshCw, label: "Sprint" },
  { href: "/analytics", icon: BarChart2, label: "Analytics" },
  { href: "/settings", icon: Settings, label: "Settings" },
];

// Groq is an optional AI feature — not having it configured isn't a problem worth surfacing.
const OPTIONAL_SERVICES = new Set(["groq", "spunmeter"]);

/** DevAgent brand icon — the ">_" terminal prompt in SVG */
function DevAgentIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 36 36"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
    >
      <defs>
        <linearGradient id="da-bg" x1="0" y1="0" x2="36" y2="36" gradientUnits="userSpaceOnUse">
          <stop stopColor="#160d2e"/>
          <stop offset="1" stopColor="#080814"/>
        </linearGradient>
        <linearGradient id="da-sym" x1="4" y1="8" x2="32" y2="28" gradientUnits="userSpaceOnUse">
          <stop stopColor="#d8b4fe"/>
          <stop offset="0.5" stopColor="#60a5fa"/>
          <stop offset="1" stopColor="#3b82f6"/>
        </linearGradient>
        <filter id="da-glow">
          <feGaussianBlur stdDeviation="1" result="b"/>
          <feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
        </filter>
      </defs>
      <rect width="36" height="36" rx="8" fill="url(#da-bg)"/>
      <rect x="0.5" y="0.5" width="35" height="35" rx="7.5" stroke="#2563eb" strokeOpacity="0.2" strokeWidth="1" fill="none"/>
      <g filter="url(#da-glow)">
        <polyline points="7,11 15,18 7,25" stroke="url(#da-sym)" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" fill="none"/>
        <line x1="18" y1="24" x2="29" y2="24" stroke="url(#da-sym)" strokeWidth="2.5" strokeLinecap="round"/>
      </g>
    </svg>
  );
}

type HealthTone = "checking" | "ok" | "warning" | "error";

/**
 * Real integration health, replacing what used to be a hardcoded "Ready to
 * log" pill. Probes are the same live GET the Settings page uses, so this is
 * cached generously (5 min) — the shell renders on every page, and a probe
 * chain includes a full SMTP handshake.
 */
function useIntegrationHealth(): { tone: HealthTone; label: string } {
  const { data, isLoading, isError } = useGetServicesStatus({
    query: { staleTime: 5 * 60 * 1000 },
  });

  if (isLoading) return { tone: "checking", label: "Checking…" };
  if (isError || !data) return { tone: "error", label: "Can't reach API" };

  const services = data.services ?? [];
  // Either place for time logs will do, so Basecamp isn't missed by a SpunMeter user.
  const spun = services.some((s) => s.id === "spunmeter" && s.configured);
  const required = services.filter((s) => !OPTIONAL_SERVICES.has(s.id) && !(spun && s.id === "basecamp" && !s.configured));
  const broken = required.find((s) => s.configured && !s.connected);
  const unset = required.find((s) => !s.configured);

  if (broken) return { tone: "error", label: `${broken.id} not connected` };
  if (unset) return { tone: "warning", label: `Set up ${unset.id}` };
  return { tone: "ok", label: "All connected" };
}

const HEALTH_STYLES: Record<HealthTone, { icon: typeof CheckCircle2; className: string }> = {
  checking: { icon: Loader2, className: "text-muted-foreground" },
  ok: { icon: CheckCircle2, className: "text-green-500 dark:text-green-400" },
  warning: { icon: AlertTriangle, className: "text-amber-600 dark:text-amber-400" },
  error: { icon: XCircle, className: "text-destructive" },
};

function HealthChip({ onNavigate }: { onNavigate: () => void }) {
  const health = useIntegrationHealth();
  const { icon: Icon, className } = HEALTH_STYLES[health.tone];

  return (
    <Link href="/settings" onClick={onNavigate} className="block">
      <div className="flex items-center gap-2 px-2 py-2 bg-muted/30 rounded-lg border border-border md:justify-center lg:justify-start hover:bg-muted/50 transition-colors">
        <Icon className={cn("w-3.5 h-3.5 shrink-0", className, health.tone === "checking" && "animate-spin motion-reduce:animate-none")} />
        <span className={cn("text-[11px] truncate", className)}>{health.label}</span>
      </div>
    </Link>
  );
}

type ThemeName = "light" | "dark";
const THEME_OPTIONS: Array<{ value: ThemeName; label: string; icon: typeof Sun }> = [
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
];

function ThemeToggle() {
  const { theme, setTheme } = useTheme();
  const current = (theme as ThemeName) ?? "dark";

  return (
    <div
      role="radiogroup"
      aria-label="Theme"
      className="flex items-center gap-0.5 p-0.5 rounded-lg bg-muted/30 border border-border md:justify-center"
    >
      {THEME_OPTIONS.map(opt => {
        const active = current === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => setTheme(opt.value)}
            title={opt.label}
            className={cn(
              "flex-1 md:flex-none flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md text-xs font-medium transition-all duration-150",
              active ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground hover:text-foreground hover:bg-accent/40"
            )}
          >
            <opt.icon className="w-3.5 h-3.5 shrink-0" />
            <span className="md:hidden lg:inline">{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}

// ─── Keyboard shortcuts ─────────────────────────────────────────────────────
// Central list purely for the "?" cheatsheet — the actual key handling for
// page-scoped shortcuts (N/D/T/arrows) lives where the action lives, in
// daily-log.tsx, guarded by the same input-focus check as this global one.

const SHORTCUT_GROUPS: Array<{ heading: string; items: Array<{ keys: string; label: string }> }> = [
  {
    heading: "Global",
    items: [
      { keys: `${MOD}K`, label: "Open command palette" },
      { keys: "?", label: "Show this cheatsheet" },
      { keys: "Esc", label: "Close any dialog" },
    ],
  },
  {
    heading: "Daily Log",
    items: [
      { keys: "N", label: "New entry" },
      { keys: "D", label: "Open Dispatch" },
      { keys: "T", label: "Jump to today" },
      { keys: "←  →", label: "Previous / next day" },
    ],
  },
];

/** Global "not typing" guard shared by every bare-letter shortcut in the app. */
export function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}

function ShortcutsCheatsheet({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg p-0 gap-0 bg-card border-border text-foreground overflow-hidden max-h-[80vh] flex flex-col">
        <DialogHeader className="px-6 py-4 border-b border-border space-y-0">
          <DialogTitle className="text-base font-bold flex items-center gap-2">
            <Keyboard className="w-4 h-4 text-primary" /> Keyboard Shortcuts
          </DialogTitle>
          <DialogDescription className="sr-only">Works anywhere you're not typing in a field.</DialogDescription>
        </DialogHeader>
        <div className="flex-1 overflow-y-auto px-6 py-4">
          <div className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-3 items-center">
            {SHORTCUT_GROUPS.map(group => (
              <Fragment key={group.heading}>
                <div className="col-span-2 mt-2 first:mt-0">
                  <p className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">{group.heading}</p>
                </div>
                {group.items.map(item => (
                  <Fragment key={item.label}>
                    <div className="flex items-center gap-1 justify-end">
                      {item.keys.split(/\s+/).map((k, i) => (
                        <kbd key={i} className="px-1.5 py-0.5 min-w-[1.5rem] text-center rounded bg-muted border border-border font-mono text-[11px] text-muted-foreground">{k}</kbd>
                      ))}
                    </div>
                    <span className="text-sm text-foreground/80">{item.label}</span>
                  </Fragment>
                ))}
              </Fragment>
            ))}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const [, navigate] = useLocation();
  const { resolvedTheme, setTheme } = useTheme();

  const run = (fn: () => void) => {
    fn();
    onOpenChange(false);
  };

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange}>
      <CommandInput placeholder="Jump to a page or run a command…" />
      <CommandList>
        <CommandEmpty>No matching command.</CommandEmpty>
        <CommandGroup heading="Navigate">
          <CommandItem onSelect={() => run(() => navigate("/"))}>Daily Log</CommandItem>
          <CommandItem onSelect={() => run(() => navigate("/sprint"))}>Sprint</CommandItem>
          <CommandItem onSelect={() => run(() => navigate("/analytics"))}>Analytics</CommandItem>
          <CommandItem onSelect={() => run(() => navigate("/settings"))}>Settings — Services &amp; Configuration</CommandItem>
        </CommandGroup>
        <CommandGroup heading="Actions">
          {([["new", "New entry"], ["dispatch", "Dispatch day"], ["draft", "Draft my day"], ["import", "Paste a log"], ["spunmeter", "Sync with SpunMeter"], ["basecamp", "Sync with Basecamp"]] as const).map(([id, label]) => (
            <CommandItem key={id} onSelect={() => run(() => navigate(`/?do=${id}`))}>{label}</CommandItem>
          ))}
        </CommandGroup>
        <CommandGroup heading="Appearance">
          {THEME_OPTIONS.filter(o => o.value !== resolvedTheme).map(opt => (
            <CommandItem key={opt.value} onSelect={() => run(() => setTheme(opt.value))}>
              <opt.icon className="w-4 h-4 mr-2" />
              Switch to {opt.label} mode
            </CommandItem>
          ))}
        </CommandGroup>
        <CommandGroup heading="Help">
          <CommandItem onSelect={() => run(() => window.dispatchEvent(new CustomEvent("devagent:show-shortcuts")))}>
            Show keyboard shortcuts
            <CommandShortcut>?</CommandShortcut>
          </CommandItem>
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}

/** Fades + slightly slides in the new page on route change. Skips entirely under prefers-reduced-motion. */
function PageTransition({ routeKey, children }: { routeKey: string; children: React.ReactNode }) {
  const reduceMotion = useReducedMotion();

  if (reduceMotion) {
    return <div className="flex-1 min-h-0 flex flex-col">{children}</div>;
  }

  return (
    <motion.div key={routeKey} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.18 }} className="flex-1 min-h-0 flex flex-col">
      {children}
    </motion.div>
  );
}

export function Layout({ children }: LayoutProps) {
  const [location] = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        // Never on top of another dialog.
        setPaletteOpen(v => !v && !document.querySelector('[role="dialog"], [role="alertdialog"]'));
        return;
      }
      if (e.key === "?" && !isTypingTarget(e.target)) {
        e.preventDefault();
        setShortcutsOpen(v => !v);
      }
    };
    const handleShowShortcuts = () => setShortcutsOpen(true);
    window.addEventListener("keydown", handleKey);
    window.addEventListener("devagent:show-shortcuts", handleShowShortcuts);
    return () => {
      window.removeEventListener("keydown", handleKey);
      window.removeEventListener("devagent:show-shortcuts", handleShowShortcuts);
    };
  }, []);

  return (
    <div className="flex h-screen w-full bg-background overflow-hidden text-foreground selection:bg-primary/30">

      {/* ─── Mobile Overlay ──────────────────────────────── */}
      {mobileOpen && (
        <div
          className="fixed inset-0 bg-black/60 backdrop-blur-sm z-30 lg:hidden"
          onClick={() => setMobileOpen(false)}
        />
      )}

      {/* ─── Sidebar ─────────────────────────────────────── */}
      <aside
        className={cn(
          "glass-sidebar flex flex-col z-40 transition-all duration-300",
          "fixed lg:relative inset-y-0 left-0",
          mobileOpen ? "translate-x-0" : "-translate-x-full lg:translate-x-0",
          "w-56"
        )}
      >
        {/* Brand header */}
        <div className="h-14 flex items-center px-3 lg:px-4 border-b border-border shrink-0">
          <div className="flex items-center gap-2.5">
            <DevAgentIcon className="w-7 h-7 shrink-0" />
            <span className="font-bold tracking-tight text-sm text-foreground">
              Dev<span className="text-primary">Agent</span>
            </span>
          </div>
          <button
            className="ml-auto lg:hidden text-muted-foreground hover:text-foreground p-1"
            onClick={() => setMobileOpen(false)}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Navigation links */}
        <nav className="flex-1 px-2 py-4 space-y-1">
          {NAV_ITEMS.map((item) => {
            const isActive = location === item.href;
            return (
              <Link
                key={item.href}
                href={item.href}
                className="block"
                onClick={() => setMobileOpen(false)}
              >
                <div
                  className={cn(
                    "flex items-center gap-3 px-2.5 py-2 rounded-r-md transition-all duration-200 cursor-pointer relative border-l-2",
                                        isActive
                      ? "text-primary bg-muted border-l-primary"
                      : "text-muted-foreground hover:text-foreground hover:bg-accent/40 border-l-transparent"
                  )}
                  title={item.label}
                  aria-current={isActive ? "page" : undefined}
                >
                  <item.icon className="w-4 h-4 relative z-10 shrink-0" />
                  <span className="font-medium text-sm relative z-10">{item.label}</span>
                </div>
              </Link>
            );
          })}
        </nav>

        {/* Footer: command palette hint + theme toggle + real integration health */}
        <div className="p-3 border-t border-border shrink-0 space-y-1">
          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            className="flex items-center gap-3 px-2 py-2 rounded-lg w-full text-muted-foreground hover:text-foreground hover:bg-accent/40 transition-all duration-200 justify-between"
          >
            <span className="flex items-center gap-3">
              <Keyboard className="w-4 h-4 shrink-0" />
              <span className="font-medium text-sm">Commands</span>
            </span>
            <kbd className="hidden lg:inline px-1.5 py-0.5 rounded bg-muted border border-border font-mono text-[10px]">{MOD}K</kbd>
          </button>
          <Attendance />
          <ThemeToggle />
          <HealthChip onNavigate={() => setMobileOpen(false)} />
        </div>
      </aside>

      {/* ─── Main Content ────────────────────────────────── */}
      <main className="flex-1 flex flex-col min-w-0 relative z-10 overflow-hidden">
        {/* Hamburger button — only shows on mobile */}
        <button
          className="lg:hidden absolute top-3 left-3 z-20 p-2 rounded-lg bg-card/80 border border-border text-muted-foreground hover:text-foreground transition-colors"
          onClick={() => setMobileOpen(true)}
          aria-label="Open menu"
        >
          <Menu className="w-4 h-4" />
        </button>

        {/* Subtle ambient gradient */}
        <div className="absolute top-0 left-0 right-0 h-80 bg-primary/5 blur-[100px] pointer-events-none -z-10" />

        <PageTransition routeKey={location}>{children}</PageTransition>
      </main>

      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
      <ShortcutsCheatsheet open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
    </div>
  );
}
