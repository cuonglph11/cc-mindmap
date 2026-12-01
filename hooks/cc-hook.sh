#!/bin/bash
# cc-mindmap hook: forwards the hook JSON (stdin) to the local dashboard. Never blocks or fails Claude Code.
PORT="${CCM_PORT:-7788}"
TOKEN_FILE="$HOME/.cc-mindmap/token"
[ -r "$TOKEN_FILE" ] || exit 0
curl -s -m 1 --connect-timeout 1 -X POST "http://127.0.0.1:$PORT/hook" \
  -H "content-type: application/json" -H @<(printf "x-ccm-token: %s" "$(cat "$TOKEN_FILE")") \
  -H "x-ccm-tmux: ${CC_MINDMAP_TMUX:-}" --data-binary @- >/dev/null 2>&1
exit 0
