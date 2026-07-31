#!/bin/bash
# DevAgent restart script — stops any running servers then starts fresh

set -e

export PATH="/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:$PATH"

REPO_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$REPO_DIR"

# Load environment variables from .env
if [ ! -f .env ]; then
  echo "ERROR: .env file not found. Copy .env.example to .env and fill in your credentials."
  exit 1
fi

export $(grep -v '^#' .env | xargs)

# Validate required env vars
for VAR in DATABASE_URL PORT FRONTEND_PORT BASE_PATH; do
  if [ -z "${!VAR}" ]; then
    echo "ERROR: $VAR is not set in .env"
    exit 1
  fi
done

# ── Stop any running instances ───────────────────────────────────────────────

stop_on_port() {
  local port=$1
  local label=$2
  local pids
  pids=$(lsof -ti tcp:"$port" 2>/dev/null || true)
  if [ -n "$pids" ]; then
    echo "Stopping $label (port $port, PID(s): $pids)..."
    echo "$pids" | xargs kill -TERM 2>/dev/null || true
    # Give processes a moment to exit gracefully, then force-kill stragglers
    sleep 1
    local remaining
    remaining=$(lsof -ti tcp:"$port" 2>/dev/null || true)
    if [ -n "$remaining" ]; then
      echo "$remaining" | xargs kill -9 2>/dev/null || true
    fi
  else
    echo "No process found on port $port ($label), skipping."
  fi
}

echo "Checking for running DevAgent processes..."
stop_on_port "$PORT"          "API server"
stop_on_port "$FRONTEND_PORT" "Frontend"

# Brief pause to let ports fully release
sleep 1

# ── Build & restart ──────────────────────────────────────────────────────────

echo ""
echo "Building API server..."
pnpm --filter @workspace/api-server run build

pnpm --filter @workspace/api-server run start &
API_PID=$!
echo "API server started on port $PORT (PID $API_PID)"

pnpm --filter @workspace/devlog run dev &
FRONTEND_PID=$!
echo "Frontend starting on port $FRONTEND_PORT (PID $FRONTEND_PID)"

echo ""
echo "DevAgent restarted. Open http://localhost:$FRONTEND_PORT in your browser."
echo "Press Ctrl+C to stop both servers."
echo ""

trap "echo 'Stopping DevAgent...'; kill $API_PID $FRONTEND_PID 2>/dev/null; exit 0" INT TERM

wait