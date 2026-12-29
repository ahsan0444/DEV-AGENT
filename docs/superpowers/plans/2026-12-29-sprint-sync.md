# Sprint Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans (native execution).

**Goal:** Sprint screen that syncs Jira tickets to SpunMeter, automatic QA tickets, QA time routing, epic and status settings.

**Architecture:** Pure logic and SpunMeter orchestration in libs that take a `call` function, so they are tested against a fake. One new router `/api/sprint` holds database and Jira access. The UI uses `fetch`, as the other SpunMeter screens do.

**Spec:** `docs/superpowers/specs/2026-12-29-sprint-sync-design.md`

## Global Constraints

- No SpunMeter status name in code; categories are `todo`, `in_progress`, `done`.
- Never write a done status, never move a ticket to an earlier category, never create without searching first.
- Jira is only read. Basecamp is untouched. No new dependency.
- Tests use fakes; runtime checks use a database copy and no real SpunMeter writes.

## Review Focus

- A key that is a prefix of another (`OMGXI-1` / `OMGXI-10`): must not match.
- A dev ticket not assigned to you with a newer QA copy: time goes on the dev ticket.
- Missing sprint epic: held, never put in another sprint.
- Story points absent in Jira: SpunMeter points untouched.
- Timed-out QA create: must not report the dev ticket as the QA ticket.

## Tasks

### 1. `api-server/src/lib/status.ts` + `test/status.test.ts`
- `type Category = "todo" | "in_progress" | "done"`; `type Status = { name: string; category: Category }`
- `parseStatuses(list: string[]): Status[]` reads `"In Progress (in progress)"`.
- `targetStatus(jira: Status, spun: Status[], map: Record<string, {to?: string; qa?: boolean}>, current?: Status): string | undefined` — undefined means leave as is.
- `needsQa(jiraName: string, map): boolean`, default true for `Dev testing` and `QA Testing`.

### 2. `lib/spunmeter.ts` changes, tests in `test/spunmeter.test.ts`
- `qaCopies(call, epic, ticket): Promise<{key: string; assignee?: string}[]>`
- `findIssue(..., skip?: Set<string>)` excludes keys.
- `pickEpic`: a ticket with a sprint gets that sprint's epic or nothing.
- `createIssue` accepts `assignee?: string` and `find?: () => Promise<string | undefined>` for the after-timeout lookup.

### 3. `lib/sprint-sync.ts` + `test/sprint-sync.test.ts`
- `type Ticket = { key; title; jiraStatus: Status; points?: number; sprint: string; isBug: boolean; isEpic: boolean; mine: boolean; qaExists?: boolean }`
- `inspect(call, ctx, ticket): Promise<Row>` where `Row = { key; action: "create"|"update"|"none"|"cannot"; issue?; status?; points?; setStatus?; setPoints?; why? }`
- `apply(call, ctx, ticket): Promise<Row>` re-inspects, then writes.
- `ensureQa(call, ctx, ticket, dryRun): Promise<string | undefined>` returns the key created (or `"new"` on a dry run), undefined when a copy exists.

### 4. `routes/sprint.ts`, `lib/jira.ts`, `lib/sprint-config.ts`
- Setting `spunmeterConfig` (JSON): `{statusMap, tasksEpic, bugsEpic, qaEpic, qaOwner, autoQa, logQa}`.
- `jiraSprints()`, `jiraSprintTickets(sprintId)`, `jiraStatuses()`, points field found by name "Story Points".
- `GET/PUT /config`, `GET /tickets`, `POST /inspect`, `POST /sync` (max 20 keys), `POST /qa`.

### 5. `routes/spunmeter.ts`
- Push and resync: epic overrides, QA copies skipped unless `logQa` or assigned to you, QA ticket created when `logQa` and none.

### 6. UI
- `pages/sprint.tsx` + nav entry; `components/spunmeter-settings.tsx` in Settings; automatic QA check every 15 minutes in `App.tsx`.

### 7. Verify
- `pnpm test` in api-server and devlog, typecheck, UI build, screens on a database copy.
