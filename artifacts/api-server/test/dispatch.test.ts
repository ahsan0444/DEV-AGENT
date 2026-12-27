import { test } from "node:test";
import assert from "node:assert/strict";
import { definitelyNotSent, definitelyRejected, findRemoteCopy, namesTicket } from "../src/lib/dispatch.ts";

test("ticket numbers match whole", () => {
  assert.ok(namesTicket("https://x/browse/OMG-92 - Fix", "OMG-92"));
  assert.ok(namesTicket("omg-92: fix", "OMG-92"));
  assert.ok(!namesTicket("OMG-9263 - other", "OMG-92"));
  assert.ok(!namesTicket("XOMG-92", "OMG-92"));
});

test("recognises an already logged entry once", () => {
  const remote = [{ id: "1", date: "2026-12-01", hours: 0.42, description: "Fix &amp; test" }];
  const local = { durationHours: 25 / 60, description: "Fix & test" };
  assert.equal(findRemoteCopy(remote, local, "2026-12-01", new Set())?.id, "1");
  assert.equal(findRemoteCopy(remote, local, "2026-12-01", new Set(["1"])), undefined);
  assert.equal(findRemoteCopy(remote, local, "2026-12-02", new Set()), undefined);
});

test("only a client error proves nothing was created", () => {
  assert.ok(definitelyRejected({ response: { status: 422 } }));
  assert.ok(!definitelyRejected({ response: { status: 503 } }));
  assert.ok(!definitelyRejected(new Error("timeout")));
});

test("a timeout does not prove the email was not sent", () => {
  assert.ok(definitelyNotSent({ responseCode: 535 }));
  assert.ok(definitelyNotSent({ code: "EAUTH" }));
  assert.ok(!definitelyNotSent({ code: "ETIMEDOUT" }));
});
