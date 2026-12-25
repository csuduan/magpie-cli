import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { getYamlTable, setYamlEntries, removeYamlEntries, removeYamlTable, YamlEditError } from '../src/yaml.js';

const DSH_LIKE = [
  'ui-onboarding:',
  '  welcomeNoticeVersion: 2026-08-13.1',
  'llm-pi-ai:',
  '  providers:',
  '    kimi-coding:',
  '      apiKeyEnv: KIMI_CODING_API_KEY',
  'agent-presets:',
  '  default: cordis',
  'agent-default-model:',
  '  provider: kimi-coding',
  '  model: k3-256k',
  '',
].join('\n');

test('setYamlEntries：往已有映射新建条目，其余内容原样', () => {
  const { text, changed } = setYamlEntries(DSH_LIKE, ['llm-pi-ai', 'providers', 'magpie'], {
    apiKeyEnv: 'MAGPIE_GATEWAY_KEY',
    api: 'openai-completions',
    baseURL: 'http://gw:3425/v1',
    models: [{ id: 'glm-5' }],
  });
  assert.equal(changed, true);
  const table = getYamlTable(text, ['llm-pi-ai', 'providers', 'magpie']) as Record<string, unknown>;
  assert.equal(table.apiKeyEnv, 'MAGPIE_GATEWAY_KEY');
  assert.equal(table.baseURL, 'http://gw:3425/v1');
  assert.ok(text.includes('KIMI_CODING_API_KEY'), 'kimi 保留');
  assert.ok(text.includes('welcomeNoticeVersion'), '无关段落保留');
  assert.ok(text.includes('default: cordis'));
});

test('setYamlEntries：幂等（再次写入返回原文）', () => {
  const entries = { apiKeyEnv: 'MAGPIE_GATEWAY_KEY', baseURL: 'http://gw:3425/v1' };
  const first = setYamlEntries(DSH_LIKE, ['llm-pi-ai', 'providers', 'magpie'], entries);
  const second = setYamlEntries(first.text, ['llm-pi-ai', 'providers', 'magpie'], entries);
  assert.equal(second.changed, false);
  assert.equal(second.text, first.text);
});

test('setYamlEntries：merge 语义只动列出的键（reasoningEffort 保留）', () => {
  const before = 'agent-default-model:\n  provider: kimi\n  model: k3\n  reasoningEffort: high\n';
  const { text } = setYamlEntries(before, ['agent-default-model'], { provider: 'magpie', model: 'glm-5' });
  assert.deepEqual(getYamlTable(text, ['agent-default-model']), {
    provider: 'magpie',
    model: 'glm-5',
    reasoningEffort: 'high',
  });
});

test('setYamlEntries：中间层缺失时创建；null 值键下创建', () => {
  const before = 'other: 1\n';
  const { text } = setYamlEntries(before, ['providers', 'magpie'], { key_env: 'K' });
  assert.deepEqual(getYamlTable(text, ['providers', 'magpie']), { key_env: 'K' });
  assert.ok(text.includes('other: 1'));

  const nullValued = 'providers:\nnext: 1\n';
  const { text: t2 } = setYamlEntries(nullValued, ['providers', 'magpie'], { key_env: 'K' });
  assert.deepEqual(getYamlTable(t2, ['providers', 'magpie']), { key_env: 'K' });
  assert.ok(t2.includes('next: 1'));

  const explicitNull = 'providers: null\nnext: 1\n';
  const { text: t3 } = setYamlEntries(explicitNull, ['providers', 'magpie'], { key_env: 'K' });
  assert.deepEqual(getYamlTable(t3, ['providers', 'magpie']), { key_env: 'K' });
  assert.ok(!t3.includes('null'));
});

test('setYamlEntries：空文件直接生成；纯注释文件追加', () => {
  const { text } = setYamlEntries('', ['providers', 'magpie'], { key_env: 'K' });
  assert.deepEqual(getYamlTable(text, ['providers', 'magpie']), { key_env: 'K' });

  const commentOnly = '# 我的手写注释\n';
  const { text: t2 } = setYamlEntries(commentOnly, ['providers', 'magpie'], { key_env: 'K' });
  assert.ok(t2.startsWith('# 我的手写注释'));
  assert.deepEqual(getYamlTable(t2, ['providers', 'magpie']), { key_env: 'K' });
});

test('setYamlEntries：更新既有键保留行尾注释', () => {
  const before = 'api: old-value # 我的注释\nnext: 1\n';
  const { text } = setYamlEntries(before, [], { api: 'openai-completions' });
  assert.ok(text.includes('api: openai-completions # 我的注释'));
});

test('setYamlEntries：拒绝 flow / 标量 / 别名 / merge key / 损坏文件', () => {
  assert.throws(() => setYamlEntries('a: {b: 1}\n', ['a', 'c'], { x: 1 }), YamlEditError);
  assert.throws(() => setYamlEntries('a: [1]\n', ['a', 'c'], { x: 1 }), YamlEditError);
  assert.throws(() => setYamlEntries('a: 3\n', ['a', 'c'], { x: 1 }), YamlEditError);
  assert.throws(() => setYamlEntries('base: &b\n  x: 1\nused:\n  <<: *b\n', ['used'], { x: 1 }), YamlEditError);
  assert.throws(() => setYamlEntries('a: 1\na: 2\n', ['a'], { x: 1 }), YamlEditError);
  assert.throws(() => setYamlEntries('a: 1\n  b: 2\n', ['a'], { x: 1 }), YamlEditError);
  assert.throws(() => setYamlEntries('a: 1\n---\nb: 2\n', ['a'], { x: 1 }), YamlEditError);
});

test('setYamlEntries：特殊字样加引号（YAML 1.1 布尔词、特殊字符）', () => {
  const { text } = setYamlEntries('', ['k'], { on: 'yes', url: 'http://x:1/v1', id: 'glm-5' });
  const parsed = getYamlTable(text, ['k']) as Record<string, unknown>;
  assert.equal(parsed['on'], 'yes');
  assert.equal(parsed['url'], 'http://x:1/v1');
  assert.equal(parsed['id'], 'glm-5');
  assert.ok(text.includes('"yes"'), 'yes 应加引号');
  assert.ok(!/^on:/m.test(text), '键 on 应加引号');
});

test('removeYamlEntries：逐键删除，其余键保留', () => {
  const before = 'agent-default-model:\n  provider: magpie\n  model: glm-5\n  reasoningEffort: high\nother: 1\n';
  const { text, changed } = removeYamlEntries(before, ['agent-default-model'], ['provider', 'model']);
  assert.equal(changed, true);
  assert.deepEqual(getYamlTable(text, ['agent-default-model']), { reasoningEffort: 'high' });
  assert.ok(text.includes('other: 1'));
  const again = removeYamlEntries(text, ['agent-default-model'], ['provider', 'model']);
  assert.equal(again.changed, false);
});

test('removeYamlEntries：清空后连带摘除空祖先（根层键也摘）', () => {
  const before = 'llm-pi-ai:\n  providers:\n    magpie:\n      apiKeyEnv: X\nother: 1\n';
  const { text } = removeYamlTable(before, ['llm-pi-ai', 'providers', 'magpie']);
  assert.ok(!text.includes('llm-pi-ai'), '空祖先应被剪掉');
  assert.ok(text.includes('other: 1'));

  const rootLevel = 'magpie:\n  a: 1\nkeep: 2\n';
  const { text: t2 } = removeYamlTable(rootLevel, ['magpie']);
  assert.equal(t2, 'keep: 2\n');
});

test('removeYamlTable：只删目标表，兄弟表与无关段落保留', () => {
  const before = DSH_LIKE.replace('  provider: kimi-coding\n  model: k3-256k\n', '');
  const withMagpie = setYamlEntries(before, ['llm-pi-ai', 'providers', 'magpie'], { apiKeyEnv: 'K' }).text;
  const { text, changed } = removeYamlTable(withMagpie, ['llm-pi-ai', 'providers', 'magpie']);
  assert.equal(changed, true);
  assert.ok(!text.includes('MAGPIE_GATEWAY_KEY'));
  assert.ok(text.includes('kimi-coding'));
  assert.ok(text.includes('agent-default-model'));
  const again = removeYamlTable(text, ['llm-pi-ai', 'providers', 'magpie']);
  assert.equal(again.changed, false);
});

test('getYamlTable：读取与缺失', () => {
  const t = 'a:\n  b:\n    x: 1\n';
  assert.deepEqual(getYamlTable(t, ['a', 'b']), { x: 1 });
  assert.equal(getYamlTable(t, ['a', 'missing']), undefined);
  assert.equal(getYamlTable(t, ['x']), undefined);
  assert.equal(getYamlTable('', ['a']), undefined);
});

test('setYamlEntries：CRLF 文件插入内容也用 CRLF', () => {
  const before = 'a: 1\r\nproviders:\r\n';
  const { text } = setYamlEntries(before, ['providers', 'magpie'], { key_env: 'K' });
  assert.ok(text.includes('\r\n'));
  assert.ok(!text.includes('}\n'));
  assert.deepEqual(getYamlTable(text, ['providers', 'magpie']), { key_env: 'K' });
});

test('setYamlEntries：注释后的新键与既有键顺序保持', () => {
  const before = [
    '# 顶部注释',
    'first: 1',
    '',
    '# 悬浮注释',
    'last: 2',
    '',
  ].join('\n');
  const { text } = setYamlEntries(before, [], { magpieKey: 'v' });
  const lines = text.split('\n');
  assert.ok(lines.includes('# 悬浮注释'), '注释保留');
  const firstIdx = lines.findIndex((l) => l.startsWith('first:'));
  const lastIdx = lines.findIndex((l) => l.startsWith('last:'));
  const newIdx = lines.findIndex((l) => l.startsWith('magpieKey:'));
  assert.ok(firstIdx < newIdx && lastIdx < newIdx, '新键插在最后一个键之后');
  assert.deepEqual(getYamlTable(text, []), { first: 1, last: 2, magpieKey: 'v' });
});
