# Sprint sync, QA tickets and SpunMeter epics

Date: 2026-12-29. Status: approved.

## Intent

DevAgent already logs time to SpunMeter. Keeping SpunMeter tickets in step with
Jira is still manual, and QA tickets are created by hand. This work makes the
app do both, so people spend no time mirroring tickets and QA can log time on
their own copy.

## Goals

1. One screen that shows a sprint's Jira tickets beside their SpunMeter tickets,
   and syncs missing tickets, story points and status in one click.
2. QA copies under the `QA Testing` epic, created automatically when a Jira
   ticket reaches `Dev testing`.
3. QA people can log time on the QA copy through the app.
4. The epics new tickets go under are selectable in Settings.

## Non-goals

- No change to Basecamp sync or its settings. Basecamp is removed only when the
  user says so.
- No sync from SpunMeter back to Jira. Jira is never written.
- No syncing while the app is closed.
- The other enhancement ideas (missing-hours warnings, resumable pushes,
  stand-up text, timers, tray quick log) are a later design.

## Anti-goals

- Duplicate tickets. The team and clients see them.
- Changing anything QA owns on a QA ticket after it is created.
- Marking a ticket `Done`.

## Approaches considered

| Approach | Trade-off |
|---|---|
| A. Manual sync with preview; QA tickets automatic (**chosen**) | One click per sync, nothing unexpected appears. |
| B. Everything syncs in the background | Less clicking, but wrong tickets appear unnoticed and clients can see them. |
| C. Scheduled job outside the app | Runs with the app closed, but needs hosting and shared tokens. |

## Sprint sync screen

A new page in the app.

- Sprint selector, defaulting to the active Jira sprint. The sprint is chosen by
  its Jira sprint id, never `openSprints()`, which matches old unclosed sprints.
- Lists every ticket in the sprint, with a "mine only" filter. General-work
  tickets (the `Sprint Tickets` setting) are left out.
- Columns: ticket, Jira status, SpunMeter status, Jira points, SpunMeter points,
  planned action (create, update, nothing, cannot).
- A ticket's SpunMeter counterpart is chosen as the push chooses it, but never
  from the QA epic. So an open ticket carried over from an earlier sprint is
  updated, and a `Done` one from an earlier sprint gets a new ticket.
- Jira epics, and Jira tickets already done with no SpunMeter ticket, are not
  created. Sub-tasks are.
- "Sync" opens nothing new: the table is the preview. The button states the
  counts, for example "Create 4, update 9". It acts on the rows currently shown.
- Each row reports its own result. A failure does not stop the others. Running
  sync again only does what is still different.

### What sync writes

- **Create** a missing ticket under `sNNN Sprint Tasks` or `sNNN Sprint Bugs`,
  with the same title format and assignee rule the push already uses. If that
  sprint's epic does not exist, the row is "cannot: no sprint epic". The push
  holds the entry for the same reason, instead of using an older sprint's epic as
  it does today.
- **Status**: by the status mapping below.
- **Story points**: copy Jira's value when it has one and it differs. Never clear points. The Jira field is found by its name, "Story Points"; on
  this site it is `customfield_10004`, not the `customfield_10016` that
  `routes/integrations.ts` reads.

## Status mapping

SpunMeter has three statuses today and will get a longer pipeline later. That
change must need no code change and no new release.

- SpunMeter statuses and their categories (todo, in progress, done) are read from
  the project on each sync. No SpunMeter status name is written into the code,
  including the existing `Done` checks, which move to the done category.
- Each Jira status maps to a SpunMeter status, chosen in this order:
  1. the user's choice in Settings;
  2. a SpunMeter status with the same name, ignoring case and spaces, so a new
     `Dev testing` column is used as soon as it exists;
  3. by category: Jira "To Do" to the first todo status, Jira "In Progress" to the
     first in-progress status. `Blocked` follows the same rule.
- A done-category status is never written, whatever the mapping says, and a
  ticket already in one is never moved.
- A ticket is never moved back to an earlier category: one in progress stays in
  progress when Jira says `To Do` or `Blocked`.
- A mapping that names a status that no longer exists falls back to rules 2 and 3
  and is flagged in Settings.
- If the pipeline does not allow a direct move, the row is "cannot", naming the
  moves that are allowed. The app does not walk a ticket through several columns.

## QA tickets

- Trigger: a ticket in the active sprint is in a Jira status marked "needs QA
  ticket" (default `Dev testing` and `QA Testing`) and has no ticket under the QA epic, in any status, naming its Jira key in its
  title or description.
- The new ticket: under the QA epic, type `Task`, title in the existing
  `<jira url> - <summary>` form, assigned to the configured QA owner.
- After creation the app never changes its assignee, status or points.
- The check runs when the app starts and every 15 minutes while it is open. It
  searches immediately before creating. After a timed-out create it looks in the
  QA epic only, so the dev ticket is not mistaken for the new one.
- Off by default. Turning it on shows the tickets it would create first. One
  person on the team should have it on; two apps checking at once could create
  the same ticket twice.
- Each creation is listed in the app, so nothing appears silently.

## Which ticket gets the time

A Jira key can now have a dev ticket and a QA ticket.

- Setting "I log QA time", off by default.
- Off: QA epic tickets are never chosen, unless assigned to you. (Today the app
  can pick the QA copy for a ticket that is not yours.)
- On: the QA epic ticket is chosen. If there is none, the push creates it,
  whatever the Jira status or sprint. General-work tickets behave as before.

## Where tickets are looked for

Time logging and sync search only these epics, top to bottom: the chosen Tasks
and Bugs epics, the last three sprints' epics newest first, then epics ticked in
Settings in the order ticked. The first match wins. A ticket in no epic at all is
checked last. A ticket in any other epic counts as missing and is created in its sprint epic. With "I log QA time" on,
only the QA epic is searched. Requests SpunMeter rejects with 429 are retried.

## Settings

A "SpunMeter" section:

- Statuses follow Jira automatically. The screen only asks which Jira statuses
  get a QA ticket; per-status overrides sit under "Advanced".
- Epics: three pickers, **Tasks epic**, **Bugs epic** and **QA epic**. Each
  defaults to automatic: the ticket's sprint epic by number, and `QA Testing`.
  A picked epic is used instead, for sync and push alike.
- QA owner: picker of project members, default Hamed Farouk.
- Automatic QA tickets: on or off.
- I log QA time: on or off.

## Fields Jira owns

Story points, estimate (Jira's original estimate) and assignee are copied by
Sync and by every log push, on the ticket the time went to (never QA's copy).
Nothing is cleared. The assignee stops following from `Dev testing` onward, and
is set only when the Jira name matches one SpunMeter member.

## Who Sync acts on

The `syncAll` setting is off by default: Sync and QA creation then act only on
your own tickets, and a log push updates fields only on those. It is a local
setting, not a permission.

## CMS board

Jira `OMGCMS` has no sprints. Its tickets are looked for in the `FE CMS tasks`,
`FE CMS bugs` and `FE Alpaca tasks` epics (then the usual ones), new ones are
filed under the CMS tasks or bugs epic, and the Sprint screen lists the board.

## Request limit

SpunMeter limits requests per minute and may say so as a tool error. Previews
read in bulk, one connection is reused, and a busy answer is waited out; if it
stays busy the run stops rather than waiting once per ticket.

## Constraints

- Sync and push can be run by anyone. Each searches just before creating; two
  people creating the same ticket within the same seconds is an accepted risk.

- SpunMeter is used through its MCP endpoint, as now.
- A write that times out is never blindly repeated: search first.
- Each person uses their own SpunMeter and Jira tokens.
- Development and testing use a copy of the database. Tests that would create or
  change real SpunMeter tickets use a fake endpoint; real writes need the user's
  approval.

## Left to the builder

Page layout, request batching, caching, how status and points are read in bulk,
and whether the automatic check runs in the server or the UI.
