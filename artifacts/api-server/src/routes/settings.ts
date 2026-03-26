/**
 * routes/settings.ts
 *
 * REST API routes for runtime-configurable app settings.
 *
 * Settings are stored as key/value rows in the `settings` PostgreSQL table.
 * The following keys are supported:
 *   basecampTodoListIds  — JSON array of sprint list IDs
 *   emailRecipients      — comma-separated list of recipient emails
 *   emailGreeting        — email opening line (e.g. "AOA Sir,")
 *   emailSignature       — closing signature block (multi-line)
 *
 * Environment variables (API tokens, SMTP credentials) are read-only and
 * never exposed for editing through this API.
 */

import { Router } from "express";
import { db, settingsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { z } from "zod/v4";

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

// Default sprint todo list IDs — same set used in entries.ts
const DEFAULT_LIST_IDS = [
  "32108375", "32108374", "32100581", "32098764",
  "32092724", "32092723", "32084551", "32084085",
  "32077390", "32077389", "31853918"
];

const DEFAULT_GREETING = "AOA Sir,";
const DEFAULT_SIGNATURE = "Regards,\nAhsan Zaheer (Senior Software Engineer)\nJin Technologies Private Limited\nhttp://www.jintech.com";

// GET /api/settings
router.get("/", async (req, res) => {
  try {
    const [storedLists, storedRecipients, storedGreeting, storedSignature] = await Promise.all([
      getSetting("basecampTodoListIds"),
      getSetting("emailRecipients"),
      getSetting("emailGreeting"),
      getSetting("emailSignature"),
    ]);

    res.json({
      basecampTodoListIds: storedLists ? JSON.parse(storedLists) : DEFAULT_LIST_IDS,
      emailRecipients: storedRecipients ?? (process.env.EMAIL_RECIPIENTS || ""),
      emailGreeting: storedGreeting ?? DEFAULT_GREETING,
      emailSignature: storedSignature ?? DEFAULT_SIGNATURE,
      // Read-only fields surfaced for display in the Settings UI
      gmailUser: process.env.GMAIL_USER || "",
      jiraBaseUrl: process.env.JIRA_BASE_URL || "",
      jiraUserEmail: process.env.JIRA_USER_EMAIL || "",
      bitbucketUsername: process.env.BITBUCKET_USERNAME || "",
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
    emailRecipients: z.string().optional(),
    emailGreeting: z.string().optional(),
    emailSignature: z.string().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid input" });

  try {
    const ops: Promise<void>[] = [];
    if (parsed.data.basecampTodoListIds)
      ops.push(setSetting("basecampTodoListIds", JSON.stringify(parsed.data.basecampTodoListIds)));
    if (parsed.data.emailRecipients !== undefined)
      ops.push(setSetting("emailRecipients", parsed.data.emailRecipients));
    if (parsed.data.emailGreeting !== undefined)
      ops.push(setSetting("emailGreeting", parsed.data.emailGreeting));
    if (parsed.data.emailSignature !== undefined)
      ops.push(setSetting("emailSignature", parsed.data.emailSignature));

    await Promise.all(ops);

    const [storedLists, storedRecipients, storedGreeting, storedSignature] = await Promise.all([
      getSetting("basecampTodoListIds"),
      getSetting("emailRecipients"),
      getSetting("emailGreeting"),
      getSetting("emailSignature"),
    ]);

    res.json({
      basecampTodoListIds: storedLists ? JSON.parse(storedLists) : DEFAULT_LIST_IDS,
      emailRecipients: storedRecipients ?? "",
      emailGreeting: storedGreeting ?? DEFAULT_GREETING,
      emailSignature: storedSignature ?? DEFAULT_SIGNATURE,
      gmailUser: process.env.GMAIL_USER || "",
      jiraBaseUrl: process.env.JIRA_BASE_URL || "",
      jiraUserEmail: process.env.JIRA_USER_EMAIL || "",
      bitbucketUsername: process.env.BITBUCKET_USERNAME || "",
    });
  } catch (err) {
    req.log.error(err);
    res.status(500).json({ error: "Failed to update settings" });
  }
});

export default router;
