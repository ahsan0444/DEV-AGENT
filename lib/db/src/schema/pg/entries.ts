import { pgTable, serial, text, boolean, timestamp, real, index } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const timeEntriesTable = pgTable("time_entries", {
  id: serial("id").primaryKey(),
  date: text("date").notNull(),
  startTime: text("start_time").notNull(),
  endTime: text("end_time").notNull(),
  ticketId: text("ticket_id").notNull(),
  description: text("description").notNull(),
  durationHours: real("duration_hours").notNull(),
  basecampSynced: boolean("basecamp_synced").notNull().default(false),
  basecampTimeEntryId: text("basecamp_time_entry_id"),
  spunmeterRef: text("spunmeter_ref"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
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
