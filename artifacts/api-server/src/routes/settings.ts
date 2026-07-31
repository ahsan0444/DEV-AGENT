/**
 * routes/settings.ts
 *
 * REST API routes for runtime-configurable app settings.
 *
 * Settings are stored as key/value rows in the `settings` PostgreSQL table.
 * The following non-credential keys are supported:
 *   basecampTodoListIds  — JSON array of sprint list IDs
 *   emailRecipients      — comma-separated list of recipient emails
 *   emailGreeting        — email opening line (e.g. "AOA Sir,")
 *   emailSignature       — closing signature block (multi-line)
 *
 * Service credentials (tokens, passwords) are stored encrypted via credentials.ts.
 */

import { Router } from "express";
import { db, settingsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { z } from "zod/v4";
import nodemailer from "nodemailer";
import axios from "axios";
import { lookup as dnsLookup } from "dns/promises";
import { getCredential, setCredential } from "../lib/credentials.js";

const router = Router();

async function getSetting(key: string): Promise<string | null> {
  const rows = await db.select().from(settingsTable).where(eq(settingsTable.key, key));
  return rows[0]?.value ?? null;
}

async function setSetting(key: string, value: string) {
  const existing = await db.select().from(settingsTable).where(eq(settingsTable.key, key));
  if (existing.length) {
    await db.update(settingsTable).set({ value }).where(eq(settingsTable.key, key));
  } else {
    await db.insert(settingsTable).values({ key, value });
  }
}

// Last 3 sprints × 2 lists each = 6 sprint IDs kept automatically
const MAX_SPRINT_LIST_IDS = 6;

const DEFAULT_SPRINT_LIST_IDS = [
  "32108375", "32108374", "32100581", "32098764",
  "32092724", "32092723",
];
const DEFAULT_PERMANENT_LIST_IDS = ["31853918"];

function pruneSprintIds(ids: string[]): string[] {
  return [...ids]
    .sort((a, b) => parseInt(b) - parseInt(a))
    .slice(0, MAX_SPRINT_LIST_IDS);
}

const DEFAULT_GREETING = "AOA Sir,";
const DEFAULT_SIGNATURE = "Regards,\nAhsan Zaheer (Senior Software Engineer)\nJin Technologies Private Limited\nhttp://www.jintech.com";

// Workday window — was previously hardcoded as 09:00-17:00 / 8h in three separate
// files (daily-log status label, analytics target line, basecamp-sync time estimates).
const DEFAULT_WORKDAY_START = "09:00";
const DEFAULT_WORKDAY_END = "17:00";
const DEFAULT_TARGET_HOURS = "8";

function parseJsonIds(raw: string | null, fallback: string[]): string[] {
  if (!raw) return fallback;
  try { return JSON.parse(raw); } catch { return fallback; }
}

// GET /api/settings
router.get("/", async (req, res) => {
  try {
    const [storedSprint, storedPermanent, storedRecipients, storedCc, storedGreeting, storedSignature, storedWorkdayStart, storedWorkdayEnd, storedTargetHours] = await Promise.all([
      getSetting("basecampTodoListIds"),
      getSetting("basecampPermanentListIds"),
      getSetting("emailRecipients"),
      getSetting("emailCc"),
      getSetting("emailGreeting"),
      getSetting("emailSignature"),
      getSetting("workdayStart"),
      getSetting("workdayEnd"),
      getSetting("targetHoursPerDay"),
    ]);

    res.json({
      basecampTodoListIds: parseJsonIds(storedSprint, DEFAULT_SPRINT_LIST_IDS),
      basecampPermanentListIds: parseJsonIds(storedPermanent, DEFAULT_PERMANENT_LIST_IDS),
      emailRecipients: storedRecipients ?? (process.env["EMAIL_RECIPIENTS"] || ""),
      emailCc: storedCc ?? "",
      emailGreeting: storedGreeting ?? DEFAULT_GREETING,
      emailSignature: storedSignature ?? DEFAULT_SIGNATURE,
      workdayStart: storedWorkdayStart ?? DEFAULT_WORKDAY_START,
      workdayEnd: storedWorkdayEnd ?? DEFAULT_WORKDAY_END,
      targetHoursPerDay: Number(storedTargetHours ?? DEFAULT_TARGET_HOURS),
    });
  } catch (err) {
    req.log.error(err);
    res.status(500).json({ error: "Failed to fetch settings" });
  }
});

// PUT /api/settings
router.put("/", async (req, res) => {
  const schema = z.object({
    basecampTodoListIds: z.array(z.string()).optional(),
    basecampPermanentListIds: z.array(z.string()).optional(),
    emailRecipients: z.string().optional(),
    emailCc: z.string().optional(),
    emailGreeting: z.string().optional(),
    emailSignature: z.string().optional(),
    workdayStart: z.string().regex(/^\d{2}:\d{2}$/).optional(),
    workdayEnd: z.string().regex(/^\d{2}:\d{2}$/).optional(),
    targetHoursPerDay: z.number().min(1).max(24).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid input" });

  try {
    const ops: Promise<void>[] = [];
    if (parsed.data.basecampTodoListIds)
      ops.push(setSetting("basecampTodoListIds", JSON.stringify(pruneSprintIds(parsed.data.basecampTodoListIds))));
    if (parsed.data.basecampPermanentListIds !== undefined)
      ops.push(setSetting("basecampPermanentListIds", JSON.stringify(parsed.data.basecampPermanentListIds)));
    if (parsed.data.emailRecipients !== undefined)
      ops.push(setSetting("emailRecipients", parsed.data.emailRecipients));
    if (parsed.data.emailCc !== undefined)
      ops.push(setSetting("emailCc", parsed.data.emailCc));
    if (parsed.data.emailGreeting !== undefined)
      ops.push(setSetting("emailGreeting", parsed.data.emailGreeting));
    if (parsed.data.emailSignature !== undefined)
      ops.push(setSetting("emailSignature", parsed.data.emailSignature));
    if (parsed.data.workdayStart !== undefined)
      ops.push(setSetting("workdayStart", parsed.data.workdayStart));
    if (parsed.data.workdayEnd !== undefined)
      ops.push(setSetting("workdayEnd", parsed.data.workdayEnd));
    if (parsed.data.targetHoursPerDay !== undefined)
      ops.push(setSetting("targetHoursPerDay", String(parsed.data.targetHoursPerDay)));

    await Promise.all(ops);

    const [storedSprint, storedPermanent, storedRecipients, storedCc, storedGreeting, storedSignature, storedWorkdayStart, storedWorkdayEnd, storedTargetHours] = await Promise.all([
      getSetting("basecampTodoListIds"),
      getSetting("basecampPermanentListIds"),
      getSetting("emailRecipients"),
      getSetting("emailCc"),
      getSetting("emailGreeting"),
      getSetting("emailSignature"),
      getSetting("workdayStart"),
      getSetting("workdayEnd"),
      getSetting("targetHoursPerDay"),
    ]);

    res.json({
      basecampTodoListIds: parseJsonIds(storedSprint, DEFAULT_SPRINT_LIST_IDS),
      basecampPermanentListIds: parseJsonIds(storedPermanent, DEFAULT_PERMANENT_LIST_IDS),
      emailRecipients: storedRecipients ?? "",
      emailCc: storedCc ?? "",
      emailGreeting: storedGreeting ?? DEFAULT_GREETING,
      emailSignature: storedSignature ?? DEFAULT_SIGNATURE,
      workdayStart: storedWorkdayStart ?? DEFAULT_WORKDAY_START,
      workdayEnd: storedWorkdayEnd ?? DEFAULT_WORKDAY_END,
      targetHoursPerDay: Number(storedTargetHours ?? DEFAULT_TARGET_HOURS),
    });
  } catch (err) {
    req.log.error(err);
    res.status(500).json({ error: "Failed to update settings" });
  }
});

// ─── Service probes ────────────────────────────────────────────────────────────
// Each probe returns { success, message }. They are lightweight — just auth checks.

async function probeGmail(overrides?: Record<string, string>): Promise<{ success: boolean; message: string }> {
  try {
    const user = overrides?.user ?? await getCredential("gmail.user", "GMAIL_USER");
    const pass = overrides?.password ?? await getCredential("gmail.password", "GMAIL_APP_PASSWORD");
    if (!user || !pass) return { success: false, message: "Credentials not configured" };
    // Pre-resolve smtp.gmail.com to an IPv4 address so nodemailer never does its own
    // DNS lookup (which can return AAAA records on IPv6-first macOS, causing EHOSTUNREACH).
    const { address: smtpIp } = await dnsLookup("smtp.gmail.com", 4);
    const transporter = nodemailer.createTransport({
      host: smtpIp,
      port: 465,
      secure: true,
      auth: { user: user.trim(), pass: pass.trim() },
      tls: { servername: "smtp.gmail.com" },  // SNI so the TLS cert is validated correctly
    });
    await transporter.verify();
    return { success: true, message: `Connected as ${user}` };
  } catch (err: any) {
    return { success: false, message: err?.message || "SMTP verification failed" };
  }
}

async function probeJira(overrides?: Record<string, string>): Promise<{ success: boolean; message: string }> {
  try {
    const baseUrl = overrides?.baseUrl ?? await getCredential("jira.baseUrl", "JIRA_BASE_URL");
    const email = overrides?.userEmail ?? await getCredential("jira.userEmail", "JIRA_USER_EMAIL");
    const token = overrides?.apiToken ?? await getCredential("jira.apiToken", "JIRA_API_TOKEN");
    if (!baseUrl || !email || !token) return { success: false, message: "Credentials not configured" };
    const cleanBase = baseUrl.replace(/\/$/, "");
    const authHeader = Buffer.from(`${email}:${token}`).toString("base64");
    const r = await axios.get(`${cleanBase}/rest/api/3/myself`, {
      headers: { Authorization: `Basic ${authHeader}`, Accept: "application/json" },
      timeout: 8000,
    });
    return { success: true, message: `Connected as ${r.data?.displayName || email}` };
  } catch (err: any) {
    const msg = err?.response?.data?.message || err?.message || "Jira API error";
    return { success: false, message: msg };
  }
}

async function probeBitbucket(overrides?: Record<string, string>): Promise<{ success: boolean; message: string }> {
  try {
    const username = overrides?.username ?? await getCredential("bitbucket.username", "BITBUCKET_USERNAME");
    const appPassword = overrides?.appPassword ?? await getCredential("bitbucket.appPassword", "BITBUCKET_APP_PASSWORD");
    if (!username || !appPassword) return { success: false, message: "Credentials not configured" };
    const r = await axios.get("https://api.bitbucket.org/2.0/user", {
      auth: { username, password: appPassword },
      headers: { Accept: "application/json" },
      timeout: 8000,
    });
    return { success: true, message: `Connected as ${r.data?.display_name || username}` };
  } catch (err: any) {
    if (err?.response?.status === 401) {
      return { success: false, message: "Auth failed — use your Atlassian account email as the username, not your Bitbucket username" };
    }
    return { success: false, message: err?.response?.data?.error?.message || err?.message || "Bitbucket API error" };
  }
}

async function probeBasecamp(overrides?: Record<string, string>): Promise<{ success: boolean; message: string }> {
  try {
    const token = overrides?.apiToken ?? await getCredential("basecamp.apiToken", "BASECAMP_API_TOKEN");
    const userId = overrides?.userId ?? await getCredential("basecamp.userId", "BASECAMP_USER_ID");
    if (!token || !userId) return { success: false, message: "Credentials not configured" };
    // Use Classic Basecamp auth (token + "X" password)
    await axios.get("https://jintech.basecamphq.com/projects.xml", {
      auth: { username: token, password: "X" },
      responseType: "text",
      timeout: 8000,
    });
    return { success: true, message: "Connected to Basecamp" };
  } catch (err: any) {
    const status = err?.response?.status;
    if (status === 401) return { success: false, message: "Invalid API token" };
    return { success: false, message: err?.message || "Basecamp API error" };
  }
}

async function probeGroq(overrides?: Record<string, string>): Promise<{ success: boolean; message: string }> {
  try {
    const apiKey = overrides?.apiKey ?? await getCredential("groq.apiKey", "GROQ_API_KEY");
    if (!apiKey) return { success: false, message: "API key not configured" };
    await axios.get("https://api.groq.com/openai/v1/models", {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
      timeout: 8000,
    });
    return { success: true, message: "Connected to Groq" };
  } catch (err: any) {
    const status = err?.response?.status;
    if (status === 401) return { success: false, message: "Invalid API key" };
    return { success: false, message: err?.message || "Groq API error" };
  }
}

type ServiceId = "gmail" | "jira" | "bitbucket" | "basecamp" | "groq";

const probeMap: Record<ServiceId, (overrides?: Record<string, string>) => Promise<{ success: boolean; message: string }>> = {
  gmail: probeGmail,
  jira: probeJira,
  bitbucket: probeBitbucket,
  basecamp: probeBasecamp,
  groq: probeGroq,
};

// Returns non-secret display values for a service (e.g. user email, base URL — never passwords/tokens)
async function getServiceDisplayFields(id: ServiceId): Promise<Record<string, string>> {
  switch (id) {
    case "gmail": {
      const user = await getCredential("gmail.user", "GMAIL_USER");
      return user ? { user } : {};
    }
    case "jira": {
      const [baseUrl, userEmail] = await Promise.all([
        getCredential("jira.baseUrl", "JIRA_BASE_URL"),
        getCredential("jira.userEmail", "JIRA_USER_EMAIL"),
      ]);
      const fields: Record<string, string> = {};
      if (baseUrl) fields["baseUrl"] = baseUrl;
      if (userEmail) fields["userEmail"] = userEmail;
      return fields;
    }
    case "bitbucket": {
      const [username, workspace] = await Promise.all([
        getCredential("bitbucket.username", "BITBUCKET_USERNAME"),
        getCredential("bitbucket.workspace", "BITBUCKET_WORKSPACE"),
      ]);
      const fields: Record<string, string> = {};
      if (username) fields["username"] = username;
      if (workspace) fields["workspace"] = workspace;
      return fields;
    }
    case "basecamp": {
      const userId = await getCredential("basecamp.userId", "BASECAMP_USER_ID");
      return userId ? { userId } : {};
    }
    case "groq":
      return {};
  }
}

// Checks if all required credentials are present (in DB or env), without probing live
async function isServiceConfigured(id: ServiceId): Promise<boolean> {
  switch (id) {
    case "gmail": {
      const [u, p] = await Promise.all([
        getCredential("gmail.user", "GMAIL_USER"),
        getCredential("gmail.password", "GMAIL_APP_PASSWORD"),
      ]);
      return !!(u && p);
    }
    case "jira": {
      const [b, e, t] = await Promise.all([
        getCredential("jira.baseUrl", "JIRA_BASE_URL"),
        getCredential("jira.userEmail", "JIRA_USER_EMAIL"),
        getCredential("jira.apiToken", "JIRA_API_TOKEN"),
      ]);
      return !!(b && e && t);
    }
    case "bitbucket": {
      // workspace is required, not just username/token — Bitbucket removed every
      // "discover my repos" endpoint (see getMemberRepos), so without it PRs/commits
      // 503 no matter how valid the credentials are. Reporting "configured" without
      // it would repeat the exact "green but broken" problem fixed elsewhere in Settings.
      const [u, p, w] = await Promise.all([
        getCredential("bitbucket.username", "BITBUCKET_USERNAME"),
        getCredential("bitbucket.appPassword", "BITBUCKET_APP_PASSWORD"),
        getCredential("bitbucket.workspace", "BITBUCKET_WORKSPACE"),
      ]);
      return !!(u && p && w);
    }
    case "basecamp": {
      const [t, u] = await Promise.all([
        getCredential("basecamp.apiToken", "BASECAMP_API_TOKEN"),
        getCredential("basecamp.userId", "BASECAMP_USER_ID"),
      ]);
      return !!(t && u);
    }
    case "groq": {
      const k = await getCredential("groq.apiKey", "GROQ_API_KEY");
      return !!k;
    }
  }
}

// ─── GET /api/settings/services ───────────────────────────────────────────────
// Returns configuration and connection status for all 5 services.
// Probes are run in parallel to keep latency low.
router.get("/services", async (req, res) => {
  const serviceIds: ServiceId[] = ["gmail", "jira", "bitbucket", "basecamp", "groq"];

  try {
    const results = await Promise.allSettled(
      serviceIds.map(async (id) => {
        const [configured, fields] = await Promise.all([
          isServiceConfigured(id),
          getServiceDisplayFields(id),
        ]);

        let connected = false;
        let connectionMessage = "";

        if (configured) {
          const probe = await probeMap[id]();
          connected = probe.success;
          connectionMessage = probe.message;
        }

        return { id, configured, connected, connectionMessage, fields };
      })
    );

    const services = results.map((r, i) => {
      if (r.status === "fulfilled") return r.value;
      return { id: serviceIds[i], configured: false, connected: false, connectionMessage: "Status check failed", fields: {} };
    });

    res.json({ services });
  } catch (err) {
    req.log.error(err);
    res.status(500).json({ error: "Failed to fetch service status" });
  }
});

// Service credential schemas — defines what fields are required for each service
const SERVICE_SCHEMAS: Record<ServiceId, z.ZodObject<any>> = {
  gmail: z.object({
    user: z.string().min(1),
    password: z.string().min(1),
  }),
  jira: z.object({
    baseUrl: z.string().url(),
    userEmail: z.string().min(1),
    apiToken: z.string().min(1),
  }),
  bitbucket: z.object({
    username: z.string().min(1),
    appPassword: z.string().min(1),
    workspace: z.string().min(1),
  }),
  basecamp: z.object({
    apiToken: z.string().min(1),
    userId: z.string().min(1),
  }),
  groq: z.object({
    apiKey: z.string().min(1),
  }),
};

// Maps FE field names to credential DB keys per service
const CREDENTIAL_KEY_MAP: Record<ServiceId, Record<string, string>> = {
  gmail: { user: "gmail.user", password: "gmail.password" },
  jira: { baseUrl: "jira.baseUrl", userEmail: "jira.userEmail", apiToken: "jira.apiToken" },
  bitbucket: { username: "bitbucket.username", appPassword: "bitbucket.appPassword", workspace: "bitbucket.workspace" },
  basecamp: { apiToken: "basecamp.apiToken", userId: "basecamp.userId" },
  groq: { apiKey: "groq.apiKey" },
};

// ─── POST /api/settings/services/:service ─────────────────────────────────────
// Saves credentials for a service and tests the connection.
router.post("/services/:service", async (req, res) => {
  const serviceId = req.params.service as ServiceId;
  if (!SERVICE_SCHEMAS[serviceId]) {
    return res.status(400).json({ error: `Unknown service: ${serviceId}` });
  }

  const parsed = SERVICE_SCHEMAS[serviceId].safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid credentials", details: parsed.error.issues });
  }

  try {
    // Save each credential field encrypted to the DB
    const keyMap = CREDENTIAL_KEY_MAP[serviceId];
    await Promise.all(
      Object.entries(parsed.data as Record<string, string>).map(([field, value]) => {
        const credKey = keyMap[field];
        return credKey ? setCredential(credKey, value) : Promise.resolve();
      })
    );

    // Test the connection with the newly saved credentials
    const probe = await probeMap[serviceId]();
    res.json({ success: probe.success, message: probe.message });
  } catch (err: any) {
    req.log.error(err);
    res.status(500).json({ error: err?.message || "Failed to save credentials" });
  }
});

// ─── POST /api/settings/test/:service ─────────────────────────────────────────
// Tests the live connection for a service without changing any stored credentials.
// If a body is sent, it tests those typed values directly (a dry run) instead
// of whatever is already saved — otherwise a rotated-but-unsaved token always
// reported the old token's result.
router.post("/test/:service", async (req, res) => {
  const serviceId = req.params.service as ServiceId;
  if (!probeMap[serviceId]) {
    return res.status(400).json({ error: `Unknown service: ${serviceId}` });
  }

  try {
    const hasBody = req.body && typeof req.body === "object" && Object.keys(req.body).length > 0;
    let overrides: Record<string, string> | undefined;
    if (hasBody) {
      const parsed = SERVICE_SCHEMAS[serviceId].partial().safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ success: false, message: "Invalid credentials" });
      }
      overrides = parsed.data as Record<string, string>;
    }
    const result = await probeMap[serviceId](overrides);
    res.json(result);
  } catch (err: any) {
    req.log.error(err);
    res.status(500).json({ success: false, message: err?.message || "Test failed" });
  }
});

export default router;
