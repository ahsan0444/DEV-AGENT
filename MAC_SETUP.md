# DevAgent — Mac Desktop Setup Guide

This guide shows you how to run DevAgent as a native-feeling Mac desktop app so it sits in your Dock, has its own window (no browser chrome), and launches with a single click.

---

## Prerequisites

- **Node.js 18+** installed (check with `node -v`)
- **pnpm** installed: `npm install -g pnpm`
- **PostgreSQL** running locally (see Step 3)
- This repository cloned locally: `git clone <your-repo-url>`

---

## Step 1 — Set up environment secrets

Copy the example env file and fill in your credentials:

```bash
cp .env.example .env
```

Open `.env` and fill in every value. The full list of required variables:

```env
# Database (local PostgreSQL)
DATABASE_URL=postgresql://<your-mac-username>@localhost:5432/devagent

# Ports (API server and frontend run on separate ports)
PORT=5001
FRONTEND_PORT=3000
BASE_PATH=/

# Basecamp
BASECAMP_API_TOKEN=your_basecamp_api_token
BASECAMP_USER_ID=your_basecamp_person_id
BASECAMP_PROJECT_ID=your_basecamp_project_id

# Gmail (use App Password, not your real password)
GMAIL_USER=you@example.com
GMAIL_APP_PASSWORD=your_16_char_app_password

# Email recipients
EMAIL_RECIPIENTS=recipient@example.com

# Jira
JIRA_BASE_URL=https://yourorg.atlassian.net
JIRA_USER_EMAIL=you@example.com
JIRA_API_TOKEN=your_jira_api_token

# Bitbucket
BITBUCKET_USERNAME=yourusername
BITBUCKET_APP_PASSWORD=your_bitbucket_app_password
```

> **Important — Port 5000 is blocked on macOS:** macOS Ventura/Sonoma reserves port 5000 for AirPlay Receiver. Use `PORT=5001` (or any other free port) for the API server.

> **Gmail App Password**: Go to your Google Account → Security → 2-Step Verification → App Passwords. Generate one for "Mail" / "Other (Custom name)".

> **Jira API Token**: Go to https://id.atlassian.com/manage-profile/security/api-tokens → Create API token.

> **Bitbucket App Password**: Go to Bitbucket → Personal Settings → App Passwords. Grant: Repositories (Read), Pull Requests (Read), Account (Read).

> **Basecamp API Token**: Go to https://launchpad.37signals.com/integrations → Personal Access Token. Your User ID and Project ID are in the Basecamp URL when you open your project.

---

## Step 2 — Install dependencies

```bash
pnpm install
```

> **Note:** The `pnpm-workspace.yaml` has been updated to include macOS native binaries for rollup, esbuild, and TailwindCSS. If you cloned an older version, make sure you have the latest `pnpm-workspace.yaml` before installing.

---

## Step 3 — Set up the database

The app uses a local PostgreSQL database. Install and start PostgreSQL if you haven't already:

```bash
# Install (if needed)
brew install postgresql@16

# Start the service
brew services start postgresql@16

# Create the database
createdb devagent
```

Push the schema:

```bash
pnpm --filter @workspace/db run push
```

> If you see "No changes detected", the schema is already up to date.

---

## Step 4 — Run the app

### Option A — Single command (recommended)

Use the included startup script to start both servers at once:

```bash
./start-devagent.sh
```

This builds the API server, starts it on `PORT` (default 5001), and starts the Vite dev server on `FRONTEND_PORT` (default 3000). Open **http://localhost:3000** in your browser.

### Option B — Two terminals (for development / debugging)

**Terminal 1 — API server:**
```bash
export $(grep -v '^#' .env | xargs) && pnpm --filter @workspace/api-server run dev
```

**Terminal 2 — Frontend:**
```bash
export $(grep -v '^#' .env | xargs) && pnpm --filter @workspace/devlog run dev
```

The frontend proxies all `/api/*` requests to the API server automatically — no manual URL configuration needed.

---

## Step 5 — Add DevAgent to your Dock

Once the servers are running, you can pin DevAgent to your Dock so you can open it with one click — no browser address bar, no tabs.

1. Make sure the servers are running (`./start-devagent.sh`)
2. Open **Safari** and go to `http://localhost:3000`
3. In the menu bar choose **File → Add to Dock…** (macOS Sonoma+), or click the **Share** button in the toolbar and choose **Add to Dock**
4. Set the name to **DevAgent** and click **Add**

The DevAgent icon will appear in your Dock and opens the app in a standalone window.

---

## Step 6 — Auto-start servers on login (optional)

Run the included script to create `DevAgentAutoStart.app` in `/Applications`. This is a silent background app that starts the servers automatically when you log in.

```bash
./create-login-item-app.sh
```

Then add it to Login Items:

1. Open **System Settings** → **General** → **Login Items & Extensions**
2. Under "Open at Login", click **+**
3. Navigate to `/Applications` and select **DevAgentAutoStart**
4. Click **Add**

From now on, the servers start silently in the background on login. When you click the Dock icon the app opens instantly (no waiting for startup).

---

## Troubleshooting

| Problem | Fix |
|---------|-----|
| Servers not running after login | Make sure `DevAgentAutoStart.app` is in Login Items: System Settings → General → Login Items → **+** → select `/Applications/DevAgentAutoStart`. Re-run `./create-login-item-app.sh` if needed. |
| Blank screen in app | Make sure both the API server and frontend are running. Check `/tmp/devagent.log` for errors. |
| `EADDRINUSE` on port 5000 | macOS reserves port 5000 for AirPlay. Change `PORT=5001` in `.env`. |
| `Cannot find module @rollup/rollup-darwin-arm64` | Run `pnpm install` again — the workspace overrides were updated to include macOS native binaries. |
| "Jira not configured" | Check `JIRA_BASE_URL`, `JIRA_USER_EMAIL`, `JIRA_API_TOKEN` in `.env` |
| Email not sending | Verify `GMAIL_APP_PASSWORD` is an App Password (not your real Gmail password) |
| Basecamp push fails | Check `BASECAMP_API_TOKEN`, `BASECAMP_USER_ID`, `BASECAMP_PROJECT_ID` |
| Database error | Make sure PostgreSQL is running: `brew services start postgresql@16` |
| `DATABASE_URL` missing | Add `DATABASE_URL=postgresql://<username>@localhost:5432/devagent` to `.env` |

---

## Quick reference

| Command | What it does |
|---------|-------------|
| `./start-devagent.sh` | Start both API server and frontend |
| `./create-login-item-app.sh` | Create `DevAgentAutoStart.app` for auto-start on login |
| `pnpm install` | Install all dependencies |
| `pnpm --filter @workspace/db run push` | Push DB schema changes |
| `pnpm --filter @workspace/api-spec run codegen` | Regenerate API client after spec changes |
| `pnpm --filter @workspace/api-server run dev` | Build + start API server (dev mode) |
| `pnpm --filter @workspace/devlog run dev` | Start frontend (Vite dev server) |
