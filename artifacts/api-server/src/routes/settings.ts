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

// GET /api/settings
router.get("/", async (req, res) => {
  try {
    const storedLists = await getSetting("basecampTodoListIds");
    const storedRecipients = await getSetting("emailRecipients");

    const defaultListIds = [
      "32108375", "32108374", "32100581", "32098764",
      "32092724", "32092723", "32084551", "32084085",
      "32077390", "32077389", "31853918"
    ];

    res.json({
      basecampTodoListIds: storedLists ? JSON.parse(storedLists) : defaultListIds,
      emailRecipients: storedRecipients ?? (process.env.EMAIL_RECIPIENTS || ""),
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
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid input" });

  try {
    if (parsed.data.basecampTodoListIds) {
      await setSetting("basecampTodoListIds", JSON.stringify(parsed.data.basecampTodoListIds));
    }
    if (parsed.data.emailRecipients !== undefined) {
      await setSetting("emailRecipients", parsed.data.emailRecipients);
    }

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
