/**
 * routes/settings.ts
 *
 * REST API routes for app settings that can be configured at runtime.
 *
 * Settings are stored as key/value pairs in the `settings` PostgreSQL table.
 * Environment variables (Basecamp token, Jira credentials, etc.) are read-only
 * — they are set via Replit Secrets and not exposed for editing through this API.
 *
 * Endpoints:
 *   GET /api/settings  — fetch current settings (merged from DB + env vars)
 *   PUT /api/settings  — update user-configurable fields (todo list IDs, recipients)
 */

import { Router } from "express";
import { db, settingsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { z } from "zod/v4";

const router = Router();

/**
 * Reads a single setting value from the database by key.
 * Returns null if the key doesn't exist yet.
 */
async function getSetting(key: string): Promise<string | null> {
  const rows = await db.select().from(settingsTable).where(eq(settingsTable.key, key));
  return rows[0]?.value ?? null;
}

/**
 * Upserts a setting value in the database.
 * If the key already exists, it's updated. Otherwise it's inserted.
 */
async function setSetting(key: string, value: string) {
  const existing = await db.select().from(settingsTable).where(eq(settingsTable.key, key));
  if (existing.length) {
    await db.update(settingsTable).set({ value }).where(eq(settingsTable.key, key));
  } else {
    await db.insert(settingsTable).values({ key, value });
  }
}

// ─────────────────────────────────────────────
// GET /api/settings
// Returns a combined settings object:
//   - basecampTodoListIds: from DB (or hardcoded defaults if not yet customized)
//   - emailRecipients: from DB (or from EMAIL_RECIPIENTS env var as fallback)
//   - gmailUser, jiraBaseUrl, etc.: read-only, sourced from environment variables
// ─────────────────────────────────────────────
router.get("/", async (req, res) => {
  try {
    const storedLists = await getSetting("basecampTodoListIds");
    const storedRecipients = await getSetting("emailRecipients");

    // These are the default active sprint todo list IDs.
    // They match the hardcoded list in the original Python script.
    // The user can override them via the Settings page.
    const defaultListIds = [
      "32108375", "32108374", "32100581", "32098764",
      "32092724", "32092723", "32084551", "32084085",
      "32077390", "32077389", "31853918"
    ];

    res.json({
      // If the user has customized todo list IDs, use those; otherwise use the defaults
      basecampTodoListIds: storedLists ? JSON.parse(storedLists) : defaultListIds,
      // EMAIL_RECIPIENTS env var is the fallback if not yet customized in the UI
      emailRecipients: storedRecipients ?? (process.env.EMAIL_RECIPIENTS || ""),
      // These come from Replit Secrets and are surfaced read-only in the Settings UI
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

// ─────────────────────────────────────────────
// PUT /api/settings
// Saves user-configurable settings to the database.
// Only the fields provided in the request body are updated.
// ─────────────────────────────────────────────
router.put("/", async (req, res) => {
  // Only allow the two fields that users can actually change
  const schema = z.object({
    basecampTodoListIds: z.array(z.string()).optional(),
    emailRecipients: z.string().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid input" });

  try {
    // Persist each provided field — JSON.stringify for the array since it's stored as text
    if (parsed.data.basecampTodoListIds) {
      await setSetting("basecampTodoListIds", JSON.stringify(parsed.data.basecampTodoListIds));
    }
    if (parsed.data.emailRecipients !== undefined) {
      await setSetting("emailRecipients", parsed.data.emailRecipients);
    }

    // Return the full updated settings object so the UI can immediately reflect changes
    const storedLists = await getSetting("basecampTodoListIds");
    const storedRecipients = await getSetting("emailRecipients");

    res.json({
      basecampTodoListIds: storedLists ? JSON.parse(storedLists) : [],
      emailRecipients: storedRecipients ?? "",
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
