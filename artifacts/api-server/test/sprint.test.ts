import { test } from "node:test";
import assert from "node:assert/strict";
import { sprintName } from "../src/lib/sprint.ts";

test("reads the latest sprint from whichever field the Jira site uses", () => {
  assert.equal(sprintName({ customfield_10006: [{ name: "S207 (TBC)" }, { name: "S206" }], customfield_10020: null }), "S207 (TBC)");
  assert.equal(sprintName({ customfield_10020: [{ name: "Sprint 45" }] }), "Sprint 45");
  assert.equal(sprintName({}), "");
});
