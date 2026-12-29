/**
 * routes/analytics.ts
 *
 * Workload analytics — all computed from the local DB, no external API calls.
 *
 * GET /api/analytics?range=week|month&date=YYYY-MM-DD
 *   Returns aggregated time data for the week/month containing `date`.
 */

import { asJiraKey } from "../lib/sprint";
import { Router } from "express";
import { db, timeEntriesTable } from "@workspace/db";
import { and, gte, lte } from "drizzle-orm";
import { z } from "zod/v4";
import { dateRange } from "../lib/time.js";

const router = Router();

function normalizeTicket(raw: string): string {
  return asJiraKey(raw.trim().toUpperCase().replace(/\s*-\s*/, "-"));
}

router.get("/", async (req, res) => {
  const schema = z.object({
    range: z.enum(["week", "month"]).default("week"),
    date: z.string().default(new Date().toISOString().slice(0, 10)),
  });
  const parsed = schema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: "Invalid query params" });

  const { range, date } = parsed.data;

  if (Number.isNaN(Date.parse(date))) return res.status(400).json({ error: "Invalid date" });
  const { startDate, endDate } = dateRange(range === "week" ? "week" : "month", date);

  try {
    const entries = await db
      .select()
      .from(timeEntriesTable)
      .where(and(gte(timeEntriesTable.date, startDate), lte(timeEntriesTable.date, endDate)));

    if (!entries.length) {
      return res.json({
        range, startDate, endDate,
        totalHours: 0,
        byTicket: [],
        byDay: [],
        byHour: [],
      });
    }

    // ── Time by ticket ──────────────────────────────────────────────────────
    const ticketMap = new Map<string, number>();
    for (const e of entries) {
      const key = normalizeTicket(e.ticketId);
      ticketMap.set(key, (ticketMap.get(key) ?? 0) + e.durationHours);
    }
    const byTicket = [...ticketMap.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([ticket, hours]) => ({ ticket, hours: parseFloat(hours.toFixed(2)) }));

    // ── Hours per day ────────────────────────────────────────────────────────
    const dayMap = new Map<string, number>();
    for (const e of entries) {
      dayMap.set(e.date, (dayMap.get(e.date) ?? 0) + e.durationHours);
    }
    // Fill in all days in range (even zero-hour days)
    const byDay: Array<{ date: string; hours: number }> = [];
    const cursor = new Date(startDate);
    const endD = new Date(endDate);
    while (cursor <= endD) {
      const ds = cursor.toISOString().slice(0, 10);
      byDay.push({ date: ds, hours: parseFloat((dayMap.get(ds) ?? 0).toFixed(2)) });
      cursor.setUTCDate(cursor.getUTCDate() + 1); // UTC, or a clock change repeats a day
    }

    // ── Busiest hours heatmap (0–23) ─────────────────────────────────────────
    const hourMap = new Map<number, number>();
    for (const e of entries) {
      const startHour = parseInt(e.startTime.split(":")[0]);
      const [endHour, endMinute] = e.endTime.split(":").map(Number);
      // 09:00–10:00 is the 9 o'clock hour only.
      for (let h = startHour; h * 60 < endHour * 60 + endMinute; h++) {
        hourMap.set(h, (hourMap.get(h) ?? 0) + 1);
      }
    }
    const byHour = Array.from({ length: 24 }, (_, h) => ({
      hour: h,
      count: hourMap.get(h) ?? 0,
    }));

    const totalHours = parseFloat(entries.reduce((s, e) => s + e.durationHours, 0).toFixed(2));

    res.json({ range, startDate, endDate, totalHours, byTicket, byDay, byHour });
  } catch (err) {
    req.log.error(err);
    res.status(500).json({ error: "Failed to compute analytics" });
  }
});

export default router;
