/**
 * @file submit-day-modal.tsx
 * @description Dispatch modal: confirm (entries + email preview + Basecamp) → dispatching → results.
 *
 * The old version split "review" and "email preview" into two separate
 * phases — you approved a count and a total without ever seeing the entries
 * or the email being sent. It also silently fell through to a real send if
 * the preview failed, and could sync to Basecamp after the checkbox was
 * unchecked (a stale closure). This version shows everything in one screen,
 * never sends without an explicit action, and keeps warnings visible rather
 * than collapsed.
 */
import { useGetServicesStatus } from "@workspace/api-client-react/src/generated/api";
import { useTicketLabel } from "@/hooks/use-ticket-label";
import { useQueryClient } from "@tanstack/react-query";
import { useSpunmeter } from "@/hooks/use-spunmeter";
import { seen } from "@/lib/sprint-api";
import { useState, useEffect, useCallback, useRef } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  Send, CheckCircle, XCircle, AlertCircle, Loader2,
  Mail, DatabaseZap, RefreshCw,
  Sparkles, User, Users, Clock } from "lucide-react";
import type { TimeEntry, SubmitDayInput, SubmitDayResult } from "@workspace/api-client-react/src/generated/api.schemas";

// ─── Types ────────────────────────────────────────────────────────────────────

interface EmailPreview {
  subject: string;
  body: string;
  fromEmail: string;
  toEmails: string;
  ccEmails?: string;
  aiEnhanced: boolean;
  alreadySentAt?: string | null;
}

interface AnomalyWarning {
  type: string;
  message: string;
  severity: "warning" | "info";
}

interface SubmitDayModalProps {
  isOpen: boolean;
  onClose: () => void;
  date: string;
  entries: TimeEntry[];
  onSubmit: (data: SubmitDayInput & { emailBody?: string; emailSubject?: string }) => void;
  isSubmitting: boolean;
  submitResult?: SubmitDayResult;
}

type Phase = "confirm" | "dispatching" | "results";
type PreviewState = "idle" | "loading" | "ready" | "error";

/** Edited emails not sent yet, by day, each tied to the entries it was written about. */
const drafts = new Map<string, { subject: string; body: string; about: string }>();
const signature = (entries: TimeEntry[]) =>
  JSON.stringify(entries.map(e => [e.id, e.startTime, e.endTime, e.ticketId, e.description]));

// ─── Main component ───────────────────────────────────────────────────────────

export function SubmitDayModal({
  isOpen, onClose, date, entries, onSubmit, isSubmitting, submitResult
}: SubmitDayModalProps) {
  const label = useTicketLabel();
  const [sendEmail, setSendEmail] = useState(true);
  const [basecampTicked, setPushToBasecamp] = useState(true);
  const basecamp = useGetServicesStatus({ query: { staleTime: 60_000 } as never }).data?.services.find(s => s.id === "basecamp")?.configured !== false;
  const pushToBasecamp = basecamp && basecampTicked;
  const spunmeter = useSpunmeter().data?.configured;
  const queryClient = useQueryClient();
  const [pushToSpunmeter, setPushToSpunmeter] = useState(true);
  const [spunResult, setSpunResult] = useState<{ pushed: number; notes: string[]; created?: string[] } | null>(null);
  const [phase, setPhase] = useState<Phase>("confirm");

  const [previewState, setPreviewState] = useState<PreviewState>("idle");
  const [emailPreview, setEmailPreview] = useState<EmailPreview | null>(null);
  const [editedSubject, setEditedSubject] = useState("");
  const [editedBody, setEditedBody] = useState("");
  const [attemptCount, setAttemptCount] = useState(0);
  const [showHtml, setShowHtml] = useState(false);
  const [html, setHtml] = useState("");

  useEffect(() => {
    if (!showHtml) return;
    setHtml("");
    fetch("/api/entries/email-html", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ body: editedBody }) })
      .then(r => (r.ok ? r.json() : Promise.reject()))
      .then(d => setHtml(d.html))
      .catch(() => setHtml("<p>Couldn't render the preview.</p>"));
  }, [showHtml, editedBody]);

  const [warnings, setWarnings] = useState<AnomalyWarning[]>([]);
  const [warningsChecked, setWarningsChecked] = useState(false);
  const [wasDispatching, setWasDispatching] = useState(false);

  const totalHours = entries.reduce((sum, e) => sum + e.durationHours, 0);
  const alreadySynced = entries.filter(e => e.basecampSynced).length;
  const hasBlockingWarning = warnings.some(w => w.severity === "warning");

  // Reset + run anomaly check every time the modal opens
  useEffect(() => {
    if (!isOpen) return;
    setPhase("confirm");
    setSendEmail(true);
    setSpunResult(null);
    setPreviewState("idle");
    setEmailPreview(null);
    setAttemptCount(0);
    setWarnings([]);
    setWarningsChecked(false);
    setWasDispatching(false);

    fetch("/api/entries/validate-day", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ date }),
    })
      .then(r => r.json())
      .then(d => setWarnings(d.warnings ?? []))
      .catch(() => setWarnings([{ type: "check-failed", message: "Couldn't run pre-send checks — review your entries manually.", severity: "warning" }]))
      .finally(() => setWarningsChecked(true));
  }, [isOpen, date]);

  const about = signature(entries);
  const [previewDay, setPreviewDay] = useState("");
  const loadPreview = useCallback(async (attempt: number) => {
    setPreviewState("loading");
    try {
      const resp = await fetch("/api/entries/generate-email-preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date, attempt }),
      });
      if (!resp.ok) throw new Error("Preview generation failed");
      const data: EmailPreview = await resp.json();
      setEmailPreview(data);
      const kept = attempt === 0 ? drafts.get(date) : undefined;
      // An entry added or changed since must reach the email, so the old text is dropped.
      const draft = kept?.about === about ? kept : undefined;
      setPreviewDay(date);
      setEditedSubject(draft?.subject ?? data.subject);
      setEditedBody(draft?.body ?? data.body);
      // Sending a second time has to be a deliberate tick.
      if (data.alreadySentAt && attempt === 0) setSendEmail(false);
      setPreviewState("ready");
    } catch {
      setPreviewState("error");
    }
  }, [date, about]);

  useEffect(() => {
    if (!isOpen || previewDay !== date || previewState !== "ready" || !emailPreview) return;
    if (editedBody === emailPreview.body && editedSubject === emailPreview.subject) drafts.delete(date);
    else drafts.set(date, { subject: editedSubject, body: editedBody, about });
  }, [isOpen, previewDay, previewState, emailPreview, editedBody, editedSubject, date, about]);
  // The last result outlives a change of day, so the draft to drop is the sent day's.
  const sentDay = useRef("");
  useEffect(() => {
    if (submitResult?.emailSent) drafts.delete(sentDay.current);
  }, [submitResult]);

  // Load the preview once, as soon as email sending is on — never blocks the checkbox itself.
  useEffect(() => {
    if (isOpen && sendEmail && previewState === "idle") {
      loadPreview(0);
    }
  }, [isOpen, sendEmail, previewState, loadPreview]);

  // Transition dispatching → results when the mutation finishes
  useEffect(() => {
    if (isSubmitting) {
      setWasDispatching(true);
    } else if (wasDispatching && !isSubmitting && phase === "dispatching") {
      setWasDispatching(false);
      // A failed request has no result: go back with the edits intact.
      setPhase(submitResult ? "results" : "confirm");
    }
  }, [isSubmitting, phase, wasDispatching, submitResult]);

  // Auto-close after success — "success" must not require an email that was never asked to send.
  const allGood = !!submitResult && (
    (!sendEmail || (submitResult.emailSent && !submitResult.emailError)) &&
    (!submitResult.basecampErrors || submitResult.basecampErrors.length === 0) &&
    !(spunmeter && pushToSpunmeter && (!spunResult || spunResult.notes.length))
  );
  useEffect(() => {
    if (phase !== "results" || !allGood) return;
    const timer = setTimeout(() => onClose(), 3000);
    return () => clearTimeout(timer);
  }, [phase, allGood, onClose]);

  const handleRegenerate = () => {
    const next = attemptCount + 1;
    setAttemptCount(next);
    loadPreview(next);
  };

  // usePreviewContent: false when dispatching without email, or explicitly without the (failed) preview.
  const dispatchNow = (usePreviewContent: boolean) => {
    setPhase("dispatching");
    sentDay.current = date;
    setSpunResult(null);
    const ids = entries.filter(e => !e.spunmeterSynced).map(e => e.id);
    if (spunmeter && pushToSpunmeter) {
      // The server compares with SpunMeter first, so nothing is logged twice.
      (ids.length ? fetch("/api/spunmeter/push", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids }),
      }).then(async r => {
        const body = await r.json().catch(() => ({}));
        return r.ok ? body : { pushed: 0, notes: [body.error ?? `Request failed (${r.status})`] };
      }) : Promise.resolve({ pushed: 0, notes: [] }))
        .catch(e => ({ pushed: 0, notes: [(e as Error).message] }))
        .then(result => { setSpunResult(result); seen.clear(); queryClient.invalidateQueries({ queryKey: ["/api/entries"] }); });
    }
    onSubmit({
      date,
      sendEmail,
      // Ticking the box after the "already sent" notice is the confirmation.
      resendEmail: sendEmail && !!emailPreview?.alreadySentAt,
      pushToBasecamp,
      ...(usePreviewContent && emailPreview
        ? { emailBody: editedBody, emailSubject: editedSubject }
        : {}),
    });
  };

  // Worth knowing, not a problem: the dialog still closes by itself.
  const basecampNotes = (submitResult as { basecampNotes?: string[] } | undefined)?.basecampNotes ?? [];
  const spunWaiting = !!spunmeter && pushToSpunmeter && !spunResult;
  const hasErrors = submitResult && (
    !!spunResult?.notes.length ||
    submitResult.emailError ||
    (submitResult.basecampErrors && submitResult.basecampErrors.length > 0)
  );

  const previewBlocksDispatch = sendEmail && previewState === "loading";
  const canDispatch = entries.length > 0 && !previewBlocksDispatch && (sendEmail || pushToBasecamp || (!!spunmeter && pushToSpunmeter));

  const spunRows = (
    <>
      <ResultRow
        icon={<Clock className="w-3.5 h-3.5" />}
        label={!spunResult ? "Still logging to SpunMeter…" : `${spunResult.pushed} ${spunResult.pushed === 1 ? "entry" : "entries"} logged in SpunMeter`}
        state={spunResult && !spunResult.notes.length ? "ok" : "warn"}
      />
      <div className="ml-6 space-y-1">
        {spunResult?.created?.map(c => <p key={c} className="text-[11px] text-muted-foreground">Created {c}</p>)}
        {spunResult?.notes.map(n => <p key={n} className="text-[11px] text-amber-600 dark:text-amber-400/80">{n}</p>)}
      </div>
    </>
  );

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open && phase !== "dispatching" && !(phase === "results" && spunWaiting)) onClose();
      }}
    >
      <DialogContent onInteractOutside={e => e.preventDefault()} className="sm:max-w-[760px] bg-card border-border overflow-hidden p-0 max-h-[85vh] flex flex-col">
        <AnimatePresence mode="wait">

          {/* ══ Confirm: entries + email preview + Basecamp, one screen ══════ */}
          {phase === "confirm" && (
            <motion.div
              key="confirm"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.2 }}
              className="flex flex-col min-h-0 overflow-hidden"
            >
              <DialogHeader className="px-6 py-4 border-b border-border shrink-0 space-y-0">
                <DialogTitle className="text-lg font-bold tracking-tight flex items-center gap-3">
                  <span className="w-8 h-8 rounded-lg bg-primary/10 border border-primary/20 flex items-center justify-center shrink-0">
                    <Send className="w-4 h-4 text-primary" />
                  </span>
                  Dispatch Day
                </DialogTitle>
                <DialogDescription className="text-muted-foreground text-sm pl-11">
                  {entries.length} {entries.length === 1 ? "entry" : "entries"} · {totalHours.toFixed(2)}h logged for {date}
                </DialogDescription>
              </DialogHeader>

              <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
                {/* Back here after a failed dispatch: what SpunMeter did still stands. */}
                {spunResult && <section role="status" className="space-y-2.5">{spunRows}</section>}

                {/* The actual entries being reviewed — not just a count */}
                <section>
                  <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">Entries to Dispatch</h4>
                  <div className="border border-border rounded-lg overflow-hidden">
                    <div className="max-h-[140px] overflow-y-auto divide-y divide-border">
                      {entries.length === 0 ? (
                        <p className="text-xs text-muted-foreground text-center py-6">Nothing logged for this day.</p>
                      ) : entries.map(e => (
                        <div key={e.id} className="flex items-center gap-3 px-3 py-2 text-xs hover:bg-muted/40 transition-colors">
                          <span className="font-mono text-muted-foreground shrink-0">{e.startTime}–{e.endTime}</span>
                          <span className="font-mono font-semibold text-primary shrink-0">{e.ticketId}</span>
                          {label(e.ticketId) && <span className="rounded border border-border px-1.5 py-px font-sans text-[10px] font-medium text-muted-foreground shrink-0">{label(e.ticketId)}</span>}
                          <span className="text-foreground/80 truncate flex-1">{e.description}</span>
                          {e.basecampSynced && (
                            <Badge variant="outline" className="text-[9px] px-1 h-4 border-green-500/30 text-green-500 dark:text-green-400 shrink-0">In Basecamp</Badge>
                          )}
                        </div>
                      ))}
                    </div>
                    {entries.length > 0 && (
                      <div className="bg-muted/40 px-3 py-2 border-t border-border flex justify-between items-center">
                        <span className="text-xs text-muted-foreground">Total Logged Time</span>
                        <span className="font-mono text-xs text-primary font-bold">{totalHours.toFixed(2)}h</span>
                      </div>
                    )}
                  </div>
                </section>

                {/* Warnings — visible by default, color-coded by severity, not a collapsed footnote */}
                {warningsChecked && warnings.length > 0 && (
                  <section className="space-y-2">
                    {warnings.map((w, i) => (
                      <div
                        key={i}
                        className={`flex items-start gap-3 p-3 rounded-lg border ${
                          w.severity === "warning"
                            ? "border-destructive/30 bg-destructive/10"
                            : "border-amber-500/30 bg-amber-500/10"
                        }`}
                      >
                        <AlertCircle className={`w-4 h-4 mt-0.5 shrink-0 ${w.severity === "warning" ? "text-destructive" : "text-amber-600 dark:text-amber-400"}`} />
                        <p className={`text-xs ${w.severity === "warning" ? "text-destructive" : "text-amber-700 dark:text-amber-300"}`}>{w.message}</p>
                      </div>
                    ))}
                  </section>
                )}

                {/* Actions */}
                <div className="space-y-3 bg-muted/30 border border-border rounded-lg p-4">
                  <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Actions</h4>
                  <div className="flex items-center space-x-3">
                    <Checkbox id="email" checked={sendEmail} onCheckedChange={(c) => setSendEmail(c as boolean)} />
                    <Label htmlFor="email" className="text-sm cursor-pointer flex items-center gap-2">
                      <Mail className="w-3.5 h-3.5 text-muted-foreground" /> Send Daily Log Email
                    </Label>
                  </div>
                  {emailPreview?.alreadySentAt && (
                    <p className="text-xs text-amber-600 dark:text-amber-400 pl-7">
                      Already sent {new Date(emailPreview.alreadySentAt).toLocaleString()}. Tick the box to send it again.
                    </p>
                  )}
                  {basecamp && <div className="flex items-center space-x-3">
                    <Checkbox id="basecamp" checked={pushToBasecamp} onCheckedChange={(c) => setPushToBasecamp(c as boolean)} />
                    <Label htmlFor="basecamp" className="text-sm cursor-pointer flex items-center gap-2">
                      <DatabaseZap className="w-3.5 h-3.5 text-muted-foreground" /> Sync to Basecamp
                    </Label>
                    {pushToBasecamp && entries.length > 0 && (
                      <span className="ml-auto text-[10px] text-muted-foreground">
                        {entries.length - alreadySynced} to push{alreadySynced > 0 ? ` · ${alreadySynced} already synced` : ""}
                      </span>
                    )}
                  </div>}
                  {spunmeter && (
                    <div className="flex items-center space-x-3">
                      <Checkbox id="spunmeter" checked={pushToSpunmeter} onCheckedChange={(c) => setPushToSpunmeter(c as boolean)} />
                      <Label htmlFor="spunmeter" className="text-sm cursor-pointer flex items-center gap-2">
                        <Clock className="w-3.5 h-3.5 text-muted-foreground" /> Log to SpunMeter
                      </Label>
                    </div>
                  )}
                </div>

                {/* Email preview — inline, part of the same review, not a separate phase */}
                {sendEmail && (
                  <div className="border border-border rounded-lg overflow-hidden">
                    <div className="flex items-center gap-2 px-4 py-2.5 border-b border-border bg-muted/30">
                      <Mail className="w-3.5 h-3.5 text-primary" />
                      <span className="text-xs font-semibold">Dispatch Preview</span>
                      {emailPreview?.aiEnhanced && (
                        <Badge className="bg-primary/20 text-primary text-primary border-primary/30 text-[10px] gap-1 px-2 py-0.5">
                          <Sparkles className="w-2.5 h-2.5" /> AI Summary
                        </Badge>
                      )}
                      {previewState === "ready" && (
                        <Button
                          variant="ghost" size="sm"
                          onClick={handleRegenerate}
                          disabled={!emailPreview?.aiEnhanced}
                          title={!emailPreview?.aiEnhanced ? "Add a Groq API key in Settings → Services to enable AI regeneration" : undefined}
                          className="ml-auto h-6 text-[10px] gap-1 px-2 disabled:opacity-40"
                        >
                          <RefreshCw className="w-3 h-3" /> Regenerate
                        </Button>
                      )}
                    </div>

                    {previewState === "loading" && (
                      <div className="px-4 py-6 space-y-2">
                        <div className="h-3 w-2/3 rounded bg-muted animate-pulse motion-reduce:animate-none" />
                        <div className="h-3 w-1/2 rounded bg-muted animate-pulse motion-reduce:animate-none" />
                        <div className="h-24 w-full rounded bg-muted animate-pulse motion-reduce:animate-none mt-3" />
                      </div>
                    )}

                    {previewState === "error" && (
                      <div className="px-4 py-4 space-y-3">
                        <p className="text-xs text-destructive">Couldn't generate the email preview.</p>
                        <div className="flex gap-2">
                          <Button size="sm" variant="outline" onClick={() => loadPreview(attemptCount + 1)} className="text-xs h-7">
                            Retry preview
                          </Button>
                        </div>
                      </div>
                    )}

                    {previewState === "ready" && emailPreview && (
                      <>
                        <div className="px-4 py-3 space-y-2 border-b border-border bg-muted/10">
                          <MetaRow icon={<User className="w-3 h-3" />} label="From" value={emailPreview.fromEmail} />
                          <MetaRow icon={<Users className="w-3 h-3" />} label="To" value={emailPreview.toEmails} />
                          {emailPreview.ccEmails && <MetaRow icon={<Users className="w-3 h-3" />} label="CC" value={emailPreview.ccEmails} />}
                          <div className="flex items-center gap-3">
                            <div className="flex items-center gap-1.5 text-muted-foreground w-14 shrink-0 text-[11px]">
                              <Mail className="w-3 h-3" /><span>Subject</span>
                            </div>
                            <Input
                              value={editedSubject}
                              onChange={e => setEditedSubject(e.target.value)}
                              className="h-7 text-xs flex-1"
                            />
                          </div>
                        </div>
                        <div className="px-4 py-3">
                          <div className="flex gap-3 mb-2 text-xs">
                            {([["Edit text", false], ["As it will look", true]] as const).map(([name, rendered]) => (
                              <button key={name} type="button" aria-pressed={showHtml === rendered} onClick={() => setShowHtml(rendered)}
                                className={showHtml === rendered ? "font-semibold text-foreground" : "text-muted-foreground hover:text-foreground"}>
                                {name}
                              </button>
                            ))}
                          </div>
                          {showHtml ? (
                            <iframe title="Email preview" sandbox="allow-same-origin" srcDoc={html} className="w-full h-[280px] rounded-md border border-border bg-white" />
                          ) : (
                            <Textarea
                              value={editedBody}
                              onChange={e => setEditedBody(e.target.value)}
                              className="text-[13px] leading-relaxed resize-none min-h-[180px] max-h-[280px] overflow-y-auto"
                            />
                          )}
                          {!emailPreview.aiEnhanced && (
                            <p className="text-[10px] text-amber-600 dark:text-amber-400/80 flex items-center gap-1 mt-1.5">
                              <Sparkles className="w-3 h-3 shrink-0" />
                              Add a Groq API key in Settings → Services to enable AI summaries &amp; Regenerate
                            </p>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>

              {/* Actions */}
              <div className="px-6 py-4 flex items-center gap-2 border-t border-border shrink-0">
                <Button variant="outline" onClick={onClose}>Cancel</Button>
                {previewState === "error" && sendEmail ? (
                  <Button onClick={() => dispatchNow(false)} disabled={entries.length === 0} className="ml-auto bg-primary hover:bg-primary/90 shadow-lg shadow-primary/20 gap-2">
                    <Send className="w-4 h-4" /> Send without preview
                  </Button>
                ) : (
                  <Button
                    onClick={() => dispatchNow(sendEmail && previewState === "ready")}
                    disabled={!canDispatch}
                    className={`ml-auto shadow-lg gap-2 min-w-[150px] ${hasBlockingWarning ? "bg-amber-700 hover:bg-amber-600 text-white shadow-amber-700/20" : "bg-primary hover:bg-primary/90 shadow-primary/20"}`}
                  >
                    {previewBlocksDispatch ? (
                      <><Loader2 className="w-4 h-4 animate-spin" /> Generating preview…</>
                    ) : (
                      <><Send className="w-4 h-4" /> {hasBlockingWarning ? "Dispatch anyway" : "Dispatch Day"}</>
                    )}
                  </Button>
                )}
              </div>
            </motion.div>
          )}

          {/* ══ Dispatching ═══════════════════════════════════════════════════ */}
          {phase === "dispatching" && (
            <motion.div
              key="dispatching"
              initial={{ opacity: 0, scale: 0.97 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.97 }}
              transition={{ duration: 0.25 }}
              className="p-6 py-8"
            >
              <div className="text-center mb-8">
                <div className="inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-primary/10 border border-primary/20 mb-4">
                  <Loader2 className="w-7 h-7 text-primary animate-spin motion-reduce:animate-none" />
                </div>
                <h2 className="text-lg font-bold text-foreground">Dispatching…</h2>
                <p className="text-sm text-muted-foreground mt-1">Hang tight while we send everything out.</p>
              </div>

              <div className="space-y-3 px-2">
                {sendEmail && <DispatchStep icon={<Mail className="w-4 h-4" />} label="Sending email" state="running" />}
                {pushToBasecamp && <DispatchStep icon={<DatabaseZap className="w-4 h-4" />} label="Syncing to Basecamp" state="running" />}
                {spunmeter && pushToSpunmeter && <DispatchStep icon={<Clock className="w-4 h-4" />} label="Logging to SpunMeter" state="running" />}
              </div>
            </motion.div>
          )}

          {/* ══ Results ═══════════════════════════════════════════════════════ */}
          {phase === "results" && submitResult && (
            <motion.div
              key="results"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.3 }}
              className="p-6"
            >
              <DialogHeader className="mb-5">
                <DialogTitle className="text-xl font-bold tracking-tight flex items-center gap-2">
                  {hasErrors
                    ? <AlertCircle className="w-5 h-5 text-amber-600 dark:text-amber-400" />
                    : <CheckCircle className="w-5 h-5 text-green-600 dark:text-green-400" />}
                  {spunWaiting ? "Still logging to SpunMeter…" : hasErrors ? "Dispatched with issues" : "Dispatched!"}
                </DialogTitle>
                <DialogDescription className="text-muted-foreground text-sm">
                  {submitResult.totalEntries} {submitResult.totalEntries === 1 ? "entry" : "entries"} processed
                  {allGood && " — closing in a moment…"}
                </DialogDescription>
              </DialogHeader>

              <div className="space-y-2.5 mb-6">
                {sendEmail && (
                  <ResultRow
                    icon={<Mail className="w-3.5 h-3.5" />}
                    label={submitResult.emailSent ? "Email sent" : "Email failed"}
                    detail={submitResult.emailError}
                    state={submitResult.emailSent ? "ok" : "error"}
                  />
                )}
                {pushToBasecamp && (
                  <>
                    <ResultRow
                      icon={<DatabaseZap className="w-3.5 h-3.5" />}
                      label={`${submitResult.basecampPushed} ${submitResult.basecampPushed === 1 ? "entry" : "entries"} pushed to Basecamp`}
                      state={submitResult.basecampPushed > 0 ? "ok" : alreadySynced === entries.length ? "ok" : "warn"}
                    />
                    {submitResult.basecampErrors && submitResult.basecampErrors.length > 0 && (
                      <div className="ml-6 space-y-1">
                        {submitResult.basecampErrors.map((e: string, i: number) => (
                          <p key={i} className="text-[11px] text-amber-600 dark:text-amber-400/80">{e}</p>
                        ))}
                      </div>
                    )}
                    {basecampNotes.length > 0 && (
                      <div className="ml-6 space-y-1">
                        {basecampNotes.map((n, i) => <p key={i} className="text-[11px] text-muted-foreground">{n}</p>)}
                      </div>
                    )}
                  </>
                )}
                {spunmeter && pushToSpunmeter && spunRows}
              </div>

              <div className="flex justify-end border-t border-border pt-4">
                <Button
                  autoFocus
                  disabled={spunWaiting}
                  onClick={onClose}
                  className={hasErrors ? "bg-amber-700 hover:bg-amber-600 text-white" : "bg-green-700 hover:bg-green-600 text-white"}
                >
                  Done
                </Button>
              </div>
            </motion.div>
          )}

        </AnimatePresence>
      </DialogContent>
    </Dialog>
  );
}

// ─── Sub-components ───────────────────────────────────────────────────────────

function MetaRow({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className="flex items-center gap-3">
      <div className="flex items-center gap-1.5 text-muted-foreground w-14 shrink-0 text-[11px]">
        {icon}
        <span>{label}</span>
      </div>
      <span className="text-xs text-foreground/80 truncate">{value || "—"}</span>
    </div>
  );
}

function DispatchStep({ icon, label, state }: {
  icon: React.ReactNode;
  label: string;
  state: "running" | "ok" | "error";
}) {
  return (
    <div className="flex items-center gap-3 p-3 rounded-xl bg-muted/30 border border-border">
      <span className="text-primary">{icon}</span>
      <span className="flex-1 text-sm text-foreground/80">{label}</span>
      {state === "running" && <Loader2 className="w-4 h-4 text-primary animate-spin motion-reduce:animate-none shrink-0" />}
      {state === "ok" && <CheckCircle className="w-4 h-4 text-green-500 dark:text-green-400 shrink-0" />}
      {state === "error" && <XCircle className="w-4 h-4 text-destructive shrink-0" />}
    </div>
  );
}

function ResultRow({ icon, label, detail, state }: {
  icon: React.ReactNode;
  label: string;
  detail?: string;
  state: "ok" | "warn" | "error";
}) {
  const colors = {
    ok: "text-green-600 dark:text-green-400 border-green-500/20 bg-green-500/10",
    warn: "text-amber-600 dark:text-amber-400 border-amber-500/20 bg-amber-500/10",
    error: "text-destructive border-destructive/20 bg-destructive/10",
  };
  const Icon = state === "ok" ? CheckCircle : state === "warn" ? AlertCircle : XCircle;

  return (
    <div className={`flex items-start gap-3 p-3 rounded-xl border ${colors[state]}`}>
      <span className="mt-0.5">{icon}</span>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium">{label}</p>
        {detail && <p className="text-xs opacity-80 mt-0.5 break-words">{detail}</p>}
      </div>
      <Icon className="w-4 h-4 shrink-0 mt-0.5" />
    </div>
  );
}
