# cc-mindmap

Local mindmap dashboard (React Flow) for monitoring and launching many **native Claude Code** sessions.
UI layer only: no custom agent. Every task is a real `claude` process in tmux; state comes from Claude Code **hooks** and native **transcripts**.

- Root node = one Claude Code session; child nodes = its subagents.
- Colors: blue running · orange **needs approval** · green done · red error/stopped · grey starting.
- "+ New task" (cwd + prompt) starts `claude` in a new tmux session `ccm-xxxxxx`; the node shows up in ~10 ms (state `starting`), and is bound to the real session when its `SessionStart` hook arrives.
- Click a node: prompt, last tool calls, `tmux attach -t <name>` (copy button) and "Open in Terminal" (Terminal.app).
- v1: approve permission prompts in the terminal (the node turns orange + you can attach in one click). Approve-from-UI is v2.

## Run
```bash
cd cc-mindmap
npm install
npm run install-hooks     # one-time, see Rollback
npm run dev               # http://127.0.0.1:7788   (npm start = production build)
```
Requirements: Node 20+, tmux, `claude` on PATH. Env: `CCM_PORT` (7788), `CCM_CLAUDE_ARGS` (extra args for launched sessions, e.g. `--model sonnet`), `CCM_SCAN_HOURS` (6; transcript backfill window, 0 = off).
Only sessions started **after** the hooks are installed (and Claude Code restarted) report live status; older ones are backfilled from `~/.claude/projects/**/*.jsonl` as running/done (by file mtime).

## How it works
- `hooks/cc-hook.sh` is registered for SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, Notification, Stop, SubagentStart, SubagentStop, SessionEnd. It pipes the hook JSON to `POST 127.0.0.1:7788/hook` (foreground, 1 s timeout, always exit 0, silent if the dashboard is down).
- Status: prompt/tool → running · Notification(permission) → waiting · Stop → done · SessionEnd(abnormal) / dead tmux → error. If Claude goes idle without a Stop (e.g. API error), the tmux pane is checked after 15 s.
- Transcripts (`~/.claude/projects/<cwd-slug>/<session>.jsonl`, `.../<session>/subagents/agent-*.meta.json`) are read-only, only the first 96 KB for the first prompt.
- Reuse check: claude-squad (Go TUI, own worktree management), crystal (Electron, own runner), hook-observability dashboards (event stream, no tree / launch). None give a React Flow tree + tmux launch + local-only in ~600 lines, so this is a thin new layer on the same primitives (hooks, transcripts, tmux).

## Security
- Binds `127.0.0.1` only; `Host` header must be 127.0.0.1/localhost (anti DNS-rebinding). Nothing leaves the machine; state is in memory, not written to disk.
- `/hook` needs `x-ccm-token` (random, `~/.cc-mindmap/token`, mode 0600). State-changing `/api/*` needs header `x-ccm: 1` + same-origin (no CORS headers are ever sent, so other web pages cannot call it).
- Launch: `tmux new-session … claude -- <prompt>` via `execFile` (no shell); cwd must exist and be inside `$HOME` or `/tmp`; `tmux attach` names are validated `^ccm-[a-z0-9]{4,12}$`.
- Tool input is reduced to `Tool file/cmd` (80 chars), with token/key/password/authorization patterns masked; `.env` contents are never read or shown. No `--dangerously-skip-permissions`.

## Rollback (remove hooks)
```bash
npm run uninstall-hooks
```
Removes only entries containing `cc-mindmap/hooks/cc-hook.sh` and leaves other hooks alone. Every install/uninstall first writes `~/.claude/settings.json.ccm-backup-<timestamp>`; restoring that file also works. Optional: `rm -rf ~/.cc-mindmap`, `tmux kill-session -t ccm-xxxx`.

## Test / demo
`npm test` (status machine, tmux binding, tree layout, redaction). Demo screenshots for v2 are in `docs/v2/` (`scripts/shots-v2.py`); older v1 screenshots were dropped from the repo because they showed machine paths.

## Truy cập qua Tailscale (tuỳ chọn)

Listener chính (`127.0.0.1:7788`) chỉ nhận Host local. Khi có env `CCM_TS_HOST` + `CCM_TS_USER`, server mở thêm **listener riêng** `127.0.0.1:7789` (`CCM_TS_LOCAL_PORT`) cho tailnet: luôn bắt buộc `Tailscale-User-Login === CCM_TS_USER` và Host `CCM_TS_HOST`, **không phục vụ `/hook`**. `tailscale serve` trỏ vào listener này (không dùng Funnel):

```bash
tailscale serve --bg --https=<port> http://127.0.0.1:<CCM_TS_LOCAL_PORT>
```

Env: `CCM_TS_HOST=<máy>.<tailnet>.ts.net`, `CCM_TS_PORT=<port>`, `CCM_TS_USER=<login Tailscale của chủ máy>`. Origin cho POST chỉ nhận `https://<CCM_TS_HOST>:<CCM_TS_PORT>`.
Tắt: `tailscale serve --https=<port> off`. Sau mỗi lần nâng cấp Tailscale, thử từ thiết bị của user khác và xác nhận vẫn 403.

## v1.1: collapse, agents, show/hide done
- **Collapse / expand:** nút tròn dưới node cha (agent hoặc phiên có subagent). Node thu gọn hiện `+N` (số node con bị ẩn) và màu trạng thái nặng nhất bên trong (needs approval > running > error > done). "Collapse all / Expand all" trên thanh trên. Lưu trong localStorage.
- **Agents (native Claude Code):** "New task" bắt buộc chọn 1 agent, lấy từ `<cwd>/.claude/agents/*.md`, `~/.claude/agents/*.md` và agent của plugin đã cài (`installed_plugins.json`). Phiên mở bằng `claude --agent <name>`; tên phải nằm trong danh sách đã quét (server từ chối tên lạ), truyền thành 1 argv, không qua shell. Cây: Claude Code → agent → phiên → subagent. Phiên không rõ agent vào nhóm "Other" (agent lấy từ lúc mở qua dashboard, hoặc `agent_type` của hook SessionStart).
- **Show done:** công tắc trên thanh trên, mặc định ẩn các phiên/subagent đã xong (phiên xong nhưng còn subagent đang chạy vẫn hiện). Bộ đếm trạng thái luôn đếm đủ. Lưu trong localStorage.

## v2: custom LLM providers, provider per subagent, agent management
Still **UI only**: every session is the native `claude` CLI (tmux). We only write native files (`--settings` file, `.claude/agents/<name>.md`) and run a tiny local router.

**Provider** = Anthropic-Messages-compatible endpoint + model (+ optional small/fast model) + API key. Open **Providers & agents** in the header.
- **Verify** sends one `max_tokens: 8` request to `<endpoint>/v1/messages` and shows OK or the (key-masked) error. **Save is impossible until Verify succeeded for exactly that config** (server-side token, 10 min). "System default" is the built-in entry for whatever `claude` already uses; its Verify runs a real `claude -p ping`. It is never modified.
- Key: typed once, stored in the **macOS Keychain** (`ccm-<id>`, written through `security -i` stdin so it never appears in `ps`), shown afterwards only as `••••1234`. It is not in any file, argv, log, `/api/*` response or transcript (`npm run e2e:providers` checks all of these).
- Endpoint must be `https://` (plain `http://` only for `127.0.0.1`/`localhost`, used by the mocks) and not a private address.
- Provider-only-speaks-OpenAI? Not supported (no format translation). Use an endpoint that speaks the Anthropic API (DeepSeek `/anthropic`, Kimi, GLM, MiniMax …).

**Agents** tab: create / edit / delete native agents (user scope `~/.claude/agents`, or project scope `<cwd>/.claude/agents`) and pick a provider. Only files carrying `x-ccm-managed: true` can be edited/deleted; other agents are read-only. Binding lives in `~/.cc-mindmap/agents.json`; an agent without provider runs exactly as before.
- Agent **bound to provider P**: New task launches `claude --settings ~/.cc-mindmap/providers/P.json --agent <name>`. That file (0600) has `env` (`ANTHROPIC_BASE_URL` → local proxy, `ANTHROPIC_MODEL` / `ANTHROPIC_DEFAULT_{SONNET,OPUS,HAIKU}_MODEL` = alias `ccm-P` / `ccm-P-small`), `apiKeyHelper` (prints the *local proxy token*, not the provider key) and `permissions.defaultMode: default` (Claude Code's auto-mode safety classifier is unavailable through a custom gateway and would stall the session on a dialog; this is not a permission bypass, prompts still appear).
- The same binding writes `model: ccm-P` into the agent file, so when that agent is used as a **subagent** (by any parent) its requests carry alias `ccm-P`.
- **Router** (`server/proxy.mjs`, `127.0.0.1:7790`, env `CCM_PROXY_PORT`): looks at `model` of each `/v1/messages`, maps alias → provider, swaps in the upstream model name, injects that provider's key read from Keychain, streams the reply back. Needs the local token (`~/.cc-mindmap/proxy-token`, 0600). Logs only `{alias, provider, upstreamModel, status, ms}` to `~/.cc-mindmap/logs/proxy.log` (no bodies, no headers). Unknown alias → 400.
- Why not LiteLLM / claude-code-router: both pull a large dependency tree (Python / npm transformers, callbacks, optional telemetry) that Kiên would have to scan, and we need only alias→endpoint passthrough because providers already speak the Anthropic API. ~80 lines of zero-dependency Node are easier to audit. Trade-off: no OpenAI↔Anthropic translation.
- Verified on Claude Code 2.1.333: `model:` in agent frontmatter accepts any string (prints an `unrecognized_model` warning only), `--settings` `env` + `apiKeyHelper` work.
- Limits: a subagent bound to provider B only routes correctly when the **parent session also runs through the router** (parent agent has a provider). A parent on the system default talks straight to Anthropic and would send `ccm-B` there. The router does not forward to "System default" (that may be an OAuth login the router cannot reuse).

**Install:** `git pull && npm install && npm run dev` (nothing else; the router starts with the server). **Remove / rollback:** delete providers in the UI (removes settings file + Keychain entry), delete/unbind agents, or by hand: `rm -rf ~/.cc-mindmap/providers ~/.cc-mindmap/providers.json ~/.cc-mindmap/agents.json ~/.cc-mindmap/proxy-token`, `security delete-generic-password -s ccm-<id>`, and remove `model: ccm-*` lines from agent files. v1/v1.1 behaviour is untouched when no provider is configured.

**Proof:** `npm test` (unit: verify/save gating, no key on disk, router, agent files, redaction) and `npm run e2e:providers` (real `claude` in tmux + real Keychain + two local mock Anthropic endpoints, no paid provider) → `docs/v2/e2e-report.txt`; screenshots in `docs/v2/`. The mock endpoint is `test/mock-anthropic.mjs`.

## v2.1: skills, MCP and tool permissions per agent
In **Providers & agents → Agents** each managed agent has *Tools & permissions*, *MCP servers* and *Skills*. Everything uses native Claude Code mechanisms (verified on 2.1.333); there is no custom permission layer.
- **Tools** → frontmatter `tools:` allow-list (`Read, Grep, Glob, Edit, Write, Bash, WebFetch, WebSearch, Agent` + `mcp__<server>` for selected MCP). New agents default to **read-only** (`Read, Grep, Glob`); "Read-only + Bash" adds Bash and a per-agent `permissions.ask: ["Bash"]` so Bash always asks. "Inherit" writes nothing (agent behaves as before). Verified: tools outside the list are not sent to the model and a forced call returns `No such tool available`.
- **MCP** → "Only the selected ones" writes `mcpServers:` (names) in the frontmatter (effective for subagents) and starts the session with `--mcp-config ~/.cc-mindmap/mcp/<agent>.json --strict-mcp-config`, so the session sees **only** those servers (no `.mcp.json` approval dialog, no other MCP). The list shows **names only**; env/headers/args are never sent to the UI or any `/api/*`. The generated MCP file (0600) is a copy of the selected server definitions, so it may contain that server's own env/headers; it is deleted when the agent is deleted or set back to "Inherit". **Definitions are pinned** (source + sha256 of the definition) when you save the agent, and resolved at launch only from that source (user-scope agents never read `.mcp.json` of the launch directory); if the definition changed since saving (e.g. `git pull` changed `.mcp.json`) the launch is refused until you save the agent again. The list shows each server's command / URL (no args, env, headers, query). "Inherit" = machine default.
- The `Agent` tool is selectable but marked: a subagent such as `general-purpose` has all tools, so it widens the allow-list. At launch the agent file on disk must be the one cc-mindmap configured (same path, managed marker); a same-named file in the launch repo is refused.
- **Skills** → frontmatter `skills:`; Claude Code preloads them when the agent runs as a **subagent** (verified: marker of the skill appears only in that subagent's request). For a session started with `--agent` the field is not injected (verified), the skill is then only reachable through the normal `Skill` tool.
- **Permission mode** → `permissionMode:` (`default`, `acceptEdits`, `plan`). `bypassPermissions`, `auto` and `--dangerously-skip-permissions` are never offered and the API refuses them. Not verified on its own for session agents.
- Skill list: `~/.claude/skills`, `<cwd>/.claude/skills`, installed plugins. MCP list: `~/.claude.json` (user + per-project), `<cwd>/.mcp.json`.
- Hostnames that resolve to loopback/private/tailnet addresses are refused for providers (Verify and router), so a public-looking DNS name cannot be used to reach local services.

## Service (launchd) template
`scripts/install-service.sh` prints a launchd plist generated from `$HOME`, `node` on PATH and the repo location; `--install` writes and loads it, `--uninstall` removes it. No plist is committed.

## Known limits (security)
- The Keychain item is created with the default ACL: any process of the same macOS user (including a `claude` session with Bash) can read it with `security find-generic-password -s ccm-<id> -w`. The local proxy token (`~/.cc-mindmap/proxy-token`) is static and has the same trust boundary. Both mean "same user = trusted".
- A stored key is only ever sent to the endpoint it was saved with; changing the endpoint requires typing the key again.
- `http://127.0.0.1` provider endpoints are refused unless `CCM_ALLOW_LOOPBACK_PROVIDER=1` (used by tests/e2e with local mocks). DNS rebinding between the check and the request is not closed.
