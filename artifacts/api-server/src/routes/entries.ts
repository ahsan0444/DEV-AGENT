import { Router } from "express";
import { db, timeEntriesTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { z } from "zod/v4";
import nodemailer from "nodemailer";
import axios from "axios";

const router = Router();

function calcDuration(start: string, end: string): number {
  const [sh, sm] = start.split(":").map(Number);
  const [eh, em] = end.split(":").map(Number);
  return (eh * 60 + em - (sh * 60 + sm)) / 60;
}

function formatDate(raw: string): string {
  const d = new Date(raw + "T00:00:00");
  return d.toLocaleDateString("en-GB", { weekday: "long", year: "numeric", month: "long", day: "numeric" });
}

// GET /api/entries?date=YYYY-MM-DD
router.get("/", async (req, res) => {
  try {
    const { date } = req.query;
    let rows;
    if (date && typeof date === "string") {
      rows = await db.select().from(timeEntriesTable).where(eq(timeEntriesTable.date, date));
    } else {
      rows = await db.select().from(timeEntriesTable);
    }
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

// POST /api/entries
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
    res.status(201).json({
      ...row,
      createdAt: row.createdAt?.toISOString(),
    });
  } catch (err) {
    req.log.error(err);
    res.status(500).json({ error: "Failed to create entry" });
  }
});

// PUT /api/entries/:id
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

// POST /api/entries/submit-day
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
    totalEntries: number;
  } = {
    emailSent: false,
    basecampPushed: 0,
    basecampErrors: [],
    totalEntries: entries.length,
  };

  // Send email
  if (sendEmail) {
    try {
      const gmailUser = process.env.GMAIL_USER;
      const gmailPass = process.env.GMAIL_APP_PASSWORD;
      const recipients = process.env.EMAIL_RECIPIENTS;

      if (!gmailUser || !gmailPass || !recipients) throw new Error("Email not configured");

      const transporter = nodemailer.createTransport({
        service: "gmail",
        auth: { user: gmailUser, pass: gmailPass },
      });

      const totalHours = entries.reduce((s, e) => s + e.durationHours, 0);
      const tableRows = entries.map(e =>
        `<tr>
          <td style="padding:6px 12px;border:1px solid #ddd;">${e.startTime}</td>
          <td style="padding:6px 12px;border:1px solid #ddd;">${e.endTime}</td>
          <td style="padding:6px 12px;border:1px solid #ddd;">${e.durationHours.toFixed(2)}h</td>
          <td style="padding:6px 12px;border:1px solid #ddd;font-weight:bold;">${e.ticketId}</td>
          <td style="padding:6px 12px;border:1px solid #ddd;">${e.description}</td>
        </tr>`
      ).join("");

      const html = `
        <h2>Daily Work Log — ${formatDate(date)}</h2>
        <table style="border-collapse:collapse;width:100%;font-family:sans-serif;">
          <thead>
            <tr style="background:#f5f5f5;">
              <th style="padding:8px 12px;border:1px solid #ddd;text-align:left;">Start</th>
              <th style="padding:8px 12px;border:1px solid #ddd;text-align:left;">End</th>
              <th style="padding:8px 12px;border:1px solid #ddd;text-align:left;">Hours</th>
              <th style="padding:8px 12px;border:1px solid #ddd;text-align:left;">Ticket</th>
              <th style="padding:8px 12px;border:1px solid #ddd;text-align:left;">Description</th>
            </tr>
          </thead>
          <tbody>${tableRows}</tbody>
        </table>
        <p style="margin-top:16px;font-weight:bold;">Total: ${totalHours.toFixed(2)} hours</p>
      `;

      await transporter.sendMail({
        from: gmailUser,
        to: recipients,
        subject: `Daily Work Log — ${date}`,
        html,
      });

      result.emailSent = true;
    } catch (err: unknown) {
      result.emailError = err instanceof Error ? err.message : "Unknown error";
    }
  }

  // Push to Basecamp
  if (pushToBasecamp) {
    const token = process.env.BASECAMP_API_TOKEN;
    const userId = process.env.BASECAMP_USER_ID;
    const projectId = process.env.BASECAMP_PROJECT_ID;

    const defaultTodoListIds = [
      "32108375", "32108374", "32100581", "32098764",
      "32092724", "32092723", "32084551", "32084085",
      "32077390", "32077389", "31853918"
    ];

    if (!token || !userId || !projectId) {
      result.basecampErrors.push("Basecamp credentials not configured");
    } else {
      const auth = { username: token, password: "X" };

      async function getTodoId(ticketNumber: string): Promise<string | null> {
        for (const listId of defaultTodoListIds) {
          try {
            const url = `https://jintech.basecamphq.com/todo_lists/${listId}/todo_items.xml`;
            const r = await axios.get(url, { auth, responseType: "text" });
            const matches = [...r.data.matchAll(/<todo-item>[\s\S]*?<id>(\d+)<\/id>[\s\S]*?<content>(.*?)<\/content>[\s\S]*?<\/todo-item>/g)];
            for (const m of matches) {
              if (m[2]?.includes(ticketNumber)) return m[1];
            }
          } catch {
            continue;
          }
        }
        return null;
      }

      for (const entry of entries) {
        if (entry.basecampSynced) continue;
        try {
          const todoId = await getTodoId(entry.ticketId);
          if (!todoId) {
            result.basecampErrors.push(`No Basecamp todo found for ${entry.ticketId}`);
            continue;
          }

          const xmlData = `<time-entry>
            <date>${date}</date>
            <hours>${entry.durationHours.toFixed(2)}</hours>
            <description>${entry.description}</description>
            <person-id>${userId}</person-id>
          </time-entry>`;

          const r = await axios.post(
            `https://jintech.basecamphq.com/todo_items/${todoId}/time_entries.xml`,
            xmlData,
            { auth, headers: { "Content-Type": "application/xml" } }
          );

          if (r.status === 201) {
            await db.update(timeEntriesTable)
              .set({ basecampSynced: true })
              .where(eq(timeEntriesTable.id, entry.id));
            result.basecampPushed++;
          } else {
            result.basecampErrors.push(`Failed for ${entry.ticketId}: HTTP ${r.status}`);
          }
        } catch (err: unknown) {
          result.basecampErrors.push(`Error for ${entry.ticketId}: ${err instanceof Error ? err.message : "unknown"}`);
        }
      }
    }
  }

  res.json(result);
});

export default router;
