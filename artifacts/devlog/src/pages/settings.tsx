/**
 * @file settings.tsx
 *
 * Settings page for configuring DevAgent.
 *
 * Two-column layout on wide screens: a persistent connections rail on the
 * left, app configuration on the right — a solo user configuring email
 * recipients is usually also checking that Gmail is green, so the two no
 * longer hide from each other behind tabs.
 */

import { useQueryClient } from "@tanstack/react-query";
import { SpunmeterSettings } from "@/components/spunmeter-settings";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { zodResolver } from "@hookform/resolvers/zod";
import { useAppSettings } from "@/hooks/use-app-settings";
import { useGetServicesStatus, useGetBasecampTodoLists } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ServiceConfigModal } from "@/components/service-config-modal";
import {
  Settings2, Save, Mail, ExternalLink, Layers, Zap, Clock, Type,
  CheckCircle, AlertCircle, XCircle, RefreshCw, Settings, WifiOff, Loader2, GitCommit,
} from "lucide-react";
import type { ServiceStatus } from "@workspace/api-client-react/src/generated/api.schemas";

// ─── Constants ────────────────────────────────────────────────────────────────

const SERVICE_META: Record<string, { label: string; icon: React.ReactNode; color: string; description: string; optional?: boolean }> = {
  gmail: {
    label: "Gmail",
    icon: <Mail className="w-5 h-5" />,
    color: "text-red-500 dark:text-red-400",
    description: "Sends your daily work log email",
  },
  jira: {
    label: "Jira",
    icon: <ExternalLink className="w-5 h-5" />,
    color: "text-blue-500 dark:text-blue-400",
    description: "Fetches your assigned tickets and validates ownership",
  },
  basecamp: {
    label: "Basecamp",
    icon: <Layers className="w-5 h-5" />,
    color: "text-green-500 dark:text-green-400",
    description: "Logs your time entries and creates todos in sprint lists",
  },
  spunmeter: {
    label: "SpunMeter",
    icon: <Clock className="w-4 h-4" />,
    color: "text-primary",
    description: "Logs your time entries against SpunMeter issues",
    optional: true,
  },
  groq: {
    label: "Groq AI",
    icon: <Zap className="w-5 h-5" />,
    color: "text-primary text-primary",
    description: "Generates AI-enhanced email summaries (free — no credit card)",
    optional: true,
  },
};

// ─── Settings form schema ──────────────────────────────────────────────────────

/** Comma-separated addresses, each plain or as "Name <address>". */
const areEmails = (list = "") => list.split(",").map(part => part.trim()).filter(Boolean)
  .every(part => z.string().email().safeParse(/<([^<>]*)>$/.exec(part)?.[1] ?? part).success);
const BAD_EMAILS = "Use email addresses, separated by commas";

const settingsSchema = z.object({
  emailRecipients: z.string().trim().min(1, "Email recipients are required").refine(list => list.includes("@") && areEmails(list), BAD_EMAILS),
  emailCc: z.string().optional().refine(areEmails, BAD_EMAILS),
  basecampTodoListIds: z.array(z.string()).min(1, "Pick at least one sprint list"),
  basecampPermanentListIds: z.array(z.string()).optional(),
  emailGreeting: z.string().min(1, "Greeting is required"),
  emailSignature: z.string(),
  workdayStart: z.string().regex(/^\d{2}:\d{2}$/, "Use HH:MM"),
  workdayEnd: z.string().regex(/^\d{2}:\d{2}$/, "Use HH:MM"),
  targetHoursPerDay: z.coerce.number().min(1, "Must be at least 1").max(24, "Must be 24 or less"),
  gitReposRoot: z.string().optional(),
  sprintTicket: z.string().trim().regex(/^([A-Za-z]+-\d+([\s,]+[A-Za-z]+-\d+)*[\s,]*)?$/, "Use ticket keys like OMGXI-6874, separated by commas"),
  ticketLabels: z.string().max(2000, "Too long"),
}).refine(s => s.workdayEnd > s.workdayStart, { path: ["workdayEnd"], message: "Must be after the start" });

type SettingsFormValues = z.infer<typeof settingsSchema>;

// ─── Basecamp list checkbox group ───────────────────────────────────────────────
// Replaces hand-typed comma-separated numeric IDs — the single worst input in the
// app (opaque numbers, typed from memory, silently truncated to 6 on save).

function BasecampListPicker({
  value,
  onChange,
  options,
  loading,
  capNote,
}: {
  value: string[];
  onChange: (ids: string[]) => void;
  options: Array<{ id: string; name: string }>;
  loading: boolean;
  capNote?: number;
}) {
  const toggle = (id: string) => {
    onChange(value.includes(id) ? value.filter(v => v !== id) : [...value, id]);
  };

  if (loading) {
    return (
      <div className="space-y-2">
        {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-8 w-full rounded-md" />)}
      </div>
    );
  }

  if (options.length === 0) {
    return <p className="text-xs text-muted-foreground">No Basecamp lists available — check the Basecamp connection above.</p>;
  }

  // Beyond the kept cap, sorted descending by id (matches server's pruneSprintIds behavior).
  const sortedSelected = capNote ? [...value].sort((a, b) => parseInt(b) - parseInt(a)) : [];
  const willBeDropped = capNote ? new Set(sortedSelected.slice(capNote)) : new Set<string>();

  return (
    <div className="space-y-1.5 max-h-52 overflow-y-auto pr-1 border border-border rounded-lg p-2.5">
      {options.map(opt => {
        const dropped = willBeDropped.has(opt.id);
        return (
          <label key={opt.id} className="flex items-center gap-2.5 py-1 px-1 rounded hover:bg-accent/30 cursor-pointer">
            <Checkbox checked={value.includes(opt.id)} onCheckedChange={() => toggle(opt.id)} />
            <span className={`text-xs flex-1 ${dropped ? "line-through text-muted-foreground/60" : "text-foreground"}`}>{opt.name}</span>
            {dropped && (
              <span className="text-[9px] text-amber-600 dark:text-amber-400" title="Beyond the 6-newest cap — will be dropped on save">
                will be dropped
              </span>
            )}
          </label>
        );
      })}
    </div>
  );
}

// ─── Health strip ───────────────────────────────────────────────────────────
// Connections and Configuration are now separate tabs (the combined page got
// unbalanced once Configuration grew), but the reason they were merged in the
// first place still holds: you shouldn't lose sight of "Jira is broken" just
// because you're on the Configuration tab. This stays visible across both.

function HealthStrip({
  services, loading, error, onViewConnections,
}: {
  services: ServiceStatus[];
  loading: boolean;
  error: boolean;
  onViewConnections: () => void;
}) {
  if (loading) {
    return (
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <Loader2 className="w-3.5 h-3.5 animate-spin motion-reduce:animate-none" /> Checking connections…
      </div>
    );
  }
  if (error) {
    return (
      <button onClick={onViewConnections} className="flex items-center gap-2 text-xs text-destructive hover:underline">
        <WifiOff className="w-3.5 h-3.5" /> Can't reach the API server — view Connections
      </button>
    );
  }
  return (
    <button
      onClick={onViewConnections}
      className="flex items-center gap-2 text-xs hover:opacity-80 transition-opacity flex-wrap"
      title="Jump to Connections"
    >
      {services.map(s => {
        const meta = SERVICE_META[s.id];
        const dotClass = !s.configured
          ? "bg-muted-foreground/40"
          : s.connected
          ? "bg-green-500 dark:bg-green-400"
          : "bg-destructive";
        return (
          <span
            key={s.id}
            className="flex items-center gap-1.5 bg-muted/50 border border-border rounded px-2.5 py-1"
            title={`${meta?.label ?? s.id}: ${!s.configured ? "not configured" : s.connected ? "connected" : "error"}`}
          >
            <span className={`w-2 h-2 rounded-full shrink-0 ${dotClass}`} />
            <span className="text-foreground font-mono">{meta?.label ?? s.id}</span>
          </span>
        );
      })}
    </button>
  );
}

// ─── Form section ───────────────────────────────────────────────────────────
// Was a plain uppercase <h4> + <Separator> — read as one long flowing list of
// fields with no chunking. Matches the icon-chip language the page header and
// service cards already use, applied down to this level too.

function FormSection({ icon: Icon, title, description, children }: {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-lg border border-border/70 bg-muted/10 p-4 space-y-4">
      <div className="flex items-center gap-2.5">
        <div className="w-7 h-7 rounded-lg bg-primary/10 border border-primary/20 flex items-center justify-center shrink-0">
          <Icon className="w-3.5 h-3.5 text-primary" />
        </div>
        <div>
          <h4 className="text-sm font-semibold text-foreground leading-none">{title}</h4>
          {description && <p className="text-[11px] text-muted-foreground mt-1">{description}</p>}
        </div>
      </div>
      <div className="space-y-4 pl-[38px]">{children}</div>
    </div>
  );
}

// ─── Service card ──────────────────────────────────────────────────────────────

function ServiceCard({
  service,
  onConfigure,
}: {
  service: ServiceStatus;
  onConfigure: (s: ServiceStatus) => void;
}) {
  const meta = SERVICE_META[service.id];
  if (!meta) return null;

  const statusBadge = !service.configured
    ? { label: meta.optional ? "Optional" : "Not configured", classes: "bg-muted text-muted-foreground border-border" }
    : service.connected
    ? { label: "Connected", classes: "bg-green-500/10 text-green-600 dark:text-green-400 border-green-500/20" }
    : { label: "Error", classes: "bg-destructive/10 text-destructive border-destructive/20" };

  const StatusIcon = !service.configured
    ? AlertCircle
    : service.connected
    ? CheckCircle
    : XCircle;

  return (
    <div className="flex items-center gap-4 p-4 rounded-lg bg-card border border-border hover:border-primary/30 hover-lift transition-colors">
      {/* Icon */}
      <div className={`w-12 h-12 rounded-lg bg-muted/50 border border-border flex items-center justify-center shrink-0 ${meta.color}`}>
        {meta.icon}
      </div>

      {/* Info */}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 mb-0.5">
          <p className="text-sm font-medium text-foreground">{meta.label}</p>
          <Badge variant="outline" className={`text-[9px] gap-1 py-0 px-1.5 ${statusBadge.classes}`}>
            <StatusIcon className="w-2.5 h-2.5" />
            {statusBadge.label}
          </Badge>
        </div>
        <p className="text-[11px] text-muted-foreground truncate">{meta.description}</p>
        {service.configured && service.connectionMessage && (
          <p className={`text-[10px] mt-0.5 truncate ${service.connected ? "text-green-600 dark:text-green-400/80" : "text-destructive/90"}`}>
            {service.connectionMessage}
          </p>
        )}
        {service.fields && Object.keys(service.fields).length > 0 && (
          <p className="text-[10px] text-muted-foreground font-mono mt-0.5 truncate">
            {Object.values(service.fields as Record<string, string>)[0]}
          </p>
        )}
      </div>

      {/* Configure button */}
      <Button
        size="sm"
        variant="outline"
        onClick={() => onConfigure(service)}
        className="shrink-0 text-xs gap-1.5"
      >
        <Settings className="w-3 h-3" />
        Configure
      </Button>
    </div>
  );
}

// ─── Main page ─────────────────────────────────────────────────────────────────

export default function SettingsPage() {
  const { settings, isLoading, updateSettings, isUpdating } = useAppSettings();

  const queryClient = useQueryClient();
  const {
    data: servicesData,
    isLoading: servicesLoading,
    isError: servicesError,
    isFetching: servicesRefreshing,
    refetch: refetchServices,
  } = useGetServicesStatus({ query: { staleTime: 60_000 } });
  const services = servicesData?.services ?? [];

  // Modal state
  const [configTarget, setConfigTarget] = useState<ServiceStatus | null>(null);
  const [activeTab, setActiveTab] = useState<"connections" | "config">("connections");

  const { data: basecampLists, isLoading: basecampListsLoading } = useGetBasecampTodoLists({
    query: { staleTime: 5 * 60 * 1000 },
  });

  // Form setup
  const form = useForm<SettingsFormValues>({
    resolver: zodResolver(settingsSchema),
    defaultValues: {
      emailRecipients: "",
      emailCc: "",
      basecampTodoListIds: [],
      basecampPermanentListIds: [],
      emailGreeting: "AOA Sir,",
      emailSignature: "",
      workdayStart: "09:00",
      workdayEnd: "17:00",
      targetHoursPerDay: 8,
      gitReposRoot: "",
      sprintTicket: "",
      ticketLabels: "",
    },
  });

  useEffect(() => {
    if (settings) {
      form.reset({
        emailRecipients: settings.emailRecipients || "",
        emailCc: settings.emailCc || "",
        basecampTodoListIds: settings.basecampTodoListIds || [],
        basecampPermanentListIds: settings.basecampPermanentListIds || [],
        emailGreeting: settings.emailGreeting || "AOA Sir,",
        emailSignature: settings.emailSignature ||
          "",
        workdayStart: settings.workdayStart || "09:00",
        workdayEnd: settings.workdayEnd || "17:00",
        targetHoursPerDay: settings.targetHoursPerDay ?? 8,
        gitReposRoot: settings.gitReposRoot || "",
        sprintTicket: settings.sprintTicket || "",
        ticketLabels: settings.ticketLabels || "",
      });
    }
  }, [settings, form]);

  const onSubmit = (data: SettingsFormValues) => {
    updateSettings({
      emailRecipients: data.emailRecipients,
      emailCc: data.emailCc || "",
      basecampTodoListIds: data.basecampTodoListIds,
      basecampPermanentListIds: data.basecampPermanentListIds || [],
      emailGreeting: data.emailGreeting,
      emailSignature: data.emailSignature,
      workdayStart: data.workdayStart,
      workdayEnd: data.workdayEnd,
      targetHoursPerDay: data.targetHoursPerDay,
      gitReposRoot: data.gitReposRoot || "",
      sprintTicket: data.sprintTicket,
      ticketLabels: data.ticketLabels,
    });
  };

  const requiredServices = services.filter(s => !SERVICE_META[s.id]?.optional);
  const connectedRequired = requiredServices.filter(s => s.connected).length;
  const needsAttention = requiredServices.filter(s => s.configured && !s.connected).length;

  return (
    <>
      <div className="h-full overflow-y-auto">
        <div className="max-w-3xl mx-auto px-4 sm:px-8 py-8 space-y-6">

          {/* Page header */}
          <div className="pl-10 lg:pl-0">
            <h1 className="text-2xl font-bold tracking-tight text-foreground mb-1">Settings</h1>
            <p className="text-sm text-muted-foreground max-w-2xl">
              Manage your integrations and configure how your daily log email is sent.
            </p>
          </div>

          {/* Integration health panel */}
          <div className="rounded-lg border border-border bg-card p-4 flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-lg bg-primary/10 border border-primary/20 flex items-center justify-center shrink-0">
                <Settings2 className="w-4 h-4 text-primary" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-foreground">Integration Health</h3>
                <p className="text-xs text-muted-foreground">
                  {servicesLoading ? "Checking connections…" : servicesError ? "Can't reach the API server." : needsAttention > 0 ? `${needsAttention} service${needsAttention === 1 ? "" : "s"} need attention.` : requiredServices.some(s => !s.configured) ? `${requiredServices.filter(s => !s.configured).length} of ${requiredServices.length} services still to set up.` : "All services are connected."}
                </p>
              </div>
            </div>
            <HealthStrip
              services={services}
              loading={servicesLoading}
              error={servicesError}
              onViewConnections={() => setActiveTab("connections")}
            />
          </div>

          <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as "connections" | "config")}>
            <TabsList>
              <TabsTrigger value="connections" className="gap-1.5">
                Connections
                {!servicesLoading && !servicesError && (
                  <span className={`text-[9px] px-1.5 py-0 rounded-full font-mono ${
                    needsAttention > 0 ? "bg-destructive/20 text-destructive" : "bg-green-500/20 text-green-600 dark:text-green-400"
                  }`}>
                    {connectedRequired}/{requiredServices.length}
                  </span>
                )}
              </TabsTrigger>
              <TabsTrigger value="config">Configuration</TabsTrigger>
            </TabsList>

            <TabsContent value="connections" className="mt-4">
            {/* ─ Connections ─ */}
            <Card>
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between">
                  <div>
                    <CardTitle className="text-sm font-semibold text-foreground">Connections</CardTitle>
                    <CardDescription className="text-xs mt-0.5">
                      {servicesLoading || servicesError ? "Credentials are encrypted in the database." : (
                        needsAttention > 0
                          ? `${connectedRequired}/${requiredServices.length} connected · ${needsAttention} need${needsAttention === 1 ? "s" : ""} attention`
                          : `${connectedRequired}/${requiredServices.length} connected`
                      )}
                    </CardDescription>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => refetchServices()}
                    disabled={servicesRefreshing}
                    className="text-muted-foreground hover:text-foreground h-7 w-7 p-0"
                    title="Refresh connection status"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${servicesRefreshing ? "animate-spin motion-reduce:animate-none" : ""}`} />
                  </Button>
                </div>
              </CardHeader>
              <CardContent>
                {servicesLoading ? (
                  <div className="space-y-3">
                    {Object.keys(SERVICE_META).map((id) => (
                      <div key={id} className="flex items-center gap-4 p-4 rounded-xl border border-border">
                        <div className={`w-12 h-12 rounded-lg bg-muted/50 border border-border flex items-center justify-center shrink-0 ${SERVICE_META[id].color}`}>
                          {SERVICE_META[id].icon}
                        </div>
                        <div className="flex-1 space-y-1.5">
                          <p className="text-sm font-medium text-foreground">{SERVICE_META[id].label}</p>
                          <Skeleton className="h-3 w-24" />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : servicesError ? (
                  <div className="flex flex-col items-center text-center py-8 gap-3">
                    <div className="w-12 h-12 rounded-2xl bg-destructive/10 border border-destructive/20 flex items-center justify-center">
                      <WifiOff className="w-5 h-5 text-destructive" />
                    </div>
                    <div>
                      <p className="text-sm font-medium text-foreground">Can't reach the API server</p>
                      <p className="text-xs text-muted-foreground mt-0.5">Is it running? Check the server process, then retry.</p>
                    </div>
                    <Button size="sm" variant="outline" onClick={() => refetchServices()}>Retry</Button>
                  </div>
                ) : services.length === 0 ? (
                  <p className="text-xs text-muted-foreground text-center py-8">No services registered — this looks like a bug, not a config issue.</p>
                ) : (
                  <div className="space-y-2.5">
                    {services.map(service => (
                      <ServiceCard
                        key={service.id}
                        service={service}
                        onConfigure={setConfigTarget}
                      />
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
            </TabsContent>

            <TabsContent value="config" forceMount className="mt-4 data-[state=inactive]:hidden">
            {/* ─ App configuration ─ */}
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-semibold text-foreground">App Configuration</CardTitle>
                <CardDescription className="text-xs">Saved to the database — changes take effect immediately.</CardDescription>
              </CardHeader>
              <CardContent>
                {isLoading ? (
                  <div className="space-y-4">
                    <Skeleton className="h-10 w-full rounded-lg" />
                    <Skeleton className="h-10 w-full rounded-lg" />
                    <Skeleton className="h-10 w-full rounded-lg" />
                    <Skeleton className="h-24 w-full rounded-lg" />
                  </div>
                ) : (
                  <Form {...form}>
                    <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">

                      <FormSection icon={Mail} title="Email delivery" description="Who receives your end-of-day email.">
                        <FormField
                          control={form.control}
                          name="emailRecipients"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel className="text-xs text-foreground/80 uppercase tracking-wider">Email Recipients</FormLabel>
                              <FormControl>
                                <Input placeholder="lead@company.com, manager@company.com" {...field} className="text-sm" />
                              </FormControl>
                              <FormDescription className="text-xs">
                                Comma-separated list of addresses that receive your end-of-day email.
                              </FormDescription>
                              <FormMessage />
                            </FormItem>
                          )}
                        />

                        <FormField
                          control={form.control}
                          name="emailCc"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel className="text-xs text-foreground/80 uppercase tracking-wider">CC Recipients</FormLabel>
                              <FormControl>
                                <Input placeholder="cc@company.com, another@company.com" {...field} className="text-sm" />
                              </FormControl>
                              <FormDescription className="text-xs">
                                Optional — comma-separated addresses copied on every email.
                              </FormDescription>
                              <FormMessage />
                            </FormItem>
                          )}
                        />
                      </FormSection>

                      <FormSection icon={Type} title="Email format" description="How the email reads, top and bottom.">
                        <FormField
                          control={form.control}
                          name="emailGreeting"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel className="text-xs text-foreground/80 uppercase tracking-wider">Email Opening Line</FormLabel>
                              <FormControl>
                                <Input placeholder="AOA Sir," {...field} className="text-sm" />
                              </FormControl>
                              <FormDescription className="text-xs">First line of your daily log email.</FormDescription>
                              <FormMessage />
                            </FormItem>
                          )}
                        />

                        <FormField
                          control={form.control}
                          name="emailSignature"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel className="text-xs text-foreground/80 uppercase tracking-wider">Email Signature</FormLabel>
                              <FormControl>
                                <Textarea placeholder={"Regards,\nYour Name\nCompany Name"} {...field} rows={4} className="font-mono text-xs resize-none" />
                              </FormControl>
                              <FormDescription className="text-xs">Closing signature block — appears at the bottom of every email.</FormDescription>
                              <FormMessage />
                            </FormItem>
                          )}
                        />
                      </FormSection>

                      <FormSection
                        icon={Clock}
                        title="Workday"
                        description="Sets the day view, the end-of-day reminder, the Analytics target line and Basecamp-pull time estimates."
                      >
                        <div className="grid grid-cols-3 gap-3">
                          <FormField
                            control={form.control}
                            name="workdayStart"
                            render={({ field }) => (
                              <FormItem>
                                <FormLabel className="text-xs text-foreground/80 uppercase tracking-wider">Start</FormLabel>
                                <FormControl>
                                  <Input type="time" {...field} className="text-sm" />
                                </FormControl>
                                <FormMessage />
                              </FormItem>
                            )}
                          />
                          <FormField
                            control={form.control}
                            name="workdayEnd"
                            render={({ field }) => (
                              <FormItem>
                                <FormLabel className="text-xs text-foreground/80 uppercase tracking-wider">End</FormLabel>
                                <FormControl>
                                  <Input type="time" {...field} className="text-sm" />
                                </FormControl>
                                <FormMessage />
                              </FormItem>
                            )}
                          />
                          <FormField
                            control={form.control}
                            name="targetHoursPerDay"
                            render={({ field }) => (
                              <FormItem>
                                <FormLabel className="text-xs text-foreground/80 uppercase tracking-wider">Target h/day</FormLabel>
                                <FormControl>
                                  <Input type="number" min={1} max={24} step={0.5} {...field} className="text-sm" />
                                </FormControl>
                                <FormMessage />
                              </FormItem>
                            )}
                          />
                        </div>
                      </FormSection>

                      <FormSection
                        icon={GitCommit}
                        title="Draft My Day"
                        description='Folder to scan for git repos and Claude Code sessions (Daily Log → ⋯ → "Draft my day"). Use the folder that holds all your repos; separate several with commas.'
                      >
                        <FormField
                          control={form.control}
                          name="gitReposRoot"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel className="text-xs text-foreground/80 uppercase tracking-wider">Repos Folder</FormLabel>
                              <FormControl>
                                <Input placeholder="/Users/you/Projects" {...field} className="text-sm font-mono" />
                              </FormControl>
                              <FormMessage />
                            </FormItem>
                          )}
                        />
                      </FormSection>

                      <FormSection icon={Layers} title="Tickets" description="General work and the labels shown beside ticket numbers.">
                        <FormField
                          control={form.control}
                          name="sprintTicket"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel className="text-xs text-foreground/80 uppercase tracking-wider">Sprint Tickets</FormLabel>
                              <FormControl>
                                <Input placeholder="OMGXI-6874" {...field} className="text-sm font-mono" />
                              </FormControl>
                              <FormDescription className="text-xs">Time on these goes to each sprint's own item, named by its label below. Separate several with commas.</FormDescription>
                              <FormMessage />
                            </FormItem>
                          )}
                        />
                        <FormField
                          control={form.control}
                          name="ticketLabels"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel className="text-xs text-foreground/80 uppercase tracking-wider">Ticket Labels</FormLabel>
                              <FormControl>
                                <Textarea rows={3} placeholder="OMGXI-6874 = Sprint management" {...field} className="text-sm font-mono" />
                              </FormControl>
                              <FormDescription className="text-xs">One per line: ticket = label.</FormDescription>
                              <FormMessage />
                            </FormItem>
                          )}
                        />
                      </FormSection>

                      <FormSection icon={Layers} title="Basecamp lists" description="Which sprint/permanent todo lists this app writes to.">
                        <FormField
                          control={form.control}
                          name="basecampTodoListIds"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel className="text-xs text-foreground/80 uppercase tracking-wider">Sprint Lists</FormLabel>
                              <FormControl>
                                <BasecampListPicker
                                  value={field.value}
                                  onChange={field.onChange}
                                  options={basecampLists ?? []}
                                  loading={basecampListsLoading}
                                  capNote={6}
                                />
                              </FormControl>
                              <FormDescription className="text-xs">
                                Kept to the 6 newest on save — anything beyond that is shown struck through above.
                              </FormDescription>
                              <FormMessage />
                            </FormItem>
                          )}
                        />

                        <FormField
                          control={form.control}
                          name="basecampPermanentListIds"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel className="text-xs text-foreground/80 uppercase tracking-wider">Permanent Lists</FormLabel>
                              <FormControl>
                                <BasecampListPicker
                                  value={field.value ?? []}
                                  onChange={field.onChange}
                                  options={basecampLists ?? []}
                                  loading={basecampListsLoading}
                                />
                              </FormControl>
                              <FormDescription className="text-xs">Non-sprint lists (e.g. Team Training) that are never pruned.</FormDescription>
                              <FormMessage />
                            </FormItem>
                          )}
                        />
                      </FormSection>

                      <div className="sticky bottom-0 -mx-2 flex items-center justify-end gap-3 border-t border-border bg-card px-2 py-3">
                        {form.formState.isDirty && <span className="text-xs text-amber-600 dark:text-amber-400">Unsaved changes</span>}
                        <Button type="submit" disabled={isUpdating} className="bg-primary hover:bg-primary/90 shadow-lg shadow-primary/20 gap-2">
                          <Save className="w-4 h-4" />
                          {isUpdating ? "Saving..." : "Save Settings"}
                        </Button>
                      </div>
                    </form>
                  </Form>
                )}
              </CardContent>
            </Card>
            <div className="mt-4"><SpunmeterSettings /></div>
            </TabsContent>
          </Tabs>

        </div>
      </div>

      {/* Service config modal */}
      <ServiceConfigModal
        service={configTarget}
        isOpen={!!configTarget}
        onClose={() => setConfigTarget(null)}
        onSaved={() => {
          refetchServices();
          // "Is SpunMeter set up" is remembered; a first token must show at once.
          queryClient.invalidateQueries({ queryKey: ["/api/spunmeter/attendance"] });
          // Keep modal open to show result — user closes manually
        }}
      />
    </>
  );
}
