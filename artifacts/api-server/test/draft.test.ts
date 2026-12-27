import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDraft, parseAttendance, ticketIn, withKnownPrefixes, type Signal } from "../src/lib/draft.ts";

const min = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const sig = (t: string, ticket: string | null, summary = "", source: Signal["source"] = "commit"): Signal =>
  ({ at: min(t), ticket, summary, source });
const spans = (d: { entries: { startTime: string; endTime: string; ticketId: string }[] }) =>
  d.entries.map(e => `${e.startTime}-${e.endTime} ${e.ticketId}`);

test("attendance from chat posts, headers and ranges", () => {
  assert.deepEqual(parseAttendance("9:02 AM on desk\n1:00 PM off\n2:05 back\n6:00 PM off early").intervals,
    [{ start: min("09:02"), end: min("13:00") }, { start: min("14:05"), end: min("18:00") }]);
  assert.deepEqual(parseAttendance("Ahsan, 9:00 AM\nOn desk\nAhsan, 4:30 PM\nback at 6:00 (errand)").intervals,
    [{ start: min("09:00"), end: min("16:30") }]);
  assert.deepEqual(parseAttendance("09:00-13:00\n14:00 to 18:00").intervals.length, 2);
  const open = parseAttendance("9:00 on desk");
  assert.deepEqual(open.intervals, [{ start: 540, end: null }]);
  assert.equal(open.warnings.length, 1);
  assert.equal(parseAttendance("off tomorrow").intervals.length, 0);
});

test("splits at lunch, stays inside attendance, reports gaps", () => {
  const d = buildDraft({
    signals: [
      sig("08:00", "A-1"), // before attendance
      sig("09:10", "A-1", "A-1: add parser"), sig("09:50", "A-1", "A-1 fix parser"),
      sig("10:20", "B-2", "review"),
      sig("12:40", "A-1"), sig("13:20", "A-1"), sig("14:10", "A-1"),
    ],
    attendance: [{ start: min("09:00"), end: min("17:00") }],
    existing: [],
  });
  assert.deepEqual(spans(d), [
    "09:00-10:20 A-1", "10:20-10:35 B-2", "12:40-13:00 A-1", "14:00-14:25 A-1",
  ]);
  assert.equal(d.entries[0].description, "add parser; fix parser");
  assert.deepEqual(d.gaps.map(g => `${g.startTime}-${g.endTime}`), ["10:35-12:40", "14:25-17:00"]);
  assert.match(d.warnings.join(), /1 activity record/);
});

test("never covers a saved entry, and unticketed work stays a gap", () => {
  const d = buildDraft({
    signals: [sig("09:05", "A-1"), sig("09:40", "A-1"), sig("10:30", null, "Merge-free cleanup")],
    attendance: [{ start: min("09:00"), end: min("11:00") }],
    existing: [{ startTime: "09:30", endTime: "10:00" }],
  });
  assert.equal(spans(d)[0], "09:00-09:30 A-1");
  for (const e of d.entries) assert.ok(e.endTime <= "09:30" || e.startTime >= "10:00");
  assert.equal(d.gaps.at(-1)!.hint, "Merge-free cleanup");
});

test("a short interruption does not fragment a ticket", () => {
  const d = buildDraft({
    signals: [sig("09:00", "A-1"), sig("09:30", "A-1"), sig("09:40", "B-2"), sig("09:45", "A-1"), sig("10:15", "A-1")],
    attendance: [{ start: min("09:00"), end: min("10:30") }],
    existing: [],
  });
  assert.deepEqual(spans(d), ["09:00-10:30 A-1"]);
});

test("no evidence means no entries", () => {
  const d = buildDraft({ signals: [], attendance: [{ start: 540, end: 1020 }], existing: [] });
  assert.equal(d.entries.length, 0);
  assert.equal(d.gaps.length, 2);
});

test("ticket ids, including spaced ones, but not UTF-8 and friends", () => {
  assert.equal(ticketIn("OMGXI - 11364 - Skill cards"), "OMGXI-11364");
  assert.equal(ticketIn("feature/omgxi-42-thing"), "OMGXI-42");
  assert.equal(ticketIn("fix utf-8 and SHA-256, see PR-12"), null);
  assert.equal(ticketIn("step - 2"), null);
});

test("prefixes never logged are not tickets", () => {
  const out = withKnownPrefixes([sig("09:00", "NODE-22"), sig("09:05", "OMGXI-1")], ["OMGXI-9", "misc"]);
  assert.deepEqual(out.map(s => s.ticket), [null, "OMGXI-1"]);
  assert.equal(withKnownPrefixes([sig("09:00", "A-1")], [])[0].ticket, "A-1");
});

test("fast alternation goes to the dominant ticket, without borrowing its wording", () => {
  const d = buildDraft({
    signals: [
      sig("09:00", "A-1", "on a"), sig("09:03", "B-2", "on b", "claude"), sig("09:06", "B-2"), sig("09:09", "A-1", "stray a", "claude"),
      sig("09:12", "B-2"), sig("09:25", "B-2"), sig("09:45", "B-2"),
    ],
    attendance: [{ start: 540, end: 600 }],
    existing: [],
  });
  assert.deepEqual(spans(d), ["09:00-10:00 B-2"]);
  assert.ok(!d.entries[0].description.includes("a"));
});
