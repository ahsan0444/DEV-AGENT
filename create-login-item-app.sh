#!/bin/bash
set -e

REPO_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_NAME="DevAgentAutoStart"
APP_PATH="/Applications/${APP_NAME}.app"

echo "Creating ${APP_PATH}..."

APPLESCRIPT="on run
    do shell script \"/bin/bash -c 'export PATH=/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:\$PATH; cd ${REPO_DIR} && /bin/bash ./start-devagent.sh >> /tmp/devagent.log 2>&1 &'\"
end run"

echo "$APPLESCRIPT" | osacompile -o "$APP_PATH"

# Make it background-only (no Dock icon, no window)
PLIST="$APP_PATH/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Add :LSUIElement bool true" "$PLIST" 2>/dev/null || \
/usr/libexec/PlistBuddy -c "Set :LSUIElement true" "$PLIST"

# Clear quarantine on everything
xattr -cr "$APP_PATH" 2>/dev/null || true
xattr -cr "$REPO_DIR/start-devagent.sh" 2>/dev/null || true

echo "Done! $APP_PATH created."
