// Check in, break and check out in SpunMeter, from the sidebar.
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { useSpunmeter } from "@/hooks/use-spunmeter";
import { useToast } from "@/hooks/use-toast";

const LABEL: Record<string, string> = { checked_in: "Checked in", on_break: "On break", checked_out: "Checked out" };

export function Attendance() {
  const { data, refetch } = useSpunmeter();
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  // Checking out ends the day, so it takes a second click.
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    const timer = setInterval(() => refetch(), 5 * 60_000);
    return () => clearInterval(timer);
  }, [refetch]);
  // The Mac webview doesn't focus a clicked button, so blur alone never disarms it.
  useEffect(() => {
    if (!confirming) return;
    const timer = setTimeout(() => setConfirming(false), 4000);
    return () => clearTimeout(timer);
  }, [confirming]);
  if (!data?.configured) return null;

  const run = async (action: string) => {
    setBusy(true);
    setConfirming(false);
    try {
      const res = await fetch("/api/spunmeter/attendance", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `Request failed (${res.status})`);
    } catch (e) {
      toast({ title: "SpunMeter", description: (e as Error).message, variant: "destructive" });
    } finally {
      await refetch();
      setBusy(false);
    }
  };

  const button = (action: string, text: string) => (
    <Button key={action} size="sm" variant="outline" className="h-7 flex-1 px-2 text-xs" disabled={busy} onClick={() => run(action)}>
      {text}
    </Button>
  );

  return (
    <div className="space-y-1.5 rounded-lg border border-border p-2">
      <p className="text-xs text-muted-foreground">
        {data.error ? "SpunMeter unreachable" : `${LABEL[data.state ?? ""] ?? "Not checked in"}${data.worked ? ` · ${data.worked}` : ""}`}
      </p>
      {!data.error && (
        <div className="flex gap-1.5">
          {data.state === "checked_in" ? (
            <>
              {button("break-start", "Break")}
              <Button size="sm" variant={confirming ? "destructive" : "outline"} className="h-7 flex-1 px-2 text-xs" disabled={busy}
                onClick={() => (confirming ? run("check-out") : setConfirming(true))} onBlur={() => setConfirming(false)}>
                {confirming ? "Confirm" : "Check out"}
              </Button>
            </>
          ) : data.state === "on_break" ? (
            button("break-end", "End break")
          ) : (
            <>
              {button("check-in-office", "Office")}
              {button("check-in-wfh", "Home")}
            </>
          )}
        </div>
      )}
    </div>
  );
}
