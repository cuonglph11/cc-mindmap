import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const run = (cmd, args) => new Promise((res) => execFile(cmd, args, { timeout: 5000 }, (e, so, se) => res({ ok: !e, out: so, err: se || (e && e.message) })));
export const NAME_RE = /^ccm-[a-z0-9]{4,12}$/;

export function validateCwd(cwd) {
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) return 'cwd must be an absolute path';
  let real; try { real = fs.realpathSync(cwd); } catch { return 'cwd does not exist'; }
  if (!fs.statSync(real).isDirectory()) return 'cwd is not a directory';
  const home = fs.realpathSync(os.homedir());
  if (real !== home && !real.startsWith(home + path.sep) && !real.startsWith('/private/tmp/') && !real.startsWith('/tmp/')) return 'cwd must be inside your home or /tmp';
  return null;
}

export async function launch({ cwd, prompt, agent, claudeArgs = [], port, settings = null, extraArgs = [] }) {
  const name = 'ccm-' + Date.now().toString(36).slice(-6) + Math.random().toString(36).slice(2, 4);
  // no shell: tmux execs `claude` directly; prompt is a single argv after `--`
  const args = ['new-session', '-d', '-s', name, '-c', cwd, '-e', `CC_MINDMAP_TMUX=${name}`, ...(port ? ['-e', `CCM_PORT=${port}`] : []),
    'claude', ...(settings ? ['--settings', settings] : []), ...(agent ? ['--agent', agent] : []), ...extraArgs, ...claudeArgs, '--', prompt];
  const r = await run('tmux', args);
  return r.ok ? { name } : { error: r.err };
}
export async function alive(name) { return (await run('tmux', ['has-session', '-t', name])).ok; }
export async function capture(name) { const r = await run('tmux', ['capture-pane', '-p', '-t', name]); return r.ok ? r.out : ''; }
export async function openTerminal(name) {
  const script = `tell application "Terminal"\nactivate\ndo script "tmux attach -t ${name}"\nend tell`;
  return run('osascript', ['-e', script]);
}
