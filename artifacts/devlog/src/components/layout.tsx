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

import { useState } from "react";
import { Link, useLocation } from "wouter";
import { LayoutDashboard, Settings, Menu, X } from "lucide-react";
import { cn } from "@/lib/utils";

interface LayoutProps {
  children: React.ReactNode;
}

const NAV_ITEMS = [
  { href: "/", icon: LayoutDashboard, label: "Daily Log" },
  { href: "/settings", icon: Settings, label: "Settings" },
];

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
          <stop offset="0.5" stopColor="#a78bfa"/>
          <stop offset="1" stopColor="#6366f1"/>
        </linearGradient>
        <filter id="da-glow">
          <feGaussianBlur stdDeviation="1" result="b"/>
          <feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
        </filter>
      </defs>
      <rect width="36" height="36" rx="8" fill="url(#da-bg)"/>
      <rect x="0.5" y="0.5" width="35" height="35" rx="7.5" stroke="#7c3aed" strokeOpacity="0.2" strokeWidth="1" fill="none"/>
      <g filter="url(#da-glow)">
        <polyline points="7,11 15,18 7,25" stroke="url(#da-sym)" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" fill="none"/>
        <line x1="18" y1="24" x2="29" y2="24" stroke="url(#da-sym)" strokeWidth="2.5" strokeLinecap="round"/>
      </g>
    </svg>
  );
}

export function Layout({ children }: LayoutProps) {
  const [location] = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);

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
          "w-56 md:w-16 lg:w-56"
        )}
      >
        {/* Brand header */}
        <div className="h-14 flex items-center px-3 md:px-0 md:justify-center lg:px-4 lg:justify-start border-b border-white/5 shrink-0">
          <div className="flex items-center gap-2.5">
            <DevAgentIcon className="w-7 h-7 shrink-0" />
            <span className="font-bold tracking-tight text-sm text-white md:hidden lg:block">
              Dev<span className="text-primary">Agent</span>
            </span>
          </div>
          <button
            className="ml-auto lg:hidden text-muted-foreground hover:text-white p-1"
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
                    "flex items-center gap-3 px-2 py-2 rounded-lg transition-all duration-200 cursor-pointer relative",
                    "md:justify-center lg:justify-start",
                    isActive
                      ? "text-white bg-primary/20 border border-primary/30"
                      : "text-muted-foreground hover:text-white hover:bg-white/5 border border-transparent"
                  )}
                  title={item.label}
                >
                  <item.icon className="w-4 h-4 relative z-10 shrink-0" />
                  <span className="font-medium text-sm relative z-10 md:hidden lg:block">{item.label}</span>
                </div>
              </Link>
            );
          })}
        </nav>

        {/* Footer status indicator */}
        <div className="p-3 border-t border-white/5 shrink-0">
          <div className="flex items-center gap-2 px-2 py-2 bg-black/20 rounded-lg border border-white/5 md:justify-center lg:justify-start">
            <span className="relative flex h-2 w-2 shrink-0">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-green-400 opacity-75" />
              <span className="relative inline-flex rounded-full h-2 w-2 bg-green-500" />
            </span>
            <span className="text-[11px] text-muted-foreground md:hidden lg:block">Ready to log</span>
          </div>
        </div>
      </aside>

      {/* ─── Main Content ────────────────────────────────── */}
      <main className="flex-1 flex flex-col min-w-0 relative z-10 overflow-hidden">
        {/* Hamburger button — only shows on mobile */}
        <button
          className="lg:hidden absolute top-3 left-3 z-20 p-2 rounded-lg bg-black/40 border border-white/10 text-muted-foreground hover:text-white transition-colors"
          onClick={() => setMobileOpen(true)}
          aria-label="Open menu"
        >
          <Menu className="w-4 h-4" />
        </button>

        {/* Subtle ambient gradient */}
        <div className="absolute top-0 left-0 right-0 h-80 bg-primary/5 blur-[100px] pointer-events-none -z-10" />

        {children}
      </main>
    </div>
  );
}
