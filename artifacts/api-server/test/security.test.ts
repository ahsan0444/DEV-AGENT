import { test } from "node:test";
import assert from "node:assert/strict";
import { isAllowedRequest } from "../src/lib/security.ts";

test("serves this machine only", () => {
  assert.ok(isAllowedRequest("localhost:51737", undefined));
  assert.ok(isAllowedRequest("127.0.0.1:51737", "http://localhost:51737"));
  assert.ok(isAllowedRequest("localhost:5000", "http://localhost:3000")); // vite proxy
  assert.ok(!isAllowedRequest("192.168.1.5:51737", undefined));
  assert.ok(!isAllowedRequest("evil.example", undefined)); // DNS rebinding
  assert.ok(!isAllowedRequest("localhost:51737", "https://evil.example"));
  assert.ok(!isAllowedRequest("localhost:51737", "null"));
  assert.ok(!isAllowedRequest(undefined, undefined));
});
