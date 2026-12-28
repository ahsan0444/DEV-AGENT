import { sqliteTable, integer, text, real, index } from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

// Mirrors ../pg/entries.ts field-for-field for the packaged (Electron) SQLite
// build — see lib/db/src/index.ts for how the dialect is selected. Keep the
// column set and names in lockstep with the Postgres variant; route code is
// written against the inferred TS shape, not either dialect's table builder.
export const timeEntriesTable = sqliteTable("time_entries", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  date: text("date").notNull(),
  startTime: text("start_time").notNull(),
  endTime: text("end_time").notNull(),
  ticketId: text("ticket_id").notNull(),
  description: text("description").notNull(),
  durationHours: real("duration_hours").notNull(),
  basecampSynced: integer("basecamp_synced", { mode: "boolean" }).notNull().default(false),
  basecampTimeEntryId: text("basecamp_time_entry_id"),
  spunmeterRef: text("spunmeter_ref"),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
}, (t) => [
  index("idx_time_entries_date").on(t.date),
]);

export const insertTimeEntrySchema = createInsertSchema(timeEntriesTable).omit({
  id: true,
  createdAt: true,
  basecampSynced: true,
  spunmeterRef: true,
});

export type InsertTimeEntry = z.infer<typeof insertTimeEntrySchema>;
export type TimeEntry = typeof timeEntriesTable.$inferSelect;
