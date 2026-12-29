import { test } from "node:test";
import assert from "node:assert/strict";
import { apply, ensureQa, followJira, inspect, inspectAll, prepare, withoutQa, type Ctx, type Ticket } from "../src/lib/sprint-sync.ts";
import { parseStatuses } from "../src/lib/status.ts";

const url = (key: string) => `https://x/browse/${key} - t`;
type Fake = { key: string; title: string; parent: string; status: string; assignee?: string; storyPoints?: number; estimate?: string; type?: string };

/** A small SpunMeter: enough of search, read, create and change. */
function spunmeter(issues: Fake[], { slowCreate = false } = {}) {
  const writes: string[] = [];
  const reads: string[] = [];
  const epics = [
    { key: "OA-1", title: "s207 Sprint Tasks", status: "In Progress" },
    { key: "OA-2", title: "QA Testing", status: "In Progress" },
  ];
  const call = (async (tool: string, args: any) => {
    if (tool === "search_issues") {
      if (/type = Epic/.test(args.query ?? "")) return { issues: epics };
      const query: string = args.query ?? "";
      reads.push(query);
      const parents = /parent IN \(([^)]*)\)/.exec(query)?.[1].split(", ") ?? /parent = (\S+)/.exec(query)?.slice(1);
      const keys = /key IN \(([^)]*)\)/.exec(query)?.[1].split(", ");
      const points = /storyPoints = ([\d.]+)/.exec(query)?.[1];
      const words = args.text ? [args.text] : [...query.matchAll(/text ~ "([^"]*)"/g)].map(m => m[1]);
      const finished = /statusCategory = done/.test(query);
      return {
        issues: issues.filter(i => (!finished || i.status === "Done") &&
          (!parents || parents.includes(i.parent)) && (!/parent IS EMPTY/.test(query) || !i.parent)
          && (!keys || keys.includes(i.key)) && (!points || i.storyPoints === Number(points))
          && (!words.length || words.some(w => i.title.includes(w)))),
      };
    }
    const found = issues.find(i => i.key === args.key);
    if (tool === "get_issue") {
      reads.push(`get_issue ${args.key}`);
      return {
        ...found, statusCategory: { "To Do": "todo", "In Progress": "in_progress", Done: "done" }[found!.status],
        canMoveTo: ["To Do", "In Progress", "In Review", "Done"].filter(s => s !== found!.status),
      };
    }
    writes.push(`${tool} ${JSON.stringify(args)}`);
    if (tool === "create_issue") {
      if (slowCreate) throw Object.assign(new Error("slow"), { name: "TimeoutError" });
      const key = `OA-${100 + issues.length}`;
      issues.push({ key, title: args.title, parent: args.parent, status: "To Do", assignee: args.assignee });
      return { key };
    }
    if (tool === "transition_issue") found!.status = args.status;
    if (tool === "update_issue") {
      if (args.storyPoints !== undefined) found!.storyPoints = args.storyPoints;
      if (args.estimateHours !== undefined) found!.estimate = `${args.estimateHours}h`;
      if (args.assignee) found!.assignee = args.assignee;
    }
    return {};
  }) as any;
  return { call, writes, reads };
}

const ctx: Ctx = {
  statuses: parseStatuses(["To Do (todo)", "In Progress (in progress)", "Done (done)"]),
  map: {}, me: "Me", qaEpic: "OA-2", qaOwner: "Lead",
};
const ticket = (over: Partial<Ticket> = {}): Ticket => ({
  key: "AA-1", title: url("AA-1"), jiraStatus: { name: "Dev testing", category: "in_progress" },
  points: 3, sprint: "S207", isBug: false, isEpic: false, mine: true, ...over,
});

test("creates what is missing, with its status and points, once", async () => {
  const { call, writes } = spunmeter([]);
  assert.equal((await inspect(call, ctx, ticket())).action, "create");
  assert.equal(writes.length, 0);
  const done = await apply(call, ctx, ticket());
  assert.equal(done.issue, "OA-100");
  assert.match(writes[0], /create_issue.*"parent":"OA-1".*"assignee":"me"/);
  assert.deepEqual(writes.slice(1).map(w => w.split(" ")[0]).sort(), ["transition_issue", "update_issue"]);
  assert.equal((await inspect(call, ctx, ticket())).action, "none");
});

test("holds a ticket whose sprint has no epic, and skips finished ones", async () => {
  const { call, writes } = spunmeter([]);
  assert.deepEqual([(await apply(call, ctx, ticket({ sprint: "S208" }))).action, writes.length], ["cannot", 0]);
  assert.equal((await apply(call, ctx, ticket({ jiraStatus: { name: "Done", category: "done" } }))).action, "none");
  assert.equal(writes.length, 0);
});

test("syncs the dev ticket, not QA's copy, and leaves missing points alone", async () => {
  const { call, writes } = spunmeter([
    { key: "OA-10", title: url("AA-1"), parent: "OA-1", status: "To Do", storyPoints: 5 },
    { key: "OA-11", title: url("AA-1"), parent: "OA-2", status: "To Do" },
    { key: "OA-12", title: url("AA-10"), parent: "OA-1", status: "To Do" },
  ]);
  const row = await apply(call, ctx, ticket({ points: undefined, mine: false }));
  assert.equal(row.issue, "OA-10");
  assert.deepEqual(writes, ['transition_issue {"key":"OA-10","status":"In Progress"}']);
});

test("makes one QA ticket, for the owner, under the QA epic", async () => {
  const { call, writes } = spunmeter([{ key: "OA-10", title: url("AA-1"), parent: "OA-1", status: "To Do" }]);
  assert.deepEqual(await ensureQa(call, ctx, ticket(), true), { created: true });
  assert.equal(writes.length, 0);
  assert.deepEqual(await ensureQa(call, ctx, ticket(), false), { created: true, key: "OA-101" });
  assert.match(writes[0], /"type":"Task".*"parent":"OA-2".*"assignee":"Lead"/);
  assert.deepEqual(await ensureQa(call, ctx, ticket(), false), { created: false, key: "OA-101" });
  assert.equal(writes.length, 1);
});

test("a timed-out QA creation never passes off the dev ticket", async () => {
  const { call } = spunmeter([{ key: "OA-10", title: url("AA-1"), parent: "OA-1", status: "To Do" }], { slowCreate: true });
  await assert.rejects(ensureQa(call, ctx, ticket(), false), /slow/);
});

test("a ticket older than the search reaches is found in its own epic, not made again", async () => {
  const { call, writes } = spunmeter([{ key: "OA-10", title: url("AA-1"), parent: "OA-1", status: "In Progress", storyPoints: 3 }]);
  const row = await apply(call, { ...ctx, scope: ["OA-99"] }, ticket());
  assert.deepEqual([row.issue, row.action, writes.length], ["OA-10", "none", 0]);
});

test("a CMS ticket is found in its own epics and never filed under a sprint", async () => {
  const cms = (over = {}) => ticket({ key: "CMS-1", title: url("CMS-1"), sprint: "", points: undefined, ...over });
  const withBoard = { ...ctx, scope: ["OA-1"], boards: { CMS: { tasksEpic: "OA-40", bugsEpic: "OA-41", scope: ["OA-40", "OA-41", "OA-42"], missing: [] } } };
  const { call, writes } = spunmeter([{ key: "OA-10", title: url("CMS-1"), parent: "OA-42", status: "In Progress" }]);
  assert.deepEqual([(await inspect(call, withBoard, cms())).issue, writes.length], ["OA-10", 0]);
  const made = spunmeter([]);
  await apply(made.call, withBoard, cms({ isBug: true }));
  assert.match(made.writes[0], /"parent":"OA-41"/);
});

test("a CMS ticket once filed under a sprint epic is not made again", async () => {
  const withBoard = { ...ctx, scope: ["OA-1"], boards: { CMS: { tasksEpic: "OA-40", bugsEpic: "OA-41", scope: ["OA-40", "OA-41"], missing: [] } } };
  const { call } = spunmeter([{ key: "OA-10", title: url("CMS-1"), parent: "OA-1", status: "In Progress" }]);
  assert.equal((await inspect(call, withBoard, ticket({ key: "CMS-1", sprint: "", points: undefined }))).issue, "OA-10");
});

test("a whole sprint is previewed in a few requests, with the same answers", async () => {
  const tickets = Array.from({ length: 30 }, (_, n) => ticket({ key: `AA-${n + 1}`, title: url(`AA-${n + 1}`) }));
  const made = tickets.slice(0, 20).map((t, n) => ({ key: `OA-${n + 200}`, title: t.title, parent: "OA-1", status: "In Progress", storyPoints: n < 10 ? 3 : 8 }));
  const { call, writes, reads } = spunmeter(made);
  const rows = await inspectAll(call, { ...ctx, scope: ["OA-1"] }, tickets);
  assert.deepEqual(["none", "update", "create"].map(a => rows.filter(r => r.action === a).length), [10, 10, 10]);
  assert.equal(writes.length, 0);
  assert.ok(reads.length <= 8, `${reads.length} requests for 30 tickets: ${reads.join(" | ")}`);
});

test("QA tickets already there are ruled out together", async () => {
  const { call, reads } = spunmeter([{ key: "OA-9", title: url("AA-1"), parent: "OA-2", status: "To Do" }]);
  const missing = await withoutQa(call, ctx, [ticket(), ticket({ key: "AA-2", title: url("AA-2") })]);
  assert.deepEqual(missing.map(t => t.key), ["AA-2"]);
  assert.ok(reads.length <= 2);
});

test("when SpunMeter stays busy the preview stops instead of waiting for every ticket", async () => {
  let asked = 0;
  const call = (async (tool: string, args: any) => {
    if (args.query?.includes("type = Epic")) return { issues: [{ key: "OA-1", title: "s207 Sprint Tasks" }] };
    if (++asked > 1) throw new Error("SpunMeter is busy (too many requests); try again in a minute");
    return { issues: [] };
  }) as any;
  await assert.rejects(inspectAll(call, { ...ctx, scope: ["OA-1"] }, [ticket(), ticket({ key: "AA-2" }), ticket({ key: "AA-3" })]), /busy/);
  assert.ok(asked <= 3);
});

test("estimate and assignee go with the points, in one change, also from a bulk preview", async () => {
  const { call, writes } = spunmeter([{ key: "OA-10", title: url("AA-1"), parent: "OA-1", status: "In Progress", storyPoints: 3 }]);
  const own = { ...ctx, scope: ["OA-1"], members: ["Sam Lee"] };
  const t = ticket({ jiraStatus: { name: "In Progress", category: "in_progress" }, estimate: 24, assignee: "Sam Lee" });
  const [row] = await inspectAll(call, own, [t]);
  assert.deepEqual([row.setEstimate, row.setAssignee, row.setPoints], [24, "Sam Lee", undefined]);
  await apply(call, own, t);
  assert.deepEqual(writes, ['update_issue {"key":"OA-10","estimateHours":24,"assignee":"Sam Lee"}']);
  assert.equal((await inspect(call, own, t)).action, "none");
});

test("another ticket's issue that mentions this one is never written", async () => {
  const other = { key: "OA-20", title: "https://x/browse/AA-2 - regression from AA-1", parent: "OA-1", status: "In Progress", assignee: "Me" };
  const t = ticket({ estimate: 40, assignee: "Sam Lee", jiraStatus: { name: "In Progress", category: "in_progress" } });
  const alone = spunmeter([other]);
  // AA-1 gets an issue of its own.
  assert.equal((await apply(alone.call, { ...ctx, members: ["Sam Lee"] }, t)).action, "create");
  assert.ok(!alone.writes.some(w => w.includes("OA-20")));
  const both = spunmeter([other, { key: "OA-10", title: url("AA-1"), parent: "OA-1", status: "In Progress", assignee: "Sam" }]);
  assert.equal((await inspect(both.call, ctx, t)).issue, "OA-10");
});

test("writing many tickets reads once, not once per ticket", async () => {
  const tickets = Array.from({ length: 10 }, (_, n) => ticket({ key: `BB-${n + 1}`, title: url(`BB-${n + 1}`) }));
  const { call, writes, reads } = spunmeter([]);
  const read = await prepare(call, { ...ctx, scope: ["OA-1"] }, tickets);
  for (const t of tickets) await apply(call, read(t), t);
  assert.equal(writes.filter(w => w.startsWith("create_issue")).length, 10);
  assert.equal(writes.length, 30);
  assert.ok(reads.length <= 8, `${reads.length} reads: ${reads.join(" | ")}`);
});

test("logging time moves the status along with the fields", async () => {
  const sm = spunmeter([{ key: "OA-9", title: "OMGXI-1 Thing", parent: "OA-1", status: "In Progress" }]);
  const ctx = { statuses: parseStatuses(["To Do (todo)", "In Progress (in progress)", "In Review (in progress)", "Done (done)"]), map: {}, members: [] };
  const why = await followJira(sm.call, ctx, "OMGXI-1", "OA-9", { status: { name: "Dev testing", category: "in_progress" }, points: 3 });
  assert.equal(why, undefined);
  assert.deepEqual(sm.writes.map(w => w.split(" ")[0]), ["update_issue", "transition_issue"]);
  assert.match(sm.writes[1], /In Review/);
});

test("a refused move is reported and keeps the fields; another ticket's issue is left alone", async () => {
  const sm = spunmeter([{ key: "OA-9", title: "OMGXI-1 Thing", parent: "OA-1", status: "To Do" }]);
  const ctx = { statuses: parseStatuses(["To Do (todo)", "Blocked (in progress)", "Done (done)"]), map: {}, members: [] };
  const jira = { status: { name: "Blocked", category: "in_progress" as const }, points: 3 };
  assert.match((await followJira(sm.call, ctx, "OMGXI-1", "OA-9", jira))!, /can't move to Blocked, only to To Do or |can't move to Blocked, only to In Progress/);
  assert.deepEqual(sm.writes.map(w => w.split(" ")[0]), ["update_issue"]);
  await followJira(sm.call, ctx, "OMGXI-2", "OA-9", jira);
  assert.equal(sm.writes.length, 1);
});
