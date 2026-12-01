import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Store, applyHook } from './state.mjs';
import { scanTranscripts } from './scan.mjs';
import * as tmux from './tmux.mjs';
import { listAgents, resolveAgent } from './agents.mjs';
import { Providers, ProviderError } from './providers.mjs';
import { AgentManager } from './agentsmgr.mjs';
import { createProxy } from './proxy.mjs';

const HOST = '127.0.0.1';
const PORT = Number(process.env.CCM_PORT || 7788);
const DEV = process.env.CCM_DEV === '1';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLAUDE_ARGS = (process.env.CCM_CLAUDE_ARGS || '').split(' ').filter(Boolean);
if (CLAUDE_ARGS.some((a) => /dangerously-skip-permissions|bypassPermissions/.test(a))) { console.error('refusing to skip permissions'); process.exit(1); }
const CFG_DIR = process.env.CCM_HOME || path.join(os.homedir(), '.cc-mindmap');

// shared secret so only the installed hook (not any local web page) can feed events
fs.mkdirSync(CFG_DIR, { recursive: true, mode: 0o700 });
const TOKEN_FILE = path.join(CFG_DIR, 'token');
if (!fs.existsSync(TOKEN_FILE)) fs.writeFileSync(TOKEN_FILE, crypto.randomBytes(24).toString('hex'), { mode: 0o600 });
let TOKEN = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
if (TOKEN.length < 32) { TOKEN = crypto.randomBytes(24).toString('hex'); fs.writeFileSync(TOKEN_FILE, TOKEN, { mode: 0o600 }); }

try { const L = path.join(CFG_DIR, 'logs'); fs.mkdirSync(L, { recursive: true, mode: 0o700 }); fs.chmodSync(L, 0o700); for (const f of fs.readdirSync(L)) fs.chmodSync(path.join(L, f), 0o600); } catch {}
const PROXY_PORT = Number(process.env.CCM_PROXY_PORT || 7790);
const providers = new Providers({ dir: CFG_DIR, proxyPort: PROXY_PORT });
const agentMgr = new AgentManager({ dir: CFG_DIR, providers, validateCwd: tmux.validateCwd });
const safeEq = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const store = new Store();
const hookSeen = new Set();

const SCAN_HOURS = Number(process.env.CCM_SCAN_HOURS ?? 6);
function seedFromTranscripts() {
  if (!SCAN_HOURS) return;
  for (const s of scanTranscripts({ maxAgeMs: SCAN_HOURS * 3600e3 })) {
    const cur = store.get(s.id);
    if (cur && cur.source !== 'scan') { // hook data wins, only backfill missing text
      if (!cur.prompt) cur.prompt = s.prompt;
      if (!cur.title) cur.title = s.title;
      continue;
    }
    const live = Date.now() - s.mtime < 15000;
    store.upsert(s.id, { cwd: s.cwd, prompt: s.prompt, title: s.title, source: 'scan', status: cur && cur.status === 'waiting' ? 'waiting' : live ? 'running' : 'done', startedAt: s.mtime });
    for (const sub of s.subs) {
      const id = `${s.id}:${sub.id}`;
      if (!store.get(id) || store.get(id).source === 'scan')
        store.upsert(id, { parent: s.id, kind: 'subagent', title: sub.title, cwd: s.cwd, source: 'scan', status: sub.finished ? 'done' : 'running' });
    }
  }
}
seedFromTranscripts();
setInterval(seedFromTranscripts, 5000).unref();

// tmux-launched sessions: detect dead panes / trust prompts
setInterval(async () => {
  for (const n of store.list()) {
    if (!n.tmux || n.kind !== 'session') continue;
    const up = await tmux.alive(n.tmux);
    if (!up) { if (n.status !== 'done' && n.status !== 'error') store.upsert(n.id, { status: n.status === 'running' || n.status === 'starting' ? 'error' : n.status, note: 'tmux session ended' }); continue; }
    if (n.status === 'starting') {
      const pane = await tmux.capture(n.tmux);
      if (/trust|Do you want/i.test(pane)) store.upsert(n.id, { status: 'waiting', note: 'Waiting in terminal (trust / permission prompt)' });
    } else if (n.status === 'running' && Date.now() - n.updatedAt > 15000) {
      // Claude can go idle without a Stop hook (e.g. API error); the pane shows it
      const pane = await tmux.capture(n.tmux);
      if (!/esc to interrupt/i.test(pane) && !/Do you want|❯ 1\./.test(pane)) {
        store.upsert(n.id, { status: 'done', note: 'idle (no Stop event)' });
        for (const c of store.list()) if (c.parent === n.id && c.status === 'running') store.upsert(c.id, { status: 'done' });
      }
    }
  }
}, 2000).unref();

const isLocalHost = (req) => /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host || '');
// Optional tailnet access: `tailscale serve` proxies to a SEPARATE loopback listener (TS_LOCAL_PORT) that always
// requires Tailscale-User-Login === CCM_TS_USER and never serves /hook. The main listener only accepts local Hosts.
const TS_HOST = process.env.CCM_TS_HOST || '';
const TS_PORT = process.env.CCM_TS_PORT || '443';
const TS_USER = process.env.CCM_TS_USER || '';
const TS_LOCAL_PORT = Number(process.env.CCM_TS_LOCAL_PORT || 7789);
const TS_ORIGIN = TS_HOST ? `https://${TS_HOST}${TS_PORT === '443' ? '' : ':' + TS_PORT}` : '';
const TS_ENABLED = !!(TS_HOST && TS_USER);
const readBody = (req, max = 262144) => new Promise((res, rej) => {
  let b = ''; req.on('data', (c) => { b += c; if (b.length > max) { rej(new Error('too large')); req.destroy(); } });
  req.on('end', () => res(b)); req.on('error', rej);
});
const json = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(obj)); };

function publicNode(n, detail = false) {
  const o = { agent: n.agent || '', id: n.id, parent: n.parent, kind: n.kind, title: n.title, cwd: n.cwd, status: n.status, tmux: n.tmux, note: n.note || '', provider: n.provider || '', updatedAt: n.updatedAt, startedAt: n.startedAt };
  if (detail) { o.prompt = n.prompt; o.tools = n.tools; o.attach = n.tmux ? `tmux attach -t ${n.tmux}` : null; }
  return o;
}

async function api(req, res, url, tail) {
  if (url.pathname === '/hook' && req.method === 'POST') {
    if (tail || !isLocalHost(req)) return json(res, 403, { error: 'forbidden' });
    if (!safeEq(String(req.headers['x-ccm-token'] || ''), TOKEN)) return json(res, 401, { error: 'bad token' });
    let p; try { p = JSON.parse(await readBody(req)); } catch { return json(res, 400, { error: 'bad json' }); }
    const t = String(req.headers['x-ccm-tmux'] || '');
    applyHook(store, p, tmux.NAME_RE.test(t) ? t : null);
    hookSeen.add(p.session_id);
    return json(res, 200, { ok: true });
  }
  if (url.pathname === '/api/state' && req.method === 'GET') return json(res, 200, { nodes: store.list().map((n) => publicNode(n)) });
  if (url.pathname === '/api/events' && req.method === 'GET') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    let timer = null;
    const push = () => { if (timer) return; timer = setTimeout(() => { timer = null; res.write(`data: ${JSON.stringify({ nodes: store.list().map((n) => publicNode(n)) })}\n\n`); }, 100); };
    const unsub = store.subscribe(push); push();
    const ka = setInterval(() => res.write(': ka\n\n'), 15000);
    req.on('close', () => { unsub(); clearInterval(ka); });
    return;
  }
  if (url.pathname === '/api/agents' && req.method === 'GET') {
    const cwd = url.searchParams.get('cwd') || '';
    // unknown / not-yet-typed cwd: still offer user + plugin agents (project agents need a valid cwd)
    return json(res, 200, { agents: agentMgr.list(cwd && !tmux.validateCwd(cwd) ? cwd : '') });
  }
  if (url.pathname === '/api/agents/detail' && req.method === 'GET') {
    const cwd = url.searchParams.get('cwd') || '';
    try { return json(res, 200, agentMgr.get(url.searchParams.get('name') || '', cwd && !tmux.validateCwd(cwd) ? cwd : '')); } catch (e) { return json(res, 404, { error: e.message }); }
  }
  if (url.pathname === '/api/agent-options' && req.method === 'GET') { const cwd = url.searchParams.get('cwd') || ''; return json(res, 200, agentMgr.options(cwd && !tmux.validateCwd(cwd) ? cwd : '')); }
  if (url.pathname === '/api/providers' && req.method === 'GET') return json(res, 200, { providers: providers.list(), proxyPort: PROXY_PORT });
  const m = url.pathname.match(/^\/api\/nodes\/([^/]+)$/);
  if (m && req.method === 'GET') {
    const n = store.get(decodeURIComponent(m[1]));
    return n ? json(res, 200, publicNode(n, true)) : json(res, 404, { error: 'not found' });
  }
  // state-changing endpoints: need custom header (forces CORS preflight, which we never grant) and same-origin
  if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
    const origin = req.headers.origin;
    if (req.headers['x-ccm'] !== '1' || (origin && !(tail ? [TS_ORIGIN] : [`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`]).includes(origin))) return json(res, 403, { error: 'forbidden' });
    let b; try { b = JSON.parse(await readBody(req)); } catch { return json(res, 400, { error: 'bad json' }); }
    if (url.pathname === '/api/tasks') {
      const prompt = typeof b.prompt === 'string' ? b.prompt.trim() : '';
      if (!prompt || prompt.length > 8000) return json(res, 400, { error: 'prompt required (<=8000 chars)' });
      const bad = tmux.validateCwd(b.cwd); if (bad) return json(res, 400, { error: bad });
      const agent = resolveAgent(b.agent, listAgents(b.cwd));
      if (!agent) return json(res, 400, { error: 'agent required: pick one of the available Claude Code agents' });
      const provider = agentMgr.providerOf(agent);
      let plan; try { plan = agentMgr.launchPlan(agent, b.cwd); } catch (e) { return json(res, 400, { error: e.message }); }
      const settings = provider || plan.permissions ? providers.agentSettings(agent, provider, plan.permissions) : null;
      if (provider && !settings) return json(res, 400, { error: `agent is bound to provider "${provider}" which no longer exists` });
      const extraArgs = plan.mcpConfig ? ['--mcp-config', plan.mcpConfig, '--strict-mcp-config'] : []; // agent sees ONLY its selected MCP servers
      const r = await tmux.launch({ cwd: b.cwd, prompt, agent, claudeArgs: CLAUDE_ARGS, port: PORT, settings, extraArgs });
      if (r.error) return json(res, 500, { error: r.error });
      const node = store.upsert(`pending:${r.name}`, { cwd: b.cwd, prompt: prompt.slice(0, 600), title: prompt.replace(/\s+/g, ' ').slice(0, 60), status: 'starting', tmux: r.name, agent, provider, source: 'launch' });
      return json(res, 201, publicNode(node, true));
    }
    if (url.pathname.startsWith('/api/providers/') || url.pathname.startsWith('/api/agents/')) {
      try {
        switch (url.pathname) {
          case '/api/providers/verify': return json(res, 200, b.id === 'default' ? await providers.verifyDefault() : await providers.verify(b));
          case '/api/providers/save': return json(res, 200, { provider: await providers.save(b) });
          case '/api/providers/delete': await providers.remove(String(b.id), agentMgr.boundTo(String(b.id))); return json(res, 200, { ok: true });
          case '/api/agents/save': return json(res, 200, { agent: b.mode === 'edit' ? agentMgr.update(b) : agentMgr.create(b) });
          case '/api/agents/delete': agentMgr.remove(String(b.name), b.scope === 'project' ? b.cwd : ''); return json(res, 200, { ok: true });
        }
      } catch (e) { return json(res, e instanceof ProviderError ? 400 : 500, { error: e instanceof ProviderError ? e.message : 'server error' }); }
    }
    if (url.pathname === '/api/open-terminal') {
      const n = [...store.list()].find((x) => x.id === b.id);
      if (!n || !n.tmux || !tmux.NAME_RE.test(n.tmux)) return json(res, 404, { error: 'no tmux session for node' });
      const r = await tmux.openTerminal(n.tmux);
      return json(res, r.ok ? 200 : 500, r.ok ? { ok: true } : { error: r.err });
    }
  }
  return json(res, 404, { error: 'not found' });
}

let vite = null;
if (DEV) {
  const { createServer } = await import('vite');
  vite = await createServer({ root: ROOT, server: { middlewareMode: true, hmr: { host: HOST } }, appType: 'spa' });
}
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };

const handler = (tail) => async (req, res) => {
  try {
    const ok = tail
      ? (req.headers.host || '').replace(/:\d+$/, '') === TS_HOST && req.headers['tailscale-user-login'] === TS_USER
      : isLocalHost(req);
    if (!ok) { res.writeHead(403); return res.end('forbidden'); }
    const url = new URL(req.url, `http://${HOST}`);
    if (url.pathname === '/hook' || url.pathname.startsWith('/api/')) return await api(req, res, url, tail);
    if (vite) return vite.middlewares(req, res, () => { res.writeHead(404); res.end(); });
    let f = path.join(ROOT, 'dist', url.pathname === '/' ? 'index.html' : url.pathname);
    if (!f.startsWith(path.join(ROOT, 'dist')) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(ROOT, 'dist', 'index.html');
    if (!fs.existsSync(f)) { res.writeHead(500); return res.end('run npm run build first'); }
    res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  } catch (e) { if (!res.headersSent) json(res, 500, { error: 'server error' }); else res.end(); }
};
createProxy({ providers, logFile: path.join(CFG_DIR, 'logs', 'proxy.log') }).listen(PROXY_PORT, HOST, () => console.log(`provider proxy on http://${HOST}:${PROXY_PORT}`));
http.createServer(handler(false)).listen(PORT, HOST, () => console.log(`cc-mindmap on http://${HOST}:${PORT}${DEV ? ' (dev)' : ''}`));
if (TS_ENABLED) http.createServer(handler(true)).listen(TS_LOCAL_PORT, HOST, () => console.log(`tailnet listener on http://${HOST}:${TS_LOCAL_PORT} (owner only, no /hook)`));
