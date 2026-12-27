import { test } from "node:test";
import assert from "node:assert/strict";
import { spanError, dateRange } from "../src/lib/time.ts";

const at = (startTime: string, endTime: string, date = "2026-12-01") => ({ date, startTime, endTime });

test("rejects bad spans, allows touching ones", () => {
  const others = [at("09:00", "10:00")];
  assert.equal(spanError(at("10:00", "11:00"), others), null);
  assert.equal(spanError(at("09:30", "09:45", "2026-12-02"), others), null);
  assert.match(spanError(at("09:30", "10:30"), others)!, /Overlaps/);
  assert.match(spanError(at("11:00", "10:00"), [])!, /after/);
  assert.match(spanError(at("9am", "10:00"), [])!, /HH:MM/);
  assert.match(spanError(at("09:00", "24:10"), [])!, /HH:MM/);
  assert.match(spanError(at("09:00", "10:00", "2026-02-30"), [])!, /date/);
});

test("month and week ranges keep their last day", () => {
  assert.deepEqual(dateRange("month", "2026-12-15"), { startDate: "2026-12-01", endDate: "2026-12-31" });
  assert.deepEqual(dateRange("month", "2028-02-29"), { startDate: "2028-02-01", endDate: "2028-02-29" });
  assert.deepEqual(dateRange("week", "2026-12-27"), { startDate: "2026-12-21", endDate: "2026-12-27" });
});
