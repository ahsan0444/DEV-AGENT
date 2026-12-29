import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addMinutes, formatMinutes, jiraKey, monthDays, nextMissed, place, plannedEnd, ribbonWindow, ticketColors, unloggedSlots,
} from "../src/lib/day-view.ts";

// 2026-12-22 is a Tuesday, 2026-12-26 a Saturday.
const opts = { date: "2026-12-22", today: "2026-12-27", nowMinutes: 600, workdayStart: "09:00", targetHours: 7 };
const e = (startTime: string, endTime: string) => ({ startTime, endTime });
const spans = (entries: ReturnType<typeof e>[], o = {}) =>
  unloggedSlots(entries, { ...opts, ...o }).map(s => `${s.startTime}-${s.endTime}`);

test("an empty past weekday offers the morning and afternoon, without lunch", () => {
  assert.deepEqual(spans([]), ["09:00-13:00", "14:00-17:00"]);
});

test("gaps skip lunch, short breaks and overlapping entries", () => {
  assert.deepEqual(spans([e("09:05", "10:00"), e("09:30", "12:30"), e("15:00", "17:00")]), ["12:30-13:00", "14:00-15:00"]);
  assert.deepEqual(spans([e("14:00", "17:00"), e("09:00", "13:00")]), []);
  assert.deepEqual(spans([e("09:00", "13:30"), e("14:00", "17:00")]), []);
});

test("today only counts time that has passed", () => {
  const today = { today: "2026-12-22" };
  assert.deepEqual(spans([], { ...today, nowMinutes: 8 * 60 }), []);
  assert.deepEqual(spans([e("09:00", "10:00")], { ...today, nowMinutes: 11 * 60 + 33 }), ["10:00-11:30"]);
  assert.deepEqual(spans([], { ...today, nowMinutes: 13 * 60 + 30 }), ["09:00-13:00"]);
});

test("no trailing gap once the target is met, on weekends or in the future", () => {
  assert.deepEqual(spans([e("08:00", "15:00")]), []);
  assert.deepEqual(spans([], { date: "2026-12-26" }), []);
  assert.deepEqual(spans([e("10:00", "11:00"), e("12:00", "12:30")], { date: "2026-12-26" }), ["11:00-12:00"]);
  assert.deepEqual(spans([], { date: "2026-12-29" }), []);
});

test("planned end adds lunch only when the day runs through it", () => {
  assert.equal(plannedEnd("09:00", 7), 17 * 60);
  assert.equal(plannedEnd("14:00", 3), 17 * 60);
  assert.equal(plannedEnd("09:00", 4), 13 * 60);
  assert.equal(plannedEnd("20:00", 8), 24 * 60 - 1);
});

test("the window grows to whole hours around entries, and spans are placed in it", () => {
  assert.deepEqual(ribbonWindow([], "09:00", 7), { start: 540, end: 1020 });
  const win = ribbonWindow([e("07:40", "08:00"), e("17:00", "18:10")], "09:00", 7);
  assert.deepEqual(win, { start: 420, end: 1140 });
  assert.deepEqual(place(540, 660, { start: 540, end: 1020 }), { left: 0, width: 25 });
  assert.deepEqual(place(0, 60, { start: 540, end: 1020 }).width, 0);
});

test("tickets in one day get different colours until the palette runs out", () => {
  const ids = ["OMGXI-1", "OMGXI-2", "OMGXI-7", "OMGXI-8", "MISC", "OMGXI-13"];
  assert.equal(new Set(Object.values(ticketColors([...ids, "MISC"], 6))).size, 6);
  assert.equal(Object.keys(ticketColors([...ids, "X-1", "X-2"], 6)).length, 8);
});

test("month days are classified against the target", () => {
  const days = monthDays("2026-12-22", "2026-12-23", [
    { date: "2026-12-01", hours: 7 }, { date: "2026-12-02", hours: 3.5 }, { date: "2026-12-05", hours: 2 },
  ], 7);
  const status = (d: number) => days[d - 1].status;
  assert.equal(days.length, 31);
  assert.deepEqual([1, 2, 3, 5, 6, 23, 24].map(status), ["full", "short", "missed", "off", "off", "today", "future"]);
  assert.equal(days[1].fill, 0.5);
  assert.equal(monthDays("2028-02-10", "2028-03-01", [], 7).length, 29);
});

test("next missed day moves forward, then wraps", () => {
  const days = monthDays("2026-12-01", "2026-12-04", [{ date: "2026-12-02", hours: 7 }], 7);
  assert.equal(nextMissed(days, "2026-12-01"), "2026-12-03");
  assert.equal(nextMissed(days, "2026-12-03"), "2026-12-01");
  assert.equal(nextMissed([], "2026-12-03"), null);
});

test("durations read naturally", () => {
  assert.deepEqual([90, 60, 25, 0].map(formatMinutes), ["1h 30m", "1h", "25m", "0m"]);
});

test("a quick duration stops at the end of the day", () => {
  assert.equal(addMinutes("09:30", 90), "11:00");
  assert.equal(addMinutes("23:15", 60), "23:59");
});

test("only Jira keys can be linked and moved", () => {
  assert.equal(jiraKey("OMGXI-11237"), "OMGXI-11237");
  assert.equal(jiraKey("OMGXI - 11237"), "OMGXI-11237");
  for (const id of ["MISC", "", "OA-30", "OMGXI-1, OMGXI-2", "OMGXI"]) assert.equal(jiraKey(id), undefined);
});
