// How SpunMeter is written: statuses, epics and QA tickets. Saved on its own.
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { sprintApi, type Config, type Options, type QaMade } from "@/lib/sprint-api";

const AUTO = "auto";
const PAST_REVIEW = ["devtesting", "qatesting", "readyforqa", "testing", "uat", "forrelease", "readyforrelease"];
const QA_DEFAULT = ["dev testing", "qa testing"];

const needsQa = (map: Config["statusMap"], name: string) => map[name]?.qa ?? QA_DEFAULT.includes(name.toLowerCase());

/** For comparing: a status put back to its default is the same as one never touched. */
const settled = (config?: Config) => config && JSON.stringify({
  ...config,
  statusMap: Object.keys(config.statusMap).sort()
    .map(name => [name, config.statusMap[name].to || "", needsQa(config.statusMap, name)] as const)
    .filter(([name, to, qa]) => to || qa !== needsQa({}, name)),
});

function Picker({ label, value, onChange, options, auto }: {
  label: string; value: string; onChange: (v: string) => void;
  options: { value: string; label: string }[]; auto?: string;
}) {
  // A saved choice stays visible even when the other side no longer lists it.
  const missing = value && !options.some(o => o.value === value);
  return (
    <div className="grid grid-cols-[10rem_1fr] items-center gap-3">
      <span className="text-xs text-foreground/80">{label}</span>
      <Select value={value || AUTO} onValueChange={v => onChange(v === AUTO ? "" : v)}>
        <SelectTrigger className="h-8 text-xs" aria-label={label}><SelectValue /></SelectTrigger>
        <SelectContent>
          {auto && <SelectItem value={AUTO}>{auto}</SelectItem>}
          {missing && <SelectItem value={value}>{value} (no longer there)</SelectItem>}
          {options.map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );
}

export function SpunmeterSettings() {
  const { toast } = useToast();
  const saved = useQuery({ queryKey: ["sprint/config"], queryFn: () => sprintApi<{ config: Config; created: QaMade[] }>("config") });
  const options = useQuery({ queryKey: ["sprint/options"], queryFn: () => sprintApi<Options>("options") });
  const [config, setConfig] = useState<Config>();
  const [preview, setPreview] = useState<string[]>();
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (saved.data) setConfig(saved.data.config); }, [saved.data]);

  const error = (saved.error ?? options.error) as Error | null;
  if (error) return (
    <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-destructive">
      <span>SpunMeter settings: {error.message}</span>
      <Button size="sm" variant="outline" disabled={saved.isFetching || options.isFetching}
        onClick={() => { if (saved.error) saved.refetch(); if (options.error) options.refetch(); }}>Retry</Button>
    </div>
  );
  if (!config || !options.data) return <Skeleton className="h-40 w-full rounded-lg" />;
  const { spunStatuses, jiraStatuses, members, epics } = options.data;
  const set = (change: Partial<Config>) => setConfig({ ...config, ...change });
  const setStatus = (name: string, change: { to?: string; qa?: boolean }) =>
    set({ statusMap: { ...config.statusMap, [name]: { ...config.statusMap[name], ...change } } });

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    try { await work(); } catch (e) {
      toast({ title: "SpunMeter", description: (e as Error).message, variant: "destructive" });
    } finally { setBusy(false); }
  };
  const save = (next: Config) => run(async () => {
    await sprintApi("config", next, "PUT");
    await saved.refetch();
    toast({ title: "SpunMeter settings saved" });
  });
  const turnOn = () => run(async () => {
    await sprintApi("config", { ...config, autoQa: true }, "PUT");
    const { created, errors } = await sprintApi<{ created: QaMade[]; errors: string[] }>("qa", {});
    await saved.refetch();
    toast(errors.length
      ? { title: "Some QA tickets were not created", description: errors[0], variant: "destructive" }
      : { title: "Automatic QA tickets on", description: `${created.length} created now` });
  });
  // Turning it on shows what it would create before it creates anything.
  const askAuto = (on: boolean) => {
    setPreview(undefined);
    if (!on) return set({ autoQa: false });
    run(async () => {
      const reply = await sprintApi<{ created: QaMade[]; errors: string[] }>("qa", { dryRun: true, config });
      if (reply.errors.length) throw new Error(reply.errors[0]);
      setPreview(reply.created.map(c => c.key));
    });
  };

  // Mirrors the server: same name, else review for what follows review, else the first of the same kind.
  const plain = (name: string) => name.toLowerCase().replace(/\s+/g, "");
  const picks = (jira: { name: string; category: string }) =>
    (spunStatuses.find(s => s.category !== "done" && plain(s.name) === plain(jira.name))
      ?? (PAST_REVIEW.includes(plain(jira.name)) ? spunStatuses.find(s => s.category !== "done" && plain(s.name).includes("review")) : undefined)
      ?? spunStatuses.find(s => s.category === jira.category && s.category !== "done"))?.name;
  const epicOptions = epics.map(e => ({ value: e.key, label: `${e.title} (${e.key})` }));
  const writable = spunStatuses.filter(s => s.category !== "done").map(s => ({ value: s.name, label: s.name }));

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm font-semibold text-foreground">SpunMeter</CardTitle>
        <CardDescription className="text-xs">How tickets are filed and QA's copies. Statuses follow Jira automatically.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <section className="space-y-2">
          <h4 className="text-sm font-semibold">Epics for new tickets</h4>
          <Picker label="Tasks epic" value={config.tasksEpic} onChange={v => set({ tasksEpic: v })} options={epicOptions} auto="Automatic: the sprint's Tasks epic" />
          <Picker label="Bugs epic" value={config.bugsEpic} onChange={v => set({ bugsEpic: v })} options={epicOptions} auto="Automatic: the sprint's Bugs epic" />
          <Picker label="QA epic" value={config.qaEpic} onChange={v => set({ qaEpic: v })} options={epicOptions} auto="Automatic: QA Testing" />
        </section>

        <section className="space-y-2">
          <h4 className="text-sm font-semibold">CMS board ({config.cmsProject})</h4>
          <p className="text-[11px] text-muted-foreground">
            These tickets have no sprint. They are looked for in these three epics first, and new ones are filed under Tasks or Bugs here.
          </p>
          <Picker label="FE tasks epic" value={config.cmsTasksEpic} onChange={v => set({ cmsTasksEpic: v })} options={epicOptions} auto="Automatic: FE CMS tasks" />
          <Picker label="FE bugs epic" value={config.cmsBugsEpic} onChange={v => set({ cmsBugsEpic: v })} options={epicOptions} auto="Automatic: FE CMS bugs" />
          <Picker label="Alpaca epic" value={config.cmsAlpacaEpic} onChange={v => set({ cmsAlpacaEpic: v })} options={epicOptions} auto="Automatic: FE Alpaca tasks" />
        </section>

        <section className="space-y-2">
          <h4 className="text-sm font-semibold">Where tickets are looked for</h4>
          <p className="text-[11px] text-muted-foreground">
            Top to bottom: the epics above, the last three sprints' epics, then the ones ticked here in the order you tick them. No other epic is searched.
          </p>
          <div className="max-h-48 overflow-y-auto rounded-lg border border-border p-2 space-y-1.5">
            {[...config.searchEpics, ...epics.map(e => e.key).filter(k => !config.searchEpics.includes(k))].map(key => {
              const at = config.searchEpics.indexOf(key);
              const title = epics.find(e => e.key === key)?.title ?? "no longer there";
              // Sprint epics are already searched while recent; QA's is never searched for your time.
              if (at < 0 && (/^s\d+ Sprint /i.test(title) || title === "QA Testing")) return null;
              return (
                <label key={key} className="flex items-center gap-2 text-xs">
                  <Checkbox checked={at >= 0} onCheckedChange={v => set({
                    searchEpics: v === true ? [...config.searchEpics, key] : config.searchEpics.filter(k => k !== key),
                  })} />
                  <span>{title} ({key})</span>
                  {at >= 0 && <span className="ml-auto text-muted-foreground tabular-nums">{at + 1}</span>}
                </label>
              );
            })}
          </div>
        </section>

        <section className="space-y-2">
          <h4 className="text-sm font-semibold">QA</h4>
          <div className="space-y-1.5">
            <p className="text-xs text-foreground/80">Make a QA ticket when a Jira ticket reaches</p>
            <div className="flex flex-wrap gap-1.5">
              {jiraStatuses.filter(j => j.category === "in_progress").map(j => {
                const on = needsQa(config.statusMap, j.name);
                return (
                  <button key={j.name} type="button" aria-pressed={on} onClick={() => setStatus(j.name, { qa: !on })}
                    className={`rounded-full border px-2.5 py-1 text-xs transition-colors ${on ? "border-primary bg-primary/10 text-primary" : "border-border text-muted-foreground hover:text-foreground"}`}>
                    {j.name}
                  </button>
                );
              })}
            </div>
          </div>
          <Picker label="QA tickets assigned to" value={config.qaOwner} onChange={v => set({ qaOwner: v })} options={members.map(m => ({ value: m, label: m }))} />
          <div className="flex items-center gap-2">
            <Switch id="auto-qa" checked={config.autoQa} disabled={busy} onCheckedChange={askAuto} />
            <Label htmlFor="auto-qa" className="text-xs">Create QA tickets automatically while the app is open (one person on the team)</Label>
          </div>
          {preview && (
            <div className="rounded-lg border border-border p-3 space-y-2">
              <p className="text-xs">
                {preview.length ? `Turning this on creates ${preview.length} QA tickets now: ${preview.join(", ")}` : "No QA tickets are missing right now."}
              </p>
              <div className="flex gap-2">
                <Button size="sm" disabled={busy} onClick={() => { setPreview(undefined); turnOn(); }}>Turn on</Button>
                <Button size="sm" variant="outline" onClick={() => setPreview(undefined)}>Cancel</Button>
              </div>
            </div>
          )}
          <div className="flex items-center gap-2">
            <Switch id="log-qa" checked={config.logQa} onCheckedChange={v => set({ logQa: v })} />
            <Label htmlFor="log-qa" className="text-xs">I log QA time (my entries go on QA's tickets)</Label>
          </div>
          {!!saved.data?.created.length && (
            <p className="text-[11px] text-muted-foreground">
              Created recently: {saved.data.created.slice(0, 10).map(c => `${c.key} (${c.issue})`).join(", ")}
            </p>
          )}
        </section>

        <section className="space-y-2">
          <h4 className="text-sm font-semibold">Admin</h4>
          <div className="flex items-center gap-2">
            <Switch id="sync-all" checked={config.syncAll} onCheckedChange={v => set({ syncAll: v })} />
            <Label htmlFor="sync-all" className="text-xs">Let Sync and QA tickets act on everyone's tickets</Label>
          </div>
          <p className="text-[11px] text-muted-foreground">Off, only tickets assigned to you are synced, get QA tickets, or have their fields updated. You can still log time on any ticket. This is a setting on this computer, not a permission.</p>
        </section>

        <details className="space-y-2">
          <summary className="cursor-pointer text-xs text-muted-foreground rounded focus-visible:outline-2 focus-visible:outline-ring">
            Advanced: status overrides
          </summary>
          <p className="text-[11px] text-muted-foreground">
            Statuses follow Jira by themselves: the SpunMeter status of the same name, else the first of the same kind. Done is never set.
            Change a row only if SpunMeter names a step differently.
          </p>
          {jiraStatuses.filter(j => j.category !== "done").map(j => (
            <Picker key={j.name} label={j.name} value={config.statusMap[j.name]?.to ?? ""} onChange={v => setStatus(j.name, { to: v || undefined })}
              options={writable} auto={`Automatic (${picks(j) ?? "left as it is"})`} />
          ))}
        </details>

        <div className="sticky bottom-0 -mx-6 -mb-6 flex items-center justify-end gap-3 border-t border-border bg-card px-6 py-3">
          {settled(config) !== settled(saved.data?.config) && <span className="text-xs text-amber-600 dark:text-amber-400">Unsaved changes</span>}
          <Button disabled={busy} onClick={() => save(config)}>Save SpunMeter settings</Button>
        </div>
      </CardContent>
    </Card>
  );
}
