// Custom LLM providers for native `claude` sessions (UI layer only: we write settings files, claude does the work).
// Provider metadata: <cfg>/providers.json (0600, NO keys). API keys: macOS Keychain (service ccm-<id>).
// Per-provider settings file for `claude --settings`: <cfg>/providers/<id>.json (0600, NO keys, NO key helper for the provider).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import dns from 'node:dns';
import net from 'node:net';

export const ID_RE = /^[a-z0-9][a-z0-9-]{1,23}$/;
export const KEY_RE = /^[A-Za-z0-9._~+/=:-]{8,512}$/; // conservative: also keeps the Keychain command line unambiguous
export const aliasOf = (id) => `ccm-${id}`;
export const smallAliasOf = (id) => `ccm-${id}-small`;
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,99}$/;

export class ProviderError extends Error {}
const bad = (m) => { throw new ProviderError(m); };

// ---- key stores -------------------------------------------------------------------------------------------------
// Keychain: the secret goes to `security -i` over stdin, so it never appears in argv / `ps`.
export const keychain = {
  service: (id) => `ccm-${id}`,
  set(id, key) {
    if (!KEY_RE.test(key)) bad('API key has unsupported characters or length (8-512 of A-Za-z0-9._~+/=:-)');
    return new Promise((res, rej) => {
      const p = spawn('security', ['-i'], { stdio: ['pipe', 'ignore', 'pipe'] });
      let err = ''; p.stderr.on('data', (d) => (err += d));
      p.on('close', (c) => (c === 0 && !err.trim() ? res() : rej(new ProviderError('Keychain write failed'))));
      p.stdin.end(`add-generic-password -U -s ${this.service(id)} -a ccm -w "${key}"\n`);
    });
  },
  get: (id) => new Promise((res) => execFile('security', ['find-generic-password', '-s', `ccm-${id}`, '-w'], { timeout: 5000 }, (e, so) => res(e ? null : so.replace(/\n$/, '')))),
  del: (id) => new Promise((res) => execFile('security', ['delete-generic-password', '-s', `ccm-${id}`], { timeout: 5000 }, () => res())),
};
export function memoryKeystore() {
  const m = new Map();
  return { set: async (id, k) => { if (!KEY_RE.test(k)) bad('API key has unsupported characters or length'); m.set(id, k); }, get: async (id) => m.get(id) ?? null, del: async (id) => { m.delete(id); }, _m: m };
}

// ---- helpers ----------------------------------------------------------------------------------------------------
export function redact(text, ...secrets) {
  let s = String(text ?? '');
  for (const k of secrets) if (k && k.length >= 4) s = s.split(k).join('••••');
  return s.replace(/\b(sk|key|tok|pk)[-_][A-Za-z0-9._-]{8,}/gi, '$1-••••').replace(/(bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, '$1••••').replace(/(x-api-key"?\s*[:=]\s*"?)[^"\s,}]{8,}/gi, '$1••••');
}
export const keyHint = (k) => '••••' + String(k).slice(-4);

export function normalizeBaseUrl(raw) {
  let u; try { u = new URL(String(raw).trim()); } catch { bad('Endpoint is not a valid URL'); }
  const loop = process.env.CCM_ALLOW_LOOPBACK_PROVIDER === '1' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname); // http loopback only for local mocks / e2e
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loop)) bad('Endpoint must be https:// (http://127.0.0.1 only with CCM_ALLOW_LOOPBACK_PROVIDER=1, for tests)');
  if (u.username || u.password || u.search || u.hash) bad('Endpoint must not contain credentials, query or fragment');
  if (!loop && (/^(10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(u.hostname) || /^(0\.|\[?(f[cd]|fe80))/i.test(u.hostname))) bad('Endpoint must not point to a private network address');
  return u.origin + u.pathname.replace(/\/+$/, '');
}

const PRIVATE = new net.BlockList();
for (const [a, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['192.0.0.0', 24], ['198.18.0.0', 15]]) PRIVATE.addSubnet(a, n, 'ipv4');
for (const [a, n] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10]]) PRIVATE.addSubnet(a, n, 'ipv6');
export const isPrivateIp = (ip) => { const v = net.isIP(ip); if (!v) return true; if (v === 6 && /^::ffff:/i.test(ip)) return isPrivateIp(ip.slice(7)); return PRIVATE.check(ip, v === 6 ? 'ipv6' : 'ipv4'); };
// https hosts must resolve ONLY to public addresses (a hostname pointing at 127.0.0.1 / LAN / tailnet is refused). http loopback is allowed for local mocks.
export async function assertPublicHost(baseUrl, lookup = (h) => dns.promises.lookup(h, { all: true })) {
  const u = new URL(baseUrl);
  if (u.protocol === 'http:') return; // normalizeBaseUrl already limited http:// to loopback
  if (net.isIP(u.hostname.replace(/^\[|\]$/g, ''))) { if (isPrivateIp(u.hostname.replace(/^\[|\]$/g, ''))) bad('Endpoint resolves to a private address'); return; }
  let addrs; try { addrs = await lookup(u.hostname); } catch { bad('Endpoint host does not resolve'); }
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) bad('Endpoint host resolves to a private / loopback address — refused');
}

export class Providers {
  constructor({ dir, keys = keychain, proxyPort, fetchImpl = fetch, lookup }) {
    this.lookup = lookup; this.dir = dir; this.keys = keys; this.proxyPort = proxyPort; this.fetch = fetchImpl;
    this.file = path.join(dir, 'providers.json');
    this.settingsDir = path.join(dir, 'providers');
    this.proxyTokenFile = path.join(dir, 'proxy-token');
    this.secret = crypto.randomBytes(32);
    this.verified = new Map(); // verifyToken -> { h, exp }
    this.keyCache = new Map(); // id -> { k, exp }
    fs.mkdirSync(this.settingsDir, { recursive: true, mode: 0o700 });
    fs.chmodSync(this.settingsDir, 0o700);
    if (!fs.existsSync(this.proxyTokenFile)) fs.writeFileSync(this.proxyTokenFile, crypto.randomBytes(24).toString('hex'), { mode: 0o600 });
    this.proxyToken = fs.readFileSync(this.proxyTokenFile, 'utf8').trim();
  }
  _read() { try { return JSON.parse(fs.readFileSync(this.file, 'utf8')).providers || []; } catch { return []; } }
  _write(list) { const t = this.file + '.tmp'; fs.writeFileSync(t, JSON.stringify({ providers: list }, null, 2), { mode: 0o600 }); fs.renameSync(t, this.file); }
  raw(id) { return this._read().find((p) => p.id === id) || null; }
  list() {
    return [{ id: 'default', name: 'System default', builtin: true, baseUrl: '', model: '', keyHint: '', note: 'Whatever `claude` is configured with on this Mac (login / env). Never modified.' },
      ...this._read().map((p) => ({ id: p.id, name: p.name, baseUrl: p.baseUrl, model: p.model, smallModel: p.smallModel || '', keyHint: p.keyHint, alias: aliasOf(p.id) }))];
  }
  async key(id) {
    const c = this.keyCache.get(id); if (c && c.exp > Date.now()) return c.k;
    const k = await this.keys.get(id); if (k) this.keyCache.set(id, { k, exp: Date.now() + 60000 }); return k;
  }
  routes() { // alias -> { id, baseUrl, model }  (used by the proxy)
    const m = new Map();
    for (const p of this._read()) { m.set(aliasOf(p.id), { id: p.id, baseUrl: p.baseUrl, model: p.model }); m.set(smallAliasOf(p.id), { id: p.id, baseUrl: p.baseUrl, model: p.smallModel || p.model }); }
    return m;
  }
  _validate(b) {
    const id = String(b.id || '');
    if (id === 'default' || !ID_RE.test(id)) bad('Id must be 2-24 chars: a-z, 0-9, "-" (and not "default")');
    const name = String(b.name || id).trim().slice(0, 60) || id;
    const baseUrl = normalizeBaseUrl(b.baseUrl);
    const model = String(b.model || '').trim(); if (!MODEL_RE.test(model)) bad('Model name required (e.g. deepseek-chat)');
    const smallModel = String(b.smallModel || '').trim(); if (smallModel && !MODEL_RE.test(smallModel)) bad('Small/fast model name is invalid');
    return { id, name, baseUrl, model, smallModel };
  }
  _hash(p, key) { return crypto.createHmac('sha256', this.secret).update([p.id, p.baseUrl, p.model, p.smallModel, key].join('\n')).digest('hex'); }

  // Smallest possible Messages request. Key only lives in memory here; every returned string is redacted.
  async verify(b) {
    const p = this._validate(b);
    let key = typeof b.key === 'string' && b.key ? b.key : null;
    if (key && !KEY_RE.test(key)) bad('API key has unsupported characters or length (8-512 of A-Za-z0-9._~+/=:-)');
    if (!key) { // a stored key may only be used against the endpoint it was saved with
      const old = this.raw(p.id); if (!old) bad('API key required');
      if (old.baseUrl !== p.baseUrl) bad('Endpoint changed — enter the API key again');
      key = await this.key(p.id); if (!key) bad('Stored key not found in Keychain — enter it again'); }
    await assertPublicHost(p.baseUrl, this.lookup);
    const out = { ok: false, message: '' };
    const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 20000);
    const readCapped = async (r, max = 4096) => { // never buffer a hostile endpoint's whole body
      if (!r.body) return ''; let n = 0; const parts = [];
      for await (const c of r.body) { parts.push(Buffer.from(c)); n += c.length; if (n >= max) { try { await r.body.cancel?.(); } catch {} break; } }
      return Buffer.concat(parts).toString('utf8').slice(0, max);
    };
    try {
      const ping = (model) => this.fetch(p.baseUrl + '/v1/messages', {
        method: 'POST', signal: ctl.signal, redirect: 'error',
        headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': key, authorization: `Bearer ${key}` },
        body: JSON.stringify({ model, max_tokens: 8, messages: [{ role: 'user', content: 'ping' }] }),
      });
      const models = [p.model, ...(p.smallModel && p.smallModel !== p.model ? [p.smallModel] : [])]; const done = [];
      for (const m of models) {
        const r = await ping(m); const txt = await readCapped(r);
        if (r.ok) { done.push(m); continue; }
        let msg = txt; try { const j = JSON.parse(txt); msg = j.error?.message || j.message || txt; } catch {}
        out.message = redact(`HTTP ${r.status} (${m}): ${String(msg).slice(0, 300)}`, key); break;
      }
      if (done.length === models.length) { out.ok = true; out.message = `OK — ${done.join(' + ')} answered`; }
    } catch (e) { out.message = redact(`Request failed: ${e.name === 'AbortError' ? 'timeout after 20s' : e.cause?.code || e.message}`, key); }
    finally { clearTimeout(to); }
    if (out.ok) { const t = crypto.randomBytes(16).toString('hex'); this.verified.set(t, { h: this._hash(p, key), exp: Date.now() + 600000 }); out.verifyToken = t; }
    return out;
  }

  async save(b) {
    const p = this._validate(b);
    const old = this.raw(p.id);
    let key = typeof b.key === 'string' && b.key ? b.key : null;
    const v = this.verified.get(String(b.verifyToken || ''));
    if (!v || v.exp < Date.now()) bad('Run Verify first (it must succeed for exactly this config)');
    if (!key && old && old.baseUrl !== p.baseUrl) bad('Endpoint changed — enter the API key again');
    const effKey = key || (old ? await this.key(p.id) : null);
    if (!effKey || v.h !== this._hash(p, effKey)) bad('Config changed after Verify — run Verify again');
    this.verified.delete(String(b.verifyToken));
    if (key) { await this.keys.set(p.id, key); this.keyCache.delete(p.id); }
    const rec = { ...p, keyHint: key ? keyHint(key) : old.keyHint, createdAt: old?.createdAt || Date.now() };
    const list = this._read().filter((x) => x.id !== p.id); list.push(rec); this._write(list);
    this.writeSettings(rec);
    return this.list().find((x) => x.id === p.id);
  }
  async remove(id, boundAgents = []) {
    if (!this.raw(id)) bad('Unknown provider');
    if (boundAgents.length) bad(`In use by agent(s): ${boundAgents.join(', ')} — unbind them first`);
    this._write(this._read().filter((x) => x.id !== id));
    fs.rmSync(this.settingsFile(id), { force: true });
    await this.keys.del(id); this.keyCache.delete(id);
  }

  settingsFile(id) { return path.join(this.settingsDir, `${id}.json`); }
  // Session auth to the LOCAL proxy only (random local token); the provider key is injected by the proxy from Keychain.
  settingsObject(p) {
    const a = aliasOf(p.id), s = smallAliasOf(p.id);
    return {
      env: {
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${this.proxyPort}`,
        ANTHROPIC_MODEL: a, ANTHROPIC_DEFAULT_SONNET_MODEL: a, ANTHROPIC_DEFAULT_OPUS_MODEL: a, ANTHROPIC_DEFAULT_HAIKU_MODEL: s, ANTHROPIC_SMALL_FAST_MODEL: s,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      },
      apiKeyHelper: `cat '${this.proxyTokenFile}'`,
      // auto mode's safety classifier is not available through a custom gateway (it stalls the session on a dialog);
      // use the normal permission mode. This is NOT a bypass: prompts still appear as usual.
      permissions: { defaultMode: 'default' },
    };
  }
  writeSettings(p) { const f = this.settingsFile(p.id); fs.writeFileSync(f, JSON.stringify(this.settingsObject(p), null, 2), { mode: 0o600 }); fs.chmodSync(f, 0o600); return f; }
  // Per-agent settings file: provider env/apiKeyHelper (if bound) + extra permissions. Never contains provider keys.
  agentSettings(agent, providerId, permissions) {
    const p = providerId ? this.raw(providerId) : null; if (providerId && !p) return null;
    const o = p ? this.settingsObject(p) : {};
    if (permissions) o.permissions = { ...(o.permissions || {}), ...permissions };
    const d = path.join(this.dir, 'agents'); fs.mkdirSync(d, { recursive: true, mode: 0o700 });
    const f = path.join(d, `${agent}.settings.json`); fs.writeFileSync(f, JSON.stringify(o, null, 2), { mode: 0o600 }); fs.chmodSync(f, 0o600); return f;
  }
  settingsFor(id) { const p = this.raw(id); return p ? this.writeSettings(p) : null; }

  // Verify the system default: one real `claude -p ping` with no overrides.
  verifyDefault() {
    return new Promise((res) => execFile('claude', ['-p', 'ping', '--max-turns', '1'], { timeout: 90000, cwd: process.env.HOME }, (e, so, se) =>
      res(e ? { ok: false, message: redact(`claude failed: ${(se || e.message).slice(0, 300)}`) } : { ok: true, message: `OK — default claude answered: ${so.trim().slice(0, 80)}` })));
  }
}
