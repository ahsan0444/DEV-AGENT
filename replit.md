# Workspace

## Overview

pnpm workspace monorepo using TypeScript. Each package manages its own dependencies.

## Stack

- **Monorepo tool**: pnpm workspaces
- **Node.js version**: 24
- **Package manager**: pnpm
- **TypeScript version**: 5.9
- **API framework**: Express 5
- **Database**: PostgreSQL + Drizzle ORM
- **Validation**: Zod (`zod/v4`), `drizzle-zod`
- **API codegen**: Orval (from OpenAPI spec)
- **Build**: esbuild (CJS bundle)

## Structure

```text
artifacts-monorepo/
├── artifacts/
│   ├── api-server/         # Express API server (all backend routes)
│   └── devlog/             # React + Vite frontend (main app — "DevAgent")
├── lib/
│   ├── api-spec/           # OpenAPI spec + Orval codegen config
│   ├── api-client-react/   # Generated React Query hooks
│   ├── api-zod/            # Generated Zod schemas from OpenAPI
│   └── db/                 # Drizzle ORM schema + DB connection
├── scripts/                # Utility scripts
├── pnpm-workspace.yaml
├── tsconfig.base.json
├── tsconfig.json
└── package.json
```

## Application: DevFlow

A Mac-style daily work time tracker for Ahsan Zaheer @ Jin Technologies.  
Integrates with Basecamp, Jira, Bitbucket, and Gmail.

### Features
- **Daily time log**: add/edit/delete entries (ticket ID, start/end time, description); drag-to-reorder with @dnd-kit
- **Quick Add panel**: right-side collapsible panel shows assigned Jira tickets (grouped by status) and Bitbucket PRs/commits — click any item to prefill a new entry
- **Continue last entry**: button on last entry pre-fills start time from that entry's end time
- **Copy log as text**: clipboard icon copies the day's log in plain text
- **Keyboard shortcut**: press `N` anywhere on the Daily Log page to open the new entry modal
- **Quick duration chips**: +30m / +1h / +1.5h / +2h / Now in entry modal
- **Per-ticket hours**: header shows time breakdown per ticket
- **End-of-day submission**: sends team-format plain-text email via Gmail + pushes to Basecamp latest sprint todo list
- **Smart Basecamp sync**: auto-selects the latest sprint (highest list ID) from configured list IDs; creates todos for user's own tickets
- **Settings page**: configure email recipients, Basecamp sprint list IDs, email greeting ("AOA Sir,"), and email signature

### Email Format (sent via Gmail)
```
{emailGreeting}

Please find below my work log for {DD/MM/YY}:
[summary line]

{HH:MM} {HH:MM}  {TICKET} – {Description}
...

{emailSignature}
```

### Environment Secrets (all required)
- `BASECAMP_API_TOKEN` — Basecamp API token
- `BASECAMP_USER_ID` — Basecamp person ID
- `BASECAMP_PROJECT_ID` — Basecamp project ID
- `GMAIL_USER` — Gmail address for sending emails
- `GMAIL_APP_PASSWORD` — Gmail App Password
- `EMAIL_RECIPIENTS` — Comma-separated team lead emails
- `JIRA_BASE_URL` — Jira instance URL (https://oliveruk.atlassian.net)
- `JIRA_USER_EMAIL` — ahsan.zaheer@jintech.com
- `JIRA_API_TOKEN` — Jira API token
- `BITBUCKET_USERNAME` — ahsan0444
- `BITBUCKET_APP_PASSWORD` — Bitbucket app password

### API Routes
- `GET  /api/entries?date=YYYY-MM-DD`
- `POST /api/entries`
- `PUT  /api/entries/:id`
- `DELETE /api/entries/:id`
- `POST /api/entries/submit-day`
- `GET  /api/integrations/jira/search?query=`
- `GET  /api/integrations/jira/my-tickets`
- `GET  /api/integrations/bitbucket/commits?date=`
- `GET  /api/integrations/bitbucket/my-prs`
- `GET  /api/settings`
- `PUT  /api/settings`

### Key Frontend Files
- `artifacts/devlog/src/pages/daily-log.tsx` — main page (entries, DnD, Quick Add panel)
- `artifacts/devlog/src/components/layout.tsx` — responsive sidebar shell
- `artifacts/devlog/src/components/entry-modal.tsx` — entry form with continue/quick-duration
- `artifacts/devlog/src/pages/settings.tsx` — settings form
- `artifacts/devlog/src/hooks/use-entries.ts` — CRUD + submit-day hook (stable empty-array refs)
- `artifacts/devlog/src/hooks/use-integrations.ts` — Jira/Bitbucket data hooks (stable empty-array refs)

### DB Schema (lib/db/src/schema/)
- `time_entries` — stores all time log entries per day
- `settings` — key/value store for app settings (emailGreeting, emailSignature, emailRecipients, basecampTodoListIds)

### Important Implementation Notes
- Zod must be imported as `"zod/v4"` in api-server routes (not `"zod"`)
- Jira API uses POST `/rest/api/3/search/jql` (the old GET `/search` returns 410 Gone)
- Bitbucket commits: use `/2.0/repositories?role=member` (not `/2.0/repositories/${username}`)
- Hooks must use module-level stable empty arrays (`EMPTY_ENTRIES: TimeEntry[] = []`) instead of `|| []` fallbacks to prevent infinite render loops from reference instability

## TypeScript & Composite Projects

Every package extends `tsconfig.base.json` which sets `composite: true`. The root `tsconfig.json` lists all packages as project references. This means:

- **Always typecheck from the root** — run `pnpm run typecheck`
- **`emitDeclarationOnly`** — we only emit `.d.ts` files during typecheck
- **Project references** — when package A depends on package B, A's `tsconfig.json` must list B in its `references` array.

## Root Scripts

- `pnpm run build` — runs `typecheck` first, then recursively runs `build` in all packages
- `pnpm run typecheck` — runs `tsc --build --emitDeclarationOnly` using project references
- `pnpm --filter @workspace/api-spec run codegen` — regenerate client from OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema changes
