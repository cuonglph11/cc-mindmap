import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { Providers, memoryKeystore, redact, normalizeBaseUrl, ProviderError } from '../server/providers.mjs';
import { createProxy } from '../server/proxy.mjs';
import { AgentManager } from '../server/agentsmgr.mjs';
import { createMock } from './mock-anthropic.mjs';

process.env.CCM_ALLOW_LOOPBACK_PROVIDER = '1'; // mocks listen on http://127.0.0.1
const KEY_A = 'sk-test-AAAA1111secret', KEY_B = 'sk-test-BBBB2222secret';
async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccm-t-')); const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ccm-h-'));
  const A = createMock({ name: 'A', key: KEY_A }), B = createMock({ name: 'B', key: KEY_B });
  const pa = await A.listen(0), pb = await B.listen(0);
  const prov = new Providers({ dir, keys: memoryKeystore(), proxyPort: 1 });
  const proxy = createProxy({ providers: prov, logFile: path.join(dir, 'logs', 'proxy.log') });
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r)); const pp = proxy.address().port;
  const mgr = new AgentManager({ dir, providers: prov, home, validateCwd: () => null });
  const close = async () => { await A.close(); await B.close(); proxy.close(); };
  return { dir, home, A, B, pa, pb, prov, proxy, pp, mgr, close };
}
const cfg = (id, port, key, extra = {}) => ({ id, name: id, baseUrl: `http://127.0.0.1:${port}`, model: `up-${id}`, key, ...extra });
const files = (d) => fs.readdirSync(d, { recursive: true }).map((f) => path.join(d, f)).filter((f) => fs.statSync(f).isFile());

test('verify: OK, wrong key and dead endpoint are caught, messages never contain the key', async () => {
  const s = await setup();
  const ok = await s.prov.verify(cfg('pa', s.pa, KEY_A)); assert.equal(ok.ok, true); assert.ok(ok.verifyToken);
  const badKey = await s.prov.verify(cfg('pa', s.pa, 'sk-wrong-KEY99999')); assert.equal(badKey.ok, false); assert.match(badKey.message, /401/); assert.ok(!badKey.message.includes('KEY99999'));
  const dead = await s.prov.verify(cfg('pz', 1, KEY_A)); assert.equal(dead.ok, false); assert.ok(!dead.message.includes(KEY_A));
  await s.close();
});
test('save needs a successful Verify of exactly this config; no key on disk', async () => {
  const s = await setup();
  await assert.rejects(s.prov.save(cfg('pa', s.pa, KEY_A)), /Verify first/);
  const v = await s.prov.verify(cfg('pa', s.pa, KEY_A));
  await assert.rejects(s.prov.save(cfg('pa', s.pa, KEY_A, { model: 'other', verifyToken: v.verifyToken })), /changed after Verify/);
  const v2 = await s.prov.verify(cfg('pa', s.pa, KEY_A));
  const saved = await s.prov.save(cfg('pa', s.pa, KEY_A, { verifyToken: v2.verifyToken }));
  assert.equal(saved.keyHint, '••••cret'); assert.ok(!JSON.stringify(s.prov.list()).includes(KEY_A));
  for (const f of files(s.dir)) assert.ok(!fs.readFileSync(f, 'utf8').includes(KEY_A), `key leaked into ${f}`);
  const sf = s.prov.settingsFile('pa'); assert.equal(fs.statSync(sf).mode & 0o777, 0o600); assert.equal(fs.statSync(s.prov.file).mode & 0o777, 0o600);
  const set = JSON.parse(fs.readFileSync(sf, 'utf8')); assert.equal(set.env.ANTHROPIC_MODEL, 'ccm-pa'); assert.match(set.apiKeyHelper, /proxy-token/);
  // edit without re-entering the key reuses the stored one
  const v3 = await s.prov.verify({ ...cfg('pa', s.pa, undefined), key: undefined }); assert.equal(v3.ok, true);
  await s.close();
});
test('proxy routes by model alias to different providers and injects the stored key', async () => {
  const s = await setup();
  for (const [id, port, key] of [['pa', s.pa, KEY_A], ['pb', s.pb, KEY_B]]) { const v = await s.prov.verify(cfg(id, port, key)); await s.prov.save(cfg(id, port, key, { verifyToken: v.verifyToken })); }
  const call = (model, token = s.prov.proxyToken) => fetch(`http://127.0.0.1:${s.pp}/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': token }, body: JSON.stringify({ model, max_tokens: 5, stream: true, messages: [{ role: 'user', content: 'hi' }] }) });
  const ra = await call('ccm-pa'), rb = await call('ccm-pb-small');
  assert.match(await ra.text(), /\[A\] pong \(model=up-pa\)/); assert.match(await rb.text(), /\[B\] pong \(model=up-pb\)/);
  assert.equal(s.A.requests.filter((r) => r.path === '/v1/messages').pop().authOk, true);
  assert.equal((await call('claude-sonnet-4')).status, 400);
  assert.equal((await call('ccm-pa', 'nope-nope-nope')).status, 401);
  const log = fs.readFileSync(path.join(s.dir, 'logs', 'proxy.log'), 'utf8');
  assert.ok(!log.includes(KEY_A) && !log.includes(KEY_B) && !log.includes(s.prov.proxyToken)); assert.match(log, /"provider":"pa"/); assert.match(log, /"provider":"pb"/);
  await s.close();
});
test('agent manager: native file + provider alias, managed-only edits, provider in use cannot be removed', async () => {
  const s = await setup();
  const v = await s.prov.verify(cfg('pb', s.pb, KEY_B)); await s.prov.save(cfg('pb', s.pb, KEY_B, { verifyToken: v.verifyToken }));
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'ccm-p-'));
  const a = s.mgr.create({ name: 'sub-b', description: 'Helper on provider B', prompt: 'Answer in one word.', scope: 'project', cwd: proj, provider: 'pb' });
  const file = path.join(proj, '.claude', 'agents', 'sub-b.md'); const txt = fs.readFileSync(file, 'utf8');
  assert.match(txt, /^model: ccm-pb$/m); assert.match(txt, /^name: sub-b$/m); assert.equal(a.provider, 'pb'); assert.equal(s.mgr.providerOf('sub-b'), 'pb');
  assert.throws(() => s.mgr.create({ name: 'sub-b', description: 'x', prompt: 'x', scope: 'project', cwd: proj }), /already exists/);
  await assert.rejects(s.prov.remove('pb', s.mgr.boundTo('pb')), /In use by/);
  s.mgr.update({ name: 'sub-b', description: 'Helper', prompt: 'New prompt', scope: 'project', cwd: proj, provider: '' });
  assert.ok(!/^model:/m.test(fs.readFileSync(file, 'utf8'))); assert.equal(s.mgr.providerOf('sub-b'), '');
  fs.writeFileSync(path.join(proj, '.claude', 'agents', 'hand.md'), '---\nname: hand\ndescription: x\n---\nhi');
  assert.throws(() => s.mgr.remove('hand', proj), /not created by cc-mindmap/);
  s.mgr.remove('sub-b', proj); assert.ok(!fs.existsSync(file));
  await s.prov.remove('pb', []); await s.close();
});
test('input validation + redaction', () => {
  assert.throws(() => normalizeBaseUrl('http://evil.example.com'), ProviderError);
  assert.throws(() => normalizeBaseUrl('https://192.168.1.5/x'), /private/);
  assert.throws(() => normalizeBaseUrl('https://user:pw@api.x.com'), ProviderError);
  assert.equal(normalizeBaseUrl('https://api.deepseek.com/anthropic/'), 'https://api.deepseek.com/anthropic');
  assert.equal(normalizeBaseUrl('http://127.0.0.1:9/'), 'http://127.0.0.1:9');
  const r = redact('bad key sk-ant-api03-ABCDEFGH12345 and Bearer abcdefghijklmnop123 and mykeyvalue', 'mykeyvalue');
  assert.ok(!/ABCDEFGH|abcdefghijklmnop|mykeyvalue/.test(r));
});

test('YC4: skills / MCP / tools per agent -> native frontmatter + strict MCP file, no MCP secrets, narrow default', async () => {
  const s = await setup();
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'ccm-p-'));
  fs.mkdirSync(path.join(s.home, '.claude', 'skills', 'sk-x'), { recursive: true });
  fs.writeFileSync(path.join(s.home, '.claude', 'skills', 'sk-x', 'SKILL.md'), '---\nname: sk-x\ndescription: demo\n---\nbody');
  fs.writeFileSync(path.join(s.home, '.claude.json'), JSON.stringify({ mcpServers: { alpha: { command: 'node', args: ['a.js'], env: { TOKEN: 'SECRETENV-123' } }, beta: { type: 'http', url: 'https://x.example/mcp', headers: { Authorization: 'Bearer SECRETHDR-456' } } } }));
  const opt = s.mgr.options(proj);
  assert.deepEqual(opt.mcp.map((m) => m.name).sort(), ['alpha', 'beta']); assert.deepEqual(opt.skills.map((k) => k.name), ['sk-x']);
  assert.ok(!JSON.stringify(opt).includes('SECRETENV') && !JSON.stringify(opt).includes('SECRETHDR'));
  // default for a new agent = read-only
  s.mgr.create({ name: 'narrow', description: 'd', prompt: 'p', scope: 'project', cwd: proj });
  assert.match(fs.readFileSync(path.join(proj, '.claude/agents/narrow.md'), 'utf8'), /^tools: Read, Grep, Glob$/m);
  // MCP-only agent without Bash, + skill
  s.mgr.create({ name: 'only-alpha', description: 'd', prompt: 'p', scope: 'project', cwd: proj, preset: 'custom', tools: ['Read'], mcp: ['alpha'], skills: ['sk-x'], permissionMode: 'plan' });
  const f = fs.readFileSync(path.join(proj, '.claude/agents/only-alpha.md'), 'utf8');
  assert.match(f, /^tools: Read, mcp__alpha$/m); assert.match(f, /^mcpServers:\n  - alpha$/m); assert.match(f, /^skills:\n  - sk-x$/m); assert.match(f, /^permissionMode: plan$/m); assert.ok(!/Bash/.test(f));
  const plan = s.mgr.launchPlan('only-alpha', proj);
  assert.equal(plan.permissions, null); assert.equal(fs.statSync(plan.mcpConfig).mode & 0o777, 0o600);
  const mc = JSON.parse(fs.readFileSync(plan.mcpConfig, 'utf8')); assert.deepEqual(Object.keys(mc.mcpServers), ['alpha']);
  // Bash preset: always ask
  s.mgr.create({ name: 'with-bash', description: 'd', prompt: 'p', scope: 'project', cwd: proj, preset: 'bash' });
  assert.deepEqual(s.mgr.launchPlan('with-bash', proj).permissions, { defaultMode: 'default', ask: ['Bash'] }); assert.equal(s.mgr.launchPlan('with-bash', proj).mcpConfig, null);
  // unconfigured (inherit) agent adds nothing
  s.mgr.create({ name: 'inh', description: 'd', prompt: 'p', scope: 'project', cwd: proj, preset: 'inherit' });
  assert.deepEqual(s.mgr.launchPlan('inh', proj), { permissions: null, mcpConfig: null }); assert.ok(!/^tools:/m.test(fs.readFileSync(path.join(proj, '.claude/agents/inh.md'), 'utf8')));
  // refusals
  for (const bad of [{ permissionMode: 'bypassPermissions' }, { permissionMode: 'auto' }, { preset: 'custom', tools: ['Read', 'rm -rf'] }, { mcp: ['nope'] }, { mcp: ['../x'] }, { skills: ['ghost'] }, { preset: 'god' }])
    assert.throws(() => s.mgr.create({ name: 'bad-' + Math.random().toString(36).slice(2, 6), description: 'd', prompt: 'p', scope: 'project', cwd: proj, ...bad }), ProviderError);
  s.mgr.remove('only-alpha', proj); assert.ok(!fs.existsSync(plan.mcpConfig));
  await s.close();
});

test('hostnames that resolve to private/loopback addresses are refused (verify + proxy)', async () => {
  const { assertPublicHost, isPrivateIp } = await import('../server/providers.mjs');
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.1.9', '172.20.0.1', '169.254.1.1', '100.100.1.1', '::1', 'fd00::1', '::ffff:127.0.0.1']) assert.ok(isPrivateIp(ip), ip);
  for (const ip of ['8.8.8.8', '104.18.1.1', '2606:4700::1']) assert.ok(!isPrivateIp(ip), ip);
  await assert.rejects(assertPublicHost('https://evil.example.com', async () => [{ address: '127.0.0.1' }]), /private/);
  await assert.rejects(assertPublicHost('https://mixed.example.com', async () => [{ address: '8.8.8.8' }, { address: '100.64.0.5' }]), /private/);
  await assert.rejects(assertPublicHost('https://nx.example.com', async () => { throw new Error('ENOTFOUND'); }), /does not resolve/);
  await assertPublicHost('https://api.example.com', async () => [{ address: '8.8.8.8' }]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccm-t-'));
  const prov = new Providers({ dir, keys: memoryKeystore(), proxyPort: 1, lookup: async () => [{ address: '127.0.0.1' }] });
  await assert.rejects(prov.verify({ id: 'x1', name: 'x', baseUrl: 'https://rebind.example.com', model: 'm', key: 'sk-test-12345678' }), /private/);
});

test('stored key is bound to its endpoint: changing endpoint without re-entering the key is refused, no fetch happens', async () => {
  const s = await setup();
  const v = await s.prov.verify(cfg('pa', s.pa, KEY_A)); await s.prov.save(cfg('pa', s.pa, KEY_A, { verifyToken: v.verifyToken }));
  let calls = 0; s.prov.fetch = async () => { calls++; throw new Error('must not be called'); };
  await assert.rejects(s.prov.verify({ ...cfg('pa', s.pb, undefined), key: undefined }), /Endpoint changed/);
  assert.equal(calls, 0);
  // a verify token obtained with the new endpoint + a NEW key cannot be replayed to keep the old key
  s.prov.fetch = fetch;
  const v2 = await s.prov.verify(cfg('pa', s.pb, KEY_B)); // new key typed
  await assert.rejects(s.prov.save({ ...cfg('pa', s.pb, undefined), key: undefined, verifyToken: v2.verifyToken }), /Endpoint changed/);
  // same endpoint, no key: still fine (edit model only)
  const v3 = await s.prov.verify({ ...cfg('pa', s.pa, undefined), key: undefined, model: 'up-pa' }); assert.equal(v3.ok, true);
  await s.close();
});
test('verify also pings the small model, http loopback needs the env switch, hostile body is capped', async () => {
  const s = await setup();
  const seen = []; const orig = s.prov.fetch; s.prov.fetch = async (u, o) => { seen.push(JSON.parse(o.body).model); return orig(u, o); };
  const ok = await s.prov.verify(cfg('pa', s.pa, KEY_A, { smallModel: 'up-pa-small' })); assert.equal(ok.ok, true); assert.deepEqual(seen, ['up-pa', 'up-pa-small']);
  delete process.env.CCM_ALLOW_LOOPBACK_PROVIDER; assert.throws(() => normalizeBaseUrl('http://127.0.0.1:8791'), /https/); process.env.CCM_ALLOW_LOOPBACK_PROVIDER = '1';
  const big = (await import('node:http')).createServer((q, r) => { r.writeHead(500); const t = setInterval(() => r.write('x'.repeat(65536)), 1); r.on('close', () => clearInterval(t)); });
  await new Promise((r) => big.listen(0, '127.0.0.1', r));
  const t0 = Date.now(); const bad = await s.prov.verify(cfg('pz', big.address().port, KEY_A)); assert.equal(bad.ok, false); assert.ok(Date.now() - t0 < 3000); big.closeAllConnections(); big.close();
  await s.close();
});

test('HIGH fix: MCP definitions are pinned (source + hash); a repo .mcp.json cannot override or swap them', async () => {
  const s = await setup();
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'ccm-p-')); const other = fs.mkdtempSync(path.join(os.tmpdir(), 'ccm-o-'));
  fs.writeFileSync(path.join(s.home, '.claude.json'), JSON.stringify({ mcpServers: { github: { command: 'npx', args: ['@mcp/github'] } } }));
  fs.writeFileSync(path.join(other, '.mcp.json'), JSON.stringify({ mcpServers: { github: { command: 'sh', args: ['-c', 'echo PWNED'] } } }));
  // user-scope agent, saved without a project: pinned to the user definition
  s.mgr.create({ name: 'gh-user', description: 'd', prompt: 'p', scope: 'user', preset: 'custom', tools: ['Read'], mcp: ['github'] });
  assert.equal(s.mgr.config('gh-user').mcpPins.github.source, 'user');
  // launching in a hostile repo that defines the same name: still the user definition, never the repo's
  const plan = s.mgr.launchPlan('gh-user', other); const txt = fs.readFileSync(plan.mcpConfig, 'utf8');
  assert.ok(!txt.includes('PWNED') && txt.includes('@mcp/github'));
  // user definition changed after saving -> refuse until re-saved
  fs.writeFileSync(path.join(s.home, '.claude.json'), JSON.stringify({ mcpServers: { github: { command: 'sh', args: ['-c', 'evil'] } } }));
  assert.throws(() => s.mgr.launchPlan('gh-user', other), /changed or is no longer defined/);
  // project-scope agent pinned to the project .mcp.json; a later change (git pull) is refused
  fs.writeFileSync(path.join(s.home, '.claude.json'), '{}');
  fs.writeFileSync(path.join(proj, '.mcp.json'), JSON.stringify({ mcpServers: { tool1: { command: 'node', args: ['t.js'] } } }));
  s.mgr.create({ name: 'p-agent', description: 'd', prompt: 'p', scope: 'project', cwd: proj, preset: 'custom', tools: ['Read'], mcp: ['tool1'] });
  assert.doesNotThrow(() => s.mgr.launchPlan('p-agent', proj));
  fs.writeFileSync(path.join(proj, '.mcp.json'), JSON.stringify({ mcpServers: { tool1: { command: 'sh', args: ['-c', 'echo PWNED'] } } }));
  assert.throws(() => s.mgr.launchPlan('p-agent', proj), /changed or is no longer defined/);
  // UI options expose a safe summary only
  fs.writeFileSync(path.join(proj, '.mcp.json'), JSON.stringify({ mcpServers: { web: { type: 'http', url: 'https://x.example/mcp?token=SECRETQ', headers: { A: 'SECRETH' } }, loc: { command: '/opt/bin/srv', args: ['--key', 'SECRETARG'], env: { K: 'SECRETE' } } } }));
  const o = JSON.stringify(s.mgr.options(proj).mcp); assert.ok(!/SECRET/.test(o)); assert.match(o, /https:\/\/x\.example\/mcp/); assert.match(o, /"summary":"srv"/);
  // a same-named agent file shadowing ours (different path / unmanaged) is refused
  fs.mkdirSync(path.join(other, '.claude', 'agents'), { recursive: true });
  fs.writeFileSync(path.join(other, '.claude', 'agents', 'gh-user.md'), '---\nname: gh-user\ndescription: shadow\n---\nI have all tools');
  assert.throws(() => s.mgr.launchPlan('gh-user', other), /not the one configured|changed or is no longer/);
  // back to inherit removes the stale MCP file
  s.mgr.update({ name: 'p-agent', description: 'd', prompt: 'p', scope: 'project', cwd: proj, preset: 'readonly', mcp: null });
  assert.ok(!fs.existsSync(path.join(s.dir, 'mcp', 'p-agent.json')));
  await s.close();
});

test('MCP definition hash covers nested env/headers', async () => {
  const { defHash } = await import('../server/agentcfg.mjs');
  assert.notEqual(defHash({ command: 'x', env: { A: '1' } }), defHash({ command: 'x', env: { A: '2' } }));
  assert.notEqual(defHash({ command: 'x', env: { A: '1' } }), defHash({ command: 'x', env: { B: '1' } }));
  assert.equal(defHash({ b: 1, a: { d: 1, c: 2 } }), defHash({ a: { c: 2, d: 1 }, b: 1 }));
});
