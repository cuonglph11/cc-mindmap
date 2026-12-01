// Rebuild sessions + subagents from native Claude Code transcripts (read-only).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { redact } from './state.mjs';

const ROOT = path.join(os.homedir(), '.claude', 'projects');
const HEAD = 96 * 1024;

function readHead(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(HEAD);
    const n = fs.readSync(fd, buf, 0, HEAD, 0);
    return buf.toString('utf8', 0, n);
  } finally { fs.closeSync(fd); }
}

function firstPrompt(text) {
  let cwd = '';
  for (const line of text.split('\n')) {
    if (!line.startsWith('{')) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.cwd && !cwd) cwd = o.cwd;
    if (o.type === 'user' && !o.isSidechain && !o.isMeta) {
      const c = o.message?.content;
      const t = typeof c === 'string' ? c : Array.isArray(c) ? c.find((b) => b.type === 'text')?.text : '';
      if (t && !t.startsWith('<') ) return { cwd: o.cwd || cwd, prompt: redact(t, 600) };
    }
  }
  return { cwd, prompt: '' };
}

export function scanTranscripts({ maxAgeMs = 24 * 3600e3, limit = 40 } = {}) {
  const out = [];
  if (!fs.existsSync(ROOT)) return out;
  const files = [];
  for (const d of fs.readdirSync(ROOT)) {
    const dir = path.join(ROOT, d);
    let ents; try { ents = fs.readdirSync(dir); } catch { continue; }
    for (const f of ents) {
      if (!f.endsWith('.jsonl')) continue;
      const full = path.join(dir, f);
      try { const st = fs.statSync(full); if (Date.now() - st.mtimeMs < maxAgeMs) files.push({ full, dir, id: f.slice(0, -6), mtime: st.mtimeMs }); } catch {}
    }
  }
  files.sort((a, b) => b.mtime - a.mtime);
  for (const f of files.slice(0, limit)) {
    let info = { cwd: '', prompt: '' };
    try { info = firstPrompt(readHead(f.full)); } catch {}
    const subs = [];
    const subDir = path.join(f.dir, f.id, 'subagents');
    try {
      for (const m of fs.readdirSync(subDir)) {
        if (!m.endsWith('.meta.json')) continue;
        try {
          const meta = JSON.parse(fs.readFileSync(path.join(subDir, m), 'utf8'));
          const aid = m.replace(/^agent-/, '').replace(/\.meta\.json$/, '');
          subs.push({ id: aid, title: redact(meta.description || meta.agentType || 'subagent', 60), agentType: meta.agentType, finished: meta.finished !== false });
        } catch {}
      }
    } catch {}
    out.push({ id: f.id, cwd: info.cwd, prompt: info.prompt, title: redact(info.prompt, 60) || f.id.slice(0, 8), mtime: f.mtime, subs });
  }
  return out;
}
