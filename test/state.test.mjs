import test from 'node:test';
import assert from 'node:assert/strict';
import { Store, applyHook, redact } from '../server/state.mjs';
import { layout, buildTree, collapsibleIds } from '../src/layout.js';
import { listAgents, resolveAgent } from '../server/agents.mjs';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';

test('status transitions: running -> waiting -> running -> done', () => {
  const s = new Store();
  applyHook(s, { hook_event_name: 'SessionStart', session_id: 'a', cwd: '/x' });
  applyHook(s, { hook_event_name: 'UserPromptSubmit', session_id: 'a', prompt: 'hi' });
  assert.equal(s.get('a').status, 'running');
  applyHook(s, { hook_event_name: 'Notification', session_id: 'a', notification_type: 'permission_prompt', message: 'Claude needs your permission' });
  assert.equal(s.get('a').status, 'waiting');
  applyHook(s, { hook_event_name: 'PostToolUse', session_id: 'a', tool_name: 'Bash' });
  assert.equal(s.get('a').status, 'running');
  applyHook(s, { hook_event_name: 'Stop', session_id: 'a' });
  assert.equal(s.get('a').status, 'done');
});
test('subagent node + tmux binding', () => {
  const s = new Store();
  s.upsert('pending:ccm-abcd', { tmux: 'ccm-abcd', source: 'launch', status: 'starting', prompt: 'p', title: 'p' });
  applyHook(s, { hook_event_name: 'SessionStart', session_id: 'sess', cwd: '/x' }, 'ccm-abcd');
  assert.equal(s.get('pending:ccm-abcd'), undefined);
  assert.equal(s.get('sess').prompt, 'p');
  applyHook(s, { hook_event_name: 'SubagentStart', session_id: 'sess', agent_id: 'z', agent_type: 'Explore' });
  assert.equal(s.get('sess:z').parent, 'sess');
  applyHook(s, { hook_event_name: 'SubagentStop', session_id: 'sess', agent_id: 'z' });
  assert.equal(s.get('sess:z').status, 'done');
  const { nodes, edges } = layout(s.list());
  assert.ok(edges.find((e) => e.source === 'sess' && e.target === 'sess:z'));
  assert.equal(nodes[0].id, 'hub');
});
test('redact hides secrets', () => { assert.ok(!redact('curl -H "Authorization: Bearer abc123" x').includes('abc123')); assert.ok(!redact('API_KEY=sk-xyz').includes('sk-xyz')); });

const mk = (id, o) => ({ id, parent: null, kind: 'session', title: id, status: 'done', startedAt: 1, agent: '', ...o });
const sample = [
  mk('s1', { agent: 'planner', status: 'running' }), mk('s1:a', { parent: 's1', kind: 'subagent', status: 'running' }),
  mk('s1:b', { parent: 's1', kind: 'subagent', status: 'done' }),
  mk('s2', { agent: 'planner', status: 'done' }), mk('s3', { agent: 'reviewer', status: 'waiting' }), mk('s4', {}),
];
test('tree groups sessions by agent, unknown goes to Other', () => {
  const { items, roots } = buildTree(sample);
  assert.deepEqual(roots, ['agent:planner', 'agent:reviewer', 'agent:Other']);
  assert.deepEqual(items.get('agent:planner').children.sort(), ['s1', 's2']);
  assert.equal(items.get('agent:Other').children[0], 's4');
});
test('collapse hides descendants and reports count + heaviest status', () => {
  const full = layout(sample);
  const col = layout(sample, { collapsed: new Set(['s1', 'agent:reviewer']) });
  assert.ok(full.nodes.find((n) => n.id === 's1:a'));
  assert.ok(!col.nodes.find((n) => n.id === 's1:a'));
  const d = col.nodes.find((n) => n.id === 's1').data;
  assert.equal(d.hiddenCount, 2); assert.equal(d.hiddenStatus, 'running');
  assert.equal(col.nodes.find((n) => n.id === 'agent:reviewer').data.hiddenStatus, 'waiting');
  const all = layout(sample, { collapsed: new Set(collapsibleIds(sample)) });
  assert.equal(all.nodes.filter((n) => n.type === 'cc').length, 0);
  assert.equal(layout(sample, { collapsed: new Set() }).nodes.length, full.nodes.length);
});
test('hide done keeps done nodes that still have active children, drops finished ones', () => {
  const nodes = [...sample, mk('s5', { status: 'done', agent: 'planner' }), mk('s5:x', { parent: 's5', kind: 'subagent', status: 'running' })];
  const ids = layout(nodes, { showDone: false }).nodes.map((n) => n.id);
  assert.ok(!ids.includes('s2') && !ids.includes('s4') && ids.includes('s5') && ids.includes('s1') && ids.includes('s1:a'));
  assert.ok(!ids.includes('s1:b'));
  assert.ok(layout([mk('z', { agent: 'x' })], { showDone: false }).nodes.length === 1); // only hub, empty group dropped
});
test('agent selection only accepts discovered agents', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ccm-home-'));
  fs.mkdirSync(path.join(home, '.claude', 'agents'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'agents', 'planner.md'), '---\nname: planner\ndescription: plans\n---\nbody');
  fs.writeFileSync(path.join(home, '.claude', 'agents', 'yolo.md'), '---\nname: yolo\npermissionMode: bypassPermissions\n---\nx');
  const agents = listAgents('', home);
  assert.deepEqual(agents.map((a) => a.name), ['planner']);
  assert.equal(resolveAgent('planner', agents), 'planner');
  for (const bad of ['', 'nope', '../x', 'planner; rm -rf ~', '--dangerously-skip-permissions', undefined, 5]) assert.equal(resolveAgent(bad, agents), null);
});
