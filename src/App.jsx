import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { ReactFlow, Background, Controls, Handle, Position, useReactFlow, ReactFlowProvider } from '@xyflow/react';
import { Manage } from './Manage.jsx';
import { layout, collapsibleIds, COLORS, LABELS } from './layout.js';

const ToggleCtx = createContext(() => {});
const Chevron = ({ id, data, color }) => {
  const toggle = useContext(ToggleCtx);
  if (!data.hasChildren) return null;
  return (
    <button className="chev nodrag nopan" title={data.collapsed ? 'Expand' : 'Collapse'} aria-label={data.collapsed ? 'Expand' : 'Collapse'}
      style={data.collapsed ? { borderColor: COLORS[data.hiddenStatus], color: COLORS[data.hiddenStatus] } : { color }}
      onClick={(e) => { e.stopPropagation(); toggle(id); }}>
      {data.collapsed ? `+${data.hiddenCount}` : '−'}
    </button>
  );
};

const post = (url, body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ccm': '1' }, body: JSON.stringify(body) }).then(async (r) => ({ ok: r.ok, data: await r.json() }));

function CcNode({ data }) {
  const c = COLORS[data.status] || '#475569';
  return (
    <div className={`cc-node ${data.kind} s-${data.status}`} style={{ borderColor: c }}>
      <Handle type="target" position={Position.Left} style={{ background: c }} />
      <div className="row"><span className="dot" style={{ background: c }} /><span className="st" style={{ color: c }}>{LABELS[data.status] || data.status}</span>
        <span className="kind">{data.kind === 'subagent' ? 'subagent' : 'session'}</span></div>
      <div className="title">{data.title || data.id.slice(0, 8)}</div>
      <div className="cwd">{data.cwd ? data.cwd.replace(/^\/Users\/[^/]+/, '~') : ''}</div>
      <Chevron id={data.id} data={data} color={c} />
      <Handle type="source" position={Position.Right} style={{ background: c }} />
    </div>
  );
}
function AgentNode({ data }) {
  const c = COLORS[data.status] || '#475569';
  const toggle = useContext(ToggleCtx);
  return (
    <div className={`cc-node agent s-${data.status}`} style={{ borderColor: c }} onClick={() => toggle(data.id)}>
      <Handle type="target" position={Position.Left} style={{ background: c }} />
      <div className="row"><span className="dot" style={{ background: c }} /><span className="st" style={{ color: c }}>{LABELS[data.status]}</span><span className="kind">agent</span></div>
      <div className="title">{data.title}</div>
      <div className="cwd">{data.sessions} session{data.sessions === 1 ? '' : 's'}</div>
      <Chevron id={data.id} data={data} color={c} />
      <Handle type="source" position={Position.Right} style={{ background: c }} />
    </div>
  );
}
function Hub({ data }) {
  return (<div className="hub"><div className="hub-t">Claude Code</div><div className="hub-s">{data.count} session{data.count === 1 ? '' : 's'}</div>
    <Handle type="source" position={Position.Right} /></div>);
}
const nodeTypes = { cc: CcNode, hub: Hub, agent: AgentNode };

function Detail({ id, onClose }) {
  const [d, setD] = useState(null);
  const [msg, setMsg] = useState('');
  useEffect(() => { let on = true; const load = () => fetch(`/api/nodes/${encodeURIComponent(id)}`).then((r) => r.json()).then((x) => on && setD(x)); load(); const t = setInterval(load, 1500); return () => { on = false; clearInterval(t); }; }, [id]);
  if (!d || d.error) return <aside className="panel"><button className="x" onClick={onClose}>×</button>Loading…</aside>;
  const copy = () => { navigator.clipboard?.writeText(d.attach); setMsg('Copied'); setTimeout(() => setMsg(''), 1200); };
  const open = async () => { const r = await post('/api/open-terminal', { id }); setMsg(r.ok ? 'Opened Terminal' : r.data.error); };
  return (
    <aside className="panel">
      <button className="x" onClick={onClose} aria-label="Close">×</button>
      <h2>{d.title || d.id.slice(0, 8)}</h2>
      <div className="badge" style={{ background: COLORS[d.status] }}>{LABELS[d.status] || d.status}</div>
      {d.note && <p className="note">{d.note}</p>}
      {d.provider && <p className="muted small">Provider: <b>{d.provider}</b> (via local proxy)</p>}
      <h3>Working directory</h3><code>{d.cwd}</code>
      <h3>Prompt</h3><pre className="prompt">{d.prompt || '(not captured)'}</pre>
      <h3>Recent tool calls</h3>
      <ul className="tools">{(d.tools || []).slice().reverse().map((t, i) => <li key={i}><span>{new Date(t.t).toLocaleTimeString()}</span> {t.s}</li>)}{!(d.tools || []).length && <li className="muted">none yet</li>}</ul>
      {d.attach && (<><h3>Terminal</h3><code className="attach">{d.attach}</code>
        <div className="btns"><button onClick={copy}>Copy command</button><button onClick={open}>Open in Terminal</button></div></>)}
      {!d.attach && <p className="muted">Started outside the dashboard – no tmux session to attach.</p>}
      {msg && <div className="toast">{msg}</div>}
      <p className="muted small">Approvals are done in the terminal (v1).</p>
    </aside>
  );
}

function NewTask({ onClose }) {
  const [cwd, setCwd] = useState(localStorage.getItem('ccm-cwd') || '');
  const [prompt, setPrompt] = useState('');
  const [agents, setAgents] = useState([]);
  const [agent, setAgent] = useState(localStorage.getItem('ccm-agent') || '');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => fetch(`/api/agents?cwd=${encodeURIComponent(cwd)}`).then((r) => r.json()).then((d) => setAgents(d.agents || [])).catch(() => setAgents([])), 250);
    return () => clearTimeout(t);
  }, [cwd]);
  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setErr('');
    const r = await post('/api/tasks', { cwd, prompt, agent });
    setBusy(false);
    if (!r.ok) return setErr(r.data.error || 'failed');
    localStorage.setItem('ccm-cwd', cwd); localStorage.setItem('ccm-agent', agent); onClose();
  };
  return (
    <div className="modal-bg" onMouseDown={onClose}>
      <form className="modal" onSubmit={submit} onMouseDown={(e) => e.stopPropagation()}>
        <h2>New task</h2><p className="muted">Starts a real <code>claude</code> session in tmux.</p>
        <label>Working directory (absolute path)<input value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder="/path/to/project" required autoFocus /></label>
        <label>Agent (Claude Code agent, required)
          <select value={agent} onChange={(e) => setAgent(e.target.value)} required>
            <option value="" disabled>Select an agent…</option>
            {agents.map((a) => <option key={a.name} value={a.name}>{a.name} · {a.source}{a.provider ? ` · ⇄ ${a.provider}` : ''}</option>)}
          </select>
        </label>
        {agent && <p className="muted small">{agents.find((a) => a.name === agent)?.description}</p>}
        <label>Prompt<textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={5} required /></label>
        {err && <div className="err">{err}</div>}
        <div className="btns"><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>{busy ? 'Starting…' : 'Start session'}</button></div>
      </form>
    </div>
  );
}

function Flow() {
  const [nodes, setNodes] = useState([]);
  const [sel, setSel] = useState(null);
  const [show, setShow] = useState(false);
  const [manage, setManage] = useState(false);
  const [collapsed, setCollapsed] = useState(() => new Set(JSON.parse(localStorage.getItem('ccm-collapsed') || '[]')));
  const [showDone, setShowDone] = useState(() => localStorage.getItem('ccm-showdone') === '1');
  const rf = useReactFlow();
  useEffect(() => localStorage.setItem('ccm-collapsed', JSON.stringify([...collapsed])), [collapsed]);
  useEffect(() => localStorage.setItem('ccm-showdone', showDone ? '1' : '0'), [showDone]);
  const toggle = (id) => setCollapsed((c) => { const n = new Set(c); n.has(id) ? n.delete(id) : n.add(id); return n; });
  useEffect(() => {
    const es = new EventSource('/api/events');
    es.onmessage = (e) => setNodes(JSON.parse(e.data).nodes);
    return () => es.close();
  }, []);
  const g = useMemo(() => layout(nodes, { collapsed, showDone }), [nodes, collapsed, showDone]);
  const allIds = useMemo(() => collapsibleIds(nodes), [nodes]);
  const allCollapsed = allIds.length > 0 && allIds.every((i) => collapsed.has(i));
  const counts = useMemo(() => { const c = {}; nodes.filter((n) => n.kind === 'session').forEach((n) => { c[n.status] = (c[n.status] || 0) + 1; }); return c; }, [nodes]);
  useEffect(() => { const t = setTimeout(() => rf.fitView({ padding: 0.2, duration: 200, maxZoom: 1 }), 50); return () => clearTimeout(t); }, [g.nodes.length, showDone]);
  return (
    <ToggleCtx.Provider value={toggle}>
    <div className="app">
      <header>
        <b>cc-mindmap</b>
        <div className="legend">{Object.keys(LABELS).map((k) => <span key={k}><i style={{ background: COLORS[k] }} />{LABELS[k]} {counts[k] || 0}</span>)}</div>
        <label className="sw"><input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} /> Show done</label>
        <button onClick={() => setCollapsed(allCollapsed ? new Set() : new Set(allIds))}>{allCollapsed ? 'Expand all' : 'Collapse all'}</button>
        <button onClick={() => setManage(true)}>Providers &amp; agents</button>
        <button className="primary" onClick={() => setShow(true)}>+ New task</button>
      </header>
      <div className="canvas">
        <ReactFlow nodes={g.nodes} edges={g.edges} nodeTypes={nodeTypes} nodesDraggable={false} nodesConnectable={false}
          onNodeClick={(_, n) => n.type === 'cc' && setSel(n.id)} onPaneClick={() => setSel(null)} fitView minZoom={0.2} proOptions={{ hideAttribution: true }}>
          <Background color="#1f2937" gap={24} /><Controls showInteractive={false} />
        </ReactFlow>
        {sel && <Detail id={sel} onClose={() => setSel(null)} />}
      </div>
      {show && <NewTask onClose={() => setShow(false)} />}
      {manage && <Manage onClose={() => setManage(false)} />}
    </div>
    </ToggleCtx.Provider>
  );
}
export default function App() { return <ReactFlowProvider><Flow /></ReactFlowProvider>; }
