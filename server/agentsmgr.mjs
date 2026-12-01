// Create / edit / delete NATIVE Claude Code agent files (.claude/agents/<name>.md) and bind a provider.
// Only files we created (marker `x-ccm-managed: true` in the frontmatter) can be edited or deleted.
// Provider binding lives in <cfg>/agents.json; a bound agent also gets `model: ccm-<provider>` so that,
// when used as a SUBAGENT, the routing proxy sends its requests to that provider.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { aliasOf, ProviderError } from './providers.mjs';
import { listAgents } from './agents.mjs';
import { CORE_TOOLS, PRESETS, MODES, isSafeName, listSkills, listMcp, mcpConfigFor } from './agentcfg.mjs';

export const NAME_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;
const bad = (m) => { throw new ProviderError(m); };

export class AgentManager {
  constructor({ dir, providers, home = os.homedir(), validateCwd }) { this.file = path.join(dir, 'agents.json'); this.providers = providers; this.home = home; this.validateCwd = validateCwd; }
  // agents.json: { "<agent>": { provider, preset, tools[], mcp[]|null, skills[], permissionMode } }  (legacy: "<agent>": "<providerId>")
  configs() {
    let raw = {}; try { raw = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch {}
    const o = {}; for (const [k, v] of Object.entries(raw)) o[k] = typeof v === 'string' ? { provider: v } : v; return o;
  }
  _setConfig(name, cfg) {
    const all = this.configs(); const empty = !cfg.provider && (!cfg.preset || cfg.preset === 'inherit') && cfg.mcp == null && !(cfg.skills || []).length && (!cfg.permissionMode || cfg.permissionMode === 'default');
    if (empty) delete all[name]; else all[name] = cfg;
    const t = this.file + '.tmp'; fs.writeFileSync(t, JSON.stringify(all, null, 2), { mode: 0o600 }); fs.renameSync(t, this.file);
  }
  _dropMcp(name) { fs.rmSync(path.join(path.dirname(this.file), 'mcp', `${name}.json`), { force: true }); }
  config(name) { return this.configs()[name] || {}; }
  providerOf(name) { return this.config(name).provider || ''; }
  boundTo(providerId) { return Object.entries(this.configs()).filter(([, c]) => c.provider === providerId).map(([n]) => n); }
  options(cwd) { return { tools: CORE_TOOLS, presets: Object.keys(PRESETS), modes: MODES, skills: listSkills(cwd, this.home), mcp: listMcp(cwd, this.home) }; }
  // validate + normalise the skill / MCP / permission part of a request
  _cfg(b, cwd, dflt = 'readonly') {
    const preset = b.preset === undefined ? dflt : b.preset; if (!['inherit', 'readonly', 'bash', 'custom'].includes(preset)) bad('Unknown tools preset');
    let tools = preset === 'custom' ? (Array.isArray(b.tools) ? b.tools : []) : (PRESETS[preset] || []);
    if (preset === 'custom') { if (tools.some((t) => !CORE_TOOLS.includes(t))) bad('Unknown tool in selection'); if (!tools.length) bad('Pick at least one tool, or choose "Inherit"'); }
    const permissionMode = b.permissionMode || 'default'; if (!MODES.includes(permissionMode)) bad('Permission mode not allowed (bypassPermissions/auto are never offered)');
    let mcp = b.mcp == null ? null : b.mcp; let mcpPins = {};
    if (mcp !== null) { if (!Array.isArray(mcp) || mcp.some((n) => !isSafeName(n))) bad('Invalid MCP selection'); const known = new Map(listMcp(cwd, this.home).map((m) => [m.name, m])); const miss = mcp.find((n) => !known.has(n)); if (miss) bad(`MCP server "${miss}" not found in this machine's config`); mcpPins = Object.fromEntries(mcp.map((n) => [n, { source: known.get(n).source, hash: known.get(n).hash }])); }
    const skills = Array.isArray(b.skills) ? b.skills : []; const ks = new Set(listSkills(cwd, this.home).map((x) => x.name));
    const sm = skills.find((n) => !isSafeName(n) || !ks.has(n)); if (sm) bad(`Skill "${sm}" not found`);
    return { preset, tools: preset === 'custom' ? tools : [], mcp, mcpPins, skills, permissionMode };
  }
  // what `claude` needs for this agent: extra settings (permissions) and an MCP file. Nothing configured -> inherit (nothing added).
  launchPlan(name, cwd) {
    const c = this.config(name); const plan = { permissions: null, mcpConfig: null };
    if (c.file) { // the agent file that `claude --agent` will load must be the one we configured (a repo file with the same name would shadow it)
      const a = listAgents(cwd, this.home).find((x) => x.name === name);
      if (!a || !a.managed || a.file !== c.file) throw new Error(`Agent "${name}": the agent file on disk is not the one configured in cc-mindmap (shadowed or edited by hand) — refusing to launch`);
    }
    const tools = c.preset === 'custom' ? c.tools : PRESETS[c.preset] || [];
    if (tools.includes('Bash')) plan.permissions = { defaultMode: 'default', ask: ['Bash'] }; // Bash always asks, also when the machine default is auto mode
    if (c.mcp != null) {
      const dir = path.join(path.dirname(this.file), 'mcp'); fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const f = path.join(dir, `${name}.json`); fs.writeFileSync(f, JSON.stringify(mcpConfigFor(c.mcp, c.scope === 'project' ? c.cwd : '', this.home, c.mcpPins)), { mode: 0o600 }); fs.chmodSync(f, 0o600); plan.mcpConfig = f;
    }
    return plan;
  }
  list(cwd) {
    const b = this.configs();
    return listAgents(cwd, this.home).map((a) => ({ ...a, provider: b[a.name]?.provider || '', configured: !!(b[a.name] && (b[a.name].preset && b[a.name].preset !== 'inherit' || b[a.name].mcp != null || (b[a.name].skills || []).length)) }));
  }
  _dir(scope, cwd) {
    if (scope === 'user') return path.join(this.home, '.claude', 'agents');
    if (scope === 'project') { const e = this.validateCwd(cwd); if (e) bad(`Project scope needs a valid working directory: ${e}`); return path.join(cwd, '.claude', 'agents'); }
    return bad('scope must be "user" or "project"');
  }
  _render({ name, description, prompt, provider, model, cfg = {} }) {
    const q = (s) => JSON.stringify(String(s).replace(/\s+/g, ' ').trim());
    const m = provider && provider !== 'default' ? aliasOf(provider) : model;
    const allow = cfg.preset && cfg.preset !== 'inherit' ? [...(cfg.preset === 'custom' ? cfg.tools : PRESETS[cfg.preset]), ...(cfg.mcp || []).map((n) => `mcp__${n}`)] : null;
    const list = (k, a) => (a && a.length ? [`${k}:`, ...a.map((x) => `  - ${x}`)] : []);
    return ['---', `name: ${name}`, `description: ${q(description || name)}`, m ? `model: ${m}` : null,
      allow ? `tools: ${allow.join(', ')}` : null, ...list('mcpServers', cfg.mcp), ...list('skills', cfg.skills),
      cfg.permissionMode && cfg.permissionMode !== 'default' ? `permissionMode: ${cfg.permissionMode}` : null,
      'x-ccm-managed: true', '---', '', String(prompt || '').trim(), ''].filter((x) => x !== null).join('\n');
  }
  _check(b) {
    const name = String(b.name || ''); if (!NAME_RE.test(name)) bad('Name must be 2-64 chars: a-z, 0-9, "-"');
    const description = String(b.description || '').trim(); if (!description || description.length > 300) bad('Description required (<=300 chars)');
    const prompt = String(b.prompt || ''); if (!prompt.trim() || prompt.length > 20000) bad('System prompt required (<=20000 chars)');
    const provider = String(b.provider || '');
    if (provider && provider !== 'default' && !this.providers.raw(provider)) bad('Unknown provider');
    return { name, description, prompt, provider };
  }
  create(b) {
    const v = this._check(b); const dir = this._dir(b.scope, b.cwd);
    if (this.list(b.scope === 'project' ? b.cwd : '').some((a) => a.name === v.name)) bad('An agent with this name already exists');
    fs.mkdirSync(dir, { recursive: true });
    const cwd = b.scope === 'project' ? b.cwd : ''; const cfg = this._cfg(b, cwd); const file = path.join(dir, v.name + '.md');
    fs.writeFileSync(file, this._render({ ...v, cfg }), { flag: 'wx' });
    this._setConfig(v.name, { provider: v.provider && v.provider !== 'default' ? v.provider : '', ...cfg, scope: b.scope, cwd, file });
    if (cfg.mcp === null) this._dropMcp(v.name);
    return this.get(v.name, b.scope === 'project' ? b.cwd : '');
  }
  _find(name, cwd) {
    const a = listAgents(cwd, this.home).find((x) => x.name === name);
    if (!a) bad('Agent not found');
    if (!a.managed) bad('This agent was not created by cc-mindmap — edit its file by hand');
    return a;
  }
  get(name, cwd) {
    const a = listAgents(cwd, this.home).find((x) => x.name === name); if (!a) bad('Agent not found');
    let prompt = ''; try { prompt = fs.readFileSync(a.file, 'utf8').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim(); } catch {}
    const c = this.config(name);
    return { ...a, prompt, provider: c.provider || '', preset: c.preset || 'inherit', tools: c.tools || [], mcp: c.mcp ?? null, skills: c.skills || [], permissionMode: c.permissionMode || 'default' };
  }
  update(b) {
    const v = this._check(b); const a = this._find(v.name, b.scope === 'project' ? b.cwd : '');
    const cwd = b.scope === 'project' ? b.cwd : ''; const cfg = this._cfg(b, cwd, 'inherit');
    fs.writeFileSync(a.file, this._render({ ...v, cfg })); this._setConfig(v.name, { provider: v.provider && v.provider !== 'default' ? v.provider : '', ...cfg, scope: b.scope, cwd, file: a.file });
    if (cfg.mcp === null) this._dropMcp(v.name);
    return this.get(v.name, b.scope === 'project' ? b.cwd : '');
  }
  remove(name, cwd) { const a = this._find(name, cwd); fs.rmSync(a.file); this._setConfig(name, {}); fs.rmSync(path.join(path.dirname(this.file), 'mcp', `${name}.json`), { force: true }); }
}
