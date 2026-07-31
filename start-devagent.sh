#!/bin/bash
# DevAgent startup script — runs API server + frontend in the background

set -e

# Ensure Homebrew-installed tools (node, pnpm) are on PATH when launched via
# a .app or Login Items (which start with a minimal PATH).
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

echo "Building API server..."
pnpm --filter @workspace/api-server run build

# Start API server in background
pnpm --filter @workspace/api-server run start &
API_PID=$!
echo "API server started on port $PORT (PID $API_PID)"

# Start frontend in background
pnpm --filter @workspace/devlog run dev &
FRONTEND_PID=$!
echo "Frontend starting on port $FRONTEND_PORT (PID $FRONTEND_PID)"

echo ""
echo "DevAgent is starting. Open http://localhost:$FRONTEND_PORT in your browser (or dock app)."
echo "Press Ctrl+C to stop both servers."
echo ""

# Trap Ctrl+C to kill both servers cleanly
trap "echo 'Stopping DevAgent...'; kill $API_PID $FRONTEND_PID 2>/dev/null; exit 0" INT TERM

wait
