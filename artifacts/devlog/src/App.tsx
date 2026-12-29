/**
 * @file App.tsx
 * @description Root application component that sets up routing, query client, and context providers.
 */
import { lazy, Suspense } from "react";
import { Switch, Route, Router as WouterRouter } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "next-themes";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import NotFound from "@/pages/not-found";
import { Layout } from "@/components/layout";
import { Skeleton } from "@/components/ui/skeleton";
import { useAutoQa } from "@/hooks/use-auto-qa";

// Lazy-loaded so each route's dependencies (recharts, dnd-kit, framer-motion,
// etc.) only load when that route is actually visited, instead of all being
// bundled into the initial page load.
const DailyLog = lazy(() => import("@/pages/daily-log"));
const SprintPage = lazy(() => import("@/pages/sprint"));
const SettingsPage = lazy(() => import("@/pages/settings"));
const AnalyticsPage = lazy(() => import("@/pages/analytics"));

// Initialize react-query client with default options
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      // A single retry with backoff — without this, every error panel in the
      // app fires on the first transient blip (this API runs locally and
      // restarts routinely).
      retry: 1,
    }
  }
});

/**
 * Application Router
 * Defines the main application routes.
 */
function Router() {
  useAutoQa();
  return (
    <Layout>
    <Suspense fallback={<div className="p-8 space-y-4" role="status" aria-label="Loading"><Skeleton className="h-8 w-48" /><Skeleton className="h-64 w-full max-w-3xl" /></div>}>
      <Switch>
        <Route path="/" component={DailyLog} />
        <Route path="/sprint" component={SprintPage} />
        <Route path="/settings" component={SettingsPage} />
        <Route path="/analytics" component={AnalyticsPage} />
        {/* Catch-all route for unknown paths */}
        <Route component={NotFound} />
      </Switch>
    </Suspense>
    </Layout>
  );
}

/**
 * Main Application Component
 * Wraps the router in necessary providers (QueryClient, Tooltips, Toaster).
 */
function App() {
  return (
    <ThemeProvider attribute="class" defaultTheme="dark" enableSystem={false}>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
            <Router />
          </WouterRouter>
          <Toaster />
        </TooltipProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}

export default App;
