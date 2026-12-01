// Local routing proxy: sessions point ANTHROPIC_BASE_URL here; the `model` alias (ccm-<provider>) in each
// /v1/messages request picks the upstream provider. This is how a native subagent (`model: ccm-b`) can use a
// different provider than its parent. Binds 127.0.0.1, needs the local proxy token, never logs bodies or keys.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { redact, assertPublicHost, ProviderError } from './providers.mjs';

const safeEq = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const err = (res, code, type, message) => { if (!res.headersSent) res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify({ type: 'error', error: { type, message } })); };

export function createProxy({ providers, logFile = null, fetchImpl = fetch }) {
  const log = (o) => { if (!logFile) return; try { fs.mkdirSync(path.dirname(logFile), { recursive: true, mode: 0o700 }); fs.chmodSync(path.dirname(logFile), 0o700); fs.appendFileSync(logFile, JSON.stringify({ t: new Date().toISOString(), ...o }) + '\n', { mode: 0o600 }); fs.chmodSync(logFile, 0o600); } catch {} };
  const server = http.createServer(async (req, res) => {
    const t0 = Date.now();
    try {
      if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host || '')) return err(res, 403, 'permission_error', 'forbidden');
      const auth = String(req.headers['x-api-key'] || String(req.headers.authorization || '').replace(/^Bearer /i, ''));
      if (!safeEq(auth, providers.proxyToken)) return err(res, 401, 'authentication_error', 'invalid proxy token');
      const url = new URL(req.url, 'http://x');
      if (req.method !== 'POST' || !['/v1/messages', '/v1/messages/count_tokens'].includes(url.pathname)) return err(res, 404, 'not_found_error', 'not found');
      const chunks = []; let n = 0;
      for await (const c of req) { n += c.length; if (n > 64 * 1024 * 1024) return err(res, 413, 'request_too_large', 'too large'); chunks.push(c); }
      let body; try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return err(res, 400, 'invalid_request_error', 'bad json'); }
      const route = providers.routes().get(String(body.model));
      if (!route) { log({ alias: String(body.model).slice(0, 60), status: 400, note: 'no route' }); return err(res, 400, 'invalid_request_error', `cc-mindmap proxy: no provider route for model "${String(body.model).slice(0, 60)}" (use a ccm-<provider> alias)`); }
      const key = await providers.key(route.id);
      if (!key) return err(res, 502, 'api_error', `cc-mindmap proxy: no key in Keychain for provider ${route.id}`);
      try { await assertPublicHost(route.baseUrl, providers.lookup); } catch (e) { if (e instanceof ProviderError) { log({ alias: String(body.model).slice(0, 60), provider: route.id, status: 403, note: e.message }); return err(res, 403, 'permission_error', `cc-mindmap proxy: ${e.message}`); } throw e; }
      const alias = body.model; body.model = route.model;
      const ctl = new AbortController(); res.on('close', () => { if (!res.writableEnded) ctl.abort(); });
      const headers = { 'content-type': 'application/json', 'x-api-key': key, authorization: `Bearer ${key}`, 'anthropic-version': req.headers['anthropic-version'] || '2023-06-01' };
      if (req.headers['anthropic-beta']) headers['anthropic-beta'] = req.headers['anthropic-beta'];
      const up = await fetchImpl(route.baseUrl + url.pathname, { method: 'POST', headers, body: JSON.stringify(body), signal: ctl.signal, redirect: 'error' });
      log({ alias, provider: route.id, upstreamModel: route.model, path: url.pathname, stream: !!body.stream, status: up.status, ms: Date.now() - t0 });
      const ct = up.headers.get('content-type') || 'application/json';
      if (up.status >= 400) { const txt = redact(await up.text(), key); res.writeHead(up.status, { 'content-type': ct }); return res.end(txt); }
      res.writeHead(up.status, { 'content-type': ct, 'cache-control': 'no-store' });
      Readable.fromWeb(up.body).on('error', () => res.end()).pipe(res);
    } catch (e) {
      log({ status: 502, note: redact(e.cause?.code || e.message).slice(0, 120) });
      err(res, 502, 'api_error', 'cc-mindmap proxy: upstream request failed');
    }
  });
  return server;
}
