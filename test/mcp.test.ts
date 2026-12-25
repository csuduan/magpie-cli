import { test, afterEach } from 'node:test';
import { strict as assert } from 'node:assert';
import * as http from 'node:http';
import { probeHub, extractWithheldTools } from '../src/mcp.js';
import { listGatewayModels } from '../src/server.js';
import { VERSION } from '../src/version.js';

let server: http.Server | undefined;
let baseUrl = '';

/** 极简 Streamable-HTTP MCP 假网关。 */
function startFakeHub(
  handler: (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void,
): Promise<string> {
  return new Promise((resolve) => {
    server = http.createServer((req, res) => {
      let chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        handler(req, res, Buffer.concat(chunks).toString('utf8'));
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server?.address() as { port: number };
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve(baseUrl);
    });
  });
}

afterEach(() => {
  server?.close();
  server = undefined;
});
const KEY = 'probe-key-123';

test('probeHub：JSON 模式，initialize → tools/list（含分页）', async () => {
  await startFakeHub((req, res, body) => {
    assert.equal(req.headers['authorization'], `Bearer ${KEY}`);
    assert.equal(req.headers['accept'], 'application/json, text/event-stream');
    const parsed = JSON.parse(body) as { method: string; params?: { cursor?: string }; id?: number };
    if (parsed.method === 'initialize') {
      assert.equal(parsed.id, 1);
      const p = parsed.params as { clientInfo?: { name?: string; version?: string } };
      assert.equal(p.clientInfo?.name, 'magpie-cli');
      assert.equal(p.clientInfo?.version, VERSION);
      res.setHeader('mcp-session-id', 'sess-1');
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-06-18', capabilities: {} } }));
      return;
    }
    if (parsed.method === 'notifications/initialized') {
      assert.equal(req.headers['mcp-session-id'], 'sess-1');
      res.statusCode = 202;
      res.end();
      return;
    }
    if (parsed.method === 'tools/list') {
      res.setHeader('Content-Type', 'application/json');
      if (parsed.params?.cursor === undefined) {
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: parsed.id,
            result: { tools: [{ name: 'fs.read' }], nextCursor: 'page2', instructions: '- `secret.tool`: Not given to this caller.' },
          }),
        );
      } else {
        assert.equal(parsed.params.cursor, 'page2');
        res.end(JSON.stringify({ jsonrpc: '2.0', id: parsed.id, result: { tools: [{ name: 'fs.write' }] } }));
      }
      return;
    }
    res.statusCode = 500;
    res.end('{}');
  });
  const result = await probeHub(`${baseUrl}/mcp/magpie/hub/x`, KEY);
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.tools, ['fs.read', 'fs.write']);
  assert.equal(result.toolCount, 2);
  assert.ok(result.instructions?.includes('Not given to this caller'));
  assert.deepEqual(extractWithheldTools(result.instructions), ['secret.tool']);
});

test('probeHub：SSE 模式响应解析', async () => {
  await startFakeHub((_req, res, body) => {
    const parsed = JSON.parse(body) as { method: string; id?: number };
    if (parsed.method === 'initialize') {
      res.setHeader('Content-Type', 'text/event-stream');
      res.end(
        ['event: message', `data: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result: { capabilities: {} } })}`, '', ''].join('\n'),
      );
      return;
    }
    if (parsed.method === 'notifications/initialized') {
      res.statusCode = 202;
      res.end();
      return;
    }
    res.setHeader('Content-Type', 'text/event-stream');
    res.end(
      [
        'event: message',
        `data: ${JSON.stringify({ jsonrpc: '2.0', id: parsed.id, result: { tools: [{ name: 'sse.tool' }] } })}`,
        '',
        '',
      ].join('\n'),
    );
  });
  const result = await probeHub(`${baseUrl}/hub`, KEY);
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.tools, ['sse.tool']);
});

test('probeHub：401 → unauthorized；404 → router-off；网络拒绝 → unreachable', async () => {
  await startFakeHub((_req, res) => {
    res.statusCode = 401;
    res.end('{"error":"bad key"}');
  });
  let r = await probeHub(`${baseUrl}/hub`, 'wrong');
  assert.equal(r.status, 'unauthorized');

  server?.close();
  await startFakeHub((_req, res) => {
    res.statusCode = 404;
    res.end('not found');
  });
  r = await probeHub(`${baseUrl}/hub`, KEY);
  assert.equal(r.status, 'router-off');

  server?.close();
  r = await probeHub('http://127.0.0.1:9/mcp/hub', KEY, 1500); // discard 端口，必然拒绝
  assert.equal(r.status, 'unreachable');
});

test('listGatewayModels：OpenAI 形状解析 + 401 处理', async () => {
  await startFakeHub((req, res) => {
    if (req.method === 'GET') {
      if (req.url === '/v1/models') {
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            object: 'list',
            data: [{ id: 'glm-5' }, { id: 'claude-fable' }, { id: 'abc' }],
          }),
        );
        return;
      }
      res.statusCode = 404;
      res.end();
      return;
    }
    res.statusCode = 500;
    res.end();
  });
  const list = await listGatewayModels(baseUrl, KEY);
  assert.deepEqual(list.models, ['abc', 'claude-fable', 'glm-5']);

  server?.close();
  await startFakeHub((_req, res) => {
    res.statusCode = 401;
    res.end();
  });
  const denied = await listGatewayModels(baseUrl, 'nope');
  assert.equal(denied.models.length, 0);
  assert.match(denied.detail ?? '', /401/);
});

test('extractWithheldTools：无 instructions / 无匹配行', () => {
  assert.deepEqual(extractWithheldTools(undefined), []);
  assert.deepEqual(extractWithheldTools('普通说明文本'), []);
});
