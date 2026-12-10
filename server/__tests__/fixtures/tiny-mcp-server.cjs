#!/usr/bin/env node
// A tiny MCP server over stdio for the tests: answers initialize, then tools/list with two
// tools. `--fail` exits before answering; `--log` writes a log line on stdout first.
const fail = process.argv.includes('--fail');
if (fail) {
  process.stderr.write('boom: missing API key\n');
  process.exit(3);
}
if (process.argv.includes('--log')) process.stdout.write('starting tiny server...\n');
let buffer = '';
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let end;
  while ((end = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, end);
    buffer = buffer.slice(end + 1);
    const msg = JSON.parse(line);
    if (msg.method === 'initialize') {
      process.stdout.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'tiny', version: '1' } },
        }) + '\n',
      );
    } else if (msg.method === 'tools/list') {
      process.stdout.write(
        JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'a' }, { name: 'b' }] } }) + '\n',
      );
    }
  }
});
