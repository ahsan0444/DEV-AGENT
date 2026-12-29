import { test } from "node:test";
import assert from "node:assert/strict";
import { rangeOf, reconcile, type LocalRow } from "../src/lib/reconcile.ts";
import { emailHtml } from "../src/lib/email-html.ts";

const local = (id: number, ticketId: string, durationHours: number, basecampSynced = false): LocalRow =>
  ({ id, date: "2026-12-01", startTime: "09:00", endTime: "10:00", ticketId, description: "d", durationHours, basecampSynced });
const remote = (id: string, ticketId: string, hours: number) => ({ id, date: "2026-12-01", ticketId, hours, description: "d" });
const status = (l: LocalRow[], r: ReturnType<typeof remote>[]) => reconcile(l, r).map(x => `${x.ticketId}:${x.status}`);

test("hours per day and ticket decide the status, however they were split", () => {
  // Three 25 minute rows logged as one Basecamp entry.
  assert.deepEqual(status([local(1, "A-1", 25 / 60), local(2, "A-1", 25 / 60), local(3, "A-1", 25 / 60)], [remote("9", "A-1", 1.25)]), ["A-1:synced"]);
  assert.deepEqual(status([local(1, "A-1", 1)], []), ["A-1:missing"]);
  assert.deepEqual(status([local(1, "A-1", 2)], [remote("9", "A-1", 1)]), ["A-1:partial"]);
  assert.deepEqual(status([local(1, "A-1", 1)], [remote("9", "A-1", 2)]), ["A-1:extra"]);
  assert.deepEqual(status([], [remote("9", "A-1", 2)]), ["A-1:remote"]);
  assert.deepEqual(status([local(1, "A-1", 2, true)], [remote("9", "A-1", 1)]), ["A-1:synced"]);
});

test("ranges start on Monday and cover whole months", () => {
  assert.deepEqual(rangeOf("2026-12-27", "week"), ["2026-12-21", "2026-12-27"]);
  assert.deepEqual(rangeOf("2028-02-10", "month"), ["2028-02-01", "2028-02-29"]);
  assert.deepEqual(rangeOf("2026-12-27", "day"), ["2026-12-27", "2026-12-27"]);
});

test("log lines become a table with a total, other text is escaped", () => {
  const html = emailHtml("Hi <b>,\n\n09:00 10:15 AB-1 – Fix <x>\n10:15 10:40 AB-2 – Review\n\nRegards", "https://j.example.com/");
  assert.match(html, /<p[^>]*>Hi &lt;b&gt;,<\/p>/);
  assert.match(html, /href="https:\/\/j\.example\.com\/browse\/AB-1"/);
  assert.match(html, /Fix &lt;x&gt;/);
  assert.match(html, /1h 40m<\/td><\/tr><\/table>/);
  assert.doesNotMatch(emailHtml("09:00 10:00 AB-1 – x", "javascript:alert(1)"), /<a /);
});

test("work without a ticket number stays in the one table and its total", () => {
  const html = emailHtml("09:00 11:00 OMGXI-1 – a\n11:00 12:00 MISC – b\n12:00 13:00 CODE_REVIEW – c", "https://j");
  assert.equal(html.match(/<table/g)?.length, 1);
  assert.match(html, />4h</);
  assert.doesNotMatch(html, /browse\/MISC/);
});

test("the sprint item's key is not linked: in Jira it is some other ticket", () => {
  const html = emailHtml("09:00 10:00 OMGXI-6874 – standup\n10:00 11:00 OMG-6874 – review\n11:00 12:00 OMGXI-1 – a", "https://j");
  assert.doesNotMatch(html, /browse\/OMG(XI)?-6874/);
  assert.match(html, /browse\/OMGXI-1"/);
});
