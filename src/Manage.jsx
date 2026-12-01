import React, { useEffect, useState } from 'react';

const post = (url, body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ccm': '1' }, body: JSON.stringify(body) }).then(async (r) => ({ ok: r.ok, data: await r.json() }));
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);

function ProviderForm({ initial, onDone, onCancel }) {
  const edit = !!initial;
  const [f, setF] = useState(initial ? { ...initial, key: '' } : { id: '', name: '', baseUrl: '', model: '', smallModel: '', key: '' });
  const [v, setV] = useState(null); // { ok, message, verifyToken }
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = (k) => (e) => { setF({ ...f, [k]: e.target.value, ...(k === 'name' && !edit ? { id: slug(e.target.value) } : {}) }); setV(null); };
  const verify = async () => { setBusy(true); setErr(''); const r = await post('/api/providers/verify', f); setBusy(false); if (!r.ok) { setV(null); return setErr(r.data.error); } setV(r.data); };
  const save = async () => { setBusy(true); const r = await post('/api/providers/save', { ...f, verifyToken: v.verifyToken }); setBusy(false); if (!r.ok) return setErr(r.data.error); onDone(); };
  return (
    <div className="pform">
      <label>Name<input value={f.name} onChange={set('name')} placeholder="DeepSeek" /></label>
      <label>Id<input value={f.id} onChange={set('id')} disabled={edit} placeholder="deepseek" /></label>
      <label>Endpoint (Anthropic Messages API, https)<input value={f.baseUrl} onChange={set('baseUrl')} placeholder="https://api.deepseek.com/anthropic" /></label>
      <div className="two">
        <label>Model<input value={f.model} onChange={set('model')} placeholder="deepseek-chat" /></label>
        <label>Small / fast model (optional)<input value={f.smallModel} onChange={set('smallModel')} placeholder="same as model" /></label>
      </div>
      <label>API key {edit && <span className="muted">(stored: {initial.keyHint} — leave empty to keep)</span>}
        <input type="password" autoComplete="off" value={f.key} onChange={set('key')} placeholder={edit ? '••••••••' : 'paste key (stored in macOS Keychain)'} /></label>
      {v && <div className={v.ok ? 'okmsg' : 'err'}>{v.message}</div>}
      {err && <div className="err">{err}</div>}
      <div className="btns"><button type="button" onClick={onCancel}>Cancel</button>
        <button type="button" disabled={busy} onClick={verify}>{busy && !v ? 'Verifying…' : 'Verify'}</button>
        <button type="button" className="primary" disabled={!v?.ok || busy} onClick={save} title={v?.ok ? '' : 'Verify must succeed first'}>Save</button></div>
    </div>
  );
}

function Providers({ providers, reload }) {
  const [form, setForm] = useState(null); // null | {} | provider
  const [msg, setMsg] = useState({});
  const verifyDefault = async () => { setMsg({ default: 'Verifying…' }); const r = await post('/api/providers/verify', { id: 'default' }); setMsg({ default: r.data.message || r.data.error }); };
  const del = async (p) => { if (!confirm(`Delete provider ${p.name}? Its key is removed from the Keychain.`)) return; const r = await post('/api/providers/delete', { id: p.id }); if (!r.ok) setMsg({ [p.id]: r.data.error }); reload(); };
  if (form) return <ProviderForm initial={form.id ? form : null} onCancel={() => setForm(null)} onDone={() => { setForm(null); reload(); }} />;
  return (
    <div>
      <p className="muted small">A provider = an Anthropic-compatible endpoint + model + key. Sessions still run the native <code>claude</code> CLI; keys live in the macOS Keychain only.</p>
      <table className="tbl"><tbody>
        {providers.map((p) => (
          <tr key={p.id}><td><b>{p.name}</b><div className="muted small">{p.builtin ? p.note : `${p.baseUrl} · ${p.model}${p.smallModel ? ` / ${p.smallModel}` : ''}`}</div>
            {msg[p.id] && <div className="small err">{msg[p.id]}</div>}{p.builtin && msg.default && <div className="small">{msg.default}</div>}</td>
            <td className="mono">{p.builtin ? '—' : p.keyHint}</td>
            <td className="act">{p.builtin ? <button onClick={verifyDefault}>Verify</button> : <><button onClick={() => setForm(p)}>Edit</button><button onClick={() => del(p)}>Delete</button></>}</td></tr>))}
      </tbody></table>
      <div className="btns"><button className="primary" onClick={() => setForm({})}>+ Add provider</button></div>
    </div>
  );
}

function AgentForm({ initial, providers, onDone, onCancel }) {
  const edit = !!initial;
  const [f, setF] = useState({ name: '', description: '', prompt: '', cwd: localStorage.getItem('ccm-cwd') || '', provider: '', preset: 'readonly', tools: [], mcp: null, skills: [], permissionMode: 'default', ...(initial || {}), scope: initial ? (initial.source === 'project' ? 'project' : 'user') : 'user' });
  const [err, setErr] = useState('');
  const [opt, setOpt] = useState({ tools: [], skills: [], mcp: [] });
  useEffect(() => { const t = setTimeout(() => fetch(`/api/agent-options?cwd=${encodeURIComponent(f.scope === 'project' ? f.cwd : '')}`).then((r) => r.json()).then(setOpt).catch(() => {}), 250); return () => clearTimeout(t); }, [f.scope, f.cwd]);
  const toggle = (k, v) => setF((x) => ({ ...x, [k]: x[k].includes(v) ? x[k].filter((y) => y !== v) : [...x[k], v] }));
  useEffect(() => { if (initial) fetch(`/api/agents/detail?name=${encodeURIComponent(initial.name)}&cwd=${encodeURIComponent(localStorage.getItem('ccm-cwd') || '')}`).then((r) => r.json()).then((d) => setF((x) => ({ ...x, prompt: d.prompt || '', description: d.description || '', provider: d.provider || '', preset: d.preset, tools: d.tools, mcp: d.mcp, skills: d.skills, permissionMode: d.permissionMode, scope: d.source === 'project' ? 'project' : 'user' }))); }, []);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = async (e) => { e.preventDefault(); const r = await post('/api/agents/save', { ...f, mode: edit ? 'edit' : 'create' }); if (!r.ok) return setErr(r.data.error); onDone(); };
  return (
    <form className="pform" onSubmit={save}>
      <div className="two">
        <label>Name<input value={f.name} onChange={set('name')} disabled={edit} placeholder="reviewer-deepseek" required /></label>
        <label>Provider<select value={f.provider} onChange={set('provider')}>
          <option value="">System default (no override)</option>{providers.filter((p) => !p.builtin).map((p) => <option key={p.id} value={p.id}>{p.name} · {p.model}</option>)}</select></label>
      </div>
      <label>Description (when to use it)<input value={f.description} onChange={set('description')} required /></label>
      <div className="two">
        <label>Scope<select value={f.scope} onChange={set('scope')} disabled={edit}><option value="user">User (~/.claude/agents)</option><option value="project">Project (&lt;cwd&gt;/.claude/agents)</option></select></label>
        {f.scope === 'project' && <label>Project directory<input value={f.cwd} onChange={set('cwd')} disabled={edit} placeholder="/path/to/project" /></label>}
      </div>
      <label>System prompt<textarea rows={4} value={f.prompt} onChange={set('prompt')} required /></label>
      <fieldset className="cfg"><legend>Tools &amp; permissions</legend>
        <select value={f.preset} onChange={set('preset')}>
          <option value="readonly">Read-only (Read, Grep, Glob) — default</option><option value="bash">Read-only + Bash (Bash always asks)</option>
          <option value="custom">Custom selection…</option><option value="inherit">Inherit everything from this machine</option></select>
        {f.preset === 'custom' && <div className="chk">{opt.tools.map((t) => <label key={t}><input type="checkbox" checked={f.tools.includes(t)} onChange={() => toggle('tools', t)} />{t}{t === 'Agent' && <span className="err small"> ⚠ subagents get all tools</span>}</label>)}</div>}
        <label>Permission mode<select value={f.permissionMode} onChange={set('permissionMode')}><option value="default">default (ask)</option><option value="acceptEdits">acceptEdits</option><option value="plan">plan</option></select></label>
        <p className="muted small">Written as native <code>tools:</code> / <code>permissionMode:</code>. Bypass / auto modes are never offered.</p>
      </fieldset>
      <fieldset className="cfg"><legend>MCP servers</legend>
        <label className="r"><input type="radio" checked={f.mcp === null} onChange={() => setF({ ...f, mcp: null })} />Inherit all MCP servers of this machine</label>
        <label className="r"><input type="radio" checked={f.mcp !== null} onChange={() => setF({ ...f, mcp: f.mcp || [] })} />Only the selected ones (session started with <code>--strict-mcp-config</code>)</label>
        {f.mcp !== null && <div className="chk">{opt.mcp.map((m) => <label key={m.name}><input type="checkbox" checked={f.mcp.includes(m.name)} onChange={() => toggle('mcp', m.name)} />{m.name} <span className="muted small" title="Definition is pinned when you save the agent">{m.type} · {m.source} · {m.summary}</span></label>)}{!opt.mcp.length && <span className="muted small">No MCP servers found (names only are shown, never env/headers).</span>}</div>}
      </fieldset>
      <fieldset className="cfg"><legend>Skills</legend>
        <div className="chk">{opt.skills.map((k) => <label key={k.name} title={k.description}><input type="checkbox" checked={f.skills.includes(k.name)} onChange={() => toggle('skills', k.name)} />{k.name} <span className="muted small">{k.source}</span></label>)}{!opt.skills.length && <span className="muted small">No skills found.</span>}</div>
        <p className="muted small">Native <code>skills:</code> preloads the skill into the agent when it runs as a subagent.</p>
      </fieldset>
      {f.provider && <p className="muted small">Writes <code>model: ccm-{f.provider}</code> into the native agent file — as a subagent it is routed to this provider; as a session agent the whole session runs on it.</p>}
      {err && <div className="err">{err}</div>}
      <div className="btns"><button type="button" onClick={onCancel}>Cancel</button><button className="primary">{edit ? 'Save agent' : 'Create agent'}</button></div>
    </form>
  );
}

function Agents({ providers }) {
  const [list, setList] = useState([]);
  const [form, setForm] = useState(null);
  const [filter, setFilter] = useState('managed');
  const load = () => fetch(`/api/agents?cwd=${encodeURIComponent(localStorage.getItem('ccm-cwd') || '')}`).then((r) => r.json()).then((d) => setList(d.agents || []));
  useEffect(() => { load(); }, []);
  const del = async (a) => { if (!confirm(`Delete agent file for ${a.name}?`)) return; await post('/api/agents/delete', { name: a.name, scope: a.source, cwd: localStorage.getItem('ccm-cwd') || '' }); load(); };
  if (form) return <AgentForm initial={form.name ? form : null} providers={providers} onCancel={() => setForm(null)} onDone={() => { setForm(null); load(); }} />;
  const shown = list.filter((a) => filter === 'all' || a.managed);
  return (
    <div>
      <p className="muted small">Creating an agent writes a native <code>.claude/agents/&lt;name&gt;.md</code>. Only agents created here can be edited or deleted; others are read-only.</p>
      <label className="sw"><input type="checkbox" checked={filter === 'all'} onChange={(e) => setFilter(e.target.checked ? 'all' : 'managed')} /> Show all discovered agents ({list.length})</label>
      <table className="tbl"><tbody>
        {shown.map((a) => (
          <tr key={a.name}><td><b>{a.name}</b> <span className="muted small">· {a.source}</span><div className="muted small">{a.description}</div></td>
            <td>{a.provider ? <span className="pill">{providers.find((p) => p.id === a.provider)?.name || a.provider}</span> : <span className="muted small">system default</span>}</td>
            <td className="act">{a.managed ? <><button onClick={() => setForm(a)}>Edit</button><button onClick={() => del(a)}>Delete</button></> : <span className="muted small">read-only</span>}</td></tr>))}
        {!shown.length && <tr><td className="muted">No agents created here yet.</td></tr>}
      </tbody></table>
      <div className="btns"><button className="primary" onClick={() => setForm({})}>+ New agent</button></div>
    </div>
  );
}

export function Manage({ onClose }) {
  const [tab, setTab] = useState('providers');
  const [providers, setProviders] = useState([]);
  const reload = () => fetch('/api/providers').then((r) => r.json()).then((d) => setProviders(d.providers || []));
  useEffect(() => { reload(); }, []);
  return (
    <div className="modal-bg" onMouseDown={onClose}>
      <div className="modal wide" onMouseDown={(e) => e.stopPropagation()}>
        <button className="x" onClick={onClose} aria-label="Close" style={{ position: 'absolute', right: 14, top: 10 }}>×</button>
        <div className="tabs"><button className={tab === 'providers' ? 'on' : ''} onClick={() => setTab('providers')}>Providers</button><button className={tab === 'agents' ? 'on' : ''} onClick={() => setTab('agents')}>Agents</button></div>
        {tab === 'providers' ? <Providers providers={providers} reload={reload} /> : <Agents providers={providers} />}
      </div>
    </div>
  );
}
