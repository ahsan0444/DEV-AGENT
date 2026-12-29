/**
 * routes/entries.ts
 *
 * REST API routes for time log entries.
 *
 * Endpoints:
 *   GET    /api/entries?date=YYYY-MM-DD        — list entries for a date
 *   POST   /api/entries                         — create a new entry
 *   PUT    /api/entries/:id                     — update an existing entry
 *   DELETE /api/entries/:id                     — delete an entry
 *   GET    /api/entries/recent-tickets          — last 10 distinct ticket IDs (past 7 days)
 *   POST   /api/entries/enhance-description     — AI-enhance a terse description (Groq)
 *   POST   /api/entries/generate-email-preview  — build email preview for editing
 *   POST   /api/entries/standup                 — generate standup update for a date
 *   POST   /api/entries/weekly-summary          — generate weekly summary for a date range
 *   POST   /api/entries/validate-day            — AI anomaly detection for a day's entries
 *   POST   /api/entries/submit-day              — end-of-day: email + Basecamp sync
 *   POST   /api/entries/bulk-parse              — parse free-form log text (dry-run)
 *   POST   /api/entries/bulk-import             — parse/save entries (text or pre-parsed)
 *   POST   /api/entries/draft-day               — draft a day from git, Claude Code and attendance
 */

import { Router, type Request, type Response } from "express";
import { db, timeEntriesTable, settingsTable } from "@workspace/db";
import { eq, gte, lte, and, inArray, desc, lt } from "drizzle-orm";
import { z } from "zod/v4";
import nodemailer from "nodemailer";
import axios from "axios";
import { resync } from "./spunmeter";
import { hold, holdForEdit, isEditing, isHeld } from "../lib/sending";
import { realId, sameTicket } from "../lib/reconcile";
import { minutesOf, ownTitle } from "../lib/spunmeter";
import { lookup as dnsLookup } from "dns/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { getCredential } from "../lib/credentials.js";
import { asJiraKey, itemNamed, usableTicket, sprintItems, isManagementItem, sprintAt, sprintItem, sprintName, type SprintItem } from "../lib/sprint.js";
import { sprintCalendar } from "../lib/jira.js";
import { spanError } from "../lib/time.js";
import { definitelyNotSent, definitelyRejected, findRemoteCopy, namesTicket, unescapeXml } from "../lib/dispatch.js";
import { buildDraft, parseAttendance, withKnownPrefixes } from "../lib/draft.js";
import { emailHtml } from "../lib/email-html.js";
import { rangeOf, reconcile } from "../lib/reconcile.js";
import { realpath } from "node:fs/promises";
import { claudeSignals, findGitRepos, gitSignals } from "../lib/evidence.js";

const execFileAsync = promisify(execFile);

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
 * Normalizes a ticket ID to PREFIX-NUMBER format, handling all spacing variants:
 *   "omgxi - 8646"  → "OMGXI-8646"  (spaces around existing dash)
 *   "OMGXI  -  8646"→ "OMGXI-8646"
 *   "OMGXI 9263"    → "OMGXI-9263"  (space only, no dash — inserts dash)
 */
function normalizeTicketId(raw: string): string {
  // "Sprint management" typed as the ticket means its key.
  return asJiraKey((itemNamed(raw)?.ticket ?? raw).trim().toUpperCase()
    .replace(/\s*-\s*/g, "-")                      // normalize spaces around any dash
    .replace(/^([A-Z]+)\s+(\d+)$/, "$1-$2")       // OMGXI 9263 → OMGXI-9263
    .replace(/^([A-Z]+(?: [A-Z]+)+)$/, label => label.replace(/ /g, "_"))); // Code review → CODE_REVIEW
}

const BAD_TICKET = "Type the full ticket, such as OMGXI-123, or a one-word label such as MISC.";

// ─────────────────────────────────────────────────────────
// parseBulkLogText
// Parses a free-form paste of log entries into structured records.
// Handles:
//   - Date headers like "11/03/25", "**11/03/25**", "2025-03-11"
//   - Entry lines like "09:26 10:14 OMGXI-9299 – description"
//   - Markdown bold markers (**) stripped
//   - Dashes/em-dashes/en-dashes as separators
//   - Lines with "Total" or "---" ignored
// ─────────────────────────────────────────────────────────
interface ParsedBulkEntry {
  date: string;         // YYYY-MM-DD
  startTime: string;    // HH:MM
  endTime: string;      // HH:MM
  ticketId: string;
  description: string;
  durationHours: number;
}

// A pasted line that looked like it should be a log entry (or date header) but
// couldn't be parsed — surfaced to the client so it's never silently dropped.
interface UnparsedBulkLine {
  line: number;    // 1-indexed line number in the original pasted text
  text: string;    // the raw (trimmed) line text, verbatim
  reason: string;  // short human-readable reason it was rejected
}

function parseBulkLogText(text: string): { entries: ParsedBulkEntry[]; unparsed: UnparsedBulkLine[] } {
  const results: ParsedBulkEntry[] = [];
  const unparsed: UnparsedBulkLine[] = [];
  let currentDate: string | null = null;

  const rawLines = text.split("\n");
  for (let i = 0; i < rawLines.length; i++) {
    const lineNumber = i + 1;
    // Strip markdown bold markers, trim whitespace
    const line = rawLines[i].replace(/\*\*/g, "").trim();
    if (!line || /^---/.test(line) || /^total/i.test(line)) continue;

    // ─ Date line detection ─
    // Handles: DD/MM/YY, DD/MM/YYYY, YYYY-MM-DD
    // "30/12/26", or the header "Copy log" writes: "Daily Log – 30/12/2026".
    const dmyMatch = line.match(/^(?:[A-Za-z ]+[–—:\-]\s*)?(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
    if (dmyMatch) {
      const [, d, m, y] = dmyMatch;
      const year = y.length === 2 ? `20${y}` : y;
      currentDate = `${year}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
      continue;
    }
    const isoMatch = line.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (isoMatch) { currentDate = line; continue; }

    // ─ Entry line: must start with HH:MM HH:MM ─
    if (!currentDate) {
      unparsed.push({ line: lineNumber, text: line, reason: "No date header found above this line" });
      continue;
    }
    const timeMatch = line.match(/^(\d{1,2}:\d{2})\s+(\d{1,2}:\d{2})\s+(.+)$/);
    if (!timeMatch) {
      // A date written some other way: better to ask than to file what follows under the day before.
      if (/^\D{0,20}(\d{1,2}\/\d{1,2}\/\d{2,4}|\d{4}-\d{2}-\d{2})\D{0,5}$/.test(line)) currentDate = null;
      unparsed.push({ line: lineNumber, text: line, reason: "Doesn't match \"HH:MM HH:MM description\"" });
      continue;
    }

    const [, rawStart, rawEnd, raw] = timeMatch;
    const rest = raw.replace(/^\[([^\]]+)\]/, "$1"); // "[OMGXI-1] text"
    const startTime = rawStart.padStart(5, "0");
    const endTime = rawEnd.padStart(5, "0");
    const durationHours = calcDuration(startTime, endTime);
    if (durationHours <= 0) {
      unparsed.push({ line: lineNumber, text: line, reason: "End time is not after start time" });
      continue;
    }

    let ticketId = "MISC";
    let description = rest.trim();

    // Priority 1 — ticket with dash (with or without spaces around it):
    //   "OMGXI-8646 – desc"  |  "OMGXI - 8646 – desc"  |  "OMGXI- 8646 – desc"
    // Without a separator after it, only a key written tight ("OMGXI-1 text") counts.
    const m1 = rest.match(/^([A-Za-z]+\s*-\s*\d+)\s*[–—:\-]\s*(.+)$/) ?? rest.match(/^([A-Za-z]+-\d+)\s+(.+)$/);
    if (m1) {
      ticketId = normalizeTicketId(m1[1]);
      description = m1[2].trim();
    } else {
      // Priority 2 — ALL-CAPS prefix + space + digits (no dash), then separator:
      //   "OMGXI 9263 – desc"  |  "OMGXI 9507 – desc"
      const m2 = rest.match(/^([A-Z]{2,}\s+\d+)\s*[–—\-]\s*(.+)$/);
      if (m2) {
        ticketId = normalizeTicketId(m2[1]);   // inserts the missing dash
        description = m2[2].trim();
      } else {
        // Priority 3 — freeform label + separator (– — :):
        //   "Setup – desc"  |  "Setup: desc"  |  "Code Review – desc"
        const m3 = rest.match(/^([A-Za-z][A-Za-z_\s]{0,40}?)(?:\s*[–—:]\s*|\s+-\s+)(.+)$/);
        if (m3) {
          // Convert label to an uppercase underscore key ("Code Review" → "CODE_REVIEW")
          ticketId = itemNamed(m3[1])?.ticket ?? m3[1].trim().toUpperCase().replace(/\s+/g, "_");
          description = m3[2].trim();
        }
        // Priority 4 — no pattern matched: MISC + full text as description (already set above)
      }
    }

    results.push({ date: currentDate, startTime, endTime, ticketId, description, durationHours });
  }

  return { entries: results, unparsed };
}

// ─────────────────────────────────────────────────────────
// parseBasecampTimeEntriesXml
// Parse Basecamp Classic GET /time_entries.xml response.
// Returns only entries for the given userId (person-id filter).
// ─────────────────────────────────────────────────────────
interface BasecampTimeEntry {
  id: string;
  date: string;        // YYYY-MM-DD
  hours: number;
  description: string;
  parsedTicketId?: string;
  todoItemId?: string;
}

function parseBasecampTimeEntriesXml(xml: string, userId: string): BasecampTimeEntry[] {
  const blocks = [...xml.matchAll(/<time-entry>([\s\S]*?)<\/time-entry>/g)];
  const results: BasecampTimeEntry[] = [];

  for (const block of blocks) {
    const body = block[1];
    const id = body.match(/<id[^>]*>(\d+)<\/id>/)?.[1];
    const date = body.match(/<date[^>]*>([\d\-]+)<\/date>/)?.[1];
    const hoursStr = body.match(/<hours[^>]*>([\d.]+)<\/hours>/)?.[1];
    const description = unescapeXml(body.match(/<description[^>]*>([\s\S]*?)<\/description>/)?.[1]?.trim() ?? "");
    const personId = body.match(/<person-id[^>]*>(\d+)<\/person-id>/)?.[1];
    const todoItemId = body.match(/<todo-item-id[^>]*>(\d+)<\/todo-item-id>/)?.[1];

    if (!id || !date || !hoursStr) continue;
    // Only include entries for this user
    if (personId && personId !== userId) continue;

    const hours = parseFloat(hoursStr);

    // Try to extract ticket ID from description
    const ticketMatch = description.match(/\b([A-Z]+-\d+)\b/i);
    const parsedTicketId = ticketMatch ? normalizeTicketId(ticketMatch[1]) : undefined;

    results.push({ id, date, hours, description, parsedTicketId, todoItemId });
  }

  return results;
}

/** Escapes special XML characters to prevent XML injection in Basecamp API payloads. */
function escapeXml(str: string): string {
  return str.replace(/[&<>"']/g, c => (
    c === "&" ? "&amp;" :
    c === "<" ? "&lt;" :
    c === ">" ? "&gt;" :
    c === '"' ? "&quot;" : "&apos;"
  ));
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
// Sprint list in-memory cache (10 min TTL)
// Prevents repeat HTTP fetches of the same Basecamp sprint
// list within a single submit-day run or across quick retries.
// ─────────────────────────────────────────────────────────
const SPRINT_CACHE_TTL = 10 * 60 * 1000; // 10 minutes

interface CachedSprintList {
  todos: Array<{ listId: string; todoId: string; content: string; assigneeId: string | null }>;
  name: string;
  expiresAt: number;
}

const sprintListCache = new Map<string, CachedSprintList>();

function getCachedSprintList(listId: string): CachedSprintList | null {
  const cached = sprintListCache.get(listId);
  if (cached && cached.expiresAt > Date.now()) return cached;
  sprintListCache.delete(listId);
  return null;
}

function setCachedSprintList(listId: string, data: CachedSprintList): void {
  sprintListCache.set(listId, { ...data, expiresAt: Date.now() + SPRINT_CACHE_TTL });
}

// ─────────────────────────────────────────────────────────
// CRUD Routes
// ─────────────────────────────────────────────────────────

const BUSY_ENTRY = "This entry is being sent. Try again in a moment.";
const UNCONFIRMED = "Basecamp has not confirmed this entry. Dispatch that day again first.";

// GET /api/entries?date=YYYY-MM-DD
router.get("/", async (req, res) => {
  try {
    const { date } = req.query;
    // No frontend path currently omits `date` (see use-entries.ts), but this
    // route has no auth boundary stopping someone from calling it without
    // one — bound it so an unbounded scan can't become a real cost as
    // time_entries grows over months.
    const rows = date && typeof date === "string"
      ? await db.select().from(timeEntriesTable).where(eq(timeEntriesTable.date, date))
      : await db.select().from(timeEntriesTable).orderBy(desc(timeEntriesTable.date)).limit(2000);

    res.json(rows.map(r => ({
      id: r.id,
      date: r.date,
      startTime: r.startTime,
      endTime: r.endTime,
      ticketId: r.ticketId,
      description: r.description,
      durationHours: r.durationHours,
      basecampSynced: r.basecampSynced,
      basecampTimeEntryId: r.basecampTimeEntryId,
      spunmeterSynced: !!r.spunmeterRef,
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
    restore: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid input", details: parsed.error });

  const { date, startTime, endTime, description } = parsed.data;
  const ticketId = normalizeTicketId(parsed.data.ticketId);
  const durationHours = calcDuration(startTime, endTime);
  if (!parsed.data.restore && !usableTicket(ticketId)) return res.status(400).json({ error: BAD_TICKET });
  if (!description.trim()) return res.status(400).json({ error: "Say what you worked on." });

  try {
    const sameDay = await db.select().from(timeEntriesTable).where(eq(timeEntriesTable.date, date));
    // Undo restores what was there, even a row that already overlapped a neighbour.
    // An exact refill of the slot still counts, or Undo would bill it twice.
    const others = parsed.data.restore
      ? sameDay.filter((e: { startTime: string; endTime: string }) => e.startTime === startTime && e.endTime === endTime)
      : sameDay;
    const invalid = spanError({ date, startTime, endTime }, others);
    if (invalid) return res.status(400).json({ error: invalid });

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

  let release = () => {};
  try {
    if (isHeld(id)) return res.status(409).json({ error: BUSY_ENTRY });
    release = holdForEdit(id);
    const existing = await db.select().from(timeEntriesTable).where(eq(timeEntriesTable.id, id));
    if (!existing.length) return res.status(404).json({ error: "Not found" });

    const updates: Record<string, unknown> = { ...parsed.data };

    // Normalize ticket ID if provided
    if (parsed.data.ticketId) {
      updates.ticketId = normalizeTicketId(parsed.data.ticketId);
    }
    // An old row keeps its odd ticket; a new one is checked.
    if (parsed.data.ticketId !== undefined && parsed.data.ticketId !== existing[0].ticketId && !usableTicket(updates.ticketId as string)) {
      return res.status(400).json({ error: BAD_TICKET });
    }
    if (parsed.data.description !== undefined && !parsed.data.description.trim()) return res.status(400).json({ error: "Say what you worked on." });

    const start = (parsed.data.startTime || existing[0].startTime) as string;
    const end = (parsed.data.endTime || existing[0].endTime) as string;
    updates.durationHours = calcDuration(start, end);

    // While a dispatch is unconfirmed, a change here would stop the next one
    // recognising its own entry in Basecamp and log the hours twice.
    const changes = (["date", "startTime", "endTime", "description", "ticketId"] as const)
      .some(k => updates[k] !== undefined && updates[k] !== existing[0][k]);
    if (changes && await getSetting(`bcPending:${id}`)) return res.status(409).json({ error: UNCONFIRMED });

    // Only when the time actually moves, so an old overlapping row can still have
    // its text corrected. Runs before the Basecamp delete below.
    const date = parsed.data.date || existing[0].date;
    if (date !== existing[0].date || start !== existing[0].startTime || end !== existing[0].endTime) {
      const sameDay = await db.select().from(timeEntriesTable).where(eq(timeEntriesTable.date, date));
      const invalid = spanError({ date, startTime: start, endTime: end }, sameDay.filter((r: { id: number }) => r.id !== id));
      if (invalid) return res.status(400).json({ error: invalid });
    }

    // If this entry was previously synced to Basecamp:
    //   1. Delete the old Basecamp time entry (prevent duplicate on re-dispatch)
    //   2. Reset sync state so submit-day re-creates it with updated values
    // Only reset the sync flags once we know the old entry is actually gone — resetting
    // unconditionally (even when the delete call fails) was what caused the duplicate:
    // the old entry stayed in Basecamp, but the app "forgot" about it and created a new
    // one on the next dispatch.
    // SpunMeter first: if it can't be changed, nothing is, so the two never drift apart.
    const spunmeter = await resync(existing[0], { ...existing[0], ...updates });
    if (spunmeter.failed) return res.status(502).json({ error: spunmeter.warning });
    updates.spunmeterRef = spunmeter.ref;

    let basecampCleared = false;
    let basecampNote: string | undefined;
    // What Basecamp holds: the day, the ticket, the text and the hours.
    const logged = { date: existing[0].date, ticketId: existing[0].ticketId, description: existing[0].description, durationHours: existing[0].durationHours };
    const changed = Object.entries(logged).some(([k, v]) => k in updates && (k === "durationHours"
      ? minutesOf(updates[k] as number) !== minutesOf(v as number)
      : updates[k] !== v));
    const stale = await getSetting(`bcStale:${id}`);
    if ((changed || stale) && existing[0].basecampSynced && realId(existing[0].basecampTimeEntryId)) {
      try {
        const bcToken = await getCredential("basecamp.apiToken", "BASECAMP_API_TOKEN");
        if (bcToken) {
          await axios.delete(
            `https://jintech.basecamphq.com/time_entries/${existing[0].basecampTimeEntryId}.xml`,
            { auth: { username: bcToken, password: "X" } }
          );
          basecampCleared = true;
        }
      } catch (err: any) {
        if (err?.response?.status === 404) {
          basecampCleared = true; // already gone — safe to forget
        } else {
          await putSetting(`bcStale:${id}`, "1");
          basecampNote = "Saved here, but the old Basecamp entry couldn't be removed. Save it again to retry.";
          req.log.warn(
            { err: err?.message, entryId: id, basecampTimeEntryId: existing[0].basecampTimeEntryId },
            "Failed to delete stale Basecamp time entry during edit — leaving entry flagged as synced to avoid a duplicate"
          );
        }
      }
    } else if (changed && existing[0].basecampSynced) {
      // Marked by hand or matched by hours: nothing here to remove, and resending would bill it twice.
      basecampNote = "Basecamp still has the old values; change it there.";
    }
    if (basecampCleared) basecampNote = "Removed from Basecamp. Dispatch again to log the new values.";
    if (basecampCleared) {
      await db.delete(settingsTable).where(eq(settingsTable.key, `bcStale:${id}`));
      updates.basecampSynced = false;
      updates.basecampTimeEntryId = null;
    }

    const [row] = await db.update(timeEntriesTable).set(updates).where(eq(timeEntriesTable.id, id)).returning();
    res.json({
      ...row,
      spunmeterSynced: !!row.spunmeterRef,
      ...(spunmeter.warning && { spunmeterWarning: spunmeter.warning }),
      createdAt: row.createdAt?.toISOString(),
      ...(basecampNote && { basecampWarning: basecampNote }),
    });
  } catch (err) {
    req.log.error(err);
    res.status(500).json({ error: "Failed to update entry" });
  } finally {
    release();
  }
});

// DELETE /api/entries/:id
// If the entry was synced to Basecamp, delete the remote time entry first.
router.delete("/:id", async (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });

  let release = () => {};
  try {
    if (isHeld(id)) return res.status(409).json({ error: BUSY_ENTRY });
    release = holdForEdit(id);
    const existing = await db.select().from(timeEntriesTable).where(eq(timeEntriesTable.id, id));
    if (!existing.length) return res.status(404).json({ error: "Not found" });

    const entry = existing[0];
    if (await getSetting(`bcPending:${id}`)) return res.status(409).json({ error: UNCONFIRMED });

    // Kept here if SpunMeter still holds it, so hours never stay there unnoticed.
    const spunmeter = await resync(entry, null);
    if (spunmeter.ref && spunmeter.ref !== "marked" && spunmeter.ref !== "sent") {
      return res.status(502).json({ error: spunmeter.warning ?? "Couldn't remove it from SpunMeter" });
    }

    // If synced and we have the Basecamp time entry ID, delete it from Basecamp
    let leftBehind: string | undefined;
    if (entry.basecampSynced && !realId(entry.basecampTimeEntryId)) {
      leftBehind = "Basecamp may still hold this time; remove it there.";
    } else if (entry.basecampSynced) {
      try {
        const token = await getCredential("basecamp.apiToken", "BASECAMP_API_TOKEN");
        if (token) {
          await axios.delete(
            `https://jintech.basecamphq.com/time_entries/${entry.basecampTimeEntryId}.xml`,
            { auth: { username: token, password: "X" } }
          );
        }
      } catch (err: any) {
        // Already gone is fine; anything else would leave hours there with no record here.
        if (err?.response?.status !== 404) {
          // SpunMeter's copy is already gone, so the row must not claim it.
          await db.update(timeEntriesTable).set({ spunmeterRef: spunmeter.ref }).where(eq(timeEntriesTable.id, id));
          return res.status(502).json({ error: "Couldn't remove it from Basecamp; try again." });
        }
      }
    }

    await db.delete(timeEntriesTable).where(eq(timeEntriesTable.id, id));
    const warning = [spunmeter.warning, leftBehind].filter(Boolean).join(" ");
    res.json({ success: true, ...(warning && { warning }) });
  } catch (err) {
    req.log.error(err);
    res.status(500).json({ error: "Failed to delete entry" });
  } finally {
    release();
  }
});

// ─────────────────────────────────────────────────────────
// GET /api/entries/recent-tickets
// Returns last 10 distinct ticket IDs used in the past 7 days
// for the autocomplete "Recent" dropdown in the entry modal.
// ─────────────────────────────────────────────────────────
// Whether the day's email has gone, so the page can say so.
router.get("/sent", async (req, res) => {
  const date = String(req.query.date ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: "Invalid date" });
  res.json({ sentAt: (await getSetting(`emailSent:${date}`, "")) || null });
});

router.get("/recent-tickets", async (req, res) => {
  try {
    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
    const sevenDaysAgoStr = sevenDaysAgo.toISOString().slice(0, 10);

    const rows = await db
      .select({ ticketId: timeEntriesTable.ticketId, description: timeEntriesTable.description })
      .from(timeEntriesTable)
      .where(gte(timeEntriesTable.date, sevenDaysAgoStr));

    // Deduplicate while preserving most-recent-first order
    const seen = new Set<string>();
    const recent: string[] = [];
    // What was last written for each, so repeating it takes one pick.
    const last: Record<string, string> = {};
    for (const row of rows.reverse()) {
      if (!seen.has(row.ticketId) && recent.length < 10) {
        seen.add(row.ticketId);
        recent.push(row.ticketId);
        last[row.ticketId] = row.description;
      }
    }

    // General work is always one pick away, used this week or not. The screen shows six.
    const items = sprintItems.map(i => i.ticket);
    for (const item of sprintItems) last[item.ticket] ??= item.name;
    const shown = recent.slice(0, 6);
    const missing = items.filter(t => !shown.includes(t));
    if (missing.length) {
      const others = recent.filter(t => !missing.includes(t));
      let keep = 6 - missing.length;
      // Items already on show keep their place.
      const top = others.filter(t => items.includes(t) || keep-- > 0).slice(0, 6 - missing.length);
      recent.splice(0, recent.length, ...top, ...missing, ...others.filter(t => !top.includes(t)));
    }

    res.json({ tickets: recent, last });
  } catch (err) {
    req.log.error(err);
    res.status(500).json({ error: "Failed to fetch recent tickets" });
  }
});

// ─────────────────────────────────────────────────────────
// POST /api/entries/bulk-parse
// Parse a free-form log text into structured entries without saving.
// Used for previewing before bulk-import confirms.
// ─────────────────────────────────────────────────────────
router.post("/bulk-parse", async (req, res) => {
  const schema = z.object({ text: z.string() });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid input" });

  const { entries, unparsed } = parseBulkLogText(parsed.data.text);
  res.json({ entries, count: entries.length, unparsed });
});

// ─────────────────────────────────────────────────────────
// POST /api/entries/draft-day
//
// Drafts a day from git, Claude Code sessions and pasted attendance.
// Saves nothing: the client reviews, then saves through bulk-import.
// ─────────────────────────────────────────────────────────
router.post("/draft-day", async (req, res) => {
  const parsed = z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    attendance: z.string().max(20000).default(""),
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid input" });
  const { date } = parsed.data;

  const [rootRow] = await db.select().from(settingsTable).where(eq(settingsTable.key, "gitReposRoot"));
  const roots = String(rootRow?.value ?? "").split(",").map(r => r.trim().replace(/\/+$/, "")).filter(Boolean);
  if (!roots.length) return res.status(503).json({ error: "Set a git repos folder in Settings first" });

  try {
    // A path typed in another case still opens, but sessions record the real one.
    const real = await Promise.all(roots.map(r => realpath(r).catch(() => r)));
    // Local midnight to local midnight.
    const [y, m, d] = date.split("-").map(Number);
    const dayStart = new Date(y, m - 1, d).getTime();
    const dayEnd = new Date(y, m - 1, d + 1).getTime();

    const repos = (await Promise.all(real.map(r => findGitRepos(r)))).flat();
    const email = await execFileAsync("git", ["config", "--get", "user.email"]).then(r => r.stdout.trim()).catch(() => "");
    const [fromGit, fromClaude, existing] = await Promise.all([
      email ? gitSignals(repos, email, dayStart, dayEnd) : [],
      claudeSignals(real, dayStart, dayEnd),
      db.select().from(timeEntriesTable).where(eq(timeEntriesTable.date, date)),
    ]);
    const attendance = parseAttendance(parsed.data.attendance);
    // "node-22" or "release-2" look like tickets; only trust prefixes already logged.
    const logged: { ticketId: string }[] = await db.select({ ticketId: timeEntriesTable.ticketId }).from(timeEntriesTable);
    const signals = withKnownPrefixes([...fromGit, ...fromClaude], logged.map(r => r.ticketId));
    const draft = buildDraft({ signals, attendance: attendance.intervals, existing });
    if (!email) draft.warnings.push("No git user.email configured, so commits were skipped");

    res.json({
      entries: draft.entries.map(e => ({ ...e, date, durationHours: calcDuration(e.startTime, e.endTime) })),
      gaps: draft.gaps,
      warnings: [...attendance.warnings, ...draft.warnings],
      scanned: { roots, repos: repos.length, git: fromGit.length, claude: fromClaude.length },
    });
  } catch (err) {
    req.log.error(err);
    res.status(500).json({ error: "Could not draft the day" });
  }
});

// ─────────────────────────────────────────────────────────
// POST /api/entries/bulk-import
// Parse text + save all parsed entries. Skips exact duplicates
// (same date + startTime + endTime already in DB).
// Returns created count + skipped list.
// ─────────────────────────────────────────────────────────
router.post("/bulk-import", async (req, res) => {
  const schema = z.object({
    text: z.string().optional(),
    entries: z.array(z.object({
      date: z.string(),
      startTime: z.string(),
      endTime: z.string(),
      ticketId: z.string(),
      description: z.string(),
    })).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid input" });

  // Accept either pre-parsed entries array or raw text
  const toImport = parsed.data.entries ?? parseBulkLogText(parsed.data.text ?? "").entries;

  if (toImport.length === 0) {
    return res.json({ created: 0, skipped: [], errors: [] });
  }

  // Load existing entries for all dates present in the import
  const dates = [...new Set(toImport.map(e => e.date))];
  const existingRows = await db
    .select()
    .from(timeEntriesTable)
    .where(inArray(timeEntriesTable.date, dates));

  const existingKeys = new Set(
    existingRows.map(r => `${r.date}|${r.startTime}|${r.endTime}`)
  );
  const taken = [...existingRows];

  const created: number[] = [];
  const skipped: string[] = [];
  const errors: string[] = [];

  for (const entry of toImport) {
    const key = `${entry.date}|${entry.startTime}|${entry.endTime}`;
    if (existingKeys.has(key)) {
      skipped.push(`${entry.date} ${entry.startTime}–${entry.endTime} ${entry.ticketId}`);
      continue;
    }
    const invalid = spanError(entry, taken);
    if (invalid) {
      errors.push(`${entry.date} ${entry.startTime}–${entry.endTime} ${entry.ticketId}: ${invalid}`);
      continue;
    }
    try {
      const durationHours = calcDuration(entry.startTime, entry.endTime);
      const [row] = await db.insert(timeEntriesTable).values({
        date: entry.date,
        startTime: entry.startTime,
        endTime: entry.endTime,
        ticketId: normalizeTicketId(entry.ticketId),
        description: entry.description,
        durationHours,
      }).returning({ id: timeEntriesTable.id });
      created.push(row.id);
      existingKeys.add(key); // prevent double-import within same batch
      taken.push(entry as typeof taken[number]);
    } catch (err) {
      errors.push(`${entry.date} ${entry.startTime}: ${err instanceof Error ? err.message : "error"}`);
    }
  }

  res.json({ created: created.length, createdIds: created, skipped, errors });
});

// ─────────────────────────────────────────────────────────
// GET /api/entries/basecamp-compare?date=YYYY-MM-DD&range=day|week
// Fetches time entries from Basecamp for the given date (or week),
// compares them against the local DB, and returns:
//   - synced: entries matched on both sides
//   - localOnly: in local DB but not in Basecamp
//   - basecampOnly: in Basecamp but not in local DB
// ─────────────────────────────────────────────────────────
// Ticket named by a to-do, for Basecamp entries whose text has none.
const todoTickets = new Map<string, string | undefined>();

async function todoTicket(todoId: string, auth: { username: string; password: string }): Promise<string | undefined> {
  if (!todoTickets.has(todoId)) {
    try {
      const r = await axios.get(`https://jintech.basecamphq.com/todo_items/${todoId}.xml`, { auth, responseType: "text" });
      const content = String(r.data).match(/<content>([\s\S]*?)<\/content>/)?.[1] ?? "";
      const key = content.match(/\b[A-Z][A-Z0-9]*-\d+\b/i)?.[0];
      todoTickets.set(todoId, key ? asJiraKey(normalizeTicketId(key)) : undefined);
    } catch {
      return undefined; // try again next time
    }
  }
  return todoTickets.get(todoId);
}

router.get("/basecamp-compare", async (req, res) => {
  const date = (req.query.date as string) ?? new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: "Invalid date" });
  const [fromDate, toDate] = rangeOf(date, String(req.query.range ?? "day"));

  try {
    const token = await getCredential("basecamp.apiToken", "BASECAMP_API_TOKEN");
    const userId = await getCredential("basecamp.userId", "BASECAMP_USER_ID");
    if (!token || !userId) {
      return res.status(400).json({ error: "Basecamp credentials not configured" });
    }

    // The report is the only endpoint that filters by date: the per-project one
    // ignores from/to and returns just the newest 50 entries of everyone.
    const auth = { username: token, password: "X" };
    const report = await axios.get("https://jintech.basecamphq.com/time_entries/report.xml", {
      auth,
      responseType: "text",
      params: { from: fromDate.replace(/-/g, ""), to: toDate.replace(/-/g, ""), subject_id: userId },
    });
    const bcEntries = parseBasecampTimeEntriesXml(report.data, userId)
      .filter(e => e.date >= fromDate && e.date <= toDate);
    // Deduplicate by entry id (a single entry can't appear in two projects, but just in case)
    const seen = new Set<string>();
    const uniqueBcEntries = bcEntries.filter(e => seen.has(e.id) ? false : (seen.add(e.id), true));

    // Load local entries for the same date range
    const localRows = await db
      .select()
      .from(timeEntriesTable)
      .where(
        fromDate === toDate
          ? eq(timeEntriesTable.date, fromDate)
          : and(gte(timeEntriesTable.date, fromDate), lte(timeEntriesTable.date, toDate))
      );

    const localSyncedIds = new Set<string>(localRows.flatMap((r: { basecampTimeEntryId: string | null }) => r.basecampTimeEntryId ?? []));

    // Settle unconfirmed dispatches first, so they can't be offered for push again.
    for (const lr of localRows) {
      if (lr.basecampSynced || !(await getSetting(`bcPending:${lr.id}`))) continue;
      const copy = findRemoteCopy(uniqueBcEntries, lr, lr.date, localSyncedIds);
      if (!copy) continue;
      lr.basecampSynced = true;
      lr.basecampTimeEntryId = copy.id;
      localSyncedIds.add(copy.id);
      await db.update(timeEntriesTable).set({ basecampSynced: true, basecampTimeEntryId: copy.id }).where(eq(timeEntriesTable.id, lr.id));
      await db.delete(settingsTable).where(eq(settingsTable.key, `bcPending:${lr.id}`));
    }
    const remote = [];
    for (const bc of uniqueBcEntries) {
      const linked = localRows.find((l: { basecampTimeEntryId: string | null }) => l.basecampTimeEntryId === bc.id);
      const ticketId = linked?.ticketId ?? (bc.todoItemId ? await todoTicket(bc.todoItemId, auth) : undefined) ?? bc.parsedTicketId;
      remote.push({ ...bc, ticketId });
    }

    // Link exact copies, so editing or deleting a row also updates Basecamp. A
    // looser match is only a guess, and a wrong link could delete hand-logged time.
    for (const lr of localRows) {
      if (lr.basecampSynced && realId(lr.basecampTimeEntryId)) continue;
      const copy = findRemoteCopy(
        // The same words and hours on another ticket's to-do are not this entry.
        remote.filter(r => !r.ticketId || sameTicket(r.ticketId) === sameTicket(lr.ticketId)), lr, lr.date, localSyncedIds);
      if (!copy) continue;
      lr.basecampSynced = true;
      lr.basecampTimeEntryId = copy.id;
      localSyncedIds.add(copy.id);
      await db.update(timeEntriesTable).set({ basecampSynced: true, basecampTimeEntryId: copy.id }).where(eq(timeEntriesTable.id, lr.id));
    }

    const rows = reconcile(localRows, remote);
    // Hours Basecamp already covers are logged: flag them so no dispatch posts them again.
    for (const row of rows) {
      if (row.status !== "synced" && row.status !== "extra") continue;
      for (const l of row.local) {
        if (l.basecampSynced) continue;
        l.basecampSynced = true;
        await db.update(timeEntriesTable).set({ basecampSynced: true }).where(eq(timeEntriesTable.id, l.id));
      }
    }

    res.json({
      fromDate,
      toDate,
      rows: rows.map(r => ({
        ...r,
        local: r.local.map(l => ({
          id: l.id, date: l.date, startTime: l.startTime, endTime: l.endTime, ticketId: l.ticketId,
          description: l.description, durationHours: l.durationHours, basecampSynced: !!l.basecampSynced,
        })),
      })),
    });
  } catch (err: any) {
    const detail = err?.response?.data ?? err?.message ?? "Basecamp compare failed";
    req.log.error({ err, detail }, "basecamp-compare failed");
    res.status(500).json({ error: typeof detail === "string" ? detail : err?.message ?? "Basecamp compare failed" });
  }
});

// POST /api/entries/basecamp-mark: "this is already in Basecamp" (or take that back).
// No remote id is stored, so later edits never delete someone's hand-logged time.
router.post("/basecamp-mark", async (req, res) => {
  const parsed = z.object({ ids: z.array(z.number().int()).min(1).max(500), logged: z.boolean() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid input" });
  const { ids, logged } = parsed.data;
  const rows = await db.select().from(timeEntriesTable).where(inArray(timeEntriesTable.id, ids));
  let changed = 0;
  for (const row of rows) {
    if (row.basecampTimeEntryId || !!row.basecampSynced === logged) continue;
    await db.update(timeEntriesTable).set({ basecampSynced: logged }).where(eq(timeEntriesTable.id, row.id));
    changed++;
  }
  res.json({ changed });
});

// ─────────────────────────────────────────────────────────
// POST /api/entries/basecamp-pull
// Import selected Basecamp-only entries into the local DB.
// Body: { entries: BasecampEntryForImport[] }
// Each entry: { id, date, hours, description, parsedTicketId }
// Start/end times will be estimated or set to placeholders.
// ─────────────────────────────────────────────────────────
router.post("/basecamp-pull", async (req, res) => {
  const entrySchema = z.object({
    id: z.string(),            // Basecamp time entry ID
    date: z.string(),
    hours: z.number(),
    description: z.string(),
    parsedTicketId: z.string().optional(),
    startTime: z.string().optional(), // user may provide from UI
    endTime: z.string().optional(),
  });
  const schema = z.object({ entries: z.array(entrySchema) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid input" });

  const created: number[] = [];
  const errors: string[] = [];

  for (const entry of parsed.data.entries) {
    try {
      const [already] = await db.select().from(timeEntriesTable).where(eq(timeEntriesTable.basecampTimeEntryId, entry.id));
      if (already) continue;
      // Basecamp has no clock times: by default append after the day's last entry.
      const sameDay = await db.select().from(timeEntriesTable).where(eq(timeEntriesTable.date, entry.date));
      const startTime = entry.startTime ?? sameDay.map((r: { endTime: string }) => r.endTime).sort().at(-1) ?? "09:00";
      let endTime = entry.endTime;
      if (!endTime) {
        const [sh, sm] = startTime.split(":").map(Number);
        const totalMins = Math.min(sh * 60 + sm + Math.round(entry.hours * 60), 23 * 60 + 59);
        endTime = `${String(Math.floor(totalMins / 60)).padStart(2, "0")}:${String(totalMins % 60).padStart(2, "0")}`;
      }
      const invalid = spanError({ date: entry.date, startTime, endTime }, sameDay);
      if (invalid) throw new Error(invalid);

      const ticketId = normalizeTicketId(entry.parsedTicketId || entry.description.split(/\s/)[0] || "UNKNOWN");

      const [row] = await db.insert(timeEntriesTable).values({
        date: entry.date,
        startTime,
        endTime,
        ticketId,
        description: entry.description,
        durationHours: entry.hours,
        basecampSynced: true,
        basecampTimeEntryId: entry.id,
      }).returning({ id: timeEntriesTable.id });

      created.push(row.id);
    } catch (err) {
      errors.push(`${entry.date} ${entry.description.slice(0, 30)}: ${err instanceof Error ? err.message : "error"}`);
    }
  }

  res.json({ created: created.length, createdIds: created, errors });
});

// ─────────────────────────────────────────────────────────
// POST /api/entries/enhance-description
// Groq-powered one-liner expansion: "fix bug" →
// "Investigated and resolved the login redirect issue in the auth middleware."
// ─────────────────────────────────────────────────────────
router.post("/enhance-description", async (req, res) => {
  const schema = z.object({
    ticketId: z.string(),
    description: z.string(),
    ticketSummary: z.string().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid input" });

  const { ticketId, description, ticketSummary } = parsed.data;

  // If the description is already long enough, don't bother
  if (description.trim().split(/\s+/).length >= 8) {
    return res.json({ enhanced: description, aiEnhanced: false });
  }

  const groqKey = await getCredential("groq.apiKey", "GROQ_API_KEY");
  if (!groqKey) {
    return res.json({ enhanced: description, aiEnhanced: false });
  }

  try {
    const context = ticketSummary
      ? `Ticket ${ticketId}: "${ticketSummary}"`
      : `Ticket ${ticketId}`;

    const prompt = `You are writing a brief entry for a professional software engineer's daily work log.

${context}
Work done: "${description}"

Rewrite as a single concise professional sentence (max 15 words). Be specific about the technical work. Do not add fluff. Output ONLY the sentence.`;

    const { default: Groq } = await import("groq-sdk") as any;
    const client = new Groq({ apiKey: groqKey, timeout: 10_000, maxRetries: 0 });
    const completion = await client.chat.completions.create({
      model: "openai/gpt-oss-20b",
      max_tokens: 300,
      temperature: 0.3,
      reasoning_effort: "low",
      messages: [{ role: "user", content: prompt }],
    });
    const text: string = completion.choices?.[0]?.message?.content?.trim();
    if (text) return res.json({ enhanced: text, aiEnhanced: true });
  } catch (err) {
    req.log.warn({ err }, "Groq enhance-description call failed");
  }

  res.json({ enhanced: description, aiEnhanced: false });
});

// ─────────────────────────────────────────────────────────
// POST /api/entries/standup?date=YYYY-MM-DD
// Generates a standup update (Yesterday / Today / Blockers) from
// yesterday's and today's entries.
// ─────────────────────────────────────────────────────────
router.post("/standup", async (req, res) => {
  const schema = z.object({ date: z.string() });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid input" });

  const today = parsed.data.date;
  // The last day worked: on a Monday that is Friday, not Sunday.
  const earlier: { date: string }[] = await db.select({ date: timeEntriesTable.date }).from(timeEntriesTable).where(lt(timeEntriesTable.date, today));
  const yesterdayStr = earlier.map(e => e.date).sort().at(-1) ?? "";

  const [todayEntries, yesterdayEntries] = await Promise.all([
    db.select().from(timeEntriesTable).where(eq(timeEntriesTable.date, today)),
    db.select().from(timeEntriesTable).where(eq(timeEntriesTable.date, yesterdayStr)),
  ]);

  const formatEntries = (entries: typeof todayEntries) =>
    entries
      .sort((a, b) => a.startTime.localeCompare(b.startTime))
      .map(e => `  - [${normalizeTicketId(e.ticketId)}] ${e.description}`)
      .join("\n") || "  (no entries)";

  const groqKey = await getCredential("groq.apiKey", "GROQ_API_KEY");

  if (groqKey) {
    try {
      const prompt = `You are a professional software engineer writing a brief standup update.

Yesterday's work (${yesterdayStr}):
${formatEntries(yesterdayEntries)}

Today's work so far (${today}):
${formatEntries(todayEntries)}

Write a standup update with these three sections:
**Yesterday:** (1-2 sentences, what was actually completed)
**Today:** (1-2 sentences, what you're working on)
**Blockers:** (one line — "None" if no blockers based on the logs)

Be concise and professional. Do not list raw ticket numbers. Output ONLY the three sections.`;

      const { default: Groq } = await import("groq-sdk") as any;
      const client = new Groq({ apiKey: groqKey, timeout: 10_000, maxRetries: 0 });
      const completion = await client.chat.completions.create({
        model: "openai/gpt-oss-20b",
        max_tokens: 400,
        temperature: 0.4,
        reasoning_effort: "low",
        messages: [{ role: "user", content: prompt }],
      });
      const text: string = completion.choices?.[0]?.message?.content?.trim();
      if (text) return res.json({ standup: text, aiEnhanced: true });
    } catch (err) {
      req.log.warn({ err }, "Groq standup call failed");
    }
  }

  // Algorithmic fallback
  const ydTickets = [...new Set(yesterdayEntries.map(e => normalizeTicketId(e.ticketId)))];
  const tdTickets = [...new Set(todayEntries.map(e => normalizeTicketId(e.ticketId)))];
  const standup = [
    `**Yesterday:** Worked on ${ydTickets.length ? ydTickets.join(", ") : "no logged entries"}.`,
    `**Today:** Continuing with ${tdTickets.length ? tdTickets.join(", ") : "no entries logged yet"}.`,
    `**Blockers:** None`,
  ].join("\n");

  res.json({ standup, aiEnhanced: false });
});

// ─────────────────────────────────────────────────────────
// POST /api/entries/weekly-summary
// Generates a professional weekly summary from all entries
// in the week containing the given date.
// ─────────────────────────────────────────────────────────
router.post("/weekly-summary", async (req, res) => {
  const schema = z.object({ date: z.string() });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid input" });

  // Calculate ISO week bounds (Mon–Sun)
  const d = new Date(parsed.data.date);
  const dayOfWeek = (d.getUTCDay() + 6) % 7; // Mon=0
  const monday = new Date(d);
  monday.setUTCDate(d.getUTCDate() - dayOfWeek);
  const sunday = new Date(monday);
  sunday.setUTCDate(monday.getUTCDate() + 6);

  const mondayStr = monday.toISOString().slice(0, 10);
  const sundayStr = sunday.toISOString().slice(0, 10);

  const entries = await db
    .select()
    .from(timeEntriesTable)
    .where(and(gte(timeEntriesTable.date, mondayStr), lte(timeEntriesTable.date, sundayStr)));

  if (!entries.length) {
    return res.status(400).json({ error: "No entries found for this week" });
  }

  // Aggregate by ticket
  const byTicket = new Map<string, { hours: number; descs: string[]; dates: string[] }>();
  let totalHours = 0;
  for (const e of entries) {
    const key = normalizeTicketId(e.ticketId);
    const rec = byTicket.get(key) ?? { hours: 0, descs: [], dates: [] };
    rec.hours += e.durationHours;
    rec.descs.push(e.description);
    if (!rec.dates.includes(e.date)) rec.dates.push(e.date);
    byTicket.set(key, rec);
    totalHours += e.durationHours;
  }

  const sorted = [...byTicket.entries()].sort((a, b) => b[1].hours - a[1].hours);
  const logLines = sorted.map(([t, v]) =>
    `  ${t} — ${v.hours.toFixed(1)}h — ${v.descs[0]}${v.descs.length > 1 ? ` (+${v.descs.length - 1} more)` : ""}`
  ).join("\n");

  const groqKey = await getCredential("groq.apiKey", "GROQ_API_KEY");

  if (groqKey) {
    try {
      const prompt = `You are a professional software engineer writing a weekly work summary for management.

Week: ${mondayStr} to ${sundayStr}
Total hours logged: ${totalHours.toFixed(1)}h

Work breakdown:
${logLines}

Write a concise professional weekly summary (3-4 sentences MAX). Group related tickets into themes. Mention total hours. Do not list raw ticket numbers. Output ONLY the summary paragraph.`;

      const { default: Groq } = await import("groq-sdk") as any;
      const client = new Groq({ apiKey: groqKey, timeout: 10_000, maxRetries: 0 });
      const completion = await client.chat.completions.create({
        model: "openai/gpt-oss-20b",
        max_tokens: 400,
        temperature: 0.5,
        reasoning_effort: "low",
        messages: [{ role: "user", content: prompt }],
      });
      const text: string = completion.choices?.[0]?.message?.content?.trim();
      if (text) return res.json({
        summary: text,
        aiEnhanced: true,
        weekStart: mondayStr,
        weekEnd: sundayStr,
        totalHours: parseFloat(totalHours.toFixed(2)),
        ticketBreakdown: sorted.map(([t, v]) => ({ ticket: t, hours: parseFloat(v.hours.toFixed(2)) })),
      });
    } catch (err) {
      req.log.warn({ err }, "Groq weekly summary call failed");
    }
  }

  // Algorithmic fallback
  const topTickets = sorted.slice(0, 3).map(([t]) => t).join(", ");
  const summary = `Week of ${mondayStr}: Logged ${totalHours.toFixed(1)} hours across ${byTicket.size} ticket(s). Primary focus: ${topTickets}. Work spanned ${[...new Set(entries.map(e => e.date))].length} day(s).`;

  res.json({
    summary,
    aiEnhanced: false,
    weekStart: mondayStr,
    weekEnd: sundayStr,
    totalHours: parseFloat(totalHours.toFixed(2)),
    ticketBreakdown: sorted.map(([t, v]) => ({ ticket: t, hours: parseFloat(v.hours.toFixed(2)) })),
  });
});

// ─────────────────────────────────────────────────────────
// POST /api/entries/validate-day
// Pre-dispatch anomaly detection: gaps, overlaps, duplicate
// descriptions, suspicious total hours.
// ─────────────────────────────────────────────────────────
router.post("/validate-day", async (req, res) => {
  const schema = z.object({ date: z.string() });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid input" });

  const entries = await db
    .select()
    .from(timeEntriesTable)
    .where(eq(timeEntriesTable.date, parsed.data.date));

  if (!entries.length) return res.json({ warnings: [] });

  type Warning = { type: string; message: string; severity: "warning" | "info" };
  const warnings: Warning[] = [];

  const sorted = [...entries].sort((a, b) => a.startTime.localeCompare(b.startTime));
  const totalHours = entries.reduce((s, e) => s + e.durationHours, 0);

  // 1. Total hours sanity check
  if (totalHours < 3) {
    warnings.push({ type: "low_hours", severity: "warning", message: `Only ${totalHours.toFixed(1)}h logged — is this a full day?` });
  } else if (totalHours > 11) {
    warnings.push({ type: "high_hours", severity: "warning", message: `${totalHours.toFixed(1)}h logged — that's more than a standard day. Did you double-log anything?` });
  }

  // 2. Overlapping time ranges
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (a.endTime > b.startTime) {
      warnings.push({
        type: "overlap",
        severity: "warning",
        message: `[${normalizeTicketId(a.ticketId)}] ${a.startTime}–${a.endTime} overlaps with [${normalizeTicketId(b.ticketId)}] ${b.startTime}–${b.endTime}`,
      });
    }
  }

  // 3. Large gaps between entries (> 45 min)
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    const lunch = Math.max(0, calcDuration(a.endTime > "13:00" ? a.endTime : "13:00", b.startTime < "14:00" ? b.startTime : "14:00"));
    const gap = calcDuration(a.endTime, b.startTime) - lunch;
    if (gap > 0.75) {
      warnings.push({
        type: "gap",
        severity: "info",
        message: `${Math.round(gap * 60)}-min gap between ${a.endTime} and ${b.startTime} — did you forget to log something?`,
      });
    }
  }

  // 4. Duplicate descriptions across different tickets
  const descMap = new Map<string, string>();
  for (const e of entries) {
    const desc = e.description.toLowerCase().trim();
    const ticket = normalizeTicketId(e.ticketId);
    const prev = descMap.get(desc);
    if (prev && prev !== ticket) {
      warnings.push({
        type: "duplicate_desc",
        severity: "warning",
        message: `Same description logged against ${prev} and ${ticket}: "${e.description}"`,
      });
    }
    descMap.set(desc, ticket);
  }

  // 5. Same normalized ticket logged multiple times (info, not error)
  const ticketCount = new Map<string, number>();
  for (const e of entries) {
    const t = normalizeTicketId(e.ticketId);
    ticketCount.set(t, (ticketCount.get(t) ?? 0) + 1);
  }
  for (const [ticket, count] of ticketCount) {
    if (count >= 3) {
      warnings.push({
        type: "many_entries",
        severity: "info",
        message: `${ticket} logged ${count} times — these will all sync to Basecamp separately`,
      });
    }
  }

  res.json({ warnings });
});

// ─────────────────────────────────────────────────────────
// Email helpers — shared between preview and submit-day
// ─────────────────────────────────────────────────────────

type EntryRow = { ticketId: string; description: string; startTime: string; endTime: string; durationHours: number };

/**
 * Builds a work log summary paragraph (max 2 sentences).
 * AI providers tried in order: Groq → Ollama → algorithmic fallback.
 * @param attempt 0 = first load; increment each time "Regenerate" is pressed
 */
async function generateSummaryParagraph(
  entries: EntryRow[],
  attempt = 0
): Promise<{ text: string; aiEnhanced: boolean }> {
  const sorted = [...entries].sort((a, b) => a.startTime.localeCompare(b.startTime));

  const logLines = sorted
    .map(e => `  ${e.startTime}–${e.endTime}  [${normalizeTicketId(e.ticketId)}] ${e.description}`)
    .join("\n");

  const prompt = `You are a professional software engineer writing a brief daily-log email summary.

Today's work log:
${logLines}

Rules:
- EXACTLY 1-2 sentences MAXIMUM — be tight
- Mirror what was actually logged — no invented details or embellishment
- Do NOT list ticket numbers (e.g. don't write "OMGXI-8646")
- First-person, professional, specific to the actual tasks
- Each regeneration attempt should vary the phrasing slightly
- Attempt number: ${attempt + 1}

Output ONLY the 1-2 sentence summary. Nothing else.`;

  // ── Groq ──────────────────────────────────────────────────────────────────
  const groqKey = await getCredential("groq.apiKey", "GROQ_API_KEY");
  if (groqKey) {
    try {
      const { default: Groq } = await import("groq-sdk") as any;
      const client = new Groq({ apiKey: groqKey, timeout: 10_000, maxRetries: 0 });
      const completion = await client.chat.completions.create({
        model: "openai/gpt-oss-20b",
        max_tokens: 300,
        temperature: 0.6 + (attempt % 3) * 0.1,
        reasoning_effort: "low",
        messages: [{ role: "user", content: prompt }],
      });
      const text: string = completion.choices?.[0]?.message?.content?.trim();
      if (text) return { text, aiEnhanced: true };
    } catch (err) {
      console.error("Groq summary-paragraph call failed:", err);
    }
  }

  // ── Ollama (local) ─────────────────────────────────────────────────────────
  try {
    for (const model of ["llama3.2", "llama3", "llama3.1", "mistral", "gemma2"]) {
      try {
        const r = await axios.post(
          "http://localhost:11434/api/generate",
          { model, prompt, stream: false, options: { temperature: 0.5 + (attempt % 3) * 0.1 } },
          { timeout: 20000 }
        );
        const text: string = r.data?.response?.trim();
        if (text) return { text, aiEnhanced: true };
      } catch (err) { if (!(err as { response?: unknown }).response) break; } // not running or hung: the other models would be too
    }
  } catch { /* Ollama not running */ }

  // ── Algorithmic fallback (≤2 sentences) ───────────────────────────────────
  const byTicket = new Map<string, { hours: number; descs: string[] }>();
  for (const e of sorted) {
    const key = normalizeTicketId(e.ticketId);
    const rec = byTicket.get(key) ?? { hours: 0, descs: [] };
    rec.hours += e.durationHours;
    rec.descs.push(e.description);
    byTicket.set(key, rec);
  }

  const ranked = [...byTicket.entries()].sort((a, b) => b[1].hours - a[1].hours);
  const totalHours = entries.reduce((s, e) => s + e.durationHours, 0).toFixed(1);

  const mainTask = (descs: string[]) => {
    const t = descs.slice().sort((a, b) => b.length - a.length)[0];
    return t.charAt(0).toUpperCase() + t.slice(1).replace(/\.$/, "");
  };

  const style = attempt % 3;
  let text: string;

  if (ranked.length === 1) {
    const [, { descs }] = ranked[0];
    const openers = [
      `${mainTask(descs)}.`,
      `Spent ${totalHours}h today: ${mainTask(descs).toLowerCase()}.`,
      `Main focus: ${mainTask(descs).toLowerCase()}.`,
    ];
    text = openers[style];
  } else {
    const [, { descs: pDescs }] = ranked[0];
    const secondaryList = ranked.slice(1).map(([, v]) => v.descs[0].toLowerCase()).join("; ");
    const styles = [
      `${mainTask(pDescs)}. Also: ${secondaryList}.`,
      `Spent ${totalHours}h today — primarily ${mainTask(pDescs).toLowerCase()}, plus ${secondaryList}.`,
      `Main activity: ${mainTask(pDescs).toLowerCase()}. Additionally: ${secondaryList}.`,
    ];
    text = styles[style];
  }

  return { text, aiEnhanced: false };
}

/**
 * Assembles the complete email content from entries + settings.
 * Returns clean plain-text body with aligned table-style log lines.
 */
async function buildEmailContent(
  entries: EntryRow[],
  date: string,
  summaryText?: string
): Promise<{ subject: string; body: string; fromEmail: string; toEmails: string; ccEmails: string }> {
  const gmailUser = (await getCredential("gmail.user", "GMAIL_USER")) ?? "";
  const greeting = await getSetting("emailGreeting", "AOA Sir,");
  const signature = await getSetting("emailSignature", "");
  const toEmails = await getSetting("emailRecipients", process.env.EMAIL_RECIPIENTS ?? "");
  const ccEmails = await getSetting("emailCc", "");

  const paragraph = summaryText ?? (await generateSummaryParagraph(entries)).text;

  const sorted = [...entries].sort((a, b) => a.startTime.localeCompare(b.startTime));

  // Plain log lines: "09:13 09:52 OMGXI-9507 – Description text"
  const logLines = sorted.map(e =>
    `${e.startTime} ${e.endTime} ${normalizeTicketId(e.ticketId)} – ${e.description.replace(/\s+/g, " ")}`
  );

  const body = [
    greeting,
    "",
    paragraph,
    "",
    formatDateShort(date),
    "",
    ...logLines,
    "",
    "",
    signature,
  ].join("\n");

  const subject = `Daily Work Log – ${formatDateShort(date)}`;

  return { subject, body, fromEmail: gmailUser, toEmails, ccEmails };
}

// ─────────────────────────────────────────────────────────
// POST /api/entries/generate-email-preview
// ─────────────────────────────────────────────────────────
router.post("/generate-email-preview", async (req, res) => {
  const schema = z.object({
    date: z.string(),
    attempt: z.number().optional().default(0),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid input" });

  const entries = await db
    .select()
    .from(timeEntriesTable)
    .where(eq(timeEntriesTable.date, parsed.data.date));

  if (entries.length === 0) return res.status(400).json({ error: "No entries for this date" });

  try {
    const { text: summaryText, aiEnhanced } = await generateSummaryParagraph(entries, parsed.data.attempt);
    const { subject, body, fromEmail, toEmails, ccEmails } = await buildEmailContent(entries, parsed.data.date, summaryText);
    res.json({ ...({ subject, body, fromEmail, toEmails, ccEmails, aiEnhanced }), alreadySentAt: (await getSetting(`emailSent:${parsed.data.date}`)) || null });
  } catch (err: unknown) {
    res.status(500).json({ error: err instanceof Error ? err.message : "Failed to generate preview" });
  }
});

// POST /api/entries/email-html: what the edited text will look like when sent.
router.post("/email-html", async (req, res) => {
  const parsed = z.object({ body: z.string().max(100_000) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid input" });
  res.json({ html: emailHtml(parsed.data.body, (await getCredential("jira.baseUrl", "JIRA_BASE_URL")) ?? "") });
});

// ─────────────────────────────────────────────────────────
// POST /api/entries/submit-day
// ─────────────────────────────────────────────────────────
// Dates being dispatched right now: a second click or window must wait.
const dispatching = new Set<string>();

async function putSetting(key: string, value: string): Promise<void> {
  await db.insert(settingsTable).values({ key, value })
    .onConflictDoUpdate({ target: settingsTable.key, set: { value } });
}

router.post("/submit-day", async (req, res) => {
  const date = String(req.body?.date ?? "");
  if (dispatching.has(date)) return res.status(409).json({ error: "This day is already being dispatched" });
  dispatching.add(date);
  let release = () => {};
  try {
    if (!req.body?.dryRun) {
      const day = await db.select().from(timeEntriesTable).where(eq(timeEntriesTable.date, date));
      if (day.some((e: { id: number }) => isEditing(e.id))) {
        return res.status(409).json({ error: "An entry of this day is still being saved. Try again in a moment." });
      }
      release = hold(day.map((e: { id: number }) => e.id));
    }
    await submitDay(req, res);
  } catch (err) {
    req.log.error(err);
    if (!res.headersSent) res.status(500).json({ error: "Dispatch failed" });
  } finally {
    release();
    dispatching.delete(date);
  }
});

async function submitDay(req: Request, res: Response) {
  const schema = z.object({
    date: z.string(),
    sendEmail: z.boolean().optional().default(true),
    pushToBasecamp: z.boolean().optional().default(true),
    emailBody: z.string().optional(),
    emailSubject: z.string().optional(),
    resendEmail: z.boolean().optional().default(false),
    entryIds: z.array(z.number().int()).optional(),
    // Report which to-do each entry would go to, without writing anything.
    dryRun: z.boolean().optional().default(false),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid input" });

  const { date, resendEmail, pushToBasecamp, entryIds, dryRun, emailBody: previewBody, emailSubject: previewSubject } = parsed.data;
  const sendEmail = parsed.data.sendEmail && !dryRun;
  const dayEntries = await db.select().from(timeEntriesTable).where(eq(timeEntriesTable.date, date));
  const entries = entryIds ? dayEntries.filter((e: { id: number }) => entryIds.includes(e.id)) : dayEntries;
  // An empty log must never be mailed or mark the day as sent.
  if (!entries.length) return res.status(400).json({ error: "No entries for this date" });

  const result: {
    emailSent: boolean;
    emailError?: string;
    basecampPushed: number;
    basecampErrors: string[];
    basecampNotes: string[];
    basecampSkipped: string[];
    totalEntries: number;
    plan: { entryId: number; date: string; ticketId: string; hours: number; todo: "existing" | "new" | "logged"; assign: boolean }[];
  } = {
    emailSent: false,
    basecampPushed: 0,
    basecampErrors: [],
    basecampNotes: [],
    basecampSkipped: [],
    totalEntries: entries.length,
    plan: [],
  };

  // ─── EMAIL ─────────────────────────────────────────────
  const sentAt = await getSetting(`emailSent:${date}`);
  if (sendEmail && sentAt && !resendEmail) {
    result.emailError = `Not sent again: this day's email already went out on ${new Date(sentAt).toLocaleString()}`;
  } else if (sendEmail) {
    try {
      const gmailUser = await getCredential("gmail.user", "GMAIL_USER");
      const gmailPass = await getCredential("gmail.password", "GMAIL_APP_PASSWORD");
      if (!gmailUser || !gmailPass) throw new Error("Email not configured (missing Gmail credentials — configure in Settings → Services)");

      let plainBody: string;
      let subject: string;
      let toEmails: string;
      let ccEmails: string;

      if (previewBody && previewSubject) {
        plainBody = previewBody;
        subject = previewSubject;
        toEmails = await getSetting("emailRecipients", process.env["EMAIL_RECIPIENTS"] ?? "");
        ccEmails = await getSetting("emailCc", "");
      } else {
        const built = await buildEmailContent(entries, date);
        plainBody = built.body;
        subject = built.subject;
        toEmails = built.toEmails;
        ccEmails = built.ccEmails;
      }

      if (!toEmails) throw new Error("No email recipients configured");

      const { address: smtpIp } = await dnsLookup("smtp.gmail.com", 4);
      const transporter = nodemailer.createTransport({
        host: smtpIp,
        port: 465,
        secure: true,
        auth: { user: gmailUser.trim(), pass: gmailPass.trim() },
        tls: { servername: "smtp.gmail.com" },
        connectionTimeout: 15_000,
        socketTimeout: 30_000,
      });

      const mailOptions: nodemailer.SendMailOptions = {
        from: gmailUser,
        to: toEmails,
        subject,
        text: plainBody,
        html: emailHtml(plainBody, (await getCredential("jira.baseUrl", "JIRA_BASE_URL")) ?? ""),
      };

      if (ccEmails?.trim()) {
        mailOptions.cc = ccEmails;
      }

      // Recorded first: if the reply is lost or the app quits, Gmail may still
      // have sent it, and only a deliberate tick should send it again.
      await putSetting(`emailSent:${date}`, new Date().toISOString());
      try {
        await transporter.sendMail(mailOptions);
      } catch (err) {
        if (!definitelyNotSent(err)) {
          throw new Error(`The email may or may not have been sent (${err instanceof Error ? err.message : "no reply"}). Check your Sent folder.`);
        }
        await putSetting(`emailSent:${date}`, sentAt);
        throw err;
      }
      result.emailSent = true;
    } catch (err: unknown) {
      result.emailError = err instanceof Error ? err.message : "Unknown email error";
    }
  }

  // ─── BASECAMP ──────────────────────────────────────────
  if (pushToBasecamp) {
    const token = await getCredential("basecamp.apiToken", "BASECAMP_API_TOKEN");
    const userId = await getCredential("basecamp.userId", "BASECAMP_USER_ID");
    const jiraEmail = await getCredential("jira.userEmail", "JIRA_USER_EMAIL");

    const defaultSprintListIds = [
      "32108375", "32108374", "32100581", "32098764",
      "32092724", "32092723",
    ];
    const defaultPermanentListIds = ["31853918"];

    const [storedSprintRaw, storedPermanentRaw] = await Promise.all([
      getSetting("basecampTodoListIds"),
      getSetting("basecampPermanentListIds"),
    ]);

    const sprintListIds: string[] = storedSprintRaw
      ? (() => { try { return JSON.parse(storedSprintRaw); } catch { return defaultSprintListIds; } })()
      : defaultSprintListIds;
    const permanentListIds: string[] = storedPermanentRaw
      ? (() => { try { return JSON.parse(storedPermanentRaw); } catch { return defaultPermanentListIds; } })()
      : defaultPermanentListIds;

    const configuredListIds: string[] = [
      ...new Set([...sprintListIds, ...permanentListIds]),
    ];
    const sortedListIds = [...configuredListIds].sort((a, b) => parseInt(b) - parseInt(a));

    if (!token || !userId) {
      result.basecampErrors.push("Basecamp credentials not configured");
    } else {
      const auth = { username: token, password: "X" };

      /**
       * Fetches and caches a sprint list's todos. Returns todos array.
       */
      async function fetchSprintListTodos(listId: string): Promise<Array<{ listId: string; todoId: string; content: string; assigneeId: string | null }>> {
        const cached = getCachedSprintList(listId);
        if (cached) return cached.todos;

        const url = `https://jintech.basecamphq.com/todo_lists/${listId}/todo_items.xml`;
        const r = await axios.get(url, { auth, responseType: "text" });
        const todoBlocks = [...r.data.matchAll(/<todo-item>([\s\S]*?)<\/todo-item>/g)];
        const todos = todoBlocks.flatMap(block => {
          const idMatch = block[1].match(/<id[^>]*>(\d+)<\/id>/);
          const contentMatch = block[1].match(/<content>([\s\S]*?)<\/content>/);
          // Basecamp renders this as e.g. <responsible-party-id type="integer">123</responsible-party-id>
          // or <responsible-party-id type="integer" nil="true"></responsible-party-id> when unassigned.
          const assigneeMatch = block[1].match(/<responsible-party-id[^>]*>(\d+)<\/responsible-party-id>/);
          if (idMatch && contentMatch) {
            return [{ listId, todoId: idMatch[1], content: contentMatch[1], assigneeId: assigneeMatch?.[1] ?? null }];
          }
          return [];
        });

        // Also cache the list name for findSprintListIdForType
        const nameMatch = r.data.match(/<name>([\s\S]*?)<\/name>/);
        setCachedSprintList(listId, { todos, name: nameMatch?.[1] ?? "", expiresAt: 0 });
        return todos;
      }

      /**
       * Searches all sprint lists for a todo matching the ticket number.
       * Uses cache to avoid redundant HTTP calls.
       */
      async function findTodoInLatestSprint(ticketNumber: string): Promise<{ listId: string; todoId: string; assigneeId: string | null; content: string } | null> {
        const matches: { listId: string; todoId: string; assigneeId: string | null; content: string }[] = [];

        const unread: string[] = [];
        for (const listId of sortedListIds) {
          try {
            const todos = await fetchSprintListTodos(listId);
            // "AA-2 - regression from AA-1" is AA-2's to-do, not AA-1's.
            const match = todos.find(t => namesTicket(t.content ?? "", ticketNumber) && (!/-\d+$/.test(ticketNumber) || ownTitle(t.content ?? "", ticketNumber)));
            if (match) matches.push({ listId, todoId: match.todoId, assigneeId: match.assigneeId, content: match.content });
          } catch (err) {
            // A deleted list (404) holds nothing; any other failure hides todos.
            if ((err as { response?: { status?: number } })?.response?.status !== 404) unread.push(listId);
          }
        }

        if (matches.length === 0 && unread.length) {
          throw new Error(`could not read to-do list ${unread.join(", ")}, so no new to-do was created. Try again, or remove that list in Settings`);
        }
        if (matches.length === 0) return null;
        return matches.sort((a, b) => parseInt(b.listId) - parseInt(a.listId))[0];
      }

      // Basecamp reports <responsible-party-id>, but only accepts <responsible-party>.
      const assignment = `<responsible-party>${userId}</responsible-party><notify type="boolean">false</notify>`;

      /** Assigns an existing todo item to the current user — only called when it's unassigned. */
      async function assignTodoToUser(todoId: string, content: string): Promise<boolean> {
        try {
          // `content` comes from Basecamp's XML, so it is already escaped.
          await axios.put(
            `https://jintech.basecamphq.com/todo_items/${todoId}.xml`,
            `<todo-item><content>${content}</content>${assignment}</todo-item>`,
            { auth, headers: { "Content-Type": "application/xml" } }
          );
          return true;
        } catch (err: unknown) {
          req.log.warn({ err: err instanceof Error ? err.message : err, todoId }, "Failed to assign existing Basecamp todo to user");
          return false;
        }
      }

      const ownTickets = new Map<string, boolean | undefined>();

      /** Is, or ever was, assigned to me in Jira. Undefined when Jira can't say. */
      async function isMyTicket(ticketKey: string): Promise<boolean | undefined> {
        if (!ownTickets.has(ticketKey)) {
          const [rawBaseUrl, email, jiraToken] = await Promise.all([
            getCredential("jira.baseUrl", "JIRA_BASE_URL"),
            getCredential("jira.userEmail", "JIRA_USER_EMAIL"),
            getCredential("jira.apiToken", "JIRA_API_TOKEN"),
          ]);
          let mine: boolean | undefined;
          if (rawBaseUrl && email && jiraToken) {
            try {
              const r = await axios.get(`${rawBaseUrl.replace(/\/$/, "")}/rest/api/3/search/jql`, {
                params: { jql: `key = "${ticketKey}" AND assignee WAS currentUser()`, fields: "key" },
                auth: { username: email, password: jiraToken },
              });
              mine = r.data.issues.length > 0;
            } catch (err) {
              req.log.warn({ err: err instanceof Error ? err.message : err, ticketKey }, "Jira ownership check failed");
            }
          }
          ownTickets.set(ticketKey, mine);
        }
        return ownTickets.get(ticketKey);
      }

      async function getJiraTicketInfo(ticketKey: string): Promise<{
        isMine: boolean;
        summary: string;
        issueType: string;
        labels: string[];
        sprintName: string;
        error?: string;
        unknown?: boolean;
      }> {
        const [rawBaseUrl, email, jiraToken] = await Promise.all([
          getCredential("jira.baseUrl", "JIRA_BASE_URL"),
          getCredential("jira.userEmail", "JIRA_USER_EMAIL"),
          getCredential("jira.apiToken", "JIRA_API_TOKEN"),
        ]);
        const baseUrl = rawBaseUrl?.replace(/\/$/, "");
        if (!baseUrl || !email || !jiraToken) {
          return { isMine: false, summary: "", issueType: "Task", labels: [], sprintName: "", error: "Jira not configured — add credentials in Settings → Services" };
        }

        try {
          const authHeader = Buffer.from(`${email}:${jiraToken}`).toString("base64");
          // Fetch assignee, summary, issuetype, labels, and sprint custom field
          const r = await axios.get(
            `${baseUrl}/rest/api/3/issue/${ticketKey}?fields=assignee,summary,issuetype,labels,customfield_10006,customfield_10020`,
            { headers: { Authorization: `Basic ${authHeader}`, Accept: "application/json" } }
          );
          const assigneeEmail: string = r.data.fields?.assignee?.emailAddress || "";
          const summary: string = r.data.fields?.summary || "";
          const issueType: string = r.data.fields?.issuetype?.name || "Task";
          const labels: string[] = r.data.fields?.labels || [];
          const sprint = sprintName(r.data.fields ?? {});
          return { isMine: assigneeEmail.toLowerCase() === email.toLowerCase(), summary, issueType, labels, sprintName: sprint };
        } catch (err: any) {
          const msg: string = err?.response?.data?.errorMessages?.[0] || err?.response?.data?.message || err?.message || "Jira API error";
          return { isMine: false, summary: "", issueType: "Task", labels: [], sprintName: "", error: msg, unknown: err?.response?.status === 404 };
        }
      }

      /**
       * Resolves the names of all configured sprint lists (recent ones first).
       * Returns [{id, name}] sorted descending by list ID.
       */
      async function fetchListName(listId: string): Promise<string> {
        const cached = getCachedSprintList(listId);
        if (cached?.name) return cached.name;

        try {
          const r = await axios.get(
            `https://jintech.basecamphq.com/todo_lists/${listId}.xml`,
            { auth, responseType: "text" }
          );
          const nameMatch = String(r.data).match(/<name>([\s\S]*?)<\/name>/);
          const name = nameMatch?.[1]?.trim() ?? "";
          // Merge name into existing cache entry if present, otherwise seed it
          const existing = getCachedSprintList(listId);
          // Never cache a list without its todos: it would look empty.
          if (existing) setCachedSprintList(listId, { ...existing, name });
          return name;
        } catch {
          return "";
        }
      }

      async function getRecentListNames(): Promise<{ id: string; name: string }[]> {
        const recentIds = sortedListIds.slice(0, 8);
        const settled = await Promise.allSettled(
          recentIds.map(async listId => {
            const name = await fetchListName(listId);
            return { id: listId, name };
          })
        );
        return settled
          .filter((s): s is PromiseFulfilledResult<{ id: string; name: string }> => s.status === "fulfilled")
          .map(s => s.value)
          .filter(l => l.name)
          .sort((a, b) => parseInt(b.id) - parseInt(a.id));
      }

      /**
       * Tries to find a Basecamp sprint list matching the sprint name from Jira labels
       * or the Jira sprint custom field. Falls back to latest Bug/Task list by type.
       *
       * Sprint matching strategy (in order):
       *  1. Jira sprint field name (e.g. "Sprint 45") — look for Basecamp list containing that name
       *  2. Jira labels (e.g. "sprint-45", "Sprint45") — extract number, match list
       *  3. Fallback: latest list whose name matches bug/task type
       */
      async function findTargetSprintList(
        sprintName: string,
        labels: string[],
        isBug: boolean
      ): Promise<string> {
        try {
          const all = await getRecentListNames();
          // Sprint lists only when there are any: a permanent list such as office admin is no place for a ticket.
          const sprinty = all.filter(l => /^s\d+/i.test(l.name));
          const lists = sprinty.length ? sprinty : all;

          // 1. Try matching Jira sprint name directly against list names
          if (sprintName) {
            // Extract sprint number from name like "Sprint 45", "SPRINT_45", etc.
            const sprintNumMatch = sprintName.match(/\d+/);
            if (sprintNumMatch) {
              const sprintNum = sprintNumMatch[0];
              const byNum = lists.filter(l => l.name.includes(sprintNum));
              const filtered = byNum.filter(l => isBug ? /bug/i.test(l.name) : !/bug/i.test(l.name));
              if (filtered.length > 0) return filtered[0].id;
              if (byNum.length > 0) return byNum[0].id;
            }
            // Also try substring match of the full sprint name
            const byName = lists.filter(l =>
              l.name.toLowerCase().includes(sprintName.toLowerCase()) ||
              sprintName.toLowerCase().includes(l.name.toLowerCase())
            );
            if (byName.length > 0) return byName[0].id;
          }

          // 2. Try Jira labels — look for sprint-like labels ("Sprint-45", "sprint45", "S45")
          for (const label of labels) {
            const numMatch = label.match(/\d+/);
            if (numMatch && /sprint/i.test(label)) {
              const sprintNum = numMatch[0];
              const byNum = lists.filter(l => l.name.includes(sprintNum));
              const filtered = byNum.filter(l => isBug ? /bug/i.test(l.name) : !/bug/i.test(l.name));
              if (filtered.length > 0) return filtered[0].id;
              if (byNum.length > 0) return byNum[0].id;
            }
          }

          // 3. Fallback: latest list matching bug/task type
          const matched = lists.filter(l => isBug ? /bug/i.test(l.name) : !/bug/i.test(l.name));
          if (matched.length > 0) return matched[0].id;
        } catch { /* fall through */ }
        return sortedListIds[0];
      }

      async function createTodoInList(listId: string, content: string, assignToUser: boolean): Promise<string | null> {
        const responsibleParty = assignToUser ? assignment : "";
        const xmlBody = `<todo-item><content>${escapeXml(content)}</content>${responsibleParty}</todo-item>`;

        try {
          const r = await axios.post(
            `https://jintech.basecamphq.com/todo_lists/${listId}/todo_items.xml`,
            xmlBody,
            { auth, headers: { "Content-Type": "application/xml" } }
          );
          if (r.status === 201) {
            // Primary: parse id from response body
            const bodyMatch = String(r.data).match(/<id[^>]*>(\d+)<\/id>/);
            // Fallback: extract id from Location header e.g. /todo_items/12345678.xml
            const locationMatch = String(r.headers?.location ?? "").match(/\/(\d+)(?:\.\w+)?$/);
            const newTodoId = bodyMatch?.[1] ?? locationMatch?.[1] ?? null;
            // Append to the existing cache entry instead of dropping it — a second
            // entry against this same freshly-created todo (common when splitting
            // time on one ticket across the day) can then find it without an
            // extra Basecamp round trip.
            const existing = getCachedSprintList(listId);
            if (existing && newTodoId) {
              setCachedSprintList(listId, {
                ...existing,
                todos: [...existing.todos, {
                  listId, todoId: newTodoId, content: escapeXml(content),
                  assigneeId: assignToUser ? (userId ?? null) : null,
                }],
              });
            } else {
              sprintListCache.delete(listId);
            }
            return newTodoId;
          }
          return null;
        } catch {
          sprintListCache.delete(listId);
          return null;
        }
      }

      async function logTimeOnTodo(todoId: string, hours: number, description: string): Promise<{ id: string } | { rejected: boolean }> {
        const xmlData = `<time-entry>
          <date>${date}</date>
          <hours>${hours.toFixed(2)}</hours>
          <description>${escapeXml(description)}</description>
          <person-id>${userId}</person-id>
        </time-entry>`;

        try {
          const r = await axios.post(
            `https://jintech.basecamphq.com/todo_items/${todoId}/time_entries.xml`,
            xmlData,
            { auth, headers: { "Content-Type": "application/xml" } }
          );
          if (r.status === 201) {
            // Primary: parse id from response body. Fallback: Location header
            // e.g. /time_entries/12345678.xml — Basecamp doesn't always echo
            // the id in the body. Without this fallback we'd store the
            // literal string "synced" instead of a real id, and later
            // edit/delete cleanup would DELETE .../time_entries/synced.xml —
            // a 404 that gets treated as "already gone," silently leaving
            // the real entry behind while the app forgets about it (the
            // actual cause of the duplicate-entries bug this was fixing).
            const bodyMatch = String(r.data).match(/<id[^>]*>(\d+)<\/id>/);
            const locationMatch = String(r.headers?.location ?? "").match(/\/(\d+)(?:\.\w+)?$/);
            const id = bodyMatch?.[1] ?? locationMatch?.[1];
            return id ? { id } : { rejected: false };
          }
          return { rejected: false };
        } catch (err) {
          return { rejected: definitelyRejected(err) };
        }
      }

      /** The id of this entry on the todo if an earlier attempt did create it. Throws if unreadable. */
      async function findLogged(todoId: string, entry: { durationHours: number; description: string }): Promise<string | undefined> {
        const r = await axios.get(`https://jintech.basecamphq.com/todo_items/${todoId}/time_entries.xml`, { auth, responseType: "text" })
          .catch(err => {
            if (err?.response?.status === 404) return { data: "" }; // todo is gone, so is its time
            throw err;
          });
        const claimed = await db.select().from(timeEntriesTable).where(eq(timeEntriesTable.date, date));
        return findRemoteCopy(
          parseBasecampTimeEntriesXml(String(r.data), userId!), entry, date,
          new Set(claimed.map((c: { basecampTimeEntryId: string | null }) => c.basecampTimeEntryId ?? "")),
        )?.id;
      }

      async function markSynced(entryId: number, timeEntryId: string) {
        await db.update(timeEntriesTable)
          .set({ basecampSynced: true, basecampTimeEntryId: timeEntryId })
          .where(eq(timeEntriesTable.id, entryId));
        await db.delete(settingsTable).where(eq(settingsTable.key, `bcPending:${entryId}`));
        result.basecampPushed++;
      }

      /** The TL's to-do for general work in the day's sprint. Theirs to create, never ours. */
      async function findManagementTodo(wanted: SprintItem) {
        const sprint = sprintAt(await sprintCalendar(date), date);
        if (!sprint) throw new Error(`no sprint covers ${date}`);
        for (const listId of sortedListIds) {
          if (!new RegExp(`^s${sprint} Sprint Tasks`, "i").test((await fetchListName(listId)) ?? "")) continue;
          const item = (await fetchSprintListTodos(listId)).find(t => isManagementItem(t.content, wanted));
          if (item) return { ...item, listId };
        }
        throw new Error(`no "${wanted.name}" to-do in s${sprint} Sprint Tasks: ask your TL, or add that list in Settings`);
      }

      for (const entry of entries) {
        if (entry.basecampSynced) continue;

        const normalizedTicketId = normalizeTicketId(entry.ticketId);
        const ticketMatch = normalizedTicketId.match(/[A-Z]+-\d+/);
        if (!ticketMatch) {
          result.basecampErrors.push(`Could not parse ticket number from: ${entry.ticketId}`);
          continue;
        }
        const ticketNumber = asJiraKey(ticketMatch[0]);

        const planned = (todo: "existing" | "new" | "logged", assign = false) =>
          result.plan.push({ entryId: entry.id, date, ticketId: ticketNumber, hours: entry.durationHours, todo, assign });
        try {
          // An earlier attempt whose outcome is unknown: look before posting again.
          const pendingTodo = await getSetting(`bcPending:${entry.id}`);
          if (pendingTodo) {
            const existing = await findLogged(pendingTodo, entry);
            if (existing) {
              if (dryRun) planned("logged");
              else await markSynced(entry.id, existing);
              continue;
            }
          }

          const general = sprintItem(ticketNumber);
          let todo = general ? await findManagementTodo(general) : await findTodoInLatestSprint(ticketNumber);
          // The list is cached: one made since, or by a lost reply, must not be made again.
          if (!todo && !general && !dryRun) {
            for (const listId of sortedListIds) sprintListCache.delete(listId);
            todo = await findTodoInLatestSprint(ticketNumber);
          }
          // Only my own tickets: reviewing or discussing one doesn't make it mine,
          // and the team's Sprint management item is nobody's to claim.
          const mine = !general && !todo?.assigneeId && await isMyTicket(ticketNumber);
          if (mine === undefined) {
            result.basecampErrors.push(`Couldn't ask Jira whether ${ticketNumber} is yours, so its to-do stays unassigned`);
          }
          // A mistyped ticket must not become a to-do in the team's list.
          if (!todo && !general && (await getJiraTicketInfo(ticketNumber)).unknown) {
            result.basecampErrors.push(`Jira has no ticket ${ticketNumber} that you can see: nothing was created or logged. Correct the entry, or add its to-do in Basecamp first.`);
            continue;
          }
          if (dryRun) {
            planned(todo ? "existing" : "new", !!mine);
            continue;
          }

          if (!todo) {
            const { summary: ticketSummary, issueType, labels, sprintName, error: jiraError } =
              await getJiraTicketInfo(ticketNumber);

            if (jiraError) {
              result.basecampErrors.push(`Jira fetch failed for ${ticketNumber}: ${jiraError}`);
            }

            // Always auto-create the Basecamp todo — ticket may have been assigned to
            // the user at an earlier point even if reassigned since then.
            const jiraBase = (await getCredential("jira.baseUrl", "JIRA_BASE_URL"))?.replace(/\/$/, "");
            let todoContent: string;
            if (jiraBase && ticketSummary) {
              todoContent = `${jiraBase}/browse/${ticketNumber} - ${ticketSummary.slice(0, 100)}`;
            } else {
              todoContent = `${ticketNumber} - ${entry.description.slice(0, 150)}`;
            }

            const isBug = /bug/i.test(issueType);
            // Pick sprint list: prefer Jira sprint field / labels, fallback to bug/task latest
            const targetListId = await findTargetSprintList(sprintName, labels, isBug);
            let newTodoId = await createTodoInList(targetListId, todoContent, !!mine);

            if (!newTodoId) {
              // Location header and body both failed — re-fetch the list to find the newly created todo
              const refetchedTodo = await findTodoInLatestSprint(ticketNumber);
              if (refetchedTodo) {
                newTodoId = refetchedTodo.todoId;
              }
            }

            if (newTodoId) {
              // Already assigned to the user via createTodoInList's assignToUser=true.
              todo = { listId: targetListId, todoId: newTodoId, assigneeId: mine ? userId : null, content: escapeXml(todoContent) };
              const listName = await fetchListName(targetListId);
              const listLabel = listName ? `"${listName}"` : `list ${targetListId}`;
              result.basecampNotes.push(`Auto-created todo for ${ticketNumber} in ${listLabel}`);
            } else {
              result.basecampErrors.push(`Failed to create todo for ${ticketNumber} in list ${targetListId}`);
              continue;
            }
          } else if (!todo.assigneeId && mine) {
            // Reusing a todo that already existed but was never assigned (e.g. created
            // before this feature existed, or by a Jira sync) — claim it, don't leave
            // logged time sitting on a todo that shows "Assigned to Anyone".
            if (!(await assignTodoToUser(todo.todoId, todo.content))) {
              result.basecampErrors.push(`Couldn't assign the ${ticketNumber} to-do to you`);
            }
          }

          // Recorded before the request, so a crash or timeout can't lose the fact.
          await putSetting(`bcPending:${entry.id}`, todo.todoId);
          const logged = await logTimeOnTodo(todo.todoId, entry.durationHours, entry.description);

          if ("id" in logged) {
            await markSynced(entry.id, logged.id);
          } else if (logged.rejected) {
            await db.delete(settingsTable).where(eq(settingsTable.key, `bcPending:${entry.id}`));
            result.basecampErrors.push(`Basecamp rejected the time entry for ${ticketNumber}`);
          } else {
            result.basecampErrors.push(`No confirmation for ${ticketNumber}: the next dispatch will check Basecamp before posting again`);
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
}

export default router;
