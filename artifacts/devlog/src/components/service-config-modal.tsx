/**
 * @file service-config-modal.tsx
 * @description Per-service credential configuration dialog.
 *
 * Allows users to enter, test, and save credentials for any integrated service
 * (Gmail, Jira, Bitbucket, Basecamp, Groq) without touching .env or code.
 *
 * Fields are masked by default (password inputs) with show/hide toggle.
 * "Test Connection" dry-runs the typed values without saving them. "Save"
 * stores encrypted and tests.
 */
import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Loader2, Eye, EyeOff, CheckCircle, XCircle, Save, Wifi, ExternalLink } from "lucide-react";
import type { ServiceStatus } from "@workspace/api-client-react/src/generated/api.schemas";

// ─── Field definitions per service ────────────────────────────────────────────

interface FieldDef {
  key: string;
  label: string;
  placeholder: string;
  secret: boolean;
  hint?: string;
  hintUrl?: string;
}

const SERVICE_FIELDS: Record<string, FieldDef[]> = {
  gmail: [
    { key: "user", label: "Gmail Address", placeholder: "you@gmail.com", secret: false },
    { key: "password", label: "App Password", placeholder: "xxxx xxxx xxxx xxxx", secret: true, hint: "Generate an app password", hintUrl: "https://myaccount.google.com/apppasswords" },
  ],
  jira: [
    { key: "baseUrl", label: "Jira Base URL", placeholder: "https://yourorg.atlassian.net", secret: false },
    { key: "userEmail", label: "Jira Email", placeholder: "you@company.com", secret: false },
    { key: "apiToken", label: "API Token", placeholder: "ATATT3…", secret: true, hint: "Generate an API token", hintUrl: "https://id.atlassian.com/manage-profile/security/api-tokens" },
  ],
  bitbucket: [
    { key: "username", label: "Atlassian Email", placeholder: "you@company.com", secret: false, hint: "Must be your Atlassian account email — not your Bitbucket username. API tokens authenticate by email." },
    { key: "appPassword", label: "API Token", placeholder: "ATBB…", secret: true, hint: "App passwords are deprecated — needs Pull requests: Read, Repositories: Read scopes", hintUrl: "https://bitbucket.org/account/settings/api-tokens/" },
    { key: "workspace", label: "Workspace", placeholder: "your-team-workspace", secret: false, hint: "The slug from bitbucket.org/<workspace>/... — Bitbucket removed repo auto-discovery, so this is required." },
  ],
  basecamp: [
    { key: "apiToken", label: "API Token", placeholder: "your-basecamp-api-token", secret: true, hint: "Find your token", hintUrl: "https://launchpad.37signals.com/integrations" },
    { key: "userId", label: "User ID", placeholder: "12345678", secret: false, hint: "Your numeric Basecamp Classic user ID" },
  ],
  groq: [
    { key: "apiKey", label: "API Key", placeholder: "gsk_…", secret: true, hint: "Free — no credit card required", hintUrl: "https://console.groq.com/keys" },
  ],
};

const SERVICE_LABELS: Record<string, string> = {
  gmail: "Gmail",
  jira: "Jira",
  bitbucket: "Bitbucket",
  basecamp: "Basecamp",
  groq: "Groq AI",
};

// ─── Component ────────────────────────────────────────────────────────────────

interface ServiceConfigModalProps {
  service: ServiceStatus | null;
  isOpen: boolean;
  onClose: () => void;
  onSaved: () => void;
}

interface TestResult {
  success: boolean;
  message: string;
}

export function ServiceConfigModal({ service, isOpen, onClose, onSaved }: ServiceConfigModalProps) {
  const serviceId = service?.id ?? "";
  const fields = SERVICE_FIELDS[serviceId] ?? [];

  // Form values keyed by field.key
  const [values, setValues] = useState<Record<string, string>>({});
  // Which fields are currently visible (not masked)
  const [shown, setShown] = useState<Record<string, boolean>>({});

  const [isTesting, setIsTesting] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [testResult, setTestResult] = useState<TestResult | null>(null);

  // Prefill known non-secret values (e.g. the Jira email/base URL you already
  // saved) so rotating a token doesn't mean retyping everything from memory.
  useEffect(() => {
    if (isOpen && service?.fields) {
      setValues(service.fields as Record<string, string>);
      setTestResult(null);
    } else if (!isOpen) {
      setValues({});
      setShown({});
      setTestResult(null);
    }
  }, [isOpen, service?.id]);

  const setValue = (key: string, val: string) => {
    setValues(prev => ({ ...prev, [key]: val }));
    setTestResult(null); // Reset result on any edit
  };

  const toggleShow = (key: string) =>
    setShown(prev => ({ ...prev, [key]: !prev[key] }));

  // Checks if all required fields have been filled in
  const allFilled = fields.every(f => values[f.key]?.trim());

  /** Trims whitespace from every field — a pasted trailing newline is the #1 cause of an opaque 401. */
  const trimmedValues = () =>
    Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v.trim()]));

  const handleTest = async () => {
    if (!allFilled || !serviceId) return;
    setIsTesting(true);
    setTestResult(null);
    try {
      const resp = await fetch(`/api/settings/test/${serviceId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(trimmedValues()),
      });
      const data: TestResult = await resp.json();
      setTestResult(data);
    } catch {
      setTestResult({ success: false, message: "Request failed" });
    } finally {
      setIsTesting(false);
    }
  };

  const handleSave = async () => {
    if (!allFilled || !serviceId) return;
    setIsSaving(true);
    setTestResult(null);
    try {
      const resp = await fetch(`/api/settings/services/${serviceId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(trimmedValues()),
      });
      const data: TestResult = await resp.json();
      setTestResult(data);
      if (data.success) {
        onSaved();
        // Keep modal open to show the success state, let user close
      }
    } catch {
      setTestResult({ success: false, message: "Save failed — check server logs" });
    } finally {
      setIsSaving(false);
    }
  };

  const handleOpenChange = (open: boolean) => {
    if (!open && !isSaving && !isTesting) {
      onClose();
    }
  };

  if (!service) return null;

  return (
    <Dialog open={isOpen} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-[440px] bg-card border-border p-0 gap-0">

        {/* Header */}
        <DialogHeader className="px-6 pt-6 pb-4 border-b border-border">
          <DialogTitle className="text-base font-bold flex items-center gap-2">
            Configure {SERVICE_LABELS[serviceId]}
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground">
            Credentials are encrypted and stored in the database — never in plain text.
          </DialogDescription>
        </DialogHeader>

        {/* Current status — shown up top, before you decide what to type */}
        {service.configured && !testResult && (
          <div className="px-6 pt-4">
            <Badge
              variant="outline"
              className={`text-[9px] gap-1 ${
                service.connected
                  ? "bg-green-500/10 text-green-600 dark:text-green-400 border-green-500/20"
                  : "bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20"
              }`}
            >
              {service.connected ? "Currently connected" : "Currently misconfigured"}
              {service.fields && Object.keys(service.fields).length > 0 && (
                <span className="ml-1 opacity-70">
                  · {Object.values(service.fields as Record<string, string>)[0]}
                </span>
              )}
            </Badge>
          </div>
        )}

        {/* Fields */}
        <div className="px-6 py-5 space-y-4">
          {fields.map(field => (
            <div key={field.key} className="space-y-1.5">
              <Label className="text-xs text-foreground/80 uppercase tracking-wider">
                {field.label}
              </Label>
              <div className="relative">
                <Input
                  type={field.secret && !shown[field.key] ? "password" : "text"}
                  value={values[field.key] ?? ""}
                  onChange={e => setValue(field.key, e.target.value)}
                  placeholder={field.placeholder}
                  className="text-sm pr-9"
                  autoComplete="off"
                />
                {field.secret && (
                  <button
                    type="button"
                    onClick={() => toggleShow(field.key)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
                  >
                    {shown[field.key]
                      ? <EyeOff className="w-3.5 h-3.5" />
                      : <Eye className="w-3.5 h-3.5" />
                    }
                  </button>
                )}
              </div>
              {field.hint && (
                <p className="text-[10px] text-muted-foreground flex items-center gap-1 flex-wrap">
                  {field.hint}
                  {field.hintUrl && (
                    <a
                      href={field.hintUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-0.5 text-primary hover:underline"
                    >
                      here <ExternalLink className="w-2.5 h-2.5" />
                    </a>
                  )}
                </p>
              )}
            </div>
          ))}

          {/* Test / save result */}
          {testResult && (
            <div className={`flex items-start gap-2 p-3 rounded-lg border text-xs ${
              testResult.success
                ? "bg-green-500/10 border-green-500/20 text-green-600 dark:text-green-300"
                : "bg-destructive/10 border-destructive/20 text-destructive"
            }`}>
              {testResult.success
                ? <CheckCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                : <XCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              }
              <span>{testResult.message}</span>
            </div>
          )}
        </div>

        {/* Actions */}
        <div className="px-6 pb-6 flex items-center gap-2 border-t border-border pt-4">
          <Button
            variant="outline"
            size="sm"
            onClick={handleTest}
            disabled={!allFilled || isTesting || isSaving}
            className="text-xs gap-1.5"
          >
            {isTesting
              ? <><Loader2 className="w-3.5 h-3.5 animate-spin" /> Testing…</>
              : <><Wifi className="w-3.5 h-3.5" /> Test Connection</>
            }
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => handleOpenChange(false)}
            className="text-xs text-muted-foreground hover:text-foreground ml-auto"
          >
            Cancel
          </Button>
          <Button
            size="sm"
            onClick={handleSave}
            disabled={!allFilled || isSaving || isTesting}
            className="bg-primary hover:bg-primary/90 shadow-lg shadow-primary/20 text-xs gap-1.5"
          >
            {isSaving
              ? <><Loader2 className="w-3.5 h-3.5 animate-spin" /> Saving…</>
              : <><Save className="w-3.5 h-3.5" /> Save</>
            }
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
