/**
 * @file App.tsx
 * @description Root application component that sets up routing, query client, and context providers.
 */
import { Switch, Route, Router as WouterRouter } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "next-themes";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import DailyLog from "@/pages/daily-log";
import SettingsPage from "@/pages/settings";
import AnalyticsPage from "@/pages/analytics";
import NotFound from "@/pages/not-found";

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
  return (
    <Switch>
      <Route path="/" component={DailyLog} />
      <Route path="/settings" component={SettingsPage} />
      <Route path="/analytics" component={AnalyticsPage} />
      {/* Catch-all route for unknown paths */}
      <Route component={NotFound} />
    </Switch>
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
