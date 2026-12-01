// Left-to-right tree: hub -> agent -> sessions -> subagents. Pure functions (unit-tested).
export const COLORS = {
  starting: '#64748b', running: '#2f80ed', waiting: '#f2994a', done: '#27ae60', error: '#eb5757',
};
export const LABELS = { starting: 'Starting', running: 'Running', waiting: 'Needs approval', done: 'Done', error: 'Error / stopped' };
const W = 250, H = 74, GX = 100, GY = 18;
export const OTHER = 'Other';
// heaviest status first: needs approval > running > error > done
const WEIGHT = { waiting: 5, running: 4, starting: 3, error: 2, done: 1 };
export const heaviest = (statuses) => statuses.reduce((a, b) => ((WEIGHT[b] || 0) > (WEIGHT[a] || 0) ? b : a), 'done');
export const agentId = (name) => `agent:${name || OTHER}`;

// Build the logical tree (before layout): returns Map id -> {node, children[]} and root agent ids.
export function buildTree(nodes, { collapsed = new Set(), showDone = true } = {}) {
  const sessions = nodes.filter((n) => n.kind !== 'subagent' || !nodes.some((p) => p.id === n.parent));
  const subs = new Map();
  for (const n of nodes) if (n.kind === 'subagent' && nodes.some((p) => p.id === n.parent)) (subs.get(n.parent) || subs.set(n.parent, []).get(n.parent)).push(n);

  const items = new Map(); // id -> {data, children}
  const groups = new Map();
  for (const s of sessions) {
    const gid = agentId(s.agent);
    if (!groups.has(gid)) groups.set(gid, []);
    groups.get(gid).push(s);
  }
  const subtreeDone = (n) => n.status === 'done' && (subs.get(n.id) || []).every(subtreeDone);
  const visible = (n) => showDone || !subtreeDone(n);

  const addSub = (n) => {
    const kids = (subs.get(n.id) || []).filter(visible).sort((a, b) => a.startedAt - b.startedAt);
    items.set(n.id, { data: { ...n }, children: kids.map((k) => k.id) });
    kids.forEach(addSub);
  };
  const roots = [];
  for (const [gid, list] of groups) {
    const vis = list.filter(visible).sort((a, b) => b.startedAt - a.startedAt);
    if (!vis.length) continue;
    vis.forEach(addSub);
    const name = gid.slice(6);
    const sts = list.map((s) => heaviest([s.status, ...(subs.get(s.id) || []).map((c) => c.status)]));
    items.set(gid, { data: { id: gid, kind: 'agent', title: name, status: heaviest(sts), sessions: list.length, startedAt: Math.max(...list.map((s) => s.startedAt)) }, children: vis.map((s) => s.id) });
    roots.push(gid);
  }
  roots.sort((a, b) => (a === agentId('') ? 1 : b === agentId('') ? -1 : a.localeCompare(b)));
  // collapse bookkeeping
  const desc = (id) => items.get(id).children.flatMap((c) => [c, ...desc(c)]);
  for (const [id, it] of items) {
    it.data.hasChildren = it.children.length > 0;
    it.data.collapsed = collapsed.has(id) && it.children.length > 0;
    if (it.data.collapsed) {
      const d = desc(id);
      it.data.hiddenCount = d.length;
      it.data.hiddenStatus = heaviest(d.map((x) => items.get(x).data.status));
    }
  }
  return { items, roots };
}

export const collapsibleIds = (nodes) => { const { items } = buildTree(nodes); return [...items].filter(([, v]) => v.children.length).map(([k]) => k); };

export function layout(nodes, opts = {}) {
  const { items, roots } = buildTree(nodes, opts);
  const pos = new Map();
  let row = 0;
  const place = (id, depth) => {
    const it = items.get(id);
    const kids = it.data.collapsed ? [] : it.children;
    if (!kids.length) { pos.set(id, { x: (depth + 1) * (W + GX), y: row++ * (H + GY) }); return; }
    kids.forEach((k) => place(k, depth + 1));
    const ys = kids.map((k) => pos.get(k).y);
    pos.set(id, { x: (depth + 1) * (W + GX), y: (Math.min(...ys) + Math.max(...ys)) / 2 });
  };
  roots.forEach((r) => place(r, 0));
  const rootYs = roots.map((r) => pos.get(r).y);
  const hubY = rootYs.length ? (Math.min(...rootYs) + Math.max(...rootYs)) / 2 : 0;
  const rfNodes = [{ id: 'hub', type: 'hub', position: { x: 0, y: hubY }, data: { count: nodes.filter((n) => n.kind === 'session').length }, draggable: false }];
  const edges = [];
  const emit = (id, parent) => {
    const it = items.get(id);
    rfNodes.push({ id, type: it.data.kind === 'agent' ? 'agent' : 'cc', position: pos.get(id), data: it.data, draggable: false });
    edges.push({ id: `${parent}->${id}`, source: parent, target: id, type: 'smoothstep', animated: it.data.status === 'running',
      style: { stroke: COLORS[it.data.status] || '#475569', strokeWidth: 2 } });
    if (!it.data.collapsed) it.children.forEach((c) => emit(c, id));
  };
  roots.forEach((r) => emit(r, 'hub'));
  return { nodes: rfNodes, edges };
}
