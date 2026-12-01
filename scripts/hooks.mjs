// Merge / remove cc-mindmap hooks in ~/.claude/settings.json (backup first, never touch other hooks).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SETTINGS = process.env.CCM_SETTINGS || path.join(os.homedir(), '.claude', 'settings.json');
const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'hooks', 'cc-hook.sh');
const EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Notification', 'Stop', 'SubagentStart', 'SubagentStop', 'SessionEnd'];
const MARK = 'cc-mindmap/hooks/cc-hook.sh';
const isOurs = (h) => typeof h?.command === 'string' && h.command.includes(MARK);

const mode = process.argv[2];
const raw = fs.readFileSync(SETTINGS, 'utf8');
const cfg = JSON.parse(raw);
cfg.hooks ||= {};
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const backup = `${SETTINGS}.ccm-backup-${stamp}`;
fs.copyFileSync(SETTINGS, backup);

let changed = 0;
for (const ev of EVENTS) {
  const groups = (cfg.hooks[ev] ||= []);
  // drop previous cc-mindmap entries (idempotent), keep everything else untouched
  for (const g of groups) { const before = g.hooks.length; g.hooks = g.hooks.filter((h) => !isOurs(h)); changed += before - g.hooks.length; }
  cfg.hooks[ev] = groups.filter((g) => g.hooks.length > 0);
  if (mode === 'install') { cfg.hooks[ev].push({ matcher: '', hooks: [{ type: 'command', command: SCRIPT, timeout: 3 }] }); changed++; }
  if (cfg.hooks[ev].length === 0) delete cfg.hooks[ev];
}
fs.writeFileSync(SETTINGS, JSON.stringify(cfg, null, 2) + '\n');
console.log(`${mode}: ${changed} change(s). backup: ${backup}`);
