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
│   └── devlog/             # React + Vite frontend (main app)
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

## Application: DevLog

A daily work time tracker for software engineers with integrations for Basecamp, Jira, Bitbucket, and Gmail.

### Features
- Daily time log: add/edit/delete time entries with ticket IDs, times, descriptions
- Jira integration: search tickets to autocomplete entry forms
- Bitbucket integration: view recent commits to use as entry descriptions
- End-of-day submission: sends formatted email via Gmail + pushes time entries to Basecamp
- Settings page: configure Basecamp todo list IDs and email recipients

### Environment Secrets (all required)
- `BASECAMP_API_TOKEN` — Basecamp API token
- `BASECAMP_USER_ID` — Basecamp person ID
- `BASECAMP_PROJECT_ID` — Basecamp project ID
- `GMAIL_USER` — Gmail address for sending emails
- `GMAIL_APP_PASSWORD` — Gmail App Password
- `EMAIL_RECIPIENTS` — Comma-separated team lead emails
- `JIRA_BASE_URL` — Jira instance URL (e.g. https://oliveruk.atlassian.net)
- `JIRA_USER_EMAIL` — Jira login email
- `JIRA_API_TOKEN` — Jira API token
- `BITBUCKET_USERNAME` — Bitbucket username
- `BITBUCKET_APP_PASSWORD` — Bitbucket app password

### API Routes
- `GET /api/entries?date=YYYY-MM-DD`
- `POST /api/entries`
- `PUT /api/entries/:id`
- `DELETE /api/entries/:id`
- `POST /api/entries/submit-day`
- `GET /api/integrations/jira/search?query=`
- `GET /api/integrations/bitbucket/commits?date=`
- `GET /api/integrations/basecamp/todo-lists`
- `GET /api/settings`
- `PUT /api/settings`

### DB Schema (lib/db/src/schema/)
- `time_entries` — stores all time log entries per day
- `settings` — key/value store for app settings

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
