import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { reconcile, type LocalRow } from "../src/lib/reconcile.ts";
import { attendanceAction, connect, createIssue, bulkLookup, cmsPlace, findIssue, findManagementIssue, pickEpic, listEntries, logEntry, pickIssue, remoteRow, removeEntry, searchScope, sendable, minutesOf } from "../src/lib/spunmeter.ts";

const title = "https://x.atlassian.net/browse/OMGXI-10952 - UI issue";

test("talks to the endpoint, over JSON or an event stream", async () => {
  const seen: string[] = [];
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const msg = JSON.parse(body);
    seen.push(`${msg.method} ${req.headers.authorization} ${req.headers["mcp-session-id"] ?? "-"}`);
    if (msg.id === undefined) return res.writeHead(202).end();
    const result = msg.method === "initialize" ? {} :
      msg.params.name === "boom" ? { isError: true, content: [{ type: "text", text: "no such issue" }] } :
      { content: [{ type: "text", text: JSON.stringify({ list: [{ id: "a", date: "2026-12-01", minutes: 90, issue: `OA-246 ${title}`, note: "n" }] }) }] };
    const reply = JSON.stringify({ jsonrpc: "2.0", id: msg.id, result });
    if (msg.method === "initialize") return res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "s1" }).end(reply);
    res.writeHead(200, { "content-type": "text/event-stream" }).end(`event: message\ndata: ${reply}\n\n`);
  });
  await new Promise<void>(done => server.listen(0, done));
  process.env.SPUNMETER_URL = `http://127.0.0.1:${(server.address() as any).port}`;
  try {
    const call = await connect("t");
    assert.equal((await listEntries(call, "2026-12-01", "2026-12-01"))[0].ticketId, "OMGXI-10952");
    await assert.rejects(call("boom"), /no such issue/);
    assert.deepEqual(seen.slice(0, 2), ["initialize Bearer t -", "notifications/initialized Bearer t s1"]);
  } finally {
    server.close();
  }
});

test("picks one issue when a ticket has several", () => {
  const issues = [
    { key: "OA-1", title, assignee: "Other", updated: "2026-12-27" },
    { key: "OA-2", title, assignee: "Me", updated: "2026-10-01" },
    { key: "OA-3", title, assignee: "Me", updated: "2026-12-01" },
    { key: "OA-4", title: title.replace("10952", "109520"), assignee: "Me", updated: "2026-12-28" },
  ];
  assert.equal(pickIssue("OMGXI-10952", issues, "Me", []), "OA-3");
  assert.equal(pickIssue("OMGXI-10952", issues, "Me", ["OA-4", "OA-2"]), "OA-2");
  assert.equal(pickIssue("OMGXI-1", issues, "Me", []), undefined);
});

test("only time that cannot double-log is sendable", () => {
  const local = (id: number, ticketId: string, durationHours: number): LocalRow =>
    ({ id, date: "2026-12-01", startTime: "09:00", endTime: "10:00", ticketId, description: "d", durationHours, basecampSynced: false });
  const there = (ticket: string, minutes: number) => remoteRow({ id: ticket, date: "2026-12-01", minutes, issue: `OA-9 ${ticket}` });
  const rows = reconcile(
    [local(1, "AA-1", 1), local(2, "BB-2", 1), local(3, "CC-3", 1), local(4, "CC-3", 1), local(5, "DD-4", 1), local(6, "DD-4", 1)],
    [there("BB-2", 60), there("CC-3", 60), there("DD-4", 90)],
  );
  // CC-3: one of two already sent, so the other fits. DD-4: 2h here, 1.5h there, neither sent: could double-log.
  assert.deepEqual(sendable(rows, l => l.id === 3).map(l => l.id), [1, 4]);
  assert.equal(minutesOf(0.42), 25);
});

test("finds the id of what it logged, and treats a hand-removed entry as deleted", async () => {
  const theirs = { id: "old", date: "2026-12-01", minutes: 30, note: "n", issue: "OA-1 x" };
  const call = (async (tool: string) => {
    if (tool === "get_time_entries") return { list: [theirs, { ...theirs, id: "new" }] };
    if (tool === "delete_time_entry") throw new Error("Time entry not found");
    return "Logged."; // no id in the reply
  }) as any;
  assert.equal(await logEntry(call, { issue: "OA-1", date: "2026-12-01", minutes: 30, note: "n" }, new Set(["old"])), "new");
  await removeEntry(call, "gone");
  await assert.rejects(removeEntry((async () => { throw new Error("SpunMeter answered 500"); }) as any, "x"), /500/);
});

test("passes on why SpunMeter refused a check-in", async () => {
  const server = http.createServer((req, res) => {
    assert.equal(req.url, "/api/attendance/check-in");
    assert.equal(req.headers["x-org"], "jintech");
    res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ message: "Location is required" }));
  });
  await new Promise<void>(done => server.listen(0, done));
  process.env.SPUNMETER_URL = `http://127.0.0.1:${(server.address() as any).port}/api/mcp`;
  try {
    await assert.rejects(attendanceAction("t", "/attendance/check-in", { mode: "office" }), /Location is required/);
  } finally {
    server.close();
  }
});

test("asks again when a read is too slow, but never repeats a write", async () => {
  const hits: Record<string, number> = {};
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const msg = JSON.parse(body);
    if (msg.id === undefined) return res.writeHead(202).end();
    const tool: string = msg.params?.name ?? msg.method;
    hits[tool] = (hits[tool] ?? 0) + 1;
    if (tool === "log_time" || (tool === "get_time_entries" && hits[tool] === 1)) return; // never answers
    res.writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "{\"list\":[]}" }] } }));
  });
  await new Promise<void>(done => server.listen(0, done));
  process.env.SPUNMETER_URL = `http://127.0.0.1:${(server.address() as any).port}`;
  try {
    const call = await connect("t", 200);
    assert.deepEqual(await listEntries(call, "2026-12-01", "2026-12-01"), []);
    await assert.rejects(call("log_time"), { name: "TimeoutError", message: /log_time/ });
    assert.deepEqual([hits.get_time_entries, hits.log_time], [2, 1]);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("a timed-out write that did arrive counts as logged", async () => {
  const slow = Object.assign(new Error("slow"), { name: "TimeoutError" });
  const entry = { issue: "OA-1", date: "2026-12-01", minutes: 30, note: "n" };
  const answering = (list: unknown[]) => (async (tool: string) => {
    if (tool === "log_time") throw slow;
    return { list };
  }) as any;
  assert.equal(await logEntry(answering([{ id: "a", date: entry.date, minutes: 30, note: "n", issue: "OA-1 x" }]), entry, new Set()), "a");
  await assert.rejects(logEntry(answering([]), entry, new Set()), /slow/);
});

test("matches each reply to its own call when several run at once", async () => {
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const msg = JSON.parse(body);
    if (msg.id === undefined) return res.writeHead(202).end();
    const reply = JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: JSON.stringify(msg.params.name ?? "") }] } });
    res.writeHead(200, { "content-type": "text/event-stream" }).end(`data: ${reply}\n\n`);
  });
  await new Promise<void>(done => server.listen(0, done));
  process.env.SPUNMETER_URL = `http://127.0.0.1:${(server.address() as any).port}`;
  try {
    const call = await connect("t");
    assert.deepEqual(await Promise.all([call("whoami"), call("my_day"), call("search_issues")]), ["whoami", "my_day", "search_issues"]);
  } finally {
    server.close();
  }
});

test("files a new issue under the matching sprint epic", () => {
  const epics = [
    { key: "OA-1", title: "s206 Sprint Bugs", status: "Done" },
    { key: "OA-2", title: "s207 Sprint Bugs", status: "In Progress" },
    { key: "OA-3", title: "s207 Sprint Tasks", status: "In Progress" },
    { key: "OA-4", title: "s208 Sprint Bugs", status: "To Do" },
  ];
  assert.equal(pickEpic(epics, "Sprint 207", true), "OA-2");
  assert.equal(pickEpic(epics, "", false), "OA-3");
  assert.equal(pickEpic(epics, "", true), "OA-4");
  assert.equal(pickEpic([], "Sprint 207", true), undefined);
});

test("a timed-out issue creation is looked up, not repeated", async () => {
  const slow = Object.assign(new Error("slow"), { name: "TimeoutError" });
  const title = "https://x/browse/AA-1 - t";
  let creates = 0;
  const answering = (issues: unknown[]) => (async (tool: string) => {
    if (tool === "create_issue") { creates++; throw slow; }
    return { issues };
  }) as any;
  const wanted = { ticket: "AA-1", title, type: "Bug", mine: true };
  assert.equal(await createIssue(answering([{ key: "OA-9", title }]), wanted), "OA-9");
  await assert.rejects(createIssue(answering([]), wanted), /slow/);
  assert.equal(creates, 2);
});

test("skips a closed issue of an earlier sprint", async () => {
  const issues = [
    { key: "OA-1", title, status: "Done" },
    { key: "OA-2", title, status: "In Progress" },
  ];
  const parents: Record<string, string> = { "OA-1": "OA-9 s204 Sprint Bugs" };
  const call = (async (tool: string, args: any) =>
    tool === "search_issues" ? { issues }
      : { parent: parents[args.key], statusCategory: issues.find(i => i.key === args.key)?.status === "Done" ? "done" : "in_progress" }) as any;
  const find = (sprint: string, list = ["OA-1"]) => findIssue(call, "OMGXI-10952", "Me", list, async () => sprint);
  assert.equal(await find("Sprint 207"), "OA-2");
  assert.equal(await find("Sprint 204"), "OA-1"); // same sprint: a late fix stays on its issue
  assert.equal(await find(""), "OA-1");
  issues.pop();
  assert.equal(await find("Sprint 207"), undefined); // so a new one gets created
});

test("finds the TL's sprint management issue, and creates nothing", async () => {
  const seen: string[] = [];
  const call = (async (tool: string, args: any) => {
    seen.push(tool);
    return args.query.includes("parent =")
      ? { issues: [{ key: "OA-99", title: "https://x/browse/OMG-6874 - Sprint management" }] }
      : { issues: [{ key: "OA-86", title: "s207 Sprint Tasks" }] };
  }) as any;
  assert.equal(await findManagementIssue(call, 207), "OA-99");
  assert.equal(await findManagementIssue(call, 208), undefined);
  assert.ok(seen.every(t => t === "search_issues"));
  assert.equal(remoteRow({ id: "a", date: "2026-12-09", minutes: 30, issue: "OA-99 https://x/browse/OMG-6874 - Sprint management" }).ticketId, "OMGXI-6874");
});

test("looks only in the chosen epics, top one first", async () => {
  const queries: string[] = [];
  const issues = [{ key: "OA-1", title, assignee: "Me", updated: "2026-12-28" }, { key: "OA-2", title, updated: "2026-01-01" }];
  const parents: Record<string, string> = { "OA-1": "OA-60 Misc", "OA-2": "OA-70 s207 Sprint Tasks" };
  const call = (async (tool: string, args: any) => {
    if (tool === "get_issue") return { parent: parents[args.key] };
    queries.push(args.query ?? args.text);
    return { issues };
  }) as any;
  assert.equal(await findIssue(call, "OMGXI-10952", "Me", [], undefined, undefined, ["OA-70", "OA-60"]), "OA-2");
  assert.equal(queries[0], 'parent IN (OA-70, OA-60) AND text ~ "OMGXI-10952"');
  assert.equal(await findIssue(call, "OMGXI-10952", "Me", [], undefined, undefined, []), undefined);
  assert.equal(queries.length, 1); // one hit needs no more; an empty list searches nothing
});

test("automatic scope is the last three sprints, then the picked epics", async () => {
  const call = (async () => ({
    issues: [204, 205, 206, 207].flatMap(n => [{ key: `OA-T${n}`, title: `s${n} Sprint Tasks` }, { key: `OA-B${n}`, title: `s${n} Sprint Bugs` }]),
  })) as any;
  assert.deepEqual(await searchScope(call, { searchEpics: ["OA-60"] }),
    ["OA-T207", "OA-B207", "OA-T206", "OA-B206", "OA-T205", "OA-B205", "OA-60"]);
  assert.equal((await searchScope(call, { tasksEpic: "OA-9", searchEpics: [] }))[0], "OA-9");
});

test("waits and asks again when SpunMeter is busy", async () => {
  let hits = 0;
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const msg = JSON.parse(body);
    if (msg.id === undefined) return res.writeHead(202).end();
    if (msg.method === "tools/call" && ++hits === 1) return res.writeHead(429, { "retry-after": "0" }).end();
    res.writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "1" }] } }));
  });
  await new Promise<void>(done => server.listen(0, done));
  process.env.SPUNMETER_URL = `http://127.0.0.1:${(server.address() as any).port}`;
  try {
    assert.equal(await (await connect("t"))("log_time"), 1);
    assert.equal(hits, 2);
  } finally {
    server.close();
  }
});

test("an issue in no epic still counts, one in another epic never does", async () => {
  const issues = [{ key: "OA-1", title, updated: "2026-12-28" }, { key: "OA-2", title, updated: "2026-01-01" }, { key: "JW-3", title }];
  const parents: Record<string, string | undefined> = { "OA-1": "OA-60 Other", "OA-2": undefined };
  const call = (async (_tool: string, args: any) =>
    ({ issues: args.query.includes("parent IS EMPTY") ? issues.filter(i => i.key.startsWith("OA-") && !parents[i.key]) : [] })) as any;
  const find = () => findIssue(call, "OMGXI-10952", "Me", [], undefined, undefined, ["OA-70"]);
  assert.equal(await find(), "OA-2");
  parents["OA-2"] = "OA-60 Other";
  assert.equal(await find(), undefined);
});

test("a mention only in a description blocks instead of guessing or duplicating", async () => {
  const call = (async (tool: string, args: any) =>
    tool === "get_issue" ? { parent: "OA-70 x" } : { issues: args.query ? [{ key: "OA-5", title: "Canon template" }] : [] }) as any;
  await assert.rejects(findIssue(call, "OMGCMS-1", "Me", [], undefined, undefined, ["OA-70"]), /OA-5 mentions OMGCMS-1 only in its description/);
});

test("says which board epic it cannot find", async () => {
  const call = (async () => ({ issues: [{ key: "OA-1", title: "FE CMS tasks" }] })) as any;
  assert.deepEqual((await cmsPlace(call, {})).missing, ["FE CMS bugs", "FE Alpaca tasks"]);
});

test("a delete that timed out but happened counts as done", async () => {
  const slow = Object.assign(new Error("slow"), { name: "TimeoutError" });
  const answering = (list: unknown[]) => (async (tool: string) => {
    if (tool === "delete_time_entry") throw slow;
    return { list };
  }) as any;
  await removeEntry(answering([]), "a", "2026-12-01");
  await assert.rejects(removeEntry(answering([{ id: "a" }]), "a", "2026-12-01"), /slow/);
});

test("a busy answer, sent as a tool error, is waited out", async () => {
  let hits = 0;
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const msg = JSON.parse(body);
    if (msg.id === undefined) return res.writeHead(202).end();
    const busy = msg.method === "tools/call" && ++hits < 3;
    const result = { isError: busy, content: [{ type: "text", text: busy ? "Too many requests in a short time. Wait a minute and try again." : "1" }] };
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
  });
  await new Promise<void>(done => server.listen(0, done));
  process.env.SPUNMETER_URL = `http://127.0.0.1:${(server.address() as any).port}`;
  try {
    assert.equal(await (await connect("t", 1000, [0, 0]))("log_time"), 1);
    hits = -5;
    await assert.rejects((await connect("t", 1000, [0]))("search_issues"), /try again in a minute/);
  } finally {
    server.close();
  }
});

test("a bulk lookup still finds an unfiled issue beside a stale filed one", async () => {
  const stale = { key: "OA-1", title, status: "Done" };
  const unfiled = { key: "OA-9", title, status: "In Progress" };
  const call = (async (tool: string, args: any) => {
    if (tool === "get_issue") return args.key === "OA-1" ? { parent: "OA-70 s205 Sprint Tasks", statusCategory: "done" } : { statusCategory: "in_progress" };
    if (/statusCategory = done/.test(args.query)) return { issues: [stale] };
    return { issues: args.query.includes("parent IS EMPTY") ? [unfiled] : [stale] };
  }) as any;
  const lookup = await bulkLookup(call, ["OMGXI-10952"], ["OA-70"]);
  const found = await findIssue(call, "OMGXI-10952", "Me", [], async () => "S207", new Set(), ["OA-70"], lookup);
  assert.equal(found, "OA-9");
});

test("a title that only refers to a ticket is not that ticket's", () => {
  const issues = [{ key: "OA-30", title: "https://x/browse/OMGXI-9300 - Regression from OMGXI-9299" }];
  assert.equal(pickIssue("OMGXI-9299", issues, "Me", []), undefined);
  assert.equal(pickIssue("OMGXI-9300", issues, "Me", []), "OA-30");
});
