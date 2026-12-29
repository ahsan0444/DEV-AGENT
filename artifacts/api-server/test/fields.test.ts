import { test } from "node:test";
import assert from "node:assert/strict";
import { fieldChanges, hours, memberFor } from "../src/lib/fields.ts";

const members = ["Ahsan Zaheer", "Usama Bin Usman", "Syeda Gul e Zahira Zaidi", "Faisal Zia (lead)"];
const jira = (name: string, over = {}) => ({ status: { name, category: "in_progress" as const }, points: 3, estimate: 24, assignee: "Usama Usman", ...over });

test("copies what differs, and never clears", () => {
  assert.deepEqual(fieldChanges(jira("In Progress"), {}, members, {}), { storyPoints: 3, estimateHours: 24, assignee: "Usama Bin Usman" });
  assert.deepEqual(fieldChanges(jira("In Progress"), { storyPoints: 3, estimate: "24h", assignee: "Usama Bin Usman" }, members, {}), {});
  assert.deepEqual(fieldChanges(jira("In Progress", { points: undefined, estimate: undefined, assignee: undefined }), { storyPoints: 5, estimate: "2h", assignee: "Ahsan Zaheer" }, members, {}), {});
});

test("the assignee stops following from Dev testing on", () => {
  for (const status of ["Dev testing", "QA Testing", "UAT", "For Release"]) {
    assert.equal(fieldChanges(jira(status), {}, members, {}).assignee, undefined, status);
  }
  assert.equal(fieldChanges(jira("Dev testing"), {}, members, { "Dev testing": { qa: false } }).assignee, undefined);
  assert.equal(fieldChanges(jira("Code review"), {}, members, { "Code review": { qa: true } }).assignee, undefined);
});

test("names are matched only when there is one answer", () => {
  assert.equal(memberFor("Faisal Zia", members), "Faisal Zia");
  assert.equal(memberFor("Zahra Zaidi", members), undefined);
  assert.equal(memberFor("Muhammad Usman Ali", ["Muhammad Ahmed Ali"]), undefined);
  assert.equal(memberFor("Ali Khan", ["Ali Khan", "Ali Khan (lead)"]), undefined);
  assert.equal(hours("2h 30m"), 2.5);
});
