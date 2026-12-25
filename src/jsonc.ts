/**
 * JSONC 最小化编辑器：只改动目标键所在的字节区间，保留其余内容的
 * 注释、键顺序、缩进与紧凑格式（与 jsonc-parser 自带 modify 不同，
 * 后者的 withFormatting 会以 keepLines:false 重排受影响整段）。
 *
 * 仅支持由字符串段组成的对象路径（本 CLI 的全部用例）。
 */
import { parseTree, findNodeAtLocation, getNodeValue } from 'jsonc-parser';
import type { Node } from 'jsonc-parser';

export class JsoncEditError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JsoncEditError';
  }
}

export interface JsoncEditResult {
  text: string;
  changed: boolean;
}

type Path = readonly string[];

interface ParseErr {
  length: number;
  error: number;
  offset: number;
}

function parseErrorMessage(errors: readonly ParseErr[]): string {
  if (errors.length === 0) return '';
  const e = errors[0];
  return `offset ${e.offset} 处，长度 ${e.length}，代码 ${e.error}`;
}

function parseRoot(text: string): Node {
  const errors: ParseErr[] = [];
  const root = parseTree(text, errors);
  if (errors.length > 0 || root === undefined) {
    throw new JsoncEditError(`JSON 解析失败（${parseErrorMessage(errors)}）；拒绝编辑损坏的文件。`);
  }
  return root;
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

function isFlat(value: unknown): boolean {
  if (value === null || typeof value !== 'object') return true;
  if (Array.isArray(value)) return value.every((v) => v === null || typeof v !== 'object');
  return Object.values(value).every((v) => v === null || typeof v !== 'object');
}

function serializeInline(value: unknown): string {
  return JSON.stringify(value) ?? 'null';
}

/**
 * 序列化一个值。lineIndent 是该值首行所在行的缩进（首行紧跟在 `"key": `
 * 之后开始），嵌套层逐级加一个缩进单位。短值或扁平结构走内联。
 */
function serializeItem(value: unknown, unit: string, lineIndent: string, eol: string): string {
  const inline = serializeInline(value);
  if (!inline.includes('\n') && (inline.length <= 60 || isFlat(value))) return inline;
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    const inner = lineIndent + unit;
    const items = value.map((v) => inner + serializeItem(v, unit, inner, eol));
    return '[' + eol + items.join(',' + eol) + eol + lineIndent + ']';
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return '{}';
  const inner = lineIndent + unit;
  const lines = entries.map(([k, v]) => `${inner}${JSON.stringify(k)}: ${serializeItem(v, unit, inner, eol)}`);
  return '{' + eol + lines.join(',' + eol) + eol + lineIndent + '}';
}

type LocateResult =
  | { kind: 'exact'; node: Node }
  | { kind: 'insert'; anchor: Node; consumed: number }
  | { kind: 'conflict'; consumed: number; badType: string };

function locate(root: Node, path: Path): LocateResult {
  let node = root;
  let depth = 0;
  while (depth < path.length) {
    if (node.type !== 'object') {
      return { kind: 'conflict', consumed: depth, badType: node.type };
    }
    const child = findNodeAtLocation(node, [path[depth]]);
    if (child === undefined) return { kind: 'insert', anchor: node, consumed: depth };
    node = child;
    depth++;
  }
  return { kind: 'exact', node };
}

function splice(text: string, start: number, end: number, content: string): string {
  return text.slice(0, start) + content + text.slice(end);
}

function validate(text: string): void {
  const errors: ParseErr[] = [];
  parseTree(text, errors);
  if (errors.length > 0) {
    throw new JsoncEditError(`编辑后的 JSON 无效（${parseErrorMessage(errors)}）：这是内部错误，文件未被修改。`);
  }
}

/** 读取指定路径的值（不存在返回 undefined）。 */
export function getJsoncValue(text: string, path: Path): unknown {
  if (text.trim() === '') return undefined;
  const node = findNodeAtLocation(parseRoot(text), path as string[]);
  return node === undefined ? undefined : getNodeValue(node);
}

/** 设置/覆盖指定路径的值，最小化改动。文件为空时生成 2 空格缩进的 JSON。 */
export function setJsoncValue(text: string, path: Path, value: unknown): JsoncEditResult {
  if (path.length === 0) throw new JsoncEditError('路径不能为空');
  if (text.trim() === '') {
    let wrapped: unknown = value;
    for (let i = path.length - 1; i >= 0; i--) {
      wrapped = { [path[i]]: wrapped };
    }
    const out = JSON.stringify(wrapped, null, 2) + (text.endsWith('\n') ? '\n' : '');
    return { text: out, changed: true };
  }
  const root = parseRoot(text);
  const eol = eolOf(text);
  const unit = detectIndentUnit(text);
  const loc = locate(root, path);

  if (loc.kind === 'conflict') {
    throw new JsoncEditError(
      `类型冲突：路径 "${path.slice(0, loc.consumed).join('.')}" 已存在且不是对象（实际为 ${loc.badType}），拒绝覆盖。`,
    );
  }

  if (loc.kind === 'exact') {
    const lineIndent = indentOfLine(text, loc.node.offset);
    const replacement = serializeItem(value, unit, lineIndent, eol);
    const next = splice(text, loc.node.offset, loc.node.offset + loc.node.length, replacement);
    validate(next);
    return { text: next, changed: next !== text };
  }

  // 插入：把剩余路径包装成嵌套对象，在锚点对象上新增一个属性
  const { anchor, consumed } = loc;
  let wrapped: unknown = value;
  for (let i = path.length - 1; i >= consumed; i--) {
    wrapped = { [path[i]]: wrapped };
  }
  const key = path[consumed];
  // 写入的值是“剩余路径”展开后的对象：{ key: ... } 里 key 对应的那层
  const remainder = (wrapped as Record<string, unknown>)[key];
  const baseIndent = indentOfLine(text, anchor.offset);
  const children = anchor.children ?? [];

  if (children.length === 0) {
    // 空对象：整体替换花括号
    const valueText = serializeItem(remainder, unit, baseIndent + unit, eol);
    const line = `${baseIndent + unit}${JSON.stringify(key)}: ${valueText}`;
    const braceSpan = text.slice(anchor.offset, anchor.offset + anchor.length);
    const multiline = braceSpan.includes('\n') || line.length > 100 || valueText.includes('\n');
    const newSpan = multiline
      ? `{${eol}${line}${eol}${baseIndent}}`
      : `{ ${JSON.stringify(key)}: ${valueText} }`;
    const next = splice(text, anchor.offset, anchor.offset + anchor.length, newSpan);
    validate(next);
    return { text: next, changed: true };
  }

  const last = children[children.length - 1];
  const insertAt = last.offset + last.length;
  const anchorSpan = text.slice(anchor.offset, anchor.offset + anchor.length);
  const valueText = serializeItem(remainder, unit, baseIndent + unit, eol);
  const insertion = anchorSpan.includes('\n')
    ? `,${eol}${baseIndent + unit}${JSON.stringify(key)}: ${valueText}`
    : `, ${JSON.stringify(key)}: ${valueText}`;
  const next = splice(text, insertAt, insertAt, insertion);
  validate(next);
  return { text: next, changed: true };
}

/** 删除指定路径的属性；不存在时原样返回。 */
export function removeJsoncValue(text: string, path: Path): JsoncEditResult {
  if (path.length === 0) throw new JsoncEditError('路径不能为空');
  if (text.trim() === '') return { text, changed: false };
  const root = parseRoot(text);
  const valueNode = findNodeAtLocation(root, path as string[]);
  if (valueNode === undefined || valueNode.parent === undefined || valueNode.parent.parent === undefined) {
    return { text, changed: false };
  }
  const property = valueNode.parent; // "key": value
  const parent = property.parent!; // { ... }
  const siblings = parent.children ?? [];
  const index = siblings.indexOf(property);
  const eol = eolOf(text);
  let start: number;
  let end: number;
  let content = '';

  if (index > 0) {
    // 连同前一个属性后的逗号一起移除
    const prev = siblings[index - 1];
    start = prev.offset + prev.length;
    end = property.offset + property.length;
  } else if (siblings.length > 1) {
    // 第一个属性：连同其后的逗号一起移除，并补回下一行行首缩进
    const next = siblings[1];
    start = parent.offset + 1;
    end = next.offset;
    if (text.slice(start, end).includes('\n')) {
      content = eol + text.slice(lineStartOf(text, next.offset), next.offset);
    }
  } else {
    // 唯一属性：清空花括号内部
    start = parent.offset + 1;
    end = parent.offset + parent.length - 1;
  }

  const next = splice(text, start, end, content);
  validate(next);
  return { text: next, changed: true };
}

/* ---------------- 表模式（按键合并到路径处的对象） ---------------- */

/** 读取指定路径处的对象键值表（浅拷贝）；不存在或不是对象返回 undefined。 */
export function getJsoncTable(text: string, path: Path): Record<string, unknown> | undefined {
  const v = getJsoncValue(text, path);
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return undefined;
  return { ...(v as Record<string, unknown>) };
}

/** 向指定路径的对象合并若干键值（merge 语义：只动列出的键）。空文件时在路径处生成。 */
export function setJsoncEntries(text: string, path: Path, entries: Record<string, unknown>): JsoncEditResult {
  if (text.trim() === '') {
    if (path.length === 0) {
      return { text: JSON.stringify(entries, null, 2) + '\n', changed: true };
    }
    return { text: setJsoncValue(text, path, entries).text, changed: true };
  }
  let next = text;
  for (const [k, v] of Object.entries(entries)) {
    next = setJsoncValue(next, [...path, k], v).text;
  }
  return { text: next, changed: next !== text };
}

/** 从指定路径的对象里删除若干键；键不存在时原样返回。 */
export function removeJsoncEntries(text: string, path: Path, keys: string[]): JsoncEditResult {
  let next = text;
  let changed = false;
  for (const k of keys) {
    const r = removeJsoncValue(next, [...path, k]);
    if (r.changed) changed = true;
    next = r.text;
  }
  return { text: next, changed };
}

/** 删除指定路径处的整个属性（与 removeJsoncValue 相同；别名留作语义一致的表模式入口）。 */
export function removeJsoncTable(text: string, path: Path): JsoncEditResult {
  return removeJsoncValue(text, path);
}

