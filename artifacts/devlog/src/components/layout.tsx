/**
 * @file layout.tsx
 * @description Main application layout component, featuring a sidebar and main content area.
 */
import { Link, useLocation } from "wouter";
import { LayoutDashboard, Settings, Code, Zap } from "lucide-react";
import { motion } from "framer-motion";
import { cn } from "@/lib/utils";

interface LayoutProps {
  children: React.ReactNode;
}

/**
 * Layout Component
 * Wraps the application content and provides a persistent sidebar navigation.
 */
export function Layout({ children }: LayoutProps) {
  const [location] = useLocation();

  // Define sidebar navigation items
  const navItems = [
    { href: "/", icon: LayoutDashboard, label: "Daily Log" },
    { href: "/settings", icon: Settings, label: "Settings" },
  ];

  return (
    <div className="flex h-screen w-full bg-background overflow-hidden text-foreground selection:bg-primary/30">
      {/* Mac-native style sidebar */}
      <aside className="w-64 glass-sidebar flex flex-col z-20">
        <div className="h-14 flex items-center px-6 border-b border-white/5">
          <div className="flex items-center gap-2 text-primary">
            <Zap className="w-5 h-5 fill-current" />
            {/* Updated Brand Name to DevFlow */}
            <span className="font-bold tracking-tight text-lg text-white">DevFlow</span>
          </div>
        </div>
        
        {/* Navigation Links */}
        <nav className="flex-1 px-3 py-6 space-y-1">
          {navItems.map((item) => {
            const isActive = location === item.href;
            return (
              <Link key={item.href} href={item.href} className="block">
                <div
                  className={cn(
                    "flex items-center gap-3 px-3 py-2 rounded-lg transition-all duration-200 cursor-pointer relative",
                    isActive ? "text-white" : "text-muted-foreground hover:text-white hover:bg-white/5"
                  )}
                >
                  {isActive && (
                    <motion.div
                      layoutId="activeNav"
                      className="absolute inset-0 bg-primary/20 rounded-lg border border-primary/30"
                      initial={false}
                      transition={{ type: "spring", stiffness: 400, damping: 30 }}
                    />
                  )}
                  <item.icon className="w-4 h-4 relative z-10" />
                  <span className="font-medium text-sm relative z-10">{item.label}</span>
                </div>
              </Link>
            );
          })}
        </nav>

        {/* Developer Mode Status */}
        <div className="p-4 border-t border-white/5">
          <div className="flex items-center gap-3 px-3 py-2 bg-black/20 rounded-lg border border-white/5">
            <div className="w-8 h-8 rounded-full bg-gradient-to-br from-primary to-purple-600 flex items-center justify-center">
              <Code className="w-4 h-4 text-white" />
            </div>
            <div className="flex flex-col">
              <span className="text-xs font-medium text-white">Developer Mode</span>
              <span className="text-[10px] text-muted-foreground">Ready to log</span>
            </div>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="flex-1 flex flex-col min-w-0 relative z-10">
        {/* Subtle top gradient leak for depth */}
        <div className="absolute top-0 left-0 right-0 h-96 bg-primary/5 blur-[120px] pointer-events-none -z-10" />
        {children}
      </main>
    </div>
  );
}

