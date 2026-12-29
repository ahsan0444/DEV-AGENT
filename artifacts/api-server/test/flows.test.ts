import { test } from "node:test";
import assert from "node:assert/strict";
import { reconcile, type LocalRow, type RemoteRow } from "../src/lib/reconcile.ts";
import { usableTicket, isManagementItem, itemNamed, itemsMatching, setSprintConfig, sprintAt, sprintItems } from "../src/lib/sprint.ts";
import { hold, isHeld } from "../src/lib/sending.ts";

const local = (ticketId: string, durationHours: number, over: Partial<LocalRow> = {}): LocalRow =>
  ({ id: Math.random(), date: "2026-12-01", startTime: "09:00", endTime: "10:00", ticketId, description: "w", durationHours, basecampSynced: false, ...over });
const remote = (ticketId: string, hours: number): RemoteRow => ({ id: String(Math.random()), date: "2026-12-01", hours, description: "w", ticketId });

test("a sprint item found before a settings reload is still the same item", () => {
  const before = sprintItems[0];
  setSprintConfig(null, null);
  assert.equal(isManagementItem("s207 OMGXI-6874 - Sprint management", before), true);
});

test("a short unsent entry is not hidden by rounding on a busy ticket", () => {
  const rows = [30, 30, 30, 30, 5].map(m => local("OMGXI-1", m / 60));
  assert.equal(reconcile(rows, [0.5, 0.5, 0.5, 0.5].map(h => remote("OMGXI-1", h)))[0].status, "partial");
});

test("a real Basecamp link must still match on hours; a hand mark need not", () => {
  const linked = local("OMGXI-1", 3, { basecampSynced: true, basecampTimeEntryId: "77" });
  assert.equal(reconcile([linked], [remote("OMGXI-1", 1)])[0].status, "partial");
  assert.equal(reconcile([{ ...linked, basecampTimeEntryId: "synced" }], [remote("OMGXI-1", 1)])[0].status, "synced");
  assert.equal(reconcile([{ ...linked, basecampTimeEntryId: null }], [])[0].status, "synced");
});

test("short and spaced ticket keys compare as the same ticket", () => {
  for (const written of ["OMG-6874", "omgxi - 6874"]) {
    const rows = reconcile([local(written, 1)], [remote("OMGXI-6874", 1)]);
    assert.deepEqual(rows.map(r => r.status), ["synced"], written);
  }
});

test("general work does not go to a sprint that has not started", () => {
  const sprints = [
    { name: "s207", startDate: "2026-12-20", state: "active" },
    { name: "s208", startDate: "2026-12-28", state: "future" },
  ];
  assert.equal(sprintAt(sprints, "2026-12-29"), 207);
});

test("an entry stays held until everyone holding it lets go", () => {
  const a = hold([1]), b = hold([1]);
  a(); a();
  assert.equal(isHeld(1), true);
  b();
  assert.equal(isHeld(1), false);
});

test("general work is found by its name or key, however it is typed", () => {
  assert.equal(itemNamed("sprint management")?.ticket, "OMGXI-6874");
  assert.equal(itemNamed("Sprint")?.ticket, undefined);
  for (const typed of ["sprint", "manage", "6874", "OMG-6874"]) assert.equal(itemsMatching(typed).length, 1, typed);
  assert.equal(itemsMatching("OMGXI-1234").length, 0);
});

test("the item's name and bare number are understood however they are spaced", () => {
  for (const typed of ["6874", "sprint-management", "Sprint  Management", "SPRINT_MANAGEMENT"]) assert.equal(itemNamed(typed)?.ticket, "OMGXI-6874", typed);
  assert.equal(itemNamed("687"), undefined);
  assert.equal(itemsMatching("omg 6874").length, 1);
});

test("a bare number or a key with words after it is not a ticket", () => {
  for (const ok of ["OMGXI-1", "OA-30", "MISC", "CODE_REVIEW"]) assert.equal(usableTicket(ok), true, ok);
  for (const bad of ["11237", "", "OMGXI-11237: X", "OMGXI - 1"]) assert.equal(usableTicket(bad), false, bad);
});

test("a hand mark in SpunMeter holds for an entry already in Basecamp", () => {
  // As the SpunMeter compare passes it: the Basecamp id is left out.
  const marked = local("OMGXI-1", 1, { basecampSynced: true, basecampTimeEntryId: null });
  assert.equal(reconcile([marked], [])[0].status, "synced");
});
