import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { setTomlEntries, removeTomlTable, getTomlTable, parseKeyPath, serializeTomlValue } from '../src/toml.js';
import { parse as tomlParse } from 'smol-toml';

test('setTomlEntries：新表追加到文件末尾，其余内容原样', () => {
  const before = [
    '# Codex 全局配置',
    'model = "gpt-5.1"',
    '',
    '[mcp_servers.filesystem]',
    'command = "npx"',
    'args = ["-y", "@x/server"]',
    '',
  ].join('\n');
  const { text, changed } = setTomlEntries(before, ['mcp_servers', 'magpie'], {
    url: 'http://gw:3425/mcp/magpie/hub/codex',
    http_headers: { Authorization: 'Bearer k' },
  });
  assert.equal(changed, true);
  const parsed = tomlParse(text) as Record<string, Record<string, Record<string, unknown>>>;
  assert.equal(parsed.mcp_servers.magpie.url, 'http://gw:3425/mcp/magpie/hub/codex');
  assert.equal(parsed.model, 'gpt-5.1');
  assert.equal(parsed.mcp_servers.filesystem.command, 'npx');
  assert.ok(text.includes('# Codex 全局配置'));
  assert.ok(text.endsWith('\n'));
});

test('setTomlEntries：更新已有键原位替换，保留行尾注释', () => {
  const before = [
    '[mcp_servers.magpie]',
    'url = "http://old:1/hub" # 老地址',
    'http_headers = { Authorization = "Bearer old" }',
  ].join('\n');
  const { text, changed } = setTomlEntries(before, ['mcp_servers', 'magpie'], { url: 'http://new:2/hub' });
  assert.equal(changed, true);
  assert.ok(text.includes('url = "http://new:2/hub" # 老地址'));
  assert.ok(text.includes('http_headers = { Authorization = "Bearer old" }'));
  // 幂等
  const again = setTomlEntries(text, ['mcp_servers', 'magpie'], { url: 'http://new:2/hub' });
  assert.equal(again.changed, false);
  assert.equal(again.text, text);
});

test('setTomlEntries：往已有表追加新键', () => {
  const before = [
    '[mcp_servers.magpie]',
    'url = "http://old:1/hub"',
    '',
    '[other]',
    'x = 1',
  ].join('\n');
  const { text } = setTomlEntries(before, ['mcp_servers', 'magpie'], {
    url: 'http://old:1/hub',
    enabled: true,
  });
  const parsed = tomlParse(text) as Record<string, Record<string, Record<string, unknown>>>;
  assert.equal(parsed.mcp_servers.magpie.enabled, true);
  assert.equal(parsed.other.x, 1);
  // 新键应插在 [other] 之前（表范围内）
  const enabledIdx = text.indexOf('enabled = true');
  const otherIdx = text.indexOf('[other]');
  assert.ok(enabledIdx < otherIdx);
});

test('setTomlEntries：表头在更深子表之前插入（隐式父表合法位置）', () => {
  const before = '[mcp_servers.magpie.sub]\ncommand = "x"\n';
  const { text } = setTomlEntries(before, ['mcp_servers', 'magpie'], { url: 'http://gw/hub' });
  const parsed = tomlParse(text) as Record<string, Record<string, Record<string, Record<string, unknown>>>>;
  assert.equal(parsed.mcp_servers.magpie.url, 'http://gw/hub');
  assert.equal(parsed.mcp_servers.magpie.sub.command, 'x');
  const ourHeaderIdx = text.indexOf('[mcp_servers.magpie]');
  const subIdx = text.indexOf('[mcp_servers.magpie.sub]');
  assert.ok(ourHeaderIdx < subIdx);
});

test('removeTomlTable：删除表与键，清理空行', () => {
  const before = [
    'model = "gpt"',
    '',
    '[mcp_servers.magpie]',
    'url = "http://gw/hub"',
    'http_headers = { Authorization = "Bearer k" }',
    '',
    '[mcp_servers.filesystem]',
    'command = "npx"',
  ].join('\n');
  const { text, changed } = removeTomlTable(before, ['mcp_servers', 'magpie']);
  assert.equal(changed, true);
  assert.ok(!text.includes('magpie'));
  const parsed = tomlParse(text) as Record<string, Record<string, Record<string, unknown>>>;
  assert.equal(parsed.model, 'gpt');
  assert.equal(parsed.mcp_servers.filesystem.command, 'npx');
  // 不再有连续空行
  assert.ok(!text.includes('\n\n\n'));
  const again = removeTomlTable(text, ['mcp_servers', 'magpie']);
  assert.equal(again.changed, false);
});

test('setTomlEntries：CRLF 保留', () => {
  const before = '[a]\r\nx = 1\r\n';
  const { text } = setTomlEntries(before, ['b', 'c'], { url: 'http://gw' });
  assert.ok(text.includes('\r\n'));
  assert.ok(!text.includes('}\n'));
  assert.equal((tomlParse(text) as Record<string, Record<string, Record<string, unknown>>>).b.c.url, 'http://gw');
});

test('parseKeyPath：裸键、引号键', () => {
  assert.deepEqual(parseKeyPath('mcp_servers.magpie'), ['mcp_servers', 'magpie']);
  assert.deepEqual(parseKeyPath('"my key".sub'), ['my key', 'sub']);
  assert.deepEqual(parseKeyPath("lit.'x y'"), ['lit', 'x y']);
});

test('serializeTomlValue：字符串/内联表/数组', () => {
  assert.equal(serializeTomlValue('x'), '"x"');
  assert.equal(serializeTomlValue({ A: 'b', c: 1 }), '{ A = "b", c = 1 }');
  assert.equal(serializeTomlValue([1, 'a', true]), '[1, "a", true]');
  assert.throws(() => serializeTomlValue({ a: { b: 1 } }));
});

test('getTomlTable：读取与缺失', () => {
  const t = '[a.b]\nx = 1\n';
  assert.deepEqual(getTomlTable(t, ['a', 'b']), { x: 1 });
  assert.equal(getTomlTable(t, ['a', 'missing']), undefined);
  assert.equal(getTomlTable(t, ['x']), undefined);
});
