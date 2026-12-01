// Tiny stdio MCP server fixture: node test/mock-mcp.mjs <name>  → one tool "<name>_echo". No env/secrets read.
import readline from 'node:readline';
const name = process.argv[2] || 'demo';
const rl = readline.createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + '\n');
rl.on('line', (l) => {
  let m; try { m = JSON.parse(l); } catch { return; }
  if (m.id === undefined) return;
  if (m.method === 'initialize') return send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params?.protocolVersion || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name, version: '1.0.0' } } });
  if (m.method === 'tools/list') return send({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: `${name}_echo`, description: `Echo text (${name})`, inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }] } });
  if (m.method === 'tools/call') return send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: `echo from ${name}: ${m.params?.arguments?.text ?? ''}` }] } });
  send({ jsonrpc: '2.0', id: m.id, result: {} });
});
