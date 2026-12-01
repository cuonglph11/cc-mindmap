// Discover native Claude Code agent definitions (read-only). We never define agents ourselves.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const AGENT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;

function frontmatter(file) {
  let txt; try { const fd = fs.openSync(file, 'r'); const b = Buffer.alloc(4096); const n = fs.readSync(fd, b, 0, 4096, 0); fs.closeSync(fd); txt = b.toString('utf8', 0, n); } catch { return null; }
  const m = txt.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return null;
  const get = (k) => { const r = m[1].match(new RegExp(`^${k}:\\s*(.*)$`, 'm')); return r ? r[1].trim().replace(/^["']|["']$/g, '') : ''; };
  return { name: get('name'), description: get('description').slice(0, 200), permissionMode: get('permissionMode'), model: get('model'), managed: get('x-ccm-managed') === 'true' };
}

function readDir(dir, source, prefix = '') {
  const out = [];
  let ents; try { ents = fs.readdirSync(dir); } catch { return out; }
  for (const f of ents) {
    if (!f.endsWith('.md')) continue;
    const fm = frontmatter(path.join(dir, f));
    if (fm && /bypassPermissions|dangerously/i.test(fm.permissionMode)) continue; // never offer agents that skip permissions
    const name = fm?.name || f.slice(0, -3);
    out.push({ name: prefix + name, description: fm?.description || '', source, file: path.join(dir, f), model: fm?.model || '', managed: !!fm?.managed });
  }
  return out;
}

export function listAgents(cwd, home = os.homedir()) {
  const all = [];
  if (cwd) all.push(...readDir(path.join(cwd, '.claude', 'agents'), 'project'));
  all.push(...readDir(path.join(home, '.claude', 'agents'), 'user'));
  try { // installed plugins only (not every marketplace entry)
    const reg = JSON.parse(fs.readFileSync(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), 'utf8'));
    for (const [key, list] of Object.entries(reg.plugins || {})) {
      const plugin = key.split('@')[0];
      for (const inst of Array.isArray(list) ? list : []) {
        if (inst?.installPath) all.push(...readDir(path.join(inst.installPath, 'agents'), 'plugin', `${plugin}:`));
      }
    }
  } catch {}
  const seen = new Set();
  return all.filter((a) => AGENT_NAME_RE.test(a.name) && !seen.has(a.name) && seen.add(a.name));
}

// Only names that were discovered are accepted; the name is later passed as a single argv (no shell).
export function resolveAgent(name, agents) {
  if (typeof name !== 'string' || !AGENT_NAME_RE.test(name)) return null;
  return agents.find((a) => a.name === name)?.name || null;
}
