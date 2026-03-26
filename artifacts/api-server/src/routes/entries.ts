/**
 * routes/entries.ts
 *
 * REST API routes for time log entries.
 *
 * Endpoints:
 *   GET    /api/entries?date=YYYY-MM-DD  — list entries for a date
 *   POST   /api/entries                  — create a new entry
 *   PUT    /api/entries/:id              — update an existing entry
 *   DELETE /api/entries/:id             — delete an entry
 *   POST   /api/entries/submit-day       — end-of-day: email + Basecamp sync
 */

import { Router } from "express";
import { db, timeEntriesTable, settingsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { z } from "zod/v4";
import nodemailer from "nodemailer";
import axios from "axios";

const router = Router();

// ─────────────────────────────────────────────────────────
// Utility helpers
// ─────────────────────────────────────────────────────────

/** Calculates decimal hours between two HH:MM strings. */
function calcDuration(start: string, end: string): number {
  const [sh, sm] = start.split(":").map(Number);
  const [eh, em] = end.split(":").map(Number);
  return (eh * 60 + em - (sh * 60 + sm)) / 60;
}

/**
 * Formats YYYY-MM-DD → DD/MM/YY as used in the email body.
 * Example: "2026-01-07" → "07/01/26"
 */
function formatDateShort(raw: string): string {
  const [y, m, d] = raw.split("-");
  return `${d}/${m}/${y.slice(2)}`;
}

/** Reads a single setting from the DB, or returns the fallback. */
async function getSetting(key: string, fallback = ""): Promise<string> {
  const rows = await db.select().from(settingsTable).where(eq(settingsTable.key, key));
  return rows[0]?.value ?? fallback;
}

// ─────────────────────────────────────────────────────────
// CRUD Routes
// ─────────────────────────────────────────────────────────

// GET /api/entries?date=YYYY-MM-DD
router.get("/", async (req, res) => {
  try {
    const { date } = req.query;
    const rows = date && typeof date === "string"
      ? await db.select().from(timeEntriesTable).where(eq(timeEntriesTable.date, date))
      : await db.select().from(timeEntriesTable);

    res.json(rows.map(r => ({
      id: r.id,
      date: r.date,
      startTime: r.startTime,
      endTime: r.endTime,
      ticketId: r.ticketId,
      description: r.description,
      durationHours: r.durationHours,
      basecampSynced: r.basecampSynced,
      createdAt: r.createdAt?.toISOString(),
    })));
  } catch (err) {
    req.log.error(err);
    res.status(500).json({ error: "Failed to fetch entries" });
  }
});

// POST /api/entries — create a new entry, auto-calculate duration
router.post("/", async (req, res) => {
  const schema = z.object({
    date: z.string(),
    startTime: z.string(),
    endTime: z.string(),
    ticketId: z.string(),
    description: z.string(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid input", details: parsed.error });

  const { date, startTime, endTime, ticketId, description } = parsed.data;
  const durationHours = calcDuration(startTime, endTime);

  try {
    const [row] = await db.insert(timeEntriesTable).values({
      date, startTime, endTime, ticketId, description, durationHours
    }).returning();
    res.status(201).json({ ...row, createdAt: row.createdAt?.toISOString() });
  } catch (err) {
    req.log.error(err);
    res.status(500).json({ error: "Failed to create entry" });
  }
});

// PUT /api/entries/:id — update entry fields
router.put("/:id", async (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });

  const schema = z.object({
    date: z.string().optional(),
    startTime: z.string().optional(),
    endTime: z.string().optional(),
    ticketId: z.string().optional(),
    description: z.string().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid input" });

  try {
    const existing = await db.select().from(timeEntriesTable).where(eq(timeEntriesTable.id, id));
    if (!existing.length) return res.status(404).json({ error: "Not found" });

    const updates: Record<string, unknown> = { ...parsed.data };
    const start = parsed.data.startTime || existing[0].startTime;
    const end = parsed.data.endTime || existing[0].endTime;
    updates.durationHours = calcDuration(start, end);

    const [row] = await db.update(timeEntriesTable).set(updates).where(eq(timeEntriesTable.id, id)).returning();
    res.json({ ...row, createdAt: row.createdAt?.toISOString() });
  } catch (err) {
    req.log.error(err);
    res.status(500).json({ error: "Failed to update entry" });
  }
});

// DELETE /api/entries/:id
router.delete("/:id", async (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });

  try {
    await db.delete(timeEntriesTable).where(eq(timeEntriesTable.id, id));
    res.json({ success: true });
  } catch (err) {
    req.log.error(err);
    res.status(500).json({ error: "Failed to delete entry" });
  }
});

// ─────────────────────────────────────────────────────────
// POST /api/entries/submit-day
//
// End-of-day action that:
//   1. Sends a plain-text style email matching the team's format
//   2. Syncs entries to Basecamp — always targeting the LATEST sprint
//      (determined by highest todo-list ID in the configured list)
//
// Basecamp behaviour:
//   - Searches ALL sprint lists for each ticket, uses match from the newest list
//   - If no match found AND it's the user's own Jira ticket → creates the todo
//     and assigns it to themselves, then logs time
//   - If no match and NOT the user's ticket → skips Basecamp, marks as "not logged"
// ─────────────────────────────────────────────────────────
router.post("/submit-day", async (req, res) => {
  const schema = z.object({
    date: z.string(),
    sendEmail: z.boolean().optional().default(true),
    pushToBasecamp: z.boolean().optional().default(true),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid input" });

  const { date, sendEmail, pushToBasecamp } = parsed.data;
  const entries = await db.select().from(timeEntriesTable).where(eq(timeEntriesTable.date, date));

  const result: {
    emailSent: boolean;
    emailError?: string;
    basecampPushed: number;
    basecampErrors: string[];
    basecampSkipped: string[];
    totalEntries: number;
  } = {
    emailSent: false,
    basecampPushed: 0,
    basecampErrors: [],
    basecampSkipped: [],
    totalEntries: entries.length,
  };

  // ─── EMAIL ─────────────────────────────────────────────
  if (sendEmail) {
    try {
      const gmailUser = process.env.GMAIL_USER;
      const gmailPass = process.env.GMAIL_APP_PASSWORD;
      const recipients = await getSetting("emailRecipients", process.env.EMAIL_RECIPIENTS || "");

      if (!gmailUser || !gmailPass || !recipients) throw new Error("Email not configured");

      // Load customisable greeting and signature from settings DB
      const greeting = await getSetting("emailGreeting", "AOA Sir,");
      const signature = await getSetting(
        "emailSignature",
        "Regards,\nAhsan Zaheer (Senior Software Engineer)\nJin Technologies Private Limited\nhttp://www.jintech.com"
      );

      // Build the unique ticket list for the summary paragraph
      const uniqueTickets = [...new Set(entries.map(e => e.ticketId))];

      // Auto-generate a brief summary: list tickets + first description of each ticket
      const descSnippets = uniqueTickets
        .map(t => entries.find(e => e.ticketId === t)?.description || "")
        .filter(Boolean)
        .slice(0, 4)
        .join(". ");
      const summaryParagraph = `Currently working on tickets ${uniqueTickets.join(", ")}. ${descSnippets}.`;

      // Format each entry as:  HH:MM HH:MM TICKET – Description
      // Using em-dash (–) to match the team's style
      const logLines = entries
        .sort((a, b) => a.startTime.localeCompare(b.startTime))
        .map(e => `${e.startTime} ${e.endTime} ${e.ticketId} \u2013 ${e.description}`)
        .join("\n");

      // Assemble the plain-text email body matching the team's exact format
      const plainBody = [
        greeting,
        "",
        summaryParagraph,
        "",
        formatDateShort(date),
        "",
        logLines,
        "",
        signature,
      ].join("\n");

      const transporter = nodemailer.createTransport({
        service: "gmail",
        auth: { user: gmailUser, pass: gmailPass },
      });

      await transporter.sendMail({
        from: gmailUser,
        to: recipients,
        subject: `Daily Work Log – ${formatDateShort(date)}`,
        // Send both plain and HTML versions; plain-text wraps in <pre> to preserve spacing
        text: plainBody,
        html: `<pre style="font-family:monospace;font-size:14px;line-height:1.7;white-space:pre-wrap;max-width:700px;">${plainBody.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</pre>`,
      });

      result.emailSent = true;
    } catch (err: unknown) {
      result.emailError = err instanceof Error ? err.message : "Unknown email error";
    }
  }

  // ─── BASECAMP ──────────────────────────────────────────
  if (pushToBasecamp) {
    const token = process.env.BASECAMP_API_TOKEN;
    const userId = process.env.BASECAMP_USER_ID;
    const jiraEmail = process.env.JIRA_USER_EMAIL;

    // Sprint todo list IDs. The higher the ID number, the more recently created the list.
    // We sort descending so we always find and log against the LATEST sprint first.
    const defaultTodoListIds = [
      "32108375", "32108374", "32100581", "32098764",
      "32092724", "32092723", "32084551", "32084085",
      "32077390", "32077389", "31853918"
    ];
    const sortedListIds = [...defaultTodoListIds].sort((a, b) => parseInt(b) - parseInt(a));

    if (!token || !userId) {
      result.basecampErrors.push("Basecamp credentials not configured");
    } else {
      const auth = { username: token, password: "X" };

      /**
       * Searches ALL sprint todo lists for a todo whose content contains the ticket number.
       * Returns the todo from the LATEST sprint (highest list ID) to avoid double-logging.
       *
       * @param ticketNumber — e.g. "OMGXI-8770"
       * @returns { listId, todoId } or null if not found in any list
       */
      async function findTodoInLatestSprint(ticketNumber: string): Promise<{ listId: string; todoId: string } | null> {
        const matches: { listId: string; todoId: string }[] = [];

        for (const listId of sortedListIds) {
          try {
            const url = `https://jintech.basecamphq.com/todo_lists/${listId}/todo_items.xml`;
            const r = await axios.get(url, { auth, responseType: "text" });
            const allItems = [...r.data.matchAll(/<todo-item>[\s\S]*?<id>(\d+)<\/id>[\s\S]*?<content>(.*?)<\/content>[\s\S]*?<\/todo-item>/g)];

            for (const m of allItems) {
              if (m[2]?.includes(ticketNumber)) {
                matches.push({ listId, todoId: m[1] });
                break; // Only one match per list needed
              }
            }
          } catch {
            continue; // Skip lists that fail (network blip, empty list, etc.)
          }
        }

        if (matches.length === 0) return null;

        // Return the match from the highest-ID list (= latest sprint)
        return matches.sort((a, b) => parseInt(b.listId) - parseInt(a.listId))[0];
      }

      /**
       * Calls the Jira API to check whether the given ticket is assigned to the current user.
       * Returns true if the assignee email matches JIRA_USER_EMAIL.
       */
      async function isMyJiraTicket(ticketKey: string): Promise<boolean> {
        const baseUrl = process.env.JIRA_BASE_URL?.replace(/\/$/, "");
        const email = process.env.JIRA_USER_EMAIL;
        const jiraToken = process.env.JIRA_API_TOKEN;
        if (!baseUrl || !email || !jiraToken) return false;

        try {
          const authHeader = Buffer.from(`${email}:${jiraToken}`).toString("base64");
          const r = await axios.get(`${baseUrl}/rest/api/3/issue/${ticketKey}?fields=assignee`, {
            headers: { Authorization: `Basic ${authHeader}`, Accept: "application/json" },
          });
          const assigneeEmail: string = r.data.fields?.assignee?.emailAddress || "";
          return assigneeEmail.toLowerCase() === email.toLowerCase();
        } catch {
          return false;
        }
      }

      /**
       * Creates a new todo item in the latest sprint list.
       * If assignToUser is true, assigns it to the configured Basecamp user.
       * Returns the new todo ID on success, null on failure.
       */
      async function createTodoInLatestSprint(
        content: string,
        assignToUser: boolean
      ): Promise<string | null> {
        const latestListId = sortedListIds[0];
        const responsibleParty = assignToUser
          ? `<responsible-party-id>${userId}</responsible-party-id>`
          : "";

        const xmlBody = `<todo-item><content>${content}</content>${responsibleParty}</todo-item>`;

        try {
          const r = await axios.post(
            `https://jintech.basecamphq.com/todo_lists/${latestListId}/todo_items.xml`,
            xmlBody,
            { auth, headers: { "Content-Type": "application/xml" } }
          );

          if (r.status === 201) {
            const match = String(r.data).match(/<id type="integer">(\d+)<\/id>/);
            return match ? match[1] : null;
          }
          return null;
        } catch {
          return null;
        }
      }

      /**
       * Posts a time entry against a specific Basecamp todo item.
       */
      async function logTimeOnTodo(todoId: string, hours: number, description: string): Promise<boolean> {
        const xmlData = `<time-entry>
          <date>${date}</date>
          <hours>${hours.toFixed(2)}</hours>
          <description>${description}</description>
          <person-id>${userId}</person-id>
        </time-entry>`;

        try {
          const r = await axios.post(
            `https://jintech.basecamphq.com/todo_items/${todoId}/time_entries.xml`,
            xmlData,
            { auth, headers: { "Content-Type": "application/xml" } }
          );
          return r.status === 201;
        } catch {
          return false;
        }
      }

      // Process each un-synced entry
      for (const entry of entries) {
        if (entry.basecampSynced) continue;

        // Extract just the ticket number portion (e.g. "OMGXI-8770" from any format)
        const ticketMatch = entry.ticketId.match(/[A-Z]+-\d+/);
        if (!ticketMatch) {
          result.basecampErrors.push(`Could not parse ticket number from: ${entry.ticketId}`);
          continue;
        }
        const ticketNumber = ticketMatch[0];

        try {
          // Step 1: Search all sprint lists for the ticket, preferring the latest sprint
          let todo = await findTodoInLatestSprint(ticketNumber);

          if (!todo) {
            // Step 2: Ticket not in any sprint list — check if it belongs to the user
            const isOwn = await isMyJiraTicket(ticketNumber);

            if (isOwn) {
              // Create a new todo in the latest sprint and assign to ourselves
              const todoContent = `${ticketNumber} - ${entry.description.slice(0, 150)}`;
              const newTodoId = await createTodoInLatestSprint(todoContent, true);

              if (newTodoId) {
                todo = { listId: sortedListIds[0], todoId: newTodoId };
                result.basecampErrors.push(
                  `Created new todo for ${ticketNumber} in latest sprint (assigned to you)`
                );
              } else {
                result.basecampErrors.push(`Failed to create todo for ${ticketNumber}`);
                continue;
              }
            } else {
              // Not the user's ticket and not in any sprint list — skip but record it
              result.basecampSkipped.push(
                `${ticketNumber}: not your ticket, no Basecamp entry — time not logged to Basecamp`
              );
              continue;
            }
          }

          // Step 3: Log the time against the resolved todo item
          const success = await logTimeOnTodo(todo.todoId, entry.durationHours, entry.description);

          if (success) {
            await db.update(timeEntriesTable)
              .set({ basecampSynced: true })
              .where(eq(timeEntriesTable.id, entry.id));
            result.basecampPushed++;
          } else {
            result.basecampErrors.push(`Time entry POST failed for ${ticketNumber}`);
          }
        } catch (err: unknown) {
          result.basecampErrors.push(
            `Error for ${ticketNumber}: ${err instanceof Error ? err.message : "unknown"}`
          );
        }
      }
    }
  }

  res.json(result);
});

export default router;
