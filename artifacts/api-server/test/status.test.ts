import { test } from "node:test";
import assert from "node:assert/strict";
import { needsQa, parseStatuses, targetStatus, type Status } from "../src/lib/status.ts";

const today = parseStatuses(["To Do (todo)", "In Progress (in progress)", "Done (done)"]);
const pipeline = parseStatuses([
  "To Do (todo)", "In Progress (in progress)", "In review (in progress)", "Dev testing (in progress)", "Done (done)",
]);
const jira = (name: string, category: Status["category"] = "in_progress") => ({ name, category });

test("reads the project's statuses", () => {
  assert.deepEqual(today[1], { name: "In Progress", category: "in_progress" });
  assert.equal(today.length, 3);
});

test("maps by name, then by category, so a new pipeline needs no code change", () => {
  assert.equal(targetStatus(jira("Dev testing"), today, {}), "In Progress");
  assert.equal(targetStatus(jira("Dev Testing"), pipeline, {}), "Dev testing");
  assert.equal(targetStatus(jira("To Do", "todo"), pipeline, {}), "To Do");
  assert.equal(targetStatus(jira("UAT"), pipeline, { UAT: { to: "In review" } }), "In review");
  // A choice that no longer exists falls back.
  assert.equal(targetStatus(jira("UAT"), today, { UAT: { to: "Gone" } }), "In Progress");
});

test("never writes done, never moves back a category, never repeats itself", () => {
  assert.equal(targetStatus(jira("Done", "done"), today, {}), undefined);
  assert.equal(targetStatus(jira("UAT"), today, { UAT: { to: "Done" } }), "In Progress");
  assert.equal(targetStatus(jira("UAT"), today, {}, today[2]), undefined);
  assert.equal(targetStatus(jira("Blocked", "todo"), today, {}, today[1]), undefined);
  assert.equal(targetStatus(jira("Dev testing"), today, {}, today[1]), undefined);
});

test("which Jira statuses need a QA ticket is a setting with a default", () => {
  assert.equal(needsQa("Dev testing", {}), true);
  assert.equal(needsQa("UAT", {}), false);
  assert.equal(needsQa("UAT", { UAT: { qa: true } }), true);
  assert.equal(needsQa("Dev testing", { "Dev testing": { qa: false } }), false);
});

test("a longer pipeline is not rewound by a status it has no column for", () => {
  assert.equal(targetStatus(jira("Code review"), pipeline, {}, pipeline[3]), undefined);
  assert.equal(targetStatus(jira("Dev testing"), pipeline, {}, pipeline[1]), "Dev testing");
});

const reviewed = parseStatuses(["To Do (todo)", "In Progress (in progress)", "In Review (in progress)", "Done (done)"]);

test("statuses past review rest in the review column", () => {
  for (const name of ["Dev testing", "QA Testing", "UAT"]) {
    assert.equal(targetStatus(jira(name), reviewed, {}, reviewed[1]), "In Review", name);
    assert.equal(targetStatus(jira(name), reviewed, {}, reviewed[0]), "In Review", name);
  }
  assert.equal(targetStatus(jira("In review"), reviewed, {}, reviewed[1]), "In Review");
  assert.equal(targetStatus(jira("UAT"), reviewed, {}, reviewed[2]), undefined);
  assert.equal(targetStatus(jira("UAT"), pipeline, {}, pipeline[3]), undefined);
});
