#!/bin/bash
# Generates a launchd agent (macOS) that keeps cc-mindmap running. Nothing machine-specific is committed:
# paths come from $HOME / `command -v node` / the repo location, settings from the CCM_* env vars (see .env.example).
#   scripts/install-service.sh            # print the plist to stdout (review it)
#   scripts/install-service.sh --install  # write ~/Library/LaunchAgents/com.cc-mindmap.plist and load it
#   scripts/install-service.sh --uninstall
set -euo pipefail
LABEL="com.cc-mindmap"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
NODE="$(command -v node)"
LOGDIR="$HOME/.cc-mindmap/logs"
if [ "${1:-}" = "--uninstall" ]; then launchctl unload "$PLIST" 2>/dev/null || true; rm -f "$PLIST"; echo "removed $PLIST"; exit 0; fi
env_xml() { for v in CCM_PORT CCM_PROXY_PORT CCM_CLAUDE_ARGS CCM_SCAN_HOURS CCM_TS_HOST CCM_TS_PORT CCM_TS_USER CCM_TS_LOCAL_PORT; do
  [ -n "${!v:-}" ] && printf '    <key>%s</key><string>%s</string>\n' "$v" "${!v}"; done; true; }
render() { cat <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$NODE</string><string>$REPO/server/index.mjs</string></array>
  <key>WorkingDirectory</key><string>$REPO</string>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>$(dirname "$NODE"):/usr/local/bin:/usr/bin:/bin</string>
$(env_xml)
  </dict>
  <key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$LOGDIR/server.out.log</string><key>StandardErrorPath</key><string>$LOGDIR/server.err.log</string>
</dict></plist>
PL
}
if [ "${1:-}" = "--install" ]; then
  [ -f "$REPO/dist/index.html" ] || (cd "$REPO" && npm run build)
  mkdir -p "$LOGDIR" "$(dirname "$PLIST")"; render > "$PLIST"; launchctl unload "$PLIST" 2>/dev/null || true; launchctl load "$PLIST"; echo "installed $PLIST"
else render; fi
