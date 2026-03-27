# DevAgent — Mac Desktop Setup Guide

This guide shows you how to run DevAgent as a native-feeling Mac desktop app so it sits in your Dock, has its own window (no browser chrome), and launches with a single click.

---

## Prerequisites

- **Node.js 18+** installed (check with `node -v`)
- **pnpm** installed: `npm install -g pnpm`
- This repository cloned locally: `git clone <your-repo-url>`

---

## Step 1 — Set up environment secrets

Copy the example env file and fill in your credentials:

```bash
cp .env.example .env
```

Open `.env` and fill in every value:

```env
# Basecamp
BASECAMP_API_TOKEN=your_basecamp_api_token
BASECAMP_USER_ID=your_basecamp_person_id
BASECAMP_PROJECT_ID=your_basecamp_project_id

# Gmail (use App Password, not your real password)
GMAIL_USER=ahsan.zaheer@jintech.com
GMAIL_APP_PASSWORD=your_16_char_app_password

# Email recipients
EMAIL_RECIPIENTS=hamed@jintech.com

# Jira
JIRA_BASE_URL=https://oliveruk.atlassian.net
JIRA_USER_EMAIL=ahsan.zaheer@jintech.com
JIRA_API_TOKEN=your_jira_api_token

# Bitbucket
BITBUCKET_USERNAME=ahsan0444
BITBUCKET_APP_PASSWORD=your_bitbucket_app_password
```

> **Gmail App Password**: Go to your Google Account → Security → 2-Step Verification → App Passwords. Generate one for "Mail" / "Other (Custom name)".

> **Jira API Token**: Go to https://id.atlassian.com/manage-profile/security/api-tokens → Create API token.

> **Bitbucket App Password**: Go to Bitbucket → Personal Settings → App Passwords. Grant: Repositories (Read), Pull Requests (Read), Account (Read).

> **Basecamp API Token**: Go to https://launchpad.37signals.com/integrations → Personal Access Token. Your User ID and Project ID are in the Basecamp URL when you open your project.

---

## Step 2 — Install dependencies

```bash
pnpm install
```

---

## Step 3 — Set up the database

The app uses a local PostgreSQL database. Make sure PostgreSQL is running, then push the schema:

```bash
pnpm --filter @workspace/db run push
```

---

## Step 4 — Run the app (dev mode)

Start both the API server and the frontend in two terminal tabs:

**Terminal 1 — API server:**
```bash
pnpm --filter @workspace/api-server run dev
```

**Terminal 2 — Frontend:**
```bash
pnpm --filter @workspace/devlog run dev
```

The app will be at: `http://localhost:<PORT>/`

---

## Step 5 — Wrap as a Mac desktop app

Pick the method that suits you best. **Option A is the simplest**. Since DevAgent ships with a PWA manifest, Option B (Safari Add to Dock) works seamlessly with the correct icon and name.

---

### Option A — Chrome/Arc "Create Shortcut" (simplest, no install needed)

1. Open DevAgent in **Google Chrome** or **Arc**
2. Click the three-dot menu (⋮) → **Save and Share** → **Create Shortcut…** (Chrome) or **Open as App** (Arc)
3. Check **"Open as window"** → click **Create**
4. Find the new app in Launchpad, drag it to your Dock

The app now opens in its own window with no browser chrome, just like a native app.

---

### Option B — Safari "Add to Dock" ⭐ Recommended (macOS Sonoma 14+ only)

DevAgent ships with a full PWA manifest and icon — this method gives you the proper DevAgent icon in your Dock.

1. Open DevAgent in **Safari**
2. Click **File** → **Add to Dock…**
3. Name it "DevAgent" → click **Add**
4. It now appears in your Dock with the purple `>_` icon as a standalone app

---

### Option C — Nativefier (full Electron wrapper, most native-feeling)

This creates a proper `.app` bundle you can put in `/Applications`.

**Install nativefier:**
```bash
npm install -g nativefier
```

**Build the app:**
```bash
nativefier \
  --name "DevAgent" \
  --darwin-dark-mode-support \
  --single-instance \
  "http://localhost:<PORT>/"
```

This creates a `DevAgent-darwin-arm64/` folder. Inside you'll find `DevAgent.app`.

**Install it:**
```bash
cp -r "DevAgent-darwin-arm64/DevAgent.app" /Applications/
```

Open it from Launchpad or drag it to your Dock.

> **Note**: Replace `<PORT>` with the actual port the devlog frontend runs on. Check the terminal output — it will say something like `Local: http://localhost:18748/`.

---

## Step 6 — Auto-start the servers on login (optional)

If you want the API and frontend to start automatically when you log in to your Mac, use a simple shell script.

### Simple shell script approach

Create `start-devagent.sh` in your home folder:

```bash
#!/bin/bash
cd /path/to/devagent-repo

# Load env vars
export $(grep -v '^#' .env | xargs)

# Start API server in background
pnpm --filter @workspace/api-server run dev &
API_PID=$!
echo "API server started (PID $API_PID)"

# Start frontend in background
pnpm --filter @workspace/devlog run dev &
FRONTEND_PID=$!
echo "Frontend started (PID $FRONTEND_PID)"

echo "DevAgent is running. Open the app from your Dock."
wait
```

Make it executable:
```bash
chmod +x ~/start-devagent.sh
```

Add it to **Login Items**: System Settings → General → Login Items → add `start-devagent.sh`.

---

## Troubleshooting

| Problem | Fix |
|---------|-----|
| Blank screen in app | Make sure both the API server and frontend are running |
| "Jira not configured" | Check `JIRA_BASE_URL`, `JIRA_USER_EMAIL`, `JIRA_API_TOKEN` in `.env` |
| Email not sending | Verify `GMAIL_APP_PASSWORD` is an App Password (not your real Gmail password) |
| Basecamp push fails | Check `BASECAMP_API_TOKEN`, `BASECAMP_USER_ID`, `BASECAMP_PROJECT_ID` |
| Port already in use | Another process is using the port — kill it with `lsof -ti:<port> | xargs kill` |
| Database error | Make sure PostgreSQL is running: `brew services start postgresql@16` |

---

## Quick reference

| Command | What it does |
|---------|-------------|
| `pnpm install` | Install all dependencies |
| `pnpm --filter @workspace/db run push` | Push DB schema changes |
| `pnpm --filter @workspace/api-spec run codegen` | Regenerate API client after spec changes |
| `pnpm --filter @workspace/api-server run dev` | Start API server |
| `pnpm --filter @workspace/devlog run dev` | Start frontend |
