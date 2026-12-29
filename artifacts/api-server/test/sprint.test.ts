import { test } from "node:test";
import assert from "node:assert/strict";
import { asJiraKey, isManagementItem, sprintAt, sprintName, setSprintConfig } from "../src/lib/sprint.ts";

test("reads the latest sprint from whichever field the Jira site uses", () => {
  assert.equal(sprintName({ customfield_10006: [{ name: "S207 (TBC)" }, { name: "S206" }], customfield_10020: null }), "S207 (TBC)");
  assert.equal(sprintName({ customfield_10020: [{ name: "Sprint 45" }] }), "Sprint 45");
  assert.equal(sprintName({}), "");
});

test("general work goes by the date's sprint, whichever way the TL wrote the key", () => {
  const sprints = [
    { name: "S206 (TBC)", startDate: "2026-11-17T05:49Z" },
    { name: "S207 (TBC)", startDate: "2026-12-08T09:00Z" },
    { name: "Priority 1 (Upcoming sprint)", startDate: "2026-12-10T00:00Z" },
    { name: "S208 (TBC)" },
  ];
  assert.equal(sprintAt(sprints, "2026-12-07"), 206);
  assert.equal(sprintAt(sprints, "2026-12-08"), 207);
  assert.equal(sprintAt(sprints, "2026-11-01"), undefined);
  assert.ok(isManagementItem("https://x/browse/OMG-6874 - Sprint management"));
  assert.ok(!isManagementItem("https://x/browse/OMGXI-6874 - Billing contact"));
  assert.equal(asJiraKey("OMG-6874"), "OMGXI-6874");
});

test("sprint ticket and its item name come from settings", () => {
  setSprintConfig("abc-12", "ABC-1 = Other\nABC-12 = Team time (general)");
  try {
    assert.equal(asJiraKey("AB-12"), "ABC-12");
    assert.equal(isManagementItem("https://x/browse/AB-12 - Team time (general)"), true);
    assert.equal(isManagementItem("https://x/browse/OMG-6874 - Sprint management"), false);
  } finally {
    setSprintConfig(null, null);
  }
  assert.equal(asJiraKey("OMG-6874"), "OMGXI-6874");
});
