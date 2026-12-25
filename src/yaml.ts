/**
 * YAML 最小化编辑器：与 toml.ts 同思路——只动目标键所在的字节区间，
 * 保留文件其余内容（注释、键顺序、缩进、空行）。用 `yaml` 包的 AST
 * 只做定位与全文校验，编辑本身是手写字节级 splice。
 *
 * 安全网：每次编辑后重新解析全文，与「编辑前的数据 + 本次语义」比对，
 * 不一致即抛内部错误（文件不会落盘，apply 层还有整体回滚兜底）。
 *
 * 拒绝编辑的文件：多文档（--- 分隔）、重复键、tab 缩进等解析错误；
 * 拒绝触碰的目标：flow 风格（{...} / [...]）、别名（alias）、merge key（<<）。
 * 新写入的值统一为块风格；纯文本标量仅在「字母开头 + 不含特殊字符 +
 * 不是 YAML 1.1 布尔/空字样（y/yes/on/null…）」时输出 plain，否则双引号。
 */
import { parseDocument, parseAllDocuments, isMap, isScalar, isAlias, type Document } from 'yaml';
import { stableStringify } from './canon.js';

export class YamlEditError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'YamlEditError';
  }
}

export interface YamlEditResult {
  text: string;
  changed: boolean;
}

type Path = readonly string[];

/* ---------------- AST 结构（运行时守卫 + 本地结构类型） ---------------- */

/** API 层节点：range 形如 [start, end, …]。 */
interface YNode {
  range?: [number, number, number] | null;
  value?: unknown;
  flow?: boolean | null;
  items?: unknown[];
}

interface YPairLike {
  key: YNode;
  value?: YNode | null;
}

interface YMapLike {
  items: YPairLike[];
  flow?: boolean | null;
}

function asMap(node: unknown): YMapLike | undefined {
  return isMap(node) ? (node as unknown as YMapLike) : undefined;
}

function rangeOf(node: unknown): [number, number] | undefined {
  if (node === null || typeof node !== 'object') return undefined;
  const r = (node as YNode).range;
  return Array.isArray(r) && typeof r[0] === 'number' && typeof r[1] === 'number' ? [r[0], r[1]] : undefined;
}

interface Parsed {
  doc: Document.Parsed;
  /** 解析后的文档根节点；空文档（空文件/纯注释）为 null。 */
  contents: unknown;
  empty: boolean;
}

function parseGuarded(text: string): Parsed {
  if (parseAllDocuments(text).length > 1) {
    throw new YamlEditError('多文档 YAML（含 --- 分隔）暂不支持编辑。');
  }
  const doc = parseDocument(text);
  if (doc.errors.length > 0) {
    const first = doc.errors[0].message.split('\n')[0];
    const debug = process.env['MAGPIE_YAML_DEBUG'] === '1' ? `\n[DEBUG 文本]\n${text}` : '';
    throw new YamlEditError(`YAML 解析失败（${first}）；拒绝编辑损坏的文件。${debug}`);
  }
  const contents: unknown = doc.contents;
  return { doc, contents, empty: contents === null };
}

/* ---------------- 文本工具 ---------------- */

function eolOf(text: string): string {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

function detectIndentUnit(text: string): string {
  let minWidth = Infinity;
  for (const line of text.split('\n')) {
    const m = /^([ \t]+)\S/.exec(line);
    if (!m) continue;
    if (m[1].includes('\t')) return '\t';
    minWidth = Math.min(minWidth, m[1].length);
  }
  if (!Number.isFinite(minWidth)) return '  ';
  return ' '.repeat(minWidth);
}

function lineStartOf(text: string, offset: number): number {
  return text.lastIndexOf('\n', Math.max(0, offset - 1)) + 1;
}

function indentOfLine(text: string, offset: number): string {
  let i = lineStartOf(text, offset);
  let indent = '';
  while (i < text.length && (text[i] === ' ' || text[i] === '\t')) {
    indent += text[i];
    i++;
  }
  return indent;
}

/** offset 所在行的行尾（不含换行符本身；CRLF 时也不含 \r）。 */
function lineEndOf(text: string, offset: number): number {
  const nl = text.indexOf('\n', offset);
  if (nl === -1) return text.length;
  return nl > 0 && text[nl - 1] === '\r' ? nl - 1 : nl;
}

/** offset 所在行的下一行行首；没有下一行时返回 text.length。 */
function nextLineStartOf(text: string, offset: number): number {
  const nl = text.indexOf('\n', offset);
  return nl === -1 ? text.length : nl + 1;
}

/**
 * 把节点的 range 终点折回「最后一个内容字符之后」：
 * yaml 的标量 range 不含行尾换行，但集合（map/seq）的 range 含尾随换行，
 * 统一回退一个行终止符，得到 pair 内容的排他终点。
 */
function contentEndOf(text: string, end: number): number {
  let e = end;
  if (e > 0 && text[e - 1] === '\n') e--;
  if (e > 0 && text[e - 1] === '\r') e--;
  return e;
}

/* ---------------- 序列化 ---------------- */

/** YAML 1.1 里会被解读为布尔/空值的词（go-yaml 等解析器至今仍兼容）。 */
const UNSAFE_WORDS = new Set([
  'y', 'yes', 'n', 'no', 'true', 'false', 'on', 'off', 'null', '~',
  'inf', '.inf', 'infinity', 'nan', '.nan',
]);

/** 字母开头、仅含安全字符、且不是特殊字样 → 可输出 plain 标量。 */
function plainSafe(s: string): boolean {
  return /^[A-Za-z][A-Za-z0-9_./-]*$/.test(s) && !UNSAFE_WORDS.has(s.toLowerCase());
}

function serializeKey(key: string): string {
  return plainSafe(key) ? key : JSON.stringify(key);
}

function serializeScalar(value: unknown): string {
  if (typeof value === 'string') return plainSafe(value) ? value : JSON.stringify(value);
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : JSON.stringify(String(value));
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (value === null) return 'null';
  throw new YamlEditError(`无法序列化的标量：${String(value)}`);
}

interface Ctx {
  unit: string;
  eol: string;
}

/** 写在 "key:" 冒号之后的内容：标量内联；集合另起一行做块（以 \n 开头）。 */
function writeValueInline(value: unknown, blockIndent: string, ctx: Ctx): string {
  if (value === null || typeof value !== 'object') return serializeScalar(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    return ctx.eol + writeSeq(value, blockIndent, ctx);
  }
  const entries = Object.entries(value);
  if (entries.length === 0) return '{}';
  return ctx.eol + writeMapEntries(entries, blockIndent, ctx);
}

/** 块内容的「不带前导换行」版本（用于整行替换：key 行自带的换行已存在）。 */
function blockBody(value: unknown, blockIndent: string, ctx: Ctx): string {
  const s = writeValueInline(value, blockIndent, ctx);
  return s.startsWith('\n') ? s.slice(ctx.eol.length) : s;
}

/** `key:` 与值的拼接；值是块（以换行开头）时不要尾随空格。 */
function joinKeyColon(keyText: string, valueText: string): string {
  return valueText.startsWith('\n') ? `${keyText}:${valueText}` : `${keyText}: ${valueText}`;
}

function writeMapEntries(entries: [string, unknown][], indent: string, ctx: Ctx): string {
  return entries
    .map(([k, v]) => `${indent}${joinKeyColon(serializeKey(k), writeValueInline(v, indent + ctx.unit, ctx))}`)
    .join(ctx.eol);
}

function writeSeq(items: unknown[], indent: string, ctx: Ctx): string {
  return items
    .map((item) => {
      if (item === null || typeof item !== 'object') return `${indent}- ${serializeScalar(item)}`;
      if (Array.isArray(item)) {
        if (item.length === 0) return `${indent}- []`;
        return `${indent}-${ctx.eol}${writeSeq(item, indent + ctx.unit, ctx)}`;
      }
      const entries = Object.entries(item);
      if (entries.length === 0) return `${indent}- {}`;
      const cont = indent + '  ';
      const lines = entries.map(([k, v], i) => {
        const prefix = i === 0 ? '' : cont; // 首字段紧跟 "- "，其余字段才缩进
        return `${prefix}${joinKeyColon(serializeKey(k), writeValueInline(v, cont + ctx.unit, ctx))}`;
      });
      return `${indent}- ${lines.join(ctx.eol)}`;
    })
    .join(ctx.eol);
}

/* ---------------- AST 定位 ---------------- */

function keyText(pair: YPairLike): string {
  const k = pair.key;
  return isScalar(k) ? String((k as YNode).value) : '';
}

function findPair(map: YMapLike, key: string): YPairLike | undefined {
  return map.items.find((p) => keyText(p as YPairLike) === key) as YPairLike | undefined;
}

function hasMergeKey(map: YMapLike): boolean {
  return map.items.some((p) => keyText(p as YPairLike) === '<<');
}

function describeNode(node: unknown): string {
  if (isAlias(node)) return '别名（alias）';
  if (isScalar(node)) return `标量（${JSON.stringify((node as YNode).value ?? null)}）`;
  if (node !== null && typeof node === 'object' && Array.isArray((node as YNode).items)) return '序列（[]）';
  return '未知节点';
}

type WalkResult =
  | { kind: 'map'; map: YMapLike }
  | { kind: 'create'; parent: YMapLike; /** 键缺失时 undefined；键存在但值为 null 时是该 pair。 */ pair: YPairLike | undefined; remaining: string[] }
  | { kind: 'conflict'; message: string };

/**
 * 定位 path 处的块映射。目标存在且合法 → map；沿途缺失或踩到 null 值 →
 * create（parent 是最深一个已存在的映射）；踩到标量/序列/别名/flow/merge → conflict。
 */
function walkTo(parsed: Parsed, path: Path): WalkResult {
  const root = parsed.contents;
  if (path.length === 0) {
    if (root === null) return { kind: 'conflict', message: '文档为空' };
    const rootMap = asMap(root);
    if (rootMap === undefined) return { kind: 'conflict', message: `文档根节点不是映射（${describeNode(root)}）` };
    if (rootMap.flow) return { kind: 'conflict', message: '根映射是 flow 风格（{...}），拒绝编辑' };
    if (hasMergeKey(rootMap)) return { kind: 'conflict', message: '根映射包含 merge key（<<），拒绝编辑' };
    return { kind: 'map', map: rootMap };
  }
  const rootMap = asMap(root);
  if (rootMap === undefined) {
    return { kind: 'conflict', message: root === null ? '文档为空' : `文档根节点不是映射（${describeNode(root)}）` };
  }
  if (rootMap.flow) return { kind: 'conflict', message: '根映射是 flow 风格（{...}），拒绝编辑' };
  if (hasMergeKey(rootMap)) return { kind: 'conflict', message: '根映射包含 merge key（<<），拒绝编辑' };

  let map: YMapLike = rootMap;
  for (let d = 0; d < path.length; d++) {
    const seg = path[d];
    const pair = findPair(map, seg);
    if (pair === undefined) {
      return { kind: 'create', parent: map, pair: undefined, remaining: [...path.slice(d)] };
    }
    const value: unknown = pair.value;
    if (isAlias(value)) {
      return { kind: 'conflict', message: `"${path.slice(0, d + 1).join('.')}" 是 YAML 别名（alias），拒绝编辑` };
    }
    // 值为 null（`key:`、`key: null`、`key: ~`）→ 可在此创建映射
    if (value === null || value === undefined || (isScalar(value) && (value as YNode).value === null)) {
      return { kind: 'create', parent: map, pair, remaining: [...path.slice(d)] };
    }
    const child = asMap(value);
    if (child === undefined) {
      return { kind: 'conflict', message: `"${path.slice(0, d + 1).join('.')}" 已存在且不是映射（${describeNode(value)}）` };
    }
    if (child.flow) {
      return { kind: 'conflict', message: `"${path.slice(0, d + 1).join('.')}" 是 flow 风格映射（{...}），拒绝编辑` };
    }
    if (hasMergeKey(child)) {
      return { kind: 'conflict', message: `"${path.slice(0, d + 1).join('.')}" 包含 merge key（<<），拒绝编辑` };
    }
    map = child;
  }
  return { kind: 'map', map };
}

/* ---------------- 语义模型（期望值比对用） ---------------- */

function isPlainObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 文档 → 普通 JS 对象（用于语义比对与读取；非映射根按 {} 处理）。 */
function toJsRoot(parsed: Parsed): Record<string, unknown> {
  const js: unknown = parsed.doc.toJS();
  return isPlainObj(js) ? js : {};
}

/** 把 entries 合并进 root 在 path 处的映射（深拷贝后修改，不动 root）。 */
function mergeInto(root: Record<string, unknown>, path: Path, entries: Record<string, unknown>): Record<string, unknown> {
  const copy = structuredClone(root) as Record<string, unknown>;
  let cur = copy;
  for (const seg of path) {
    if (!isPlainObj(cur[seg])) cur[seg] = {};
    cur = cur[seg] as Record<string, unknown>;
  }
  Object.assign(cur, entries);
  return copy;
}

/** 在 root 的 path 处新建映射；沿途缺失的中间层补空对象。 */
function createInto(root: Record<string, unknown>, path: Path, entries: Record<string, unknown>): Record<string, unknown> {
  const copy = structuredClone(root) as Record<string, unknown>;
  let cur = copy;
  for (let i = 0; i < path.length - 1; i++) {
    const seg = path[i];
    if (!isPlainObj(cur[seg])) cur[seg] = {};
    cur = cur[seg] as Record<string, unknown>;
  }
  const last = path[path.length - 1];
  cur[last] = { ...(isPlainObj(cur[last]) ? cur[last] : {}), ...entries };
  return copy;
}

/** 从 root 的 path 处映射里删掉 keys；随后把因此变空的映射沿路径向上摘除（根层除外）。 */
function removeFrom(root: Record<string, unknown>, path: Path, keys: string[]): Record<string, unknown> {
  const copy = structuredClone(root) as Record<string, unknown>;
  let cur = copy;
  for (const seg of path) {
    if (!isPlainObj(cur[seg])) return copy; // 目标不存在，无事发生
    cur = cur[seg] as Record<string, unknown>;
  }
  for (const k of keys) delete cur[k];
  // 空祖先剪枝：从最深一层往根走
  for (let d = path.length - 1; d >= 0; d--) {
    const childPath = path.slice(0, d + 1);
    let child: unknown = copy;
    for (const seg of childPath) child = (child as Record<string, unknown>)[seg];
    if (isPlainObj(child) && Object.keys(child).length === 0) {
      const parentPath = childPath.slice(0, -1);
      let parent: unknown = copy;
      for (const seg of parentPath) parent = (parent as Record<string, unknown>)[seg];
      if (isPlainObj(parent)) delete parent[childPath[childPath.length - 1]];
    } else {
      break;
    }
  }
  return copy;
}

function verifySemantic(next: string, expected: Record<string, unknown>): void {
  const after = parseGuarded(next); // 解析失败会抛
  const actual = after.empty ? {} : toJsRoot(after);
  if (stableStringify(actual) !== stableStringify(expected)) {
    throw new YamlEditError('编辑后的内容与预期不一致：内部错误，文件未被修改。');
  }
}

/* ---------------- 字节级编辑 ---------------- */

interface Span {
  start: number;
  end: number;
  content: string;
}

function applySpans(text: string, spans: Span[]): string {
  const sorted = [...spans].sort((a, b) => b.start - a.start);
  let out = text;
  for (const s of sorted) out = out.slice(0, s.start) + s.content + out.slice(s.end);
  return out;
}

interface EditCtx extends Ctx {
  text: string;
}

function editCtx(text: string): EditCtx {
  return { text, unit: detectIndentUnit(text), eol: eolOf(text) };
}

/**
 * 计算替换 pair 值的 splice 区间。
 * - 标量值（含 null）：原值区间原位替换（行尾注释天然保留）；null 值零长区间
 *   插入，块值时吞掉 "key:" 后空格与行尾注释。
 * - 集合值（map/seq，yaml 的 range 含尾随换行）：替换内容区间
 *   [首内容字符, 末内容字符)，块内容直接对接 `key:` 行，标量内容前补空格。
 * - 值换成块集合且原值是标量：起点回退吞掉 "key: " 尾随空格，保证键独占一行。
 */
function replaceValueSpan(ctx: EditCtx, pair: YPairLike, value: unknown): Span {
  const { text } = ctx;
  const keyRange = rangeOf(pair.key) ?? [0, 0];
  const indent = indentOfLine(text, keyRange[0]);
  const content = writeValueInline(value, indent + ctx.unit, ctx);
  const isBlock = content.startsWith('\n');
  const valueNode: unknown = pair.value;
  const valueRange = rangeOf(valueNode);
  const isNullValue =
    valueNode === null ||
    valueNode === undefined ||
    (isScalar(valueNode) && (valueNode as YNode).value === null);
  const isCollectionValue =
    !isNullValue && valueNode !== null && valueNode !== undefined && !isScalar(valueNode) && !isAlias(valueNode);

  if (isNullValue) {
    const empty = valueRange === undefined || valueRange[0] === valueRange[1];
    if (isBlock) {
      // 块值：吞掉 "key:" 后的空格与同行尾注释，让键独占一行
      let start = valueRange !== undefined ? valueRange[0] : keyRange[1];
      while (start > 0 && text[start - 1] === ' ') start--;
      return { start, end: lineEndOf(text, start), content };
    }
    if (empty) {
      // 空值（`key:` / `key:   # c`）：零长插入，不动行尾注释
      let start = valueRange !== undefined ? valueRange[0] : keyRange[1];
      const prev = text[start - 1];
      const prefix = prev !== ' ' && prev !== '\t' ? ' ' : '';
      return { start, end: start, content: prefix + content };
    }
    // 显式 null 字样（`key: null`）：整体替换
    return { start: valueRange[0], end: valueRange[1], content };
  }

  if (valueRange === undefined) {
    throw new YamlEditError(`无法定位 "${keyText(pair)}" 的值区间：内部错误。`);
  }

  if (isCollectionValue) {
    const end = contentEndOf(text, valueRange[1]);
    if ((valueNode as YNode).flow) {
      // flow 集合（{...}/[...]）：值区间内联，原位替换
      return { start: valueRange[0], end, content: isBlock ? content : ` ${content}` };
    }
    // 块集合：整行替换——range[0] 折到所在行行首（连同旧缩进），新内容自带全部缩进，
    // key 行自带的换行保留在 span 之外
    const lineStart = lineStartOf(text, valueRange[0]);
    const contentIndent = indentOfLine(text, valueRange[0]);
    return { start: lineStart, end, content: blockBody(value, contentIndent, ctx) };
  }

  let start = valueRange[0];
  if (isBlock) {
    while (start > 0 && text[start - 1] === ' ') start--;
  }
  return { start, end: valueRange[1], content };
}

/** 在映射的最后一个键之后追加若干新键（插入点在该行换行后，行尾注释不被挪动）。 */
function insertPairsSpan(ctx: EditCtx, map: YMapLike, pairs: [string, unknown][]): Span {
  if (map.items.length === 0) throw new YamlEditError('内部错误：目标映射没有可定位的键。');
  const { text, eol } = ctx;
  const last = map.items[map.items.length - 1] as YPairLike;
  const keyRange = rangeOf(last.key) ?? [0, 0];
  const valueRange = rangeOf(last.value);
  const rawEnd = valueRange !== undefined && valueRange[1] > keyRange[1] ? valueRange[1] : keyRange[1];
  const pairEnd = contentEndOf(text, rawEnd);
  const indent = indentOfLine(text, keyRange[0]);
  const insertAt = nextLineStartOf(text, pairEnd);
  const leading = insertAt >= text.length && text.length > 0 && text[text.length - 1] !== '\n' ? eol : '';
  const lines = pairs.map(([k, v]) => `${indent}${joinKeyColon(serializeKey(k), writeValueInline(v, indent + ctx.unit, ctx))}`);
  return { start: insertAt, end: insertAt, content: leading + lines.join(eol) + eol };
}

/** 计算「删除整个 pair」的整行区间（从键所在行到值所在行）。 */
function removePairSpan(ctx: EditCtx, pair: YPairLike): Span {
  const { text } = ctx;
  const keyRange = rangeOf(pair.key) ?? [0, 0];
  const valueRange = rangeOf(pair.value);
  const rawEnd = valueRange !== undefined && valueRange[1] > keyRange[1] ? valueRange[1] : keyRange[1];
  const pairEnd = contentEndOf(text, rawEnd);
  const start = lineStartOf(text, keyRange[0]);
  const end = nextLineStartOf(text, pairEnd);
  return { start, end, content: '' };
}

/* ---------------- 公共 API ---------------- */

/** 读取指定路径的映射（键值表）；不存在或不是映射返回 undefined。 */
export function getYamlTable(text: string, path: Path): Record<string, unknown> | undefined {
  if (text.trim() === '') return undefined;
  const parsed = parseGuarded(text);
  if (parsed.empty) return undefined;
  let cur: unknown = toJsRoot(parsed);
  for (const seg of path) {
    if (!isPlainObj(cur)) return undefined;
    cur = cur[seg];
  }
  if (!isPlainObj(cur)) return undefined;
  return { ...cur };
}

function wrap(entries: Record<string, unknown>, path: Path): Record<string, unknown> {
  let wrapped: Record<string, unknown> = { ...entries };
  for (let i = path.length - 1; i >= 0; i--) {
    wrapped = { [path[i]]: wrapped };
  }
  return wrapped;
}

/**
 * 向指定路径的映射合并若干键值（merge 语义：只动列出的键，其余原样）。
 * 中间层缺失时创建；踩到 flow/别名/标量等抛 YamlEditError。空文件（或纯注释）
 * 直接生成新文档。
 */
export function setYamlEntries(text: string, path: Path, entries: Record<string, unknown>): YamlEditResult {
  const parsed = parseGuarded(text);
  let next: string;
  let expected: Record<string, unknown>;
  if (parsed.empty) {
    // 空文档（空文件/纯注释）：用本编辑器的保守序列化生成（不用 yaml 包的
    // stringify——它按 YAML 1.2 core 输出 plain 标量，不会给 yes/on 等字样加引号）
    const eol = eolOf(text);
    const body = writeMapEntries(Object.entries(wrap(entries, path)), '', { unit: '  ', eol });
    const needsBreak = text.length > 0 && !text.endsWith('\n');
    next = text + (needsBreak ? '\n' : '') + body + '\n';
    expected = mergeInto({}, path, entries);
  } else {
    const walk = walkTo(parsed, path);
    if (walk.kind === 'conflict') throw new YamlEditError(walk.message);
    const before = toJsRoot(parsed);
    const ctx = editCtx(text);
    if (walk.kind === 'map') {
      const spans: Span[] = [];
      const missing: [string, unknown][] = [];
      for (const [k, v] of Object.entries(entries)) {
        const pair = findPair(walk.map, k);
        if (pair === undefined) missing.push([k, v]);
        else spans.push(replaceValueSpan(ctx, pair, v));
      }
      if (missing.length > 0) spans.push(insertPairsSpan(ctx, walk.map, missing));
      next = applySpans(text, spans);
      expected = mergeInto(before, path, entries);
    } else {
      // create：parent 里缺键（或键值为 null）→ 写入剩余路径包装后的值
      const remainder = wrap(entries, walk.remaining.slice(1));
      const span =
        walk.pair !== undefined
          ? replaceValueSpan(ctx, walk.pair, remainder)
          : insertPairsSpan(ctx, walk.parent, [[walk.remaining[0], remainder]]);
      next = applySpans(text, [span]);
      expected = createInto(before, path, entries);
    }
  }
  verifySemantic(next, expected);
  return { text: next, changed: next !== text };
}

/**
 * 删除指定映射里的若干键。目标映射因此清空时，连带把路径上随之变空的
 * 祖先映射一并摘除（根层键也摘，但根映射本身保留）。
 */
export function removeYamlEntries(text: string, path: Path, keys: string[]): YamlEditResult {
  if (text.trim() === '') return { text, changed: false };
  const parsed = parseGuarded(text);
  if (parsed.empty) return { text, changed: false };
  const walk = walkTo(parsed, path);
  if (walk.kind !== 'map') return { text, changed: false }; // 目标不存在（或不可编辑）→ 无事发生
  const doomedSet = new Set(keys);
  const doomed = walk.map.items.filter((p) => doomedSet.has(keyText(p as YPairLike))) as YPairLike[];
  if (doomed.length === 0) return { text, changed: false };

  const expected = removeFrom(toJsRoot(parsed), path, keys);
  const ctx = editCtx(text);

  // 整表将被清空 → 沿路径向上找出最外层会被摘掉的 pair，用它的整行区间一次覆盖
  //（该 pair 的整行区间已包含所有被删键与内层被剪的 pair，避免重叠 splice）
  let outermost: YPairLike | undefined;
  if (walk.map.items.length === doomed.length) {
    const chain = collectChain(parsed.contents, path);
    outermost = chain.pairs[0];
    for (let i = 1; i < chain.pairs.length; i++) {
      const parentMap = chain.maps[i];
      const pair = chain.pairs[i];
      if (parentMap === undefined || pair === undefined) break;
      if (parentMap.items.length === 1) outermost = pair; // 该层只剩这一个 pair → 连带摘除
      else break;
    }
  }
  const spans =
    outermost !== undefined
      ? [removePairSpan(ctx, outermost)]
      : doomed.map((p) => removePairSpan(ctx, p));
  const next = applySpans(text, spans);
  verifySemantic(next, expected);
  return { text: next, changed: next !== text };
}

/**
 * 删除指定路径的整个映射（pair 及其内容）。映射因此清空的祖先连带摘除。
 * 目标不存在时原样返回。
 */
export function removeYamlTable(text: string, path: Path): YamlEditResult {
  if (text.trim() === '') return { text, changed: false };
  const parsed = parseGuarded(text);
  if (parsed.empty) return { text, changed: false };
  const walk = walkTo(parsed, path);
  if (walk.kind === 'conflict') throw new YamlEditError(walk.message);
  if (walk.kind !== 'map') return { text, changed: false };
  const keys = walk.map.items.map((p) => keyText(p as YPairLike));
  return removeYamlEntries(text, path, keys);
}

/** 收集 path 上每层映射与其所属 pair（pairs[0] = path 最后一段的 pair，位于 maps[1] 里）。 */
function collectChain(contents: unknown, path: Path): { maps: YMapLike[]; pairs: (YPairLike | undefined)[] } {
  const maps: YMapLike[] = [];
  const pairs: (YPairLike | undefined)[] = [];
  const rootMap = asMap(contents);
  if (rootMap === undefined) return { maps, pairs };
  let map: YMapLike = rootMap;
  for (let d = 0; d < path.length; d++) {
    const pair = findPair(map, path[d]);
    const child = pair === undefined ? undefined : asMap(pair.value);
    if (pair === undefined || child === undefined) break;
    maps.unshift(child);
    pairs.unshift(pair);
    map = child;
  }
  return { maps, pairs };
}
