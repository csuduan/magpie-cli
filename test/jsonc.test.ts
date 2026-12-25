import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { getJsoncValue, setJsoncValue, removeJsoncValue, JsoncEditError } from '../src/jsonc.js';

test('setJsoncValue：紧凑 JSON 中插入条目，兄弟内容原样保留', () => {
  const before = '{"a":1,"mcpServers":{},"projects":{}}';
  const { text, changed } = setJsoncValue(before, ['mcpServers', 'magpie'], {
    type: 'http',
    url: 'http://gw:1/mcp/magpie/hub/claude-code',
    headers: { Authorization: 'Bearer k' },
  });
  assert.equal(changed, true);
  // a 与 projects 之间没有多余空白/换行重排
  assert.ok(text.includes('{"a":1,"mcpServers":'));
  assert.ok(text.includes('"projects":{}}'));
  const parsed = JSON.parse(text) as { mcpServers: { magpie: { url: string } } };
  assert.equal(parsed.mcpServers.magpie.url, 'http://gw:1/mcp/magpie/hub/claude-code');
});

test('setJsoncValue：注释与键顺序保留', () => {
  const before = [
    '{',
    '  // 启动次数',
    '  "numStartups": 42,',
    '  /* mcp 配置 */',
    '  "mcpServers": {',
    '    // 已有的一个服务',
    '    "web-reader": {"type": "http", "url": "https://x"}',
    '  }',
    '}',
  ].join('\n');
  const { text } = setJsoncValue(before, ['mcpServers', 'magpie'], { type: 'http', url: 'http://gw:2/hub' });
  assert.ok(text.includes('// 启动次数'));
  assert.ok(text.includes('/* mcp 配置 */'));
  assert.ok(text.includes('// 已有的一个服务'));
  assert.ok(text.includes('"numStartups": 42'));
  const value = getJsoncValue(text, ['mcpServers', 'magpie']) as { url: string };
  assert.equal(value.url, 'http://gw:2/hub');
  const webReader = getJsoncValue(text, ['mcpServers', 'web-reader']) as { url: string };
  assert.equal(webReader.url, 'https://x');
});

test('setJsoncValue：覆盖既有值（多行对象），其余不动', () => {
  const before = [
    '{',
    '  "mcpServers": {',
    '    "magpie": {',
    '      "type": "http",',
    '      "url": "http://old:1/hub",',
    '      "headers": {"Authorization": "Bearer old"}',
    '    }',
    '  },',
    '  "keepMe": true',
    '}',
  ].join('\n');
  const { text } = setJsoncValue(before, ['mcpServers', 'magpie'], { type: 'http', url: 'http://new:2/hub' });
  assert.ok(!text.includes('old:1'));
  assert.ok(text.includes('"keepMe": true'));
  const v = getJsoncValue(text, ['mcpServers', 'magpie']) as { url: string };
  assert.equal(v.url, 'http://new:2/hub');
});

test('setJsoncValue：向空对象 {} 插入（单行短值走内联）', () => {
  const before = '{"mcpServers":{}}';
  const { text } = setJsoncValue(before, ['mcpServers', 'magpie'], { enabled: true });
  assert.equal(text, '{"mcpServers":{ "magpie": {"enabled":true} }}');
  JSON.parse(text); // 合法
});

test('setJsoncValue：幂等（再次写入返回原文）', () => {
  const desired = { a: 1, b: 'x' };
  const first = setJsoncValue('{"z":0}', ['k', 'deep'], desired);
  const second = setJsoncValue(first.text, ['k', 'deep'], desired);
  assert.equal(second.changed, false);
  assert.equal(second.text, first.text);
});

test('setJsoncValue：空文件生成 2 空格缩进 JSON', () => {
  const { text, changed } = setJsoncValue('', ['mcpServers', 'magpie'], { enabled: true });
  assert.equal(changed, true);
  assert.deepEqual(JSON.parse(text), { mcpServers: { magpie: { enabled: true } } });
  assert.ok(text.includes('\n  "mcpServers"'));
});

test('setJsoncValue：CRLF 文件插入内容也用 CRLF', () => {
  const before = '{\r\n  "a": 1,\r\n  "mcpServers": {}\r\n}';
  const { text } = setJsoncValue(before, ['mcpServers', 'magpie'], { url: 'http://gw:3' });
  assert.ok(text.includes('\r\n'));
  assert.ok(!text.includes('}\n'));
  assert.deepEqual(JSON.parse(text), { a: 1, mcpServers: { magpie: { url: 'http://gw:3' } } });
});

test('removeJsoncValue：删除中间/首个/唯一属性后仍是合法 JSON', () => {
  // 中间
  let t = '{\n  "a": 1,\n  "magpie": {"x": 1},\n  "b": 2\n}';
  let r = removeJsoncValue(t, ['magpie']);
  assert.equal(r.changed, true);
  assert.deepEqual(JSON.parse(r.text), { a: 1, b: 2 });

  // 首个
  t = '{\n  "magpie": {"x": 1},\n  "b": 2\n}';
  r = removeJsoncValue(t, ['magpie']);
  assert.deepEqual(JSON.parse(r.text), { b: 2 });

  // 唯一
  t = '{\n  "magpie": {"x": 1}\n}';
  r = removeJsoncValue(t, ['magpie']);
  assert.deepEqual(JSON.parse(r.text), {});

  // 不存在
  t = '{"a": 1}';
  r = removeJsoncValue(t, ['magpie']);
  assert.equal(r.changed, false);
  assert.equal(r.text, t);
});

test('removeJsoncValue：紧凑 JSON 删除后兄弟完好', () => {
  const before = '{"a":1,"magpie":{"type":"http","url":"http://x"},"b":2}';
  const { text } = removeJsoncValue(before, ['magpie']);
  assert.equal(text, '{"a":1,"b":2}');
});

test('setJsoncValue：父路径不是对象时抛类型冲突', () => {
  const before = '{"mcpServers": "not-an-object"}';
  assert.throws(() => setJsoncValue(before, ['mcpServers', 'magpie'], { a: 1 }), JsoncEditError);
});

test('getJsoncValue：读嵌套值与缺失值', () => {
  const t = '{"a":{"b":{"c":[1,2]}}}';
  assert.deepEqual(getJsoncValue(t, ['a', 'b', 'c']), [1, 2]);
  assert.equal(getJsoncValue(t, ['a', 'missing']), undefined);
  assert.equal(getJsoncValue('', ['a']), undefined);
});

test('setJsoncValue：损坏文件拒绝编辑', () => {
  assert.throws(() => setJsoncValue('{"a": 1,,}', ['a'], 2), JsoncEditError);
});
