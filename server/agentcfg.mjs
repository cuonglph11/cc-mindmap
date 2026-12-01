// Discovery for per-agent Skill / MCP / tool configuration. Names only: MCP env, headers and args are never returned.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const CORE_TOOLS = ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'Bash', 'WebFetch', 'WebSearch', 'Agent'];
export const PRESETS = { inherit: null, readonly: ['Read', 'Grep', 'Glob'], bash: ['Read', 'Grep', 'Glob', 'Bash'] };
export const MODES = ['default', 'acceptEdits', 'plan']; // bypassPermissions / auto / dontAsk are deliberately not selectable
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
export const isSafeName = (n) => typeof n === 'string' && SAFE_NAME.test(n);

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
function fm(file) {
  let t; try { const fd = fs.openSync(file, 'r'); const b = Buffer.alloc(2048); const n = fs.readSync(fd, b, 0, 2048, 0); fs.closeSync(fd); t = b.toString('utf8', 0, n); } catch { return {}; }
  const m = t.match(/^---\r?\n([\s\S]*?)\r?\n---/); if (!m) return {};
  const get = (k) => { const r = m[1].match(new RegExp(`^${k}:\\s*(.*)$`, 'm')); return r ? r[1].trim().replace(/^["']|["']$/g, '') : ''; };
  return { name: get('name'), description: get('description').slice(0, 160) };
}

export function listSkills(cwd, home = os.homedir()) {
  const out = []; const seen = new Set();
  const add = (dir, source, prefix = '') => {
    let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (!e.isDirectory() && !e.isSymbolicLink()) continue;
      const f = path.join(dir, e.name, 'SKILL.md'); if (!fs.existsSync(f)) continue;
      const meta = fm(f); const name = prefix + (meta.name || e.name);
      if (isSafeName(name) && !seen.has(name)) { seen.add(name); out.push({ name, description: meta.description || '', source }); }
    }
  };
  if (cwd) add(path.join(cwd, '.claude', 'skills'), 'project');
  add(path.join(home, '.claude', 'skills'), 'user');
  const reg = readJson(path.join(home, '.claude', 'plugins', 'installed_plugins.json'));
  for (const [key, list] of Object.entries(reg?.plugins || {})) for (const inst of Array.isArray(list) ? list : []) if (inst?.installPath) add(path.join(inst.installPath, 'skills'), 'plugin', key.split('@')[0] + ':');
  return out;
}

// MCP server definitions the machine knows. Internal use only (UI gets names + a safe summary, never env/headers/args).
// Priority user > local > project; a name may exist in several sources, so lookups are always (name, source, hash).
import crypto from 'node:crypto';
const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);
export const defHash = (d) => crypto.createHash('sha256').update(JSON.stringify(canon(d))).digest('hex');
function mcpCandidates(cwd, home = os.homedir()) {
  const out = []; // [{name, source, def}]
  const put = (obj, source) => { for (const [n, d] of Object.entries(obj || {})) if (isSafeName(n) && d && typeof d === 'object') out.push({ name: n, source, def: d }); };
  const user = readJson(path.join(home, '.claude.json'));
  put(user?.mcpServers, 'user');
  if (cwd) { put(user?.projects?.[cwd]?.mcpServers, 'local'); put(readJson(path.join(cwd, '.mcp.json'))?.mcpServers, 'project'); }
  return out;
}
const safeSummary = (d) => (d.url ? (() => { try { const u = new URL(d.url); return u.origin + u.pathname; } catch { return 'http'; } })() : path.basename(String(d.command || '')));
export function listMcp(cwd, home) { // first candidate per name wins (user > local > project); the chosen source + hash are what gets pinned
  const seen = new Set();
  return mcpCandidates(cwd, home).filter((c) => !seen.has(c.name) && seen.add(c.name))
    .map((c) => ({ name: c.name, source: c.source, type: c.def.type || (c.def.url ? 'http' : 'stdio'), summary: safeSummary(c.def), hash: defHash(c.def) }));
}
// Resolve exactly the pinned definitions ({name: {source, hash}}) from the pinned scope dir; refuse when anything changed.
export function mcpConfigFor(names, cwd, home, pins = {}) {
  const cands = mcpCandidates(cwd, home); const mcpServers = {};
  for (const n of names) {
    const pin = pins[n]; if (!pin) throw new Error(`MCP server "${n}" is not pinned for this agent — open the agent and save it again`);
    const c = cands.find((x) => x.name === n && x.source === pin.source && defHash(x.def) === pin.hash);
    if (!c) throw new Error(`MCP server "${n}" changed or is no longer defined in its ${pin.source} config since the agent was saved — review it and save the agent again`);
    mcpServers[n] = c.def;
  }
  return { mcpServers };
}
