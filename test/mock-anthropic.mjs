// Mock Anthropic Messages API (for tests + demo without a real provider key).
// node test/mock-anthropic.mjs --name A --port 7801 --key sk-mock-A [--spawn <subagent_type>] [--log file]
import http from 'node:http';
import fs from 'node:fs';

const hasSkipSpawn = () => false;
export function createMock({ name = 'mock', key = 'sk-mock', spawn = '', log = null, call = '', marker = '' } = {}) {
  const requests = [];
  const sse = (res, ev, data) => res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`);
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const auth = req.headers['x-api-key'] || String(req.headers.authorization || '').replace(/^Bearer /i, '');
      const url = new URL(req.url, 'http://x');
      let b = {}; try { b = JSON.parse(body || '{}'); } catch {}
      const rec = { t: new Date().toISOString(), mock: name, method: req.method, path: url.pathname, model: b.model, stream: !!b.stream, authOk: auth === key, tools: (b.tools || []).map((t) => t.name).slice(0, 200), sawMarker: marker ? body.includes(marker) : undefined,
        toolResult: (() => { try { const r = (b.messages || []).flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((c) => c.type === 'tool_result').pop(); return r ? JSON.stringify(r.content).slice(0, 160) : undefined; } catch {} })() };
      if (url.pathname.startsWith('/v1/messages')) { requests.push(rec); if (log) fs.appendFileSync(log, JSON.stringify(rec) + '\n'); }
      const fail = (code, type, message) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify({ type: 'error', error: { type, message } })); };
      if (url.pathname === '/v1/messages/count_tokens') return res.writeHead(200, { 'content-type': 'application/json' }), res.end('{"input_tokens":10}');
      if (url.pathname !== '/v1/messages' || req.method !== 'POST') return fail(404, 'not_found_error', 'not found');
      if (auth !== key) return fail(401, 'authentication_error', 'invalid x-api-key');
      const msgs = b.messages || [];
      const hasResult = msgs.some((m) => Array.isArray(m.content) && m.content.some((c) => c.type === 'tool_result'));
      const agentTool = (b.tools || []).find((t) => t.name === 'Task' || t.name === 'Agent');
      const wantSpawn = spawn && agentTool && !hasResult;
      const calls = call ? call.split(',') : [];
      const nRes = msgs.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((c) => c.type === 'tool_result').length;
      const wantCall = calls.length > 0 && nRes < calls.length && !wantSpawn && (b.tools || []).length > 0 && !hasSkipSpawn(msgs);
      const callName = calls[nRes];
      const text = `[${name}] pong (model=${b.model})`;
      const content = wantCall ? [{ type: 'tool_use', id: 'toolu_mock0' + (nRes + 2), name: callName, input: callName === 'Bash' ? { command: 'echo hi', description: 'x' } : callName.endsWith('_echo') ? { text: 'hello' } : {} }] : wantSpawn
        ? [{ type: 'tool_use', id: 'toolu_mock01', name: agentTool.name, input: { description: 'ping sub', prompt: 'say pong', subagent_type: spawn } }]
        : [{ type: 'text', text }];
      const usage = { input_tokens: 10, output_tokens: 5 };
      const msg = { id: 'msg_mock' + requests.length, type: 'message', role: 'assistant', model: b.model, content, stop_reason: (wantSpawn || wantCall) ? 'tool_use' : 'end_turn', stop_sequence: null, usage };
      if (!b.stream) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(msg)); }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      sse(res, 'message_start', { type: 'message_start', message: { ...msg, content: [], stop_reason: null } });
      const c = content[0];
      if (c.type === 'text') {
        sse(res, 'content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
        sse(res, 'content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: c.text } });
      } else {
        sse(res, 'content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: c.id, name: c.name, input: {} } });
        sse(res, 'content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(c.input) } });
      }
      sse(res, 'content_block_stop', { type: 'content_block_stop', index: 0 });
      sse(res, 'message_delta', { type: 'message_delta', delta: { stop_reason: msg.stop_reason, stop_sequence: null }, usage: { output_tokens: 5 } });
      sse(res, 'message_stop', { type: 'message_stop' });
      res.end();
    });
  });
  return { server, requests, listen: (port) => new Promise((r) => server.listen(port, '127.0.0.1', () => r(server.address().port))), close: () => new Promise((r) => server.close(r)) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
  const m = createMock({ name: arg('name', 'mock'), key: arg('key', 'sk-mock'), spawn: arg('spawn', ''), log: arg('log', null), call: arg('call', ''), marker: arg('marker', '') });
  m.listen(Number(arg('port', 7801))).then((p) => console.log(`mock ${arg('name', 'mock')} on 127.0.0.1:${p}`));
}
