// In-memory state of Claude Code sessions. Nothing here is persisted to disk.
// status: starting | running | waiting | done | error
const SECRET_RE = /(api[_-]?key|token|secret|passw(?:or)?d|authorization|bearer)[\"']?\s*[=:]?\s*(?:bearer\s+)?[^\s\"']+/gi;

export function redact(s, max = 160) {
  if (typeof s !== 'string') return '';
  return s.replace(SECRET_RE, '$1=***').replace(/\s+/g, ' ').slice(0, max);
}

export function summarizeTool(name, input = {}) {
  if (!input || typeof input !== 'object') return name;
  const base = (p) => (typeof p === 'string' ? p.split('/').slice(-2).join('/') : '');
  if (input.file_path) return `${name} ${base(input.file_path)}`;
  if (input.command) return `${name} ${redact(input.command, 80)}`;
  if (input.description) return `${name} ${redact(input.description, 80)}`;
  if (input.pattern) return `${name} ${redact(input.pattern, 60)}`;
  return name;
}

export class Store {
  constructor() {
    this.nodes = new Map(); // id -> node
    this.listeners = new Set();
  }
  subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit() { for (const fn of this.listeners) fn(); }
  get(id) { return this.nodes.get(id); }
  upsert(id, patch) {
    let n = this.nodes.get(id);
    if (!n) {
      n = { id, parent: null, kind: 'session', title: '', cwd: '', prompt: '', status: 'done',
        tmux: null, agent: '', source: 'hook', tools: [], startedAt: Date.now(), updatedAt: Date.now() };
      this.nodes.set(id, n);
    }
    Object.assign(n, patch, { updatedAt: Date.now() });
    this.emit();
    return n;
  }
  pushTool(id, summary) {
    const n = this.nodes.get(id);
    if (!n) return;
    n.tools.push({ t: Date.now(), s: summary });
    if (n.tools.length > 12) n.tools.shift();
  }
  list() { return [...this.nodes.values()]; }
  // a tmux-launched provisional node is replaced by the real session once SessionStart arrives
  bindTmux(tmux, sessionId) {
    for (const n of this.nodes.values()) {
      if (n.tmux === tmux && n.id !== sessionId && n.source === 'launch') {
        const prev = { ...n };
        this.nodes.delete(n.id);
        return prev;
      }
    }
    return null;
  }
}

// Map a hook payload onto the store.
export function applyHook(store, p, tmuxName) {
  const ev = p.hook_event_name;
  const sid = p.session_id;
  if (!ev || typeof sid !== 'string') return;
  const agentId = typeof p.agent_id === 'string' ? p.agent_id : null;

  if (ev === 'SessionStart') {
    const prev = tmuxName ? store.bindTmux(tmuxName, sid) : null;
    store.upsert(sid, {
      cwd: p.cwd || prev?.cwd || '', tmux: tmuxName || prev?.tmux || null, source: 'hook',
      status: 'running', agent: prev?.agent || store.get(sid)?.agent || (agentId ? '' : p.agent_type) || '', prompt: prev?.prompt || store.get(sid)?.prompt || '',
      title: prev?.title || store.get(sid)?.title || '',
      startedAt: prev?.startedAt || Date.now(),
    });
    return;
  }
  const n = store.get(sid) || store.upsert(sid, { cwd: p.cwd || '', tmux: tmuxName || null, status: 'running' });
  if (tmuxName && !n.tmux) n.tmux = tmuxName;

  // events from inside a subagent
  const subId = agentId ? `${sid}:${agentId}` : null;
  if (ev === 'SubagentStart' && p.agent_id) {
    store.upsert(`${sid}:${p.agent_id}`, { parent: sid, kind: 'subagent', title: p.agent_type || 'subagent',
      cwd: p.cwd || n.cwd, status: 'running', source: 'hook' });
    return;
  }
  if (ev === 'SubagentStop' && p.agent_id) {
    store.upsert(`${sid}:${p.agent_id}`, { parent: sid, kind: 'subagent', title: p.agent_type || 'subagent', status: 'done' });
    return;
  }
  switch (ev) {
    case 'UserPromptSubmit': {
      const patch = { status: 'running' };
      if (!n.prompt) { patch.prompt = redact(p.prompt || '', 600); patch.title = redact(p.prompt || '', 60); }
      store.upsert(sid, patch);
      break;
    }
    case 'PreToolUse': {
      const s = summarizeTool(p.tool_name || '?', p.tool_input);
      if (subId && store.get(subId)) { store.pushTool(subId, s); store.upsert(subId, { status: 'running' }); }
      else { store.pushTool(sid, s); store.upsert(sid, { status: 'running', note: '' }); }
      break;
    }
    case 'PostToolUse':
      if (subId && store.get(subId)) store.upsert(subId, { status: 'running' });
      else store.upsert(sid, { status: 'running', note: '' });
      break;
    case 'Notification': {
      const t = p.notification_type || '';
      const msg = String(p.message || '');
      if (t === 'permission_prompt' || /permission/i.test(msg)) store.upsert(sid, { status: 'waiting', note: redact(msg, 120) });
      else if (t === 'idle_prompt') store.upsert(sid, { status: n.status === 'waiting' ? 'waiting' : 'done' });
      break;
    }
    case 'Stop':
      store.upsert(sid, { status: 'done', note: '' });
      finishChildren(store, sid);
      break;
    case 'SessionEnd':
      finishChildren(store, sid);
      store.upsert(sid, { status: p.reason && !['clear', 'logout', 'prompt_input_exit', 'other'].includes(p.reason) ? 'error' : 'done', note: `ended: ${p.reason || ''}` });
      break;
    default:
  }
}

function finishChildren(store, sid) {
  for (const c of store.list()) if (c.parent === sid && c.status === 'running') store.upsert(c.id, { status: 'done' });
}
