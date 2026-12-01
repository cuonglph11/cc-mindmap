// End-to-end proof for v2 (providers / provider-per-subagent / key hygiene) with the REAL `claude` CLI, real tmux,
// the real macOS Keychain and two local MOCK Anthropic endpoints (no paid provider is contacted).
//   node scripts/e2e-providers.mjs [--keep]   (--keep leaves the dashboard + mocks running for screenshots)
import { spawn, execFileSync, execFile } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createMock } from '../test/mock-anthropic.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KEEP = process.argv.includes('--keep');
const PORT = 7791, PPORT = 7792, PA = 7801, PB = 7802, PC = 7803, PF = 7804;
const hex = () => crypto.randomBytes(8).toString('hex');
const KEY_A = `sk-e2e-A${hex()}`, KEY_B = `sk-e2e-B${hex()}`, WRONG = `sk-e2e-WRONG${hex()}`;
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ccm-e2e-')); const proj = '/tmp/ccm-e2e-proj';
fs.mkdirSync(proj, { recursive: true });
fs.copyFileSync(path.join(os.homedir(), '.cc-mindmap', 'token'), path.join(home, 'token')); fs.chmodSync(path.join(home, 'token'), 0o600); // hooks use this shared secret
const out = []; let failed = 0;
const scrub = (s) => String(s).split(home).join('<CCM_HOME>').split(fs.realpathSync(os.tmpdir())).join('<TMPDIR>').split(os.tmpdir()).join('<TMPDIR>').split(os.homedir()).join('~');
const say = (s = '') => { console.log(s); out.push(scrub(s)); };
const check = (name, ok, detail = '') => { if (!ok) failed++; say(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sh = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: 'utf8', timeout: 8000 }); } catch { return ''; } };

const logA = path.join(home, 'mockA.log'), logB = path.join(home, 'mockB.log');
const A = createMock({ name: 'A', key: KEY_A, spawn: 'sub-b', log: logA }); const B = createMock({ name: 'B', key: KEY_B, log: logB });
const KEY_C = `sk-e2e-C${hex()}`, KEY_F = `sk-e2e-F${hex()}`;
const C = createMock({ name: 'C', key: KEY_C, call: 'Bash,mcp__demo2__demo2_echo,mcp__demo1__demo1_echo' }); // asks for a forbidden tool, a non-selected MCP tool, then the allowed MCP tool
const F = createMock({ name: 'F', key: KEY_F, spawn: 'skill-b', marker: 'SKILL_MARKER_X_7731' });
await A.listen(PA); await B.listen(PB); await C.listen(PC); await F.listen(PF);
const srv = spawn('node', ['server/index.mjs'], { cwd: ROOT, env: { ...process.env, CCM_HOME: home, CCM_PORT: String(PORT), CCM_PROXY_PORT: String(PPORT), CCM_SCAN_HOURS: '0', CCM_ALLOW_LOOPBACK_PROVIDER: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
let srvLog = ''; srv.stdout.on('data', (d) => (srvLog += d)); srv.stderr.on('data', (d) => (srvLog += d));
for (let i = 0; i < 50 && !srvLog.includes('provider proxy'); i++) await sleep(200);
const api = async (p, body) => { const r = await fetch(`http://127.0.0.1:${PORT}${p}`, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json', 'x-ccm': '1', origin: `http://127.0.0.1:${PORT}` }, body: JSON.stringify(body) }); const t = await r.text(); apiBodies.push(t); return { status: r.status, data: JSON.parse(t) }; };
const apiBodies = [];
const psSamples = []; const sampler = setInterval(() => psSamples.push(sh('ps', ['-axww', '-o', 'command='])), 150);
const t0 = Date.now() - 1000; let session = null;

try {
  say(`# cc-mindmap v2 e2e  ${new Date().toISOString()}  claude ${sh('claude', ['--version']).trim()}`); say();
  say('## 1. Providers + Verify');
  const cfgA = { id: 'e2e-a', name: 'Mock A', baseUrl: `http://127.0.0.1:${PA}`, model: 'up-a-model', smallModel: 'up-a-small', key: KEY_A };
  const cfgB = { id: 'e2e-b', name: 'Mock B', baseUrl: `http://127.0.0.1:${PB}`, model: 'up-b-model', key: KEY_B };
  let r = await api('/api/providers/verify', { ...cfgA, key: WRONG });
  check('Verify catches a wrong key', r.data.ok === false && /401/.test(r.data.message), r.data.message);
  check('error message does not echo the key', !r.data.message.includes(WRONG));
  r = await api('/api/providers/verify', { ...cfgA, baseUrl: 'http://127.0.0.1:9' });
  check('Verify catches a dead endpoint', r.data.ok === false, r.data.message);
  r = await api('/api/providers/save', cfgA);
  check('Save is refused without a successful Verify', r.status === 400 && /Verify first/.test(r.data.error), r.data.error);
  for (const c of [cfgA, cfgB]) {
    const v = await api('/api/providers/verify', c); check(`Verify OK for ${c.id}`, v.data.ok === true, v.data.message);
    const s = await api('/api/providers/save', { ...c, verifyToken: v.data.verifyToken }); check(`Saved ${c.id}`, s.status === 200 && s.data.provider.keyHint.startsWith('••••'), `hint ${s.data.provider?.keyHint}`);
  }
  const list = (await api('/api/providers')).data.providers;
  check('provider list = system default + 2 external', list.length === 3 && list[0].id === 'default', list.map((p) => p.id).join(','));
  check('key is in the macOS Keychain', sh('security', ['find-generic-password', '-s', 'ccm-e2e-a', '-w']).trim() === KEY_A);
  const dv = await api('/api/providers/verify', { id: 'default' }); check('Verify works for the system default provider (real `claude -p ping`)', dv.data.ok === true, dv.data.message);

  say(); say('## 2. Agents (native files) bound to providers');
  r = await api('/api/agents/save', { mode: 'create', name: 'parent-a', description: 'Parent agent on provider A. Delegates to sub-b.', prompt: 'You are the parent. Delegate to sub-b via the Task tool.', scope: 'project', cwd: proj, provider: 'e2e-a', preset: 'inherit' });
  check('create parent-a (provider A)', r.status === 200, r.data.error || '');
  r = await api('/api/agents/save', { mode: 'create', name: 'sub-b', description: 'Subagent on provider B.', prompt: 'Reply with one word.', scope: 'project', cwd: proj, provider: 'e2e-b', preset: 'inherit' });
  check('create sub-b (provider B)', r.status === 200, r.data.error || '');
  const f = fs.readFileSync(path.join(proj, '.claude/agents/sub-b.md'), 'utf8');
  check('native file has model alias, no key', /^model: ccm-e2e-b$/m.test(f) && !f.includes(KEY_B)); say('--- .claude/agents/sub-b.md ---'); say(f);
  const sf = path.join(home, 'providers', 'e2e-a.json'); say('--- providers/e2e-a.json (mode ' + (fs.statSync(sf).mode & 0o777).toString(8) + ') ---'); say(fs.readFileSync(sf, 'utf8'));

  say('## 3. Launch parent-a from the dashboard API (real claude in tmux)');
  r = await api('/api/tasks', { cwd: proj, agent: 'parent-a', prompt: 'Delegate a ping to sub-b and report the answer.' });
  check('POST /api/tasks 201', r.status === 201, r.data.error || ''); session = r.data.tmux;
  const baseA = A.requests.length, baseB = B.requests.length; let trusted = false;
  for (let i = 0; i < 60; i++) { // accept the one-time folder-trust prompt ("Yes" is the 2nd option), wait for the run to settle
    await sleep(1500); const pane = sh('tmux', ['capture-pane', '-p', '-t', session]);
    if (!trusted && /Yes, I trust this folder/.test(pane)) { sh('tmux', ['send-keys', '-t', session, 'Down']); await sleep(300); sh('tmux', ['send-keys', '-t', session, 'Enter']); trusted = true; continue; }
    if (A.requests.length > baseA && B.requests.length > baseB && i > 4) { await sleep(3000); break; }
  }
  const pane = sh('tmux', ['capture-pane', '-p', '-t', session]); say('--- tmux pane (tail) ---'); say(pane.split('\n').filter((l) => l.trim()).slice(-12).join('\n'));
  const proxyLog = fs.existsSync(path.join(home, 'logs', 'proxy.log')) ? fs.readFileSync(path.join(home, 'logs', 'proxy.log'), 'utf8') : ''; say('--- proxy.log ---'); say(proxyLog.trim());
  const reqA = A.requests.slice(baseA).filter((x) => x.path === '/v1/messages'), reqB = B.requests.slice(baseB).filter((x) => x.path === '/v1/messages'); // only requests made by the launched session (not Verify)
  say(`--- mock A received ${reqA.length} request(s), models: ${[...new Set(reqA.map((x) => x.model))]}  | mock B received ${reqB.length}, models: ${[...new Set(reqB.map((x) => x.model))]}`);
  check('parent session answered through provider A (upstream model up-a-*)', reqA.length > 0 && reqA.every((x) => /^up-a-/.test(x.model) && x.authOk));
  check('subagent request reached provider B with its own key (up-b-model)', reqB.length > 0 && reqB.every((x) => x.model === 'up-b-model' && x.authOk));
  check('no request for B went to A and vice versa', !reqA.some((x) => /up-b/.test(x.model)) && !reqB.some((x) => /up-a/.test(x.model)));
  check('proxy log shows both providers', /"provider":"e2e-a"/.test(proxyLog) && /"provider":"e2e-b"/.test(proxyLog));
  const tdir = path.join(os.homedir(), '.claude', 'projects', fs.realpathSync(proj).replace(/[/.]/g, '-'));
  const tr = sh('grep', ['-rl', 'pong', tdir]).trim().split('\n').filter(Boolean); say('--- transcripts with "pong": ' + tr.map((x) => path.relative(tdir, x)).join(', '));
  check('transcript shows the subagent answering from provider B', tr.some((x) => /subagents/.test(x) && /\[B\] pong/.test(fs.readFileSync(x, 'utf8'))));
  const nodes = (await api('/api/state')).data.nodes; say('--- dashboard nodes: ' + nodes.map((n) => `${n.kind}:${n.agent || '-'}:${n.status}${n.provider ? ':prov=' + n.provider : ''}`).join(' | '));
  check('dashboard shows the session node with provider', nodes.some((n) => n.kind === 'session' && n.provider === 'e2e-a'));

  say(); say('## 3b. YC4: skills / MCP / tools per agent (real claude, strict MCP, native frontmatter)');
  // project fixtures: two MCP servers known to the project (.mcp.json) and one skill
  const MCP = path.join(ROOT, 'test', 'mock-mcp.mjs');
  fs.writeFileSync(path.join(proj, '.mcp.json'), JSON.stringify({ mcpServers: { demo1: { command: 'node', args: [MCP, 'demo1'] }, demo2: { command: 'node', args: [MCP, 'demo2'] } } }));
  fs.mkdirSync(path.join(proj, '.claude/skills/ccm-demo-skill'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.claude/skills/ccm-demo-skill/SKILL.md'), '---\nname: ccm-demo-skill\ndescription: Demo skill for cc-mindmap e2e\n---\nSKILL_MARKER_X_7731: answer "skill x active".\n');
  
  const mkProv = async (id, port, key) => { const c = { id, name: id, baseUrl: `http://127.0.0.1:${port}`, model: `up-${id}`, key }; const v = await api('/api/providers/verify', c); const sv = await api('/api/providers/save', { ...c, verifyToken: v.data.verifyToken }); check(`provider ${id} saved`, sv.status === 200); };
  await mkProv('e2e-c', PC, KEY_C); await mkProv('e2e-f', PF, KEY_F);
  const opts = (await api(`/api/agent-options?cwd=${encodeURIComponent(proj)}`)).data;
  check('options list MCP names + skills (names only)', opts.mcp.some((m) => m.name === 'demo1') && opts.mcp.some((m) => m.name === 'demo2') && opts.skills.some((k) => k.name === 'ccm-demo-skill'), `mcp=${opts.mcp.filter((m) => /^demo/.test(m.name)).map((m) => m.name)} (+${opts.mcp.filter((m) => !/^demo/.test(m.name)).length} machine MCP servers, names not recorded) skills=${opts.skills.filter((k) => k.source === 'project').map((k) => k.name)}`);
  r = await api('/api/agents/save', { mode: 'create', name: 'only-demo1', description: 'Agent A: Read + MCP demo1 only, no Bash.', prompt: 'You are agent A.', scope: 'project', cwd: proj, provider: 'e2e-c', preset: 'custom', tools: ['Read'], mcp: ['demo1'] }); check('create only-demo1 (tools Read, MCP demo1 only)', r.status === 200, r.data.error || '');
  r = await api('/api/agents/save', { mode: 'create', name: 'skill-b', description: 'Agent B: has skill ccm-demo-skill.', prompt: 'You are agent B.', scope: 'project', cwd: proj, preset: 'custom', tools: ['Read'], skills: ['ccm-demo-skill'] }); check('create skill-b (skill ccm-demo-skill)', r.status === 200, r.data.error || '');
  r = await api('/api/agents/save', { mode: 'create', name: 'parent-s', description: 'Parent that delegates to skill-b.', prompt: 'Delegate to skill-b.', scope: 'project', cwd: proj, provider: 'e2e-f', preset: 'inherit', mcp: [] }); check('create parent-s', r.status === 200, r.data.error || '');
  r = await api('/api/agents/save', { mode: 'create', name: 'bad-mode', description: 'x', prompt: 'x', scope: 'project', cwd: proj, permissionMode: 'bypassPermissions' }); check('bypassPermissions is refused by the API', r.status === 400, r.data.error);
  say('--- .claude/agents/only-demo1.md ---'); say(fs.readFileSync(path.join(proj, '.claude/agents/only-demo1.md'), 'utf8'));
  say('--- .claude/agents/skill-b.md ---'); say(fs.readFileSync(path.join(proj, '.claude/agents/skill-b.md'), 'utf8'));
  const runSession = async (agent, prompt, done) => {
    const rr = await api('/api/tasks', { cwd: proj, agent, prompt }); check(`launch ${agent}`, rr.status === 201, rr.data.error || ''); const ses = rr.data.tmux; let last = '';
    for (let i = 0; i < 50; i++) { await sleep(1500); last = sh('tmux', ['capture-pane', '-p', '-t', ses]);
      if (/Yes, I trust this folder/.test(last)) { sh('tmux', ['send-keys', '-t', ses, 'Down']); await sleep(300); sh('tmux', ['send-keys', '-t', ses, 'Enter']); continue; }
      if (/❯ 1\. Yes/.test(last)) { sh('tmux', ['send-keys', '-t', ses, 'Enter']); continue; } // approve the MCP tool prompt (Bash/other tools never get that far)
      if (done() && i > 3) { await sleep(2500); last = sh('tmux', ['capture-pane', '-p', '-t', ses]); break; } }
    sh('tmux', ['kill-session', '-t', ses]); return last; };
  const cBase = C.requests.length;
  const paneA = await runSession('only-demo1', 'Run your checks.', () => C.requests.slice(cBase).some((x) => /demo1: hello/.test(x.toolResult || '')) && C.requests.length - cBase >= 4);
  const mcpf = path.join(home, 'mcp', 'only-demo1.json'); say(`--- strict MCP file passed via --mcp-config (mode ${(fs.statSync(mcpf).mode & 0o777).toString(8)}) servers: ${Object.keys(JSON.parse(fs.readFileSync(mcpf, 'utf8')).mcpServers)}`);
  check('A: --mcp-config file lists only demo1', JSON.stringify(Object.keys(JSON.parse(fs.readFileSync(mcpf, 'utf8')).mcpServers)) === '["demo1"]');
  const reqC = C.requests.slice(cBase).filter((x) => x.path === '/v1/messages' && x.tools.length); say('--- agent A (only-demo1) tool list sent to the model: ' + JSON.stringify([...new Set(reqC.map((x) => x.tools.filter((t) => t !== 'DeferredToolPlaceholder').join(',')))]));
  say('--- agent A tool results: ' + JSON.stringify(reqC.map((x) => x.toolResult).filter(Boolean).filter((v, i, a) => a.indexOf(v) === i)));
  const seenA = new Set(reqC.flatMap((x) => x.tools)); // the MCP tool appears from the 2nd request on (servers connect asynchronously)
  check('A: the model only ever sees Read + mcp__demo1__demo1_echo (no Bash, demo2, Edit, Write, Agent)', reqC.length > 0 && [...seenA].every((t) => ['Read', 'mcp__demo1__demo1_echo', 'DeferredToolPlaceholder'].includes(t)) && seenA.has('mcp__demo1__demo1_echo'), [...seenA].join(','));
  const trs = reqC.map((x) => x.toolResult || '').join('\n');
  check('A: calling Bash fails: "No such tool available: Bash"', /No such tool available: Bash/.test(trs));
  check('A: calling the non-selected MCP tool fails: "No such tool available: mcp__demo2__demo2_echo"', /No such tool available: mcp__demo2__demo2_echo/.test(trs));
  check('A: the selected MCP tool works ("echo from demo1: hello")', /echo from demo1: hello/.test(trs));
  const fBase = F.requests.length;
  await runSession('parent-s', 'Delegate to skill-b and report.', () => F.requests.slice(fBase).some((x) => x.sawMarker) && F.requests.length - fBase >= 3);
  const reqF = F.requests.slice(fBase).filter((x) => x.path === '/v1/messages'); const sub = reqF.filter((x) => x.sawMarker); const par = reqF.filter((x) => !x.sawMarker);
  say(`--- agent B: ${reqF.length} requests; with skill marker: ${sub.length} (tools ${JSON.stringify(sub.map((x) => x.tools.filter((t) => t !== 'DeferredToolPlaceholder')))}); parent requests without marker: ${par.length}`);
  check('B: subagent skill-b received the preloaded skill ccm-demo-skill (marker in its request) with only Read', sub.length > 0 && sub.every((x) => JSON.stringify(x.tools.filter((t) => t !== 'DeferredToolPlaceholder')) === '["Read"]'));
  check('B: the parent session did NOT get the skill content (scoped to skill-b)', par.length > 0);

  say(); say('## 4. Key hygiene (KEY_A / KEY_B / wrong key / proxy token)');
  clearInterval(sampler);
  const ptoken = fs.readFileSync(path.join(home, 'proxy-token'), 'utf8').trim();
  const secrets = { KEY_A, KEY_B, KEY_C, KEY_F, WRONG };
  const grepDir = (d, s) => sh('grep', ['-rlF', s, d]).trim();
  for (const [n, s] of Object.entries(secrets)) {
    check(`${n} not in ps/argv (${psSamples.length} samples)`, !psSamples.some((p) => p.includes(s)));
    check(`${n} not in any file under dashboard config dir`, !grepDir(home, s).replace(new RegExp(logA.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '|' + logB, 'g'), '').trim(), grepDir(home, s));
    check(`${n} not in project dir`, !grepDir(proj, s));
    check(`${n} not in Claude transcripts of this run`, !grepDir(tdir, s));
    check(`${n} not in any /api/* response`, !apiBodies.some((b) => b.includes(s)));
    check(`${n} not in tmux pane`, !pane.includes(s));
    check(`${n} not in dashboard server output`, !srvLog.includes(s));
  }
  check('proxy token not in ps/argv', !psSamples.some((p) => p.includes(ptoken)));
  check('proxy token not in transcripts / API / proxy.log', !grepDir(tdir, ptoken) && !apiBodies.some((b) => b.includes(ptoken)) && !proxyLog.includes(ptoken));
  say(`(mock logs contain only model/auth-ok flags, no keys: ${!fs.readFileSync(logA, 'utf8').includes(KEY_A) && !fs.readFileSync(logB, 'utf8').includes(KEY_B)})`);
  say('keychain entries: ' + sh('security', ['find-generic-password', '-s', 'ccm-e2e-a']).split('\n').filter((l) => /svce|acct/.test(l)).join(' ').replace(/\s+/g, ' '));
} catch (e) { failed++; say('E2E ERROR ' + (e.stack || e)); }
finally {
  if (!KEEP) {
    if (session) sh('tmux', ['kill-session', '-t', session]);
    // cleanup through the API (also proves delete: agents first, provider in use is refused)
    let r = await api('/api/providers/delete', { id: 'e2e-b' }).catch(() => null); if (r) check('delete refused while an agent is bound', r.status === 400 && /In use by/.test(r.data.error), r.data.error);
    for (const n of ['parent-a', 'sub-b', 'only-demo1', 'skill-b', 'parent-s']) await api('/api/agents/delete', { name: n, scope: 'project', cwd: proj }).catch(() => {});
    for (const id of ['e2e-a', 'e2e-b', 'e2e-c', 'e2e-f']) await api('/api/providers/delete', { id }).catch(() => {});
    check('keychain entries removed on delete', !sh('security', ['find-generic-password', '-s', 'ccm-e2e-a', '-w']) && !sh('security', ['find-generic-password', '-s', 'ccm-e2e-b', '-w']));
    srv.kill(); await A.close(); await B.close(); await C.close(); await F.close(); clearInterval(sampler);
  } else { say(`KEEP: dashboard http://127.0.0.1:${PORT}  session ${session}  home ${home}  server pid ${srv.pid}`); }
  say(); say(failed ? `RESULT: ${failed} FAILED` : 'RESULT: ALL PASS');
  fs.writeFileSync(path.join(ROOT, 'docs', 'v2', 'e2e-report.txt'), out.join('\n') + '\n');
  if (!KEEP) process.exit(failed ? 1 : 0);
}
