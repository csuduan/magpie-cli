/**
 * TOML 托管表编辑器：按行操作指定表（magpie 只托管自己那张表，
 * 例如 [mcp_servers.magpie]），不碰文件其余内容，编辑后用 smol-toml
 * 全文校验。支持注释保留、CRLF 与带引号的键。
 */
import { parse as tomlParse } from 'smol-toml';
export class TomlEditError extends Error {
    constructor(message) {
        super(message);
        this.name = 'TomlEditError';
    }
}
function eolOf(text) {
    return text.includes('\r\n') ? '\r\n' : '\n';
}
function stripComment(line) {
    const idx = findTopLevelHash(line);
    if (idx < 0)
        return { body: line.trimEnd(), comment: '' };
    return { body: line.slice(0, idx).trimEnd(), comment: line.slice(idx) };
}
function unescapeBasic(s) {
    let out = '';
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (ch === '\\' && i + 1 < s.length) {
            const next = s[i + 1];
            const map = { '"': '"', '\\': '\\', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
            if (map[next] !== undefined) {
                out += map[next];
                i++;
                continue;
            }
            if (next === 'u' || next === 'U') {
                const width = next === 'u' ? 4 : 8;
                const hex = s.slice(i + 2, i + 2 + width);
                const code = Number.parseInt(hex, 16);
                if (!Number.isNaN(code)) {
                    out += String.fromCodePoint(code);
                    i += 1 + width;
                    continue;
                }
            }
            out += next;
            i++;
            continue;
        }
        out += ch;
    }
    return out;
}
/** 解析点分键路径（支持 "basic" 与 'literal' 引号段）。 */
export function parseKeyPath(raw) {
    const parts = [];
    let cur = '';
    let inBasic = false;
    let inLiteral = false;
    for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];
        if (inBasic) {
            if (ch === '\\' && i + 1 < raw.length) {
                cur += unescapeBasic(raw.slice(i, i + 2));
                i++;
            }
            else if (ch === '"') {
                inBasic = false;
            }
            else {
                cur += ch;
            }
            continue;
        }
        if (inLiteral) {
            if (ch === "'")
                inLiteral = false;
            else
                cur += ch;
            continue;
        }
        if (ch === '"') {
            inBasic = true;
            continue;
        }
        if (ch === "'") {
            inLiteral = true;
            continue;
        }
        if (ch === '.') {
            parts.push(cur.trim());
            cur = '';
            continue;
        }
        cur += ch;
    }
    parts.push(cur.trim());
    return parts;
}
/** 表头行 → { path, isArrayOfTable }；非表头行返回 undefined。 */
function parseHeader(line) {
    const { body } = stripComment(line);
    const trimmed = body.trim();
    if (!trimmed.startsWith('['))
        return undefined;
    if (trimmed.startsWith('[[')) {
        if (!trimmed.endsWith(']]'))
            return undefined;
        return { path: parseKeyPath(trimmed.slice(2, -2)), isArrayOfTable: true };
    }
    if (!trimmed.endsWith(']'))
        return undefined;
    return { path: parseKeyPath(trimmed.slice(1, -1)), isArrayOfTable: false };
}
/** 表内的 `key = value` 行（键为单段；点分键不支持，magpie 不使用）。 */
function parseKeyLine(line) {
    const { body } = stripComment(line);
    if (body.trim() === '' || body.trim().startsWith('['))
        return undefined;
    const m = /^(\s*(?:"(?:[^"\\]|\\.)*"|'[^']*'|[^=\s#][^=]*?)\s*)=(.*)$/.exec(body);
    if (!m)
        return undefined;
    const keyPath = parseKeyPath(m[1]);
    if (keyPath.length !== 1)
        return undefined;
    return { key: keyPath[0], prefix: m[1] };
}
function pathsEqual(a, b) {
    return a.length === b.length && a.every((v, i) => v === b[i]);
}
function startsWithPath(path, prefix) {
    return path.length > prefix.length && prefix.every((v, i) => v === path[i]);
}
function isBareKey(key) {
    return /^[A-Za-z0-9_-]+$/.test(key);
}
export function serializeTomlKey(key) {
    return isBareKey(key) ? key : JSON.stringify(key);
}
/** 序列化 TOML 值：字符串、布尔、数字、扁平对象（内联表）、扁平原语数组。 */
export function serializeTomlValue(value) {
    if (typeof value === 'string')
        return JSON.stringify(value);
    if (typeof value === 'boolean' || typeof value === 'number' || typeof value === 'bigint')
        return String(value);
    if (value === null)
        throw new TomlEditError('TOML 不支持 null');
    if (Array.isArray(value)) {
        if (!value.every((v) => v === null || typeof v !== 'object')) {
            throw new TomlEditError('暂不支持嵌套结构的 TOML 数组');
        }
        return `[${value.map((v) => (v === null ? "''" : serializeTomlValue(v))).join(', ')}]`;
    }
    const entries = Object.entries(value);
    for (const [, v] of entries) {
        if (v === null)
            throw new TomlEditError('TOML 不支持 null');
        if (typeof v === 'object' && !Array.isArray(v)) {
            throw new TomlEditError('暂不支持嵌套超过一层的 TOML 内联表');
        }
    }
    const inline = entries.map(([k, v]) => `${serializeTomlKey(k)} = ${serializeTomlValue(v)}`);
    return `{ ${inline.join(', ')} }`;
}
/** 全文解析（用于读取与校验），返回无 bigint 的表对象。 */
export function parseToml(text) {
    return tomlParse(text);
}
function validateToml(text) {
    try {
        tomlParse(text);
    }
    catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        throw new TomlEditError(`编辑后的 TOML 无效（${message}）：这是内部错误，文件未被修改。`);
    }
}
function scanHeaders(lines) {
    const headers = [];
    for (let i = 0; i < lines.length; i++) {
        const header = parseHeader(lines[i]);
        if (header !== undefined)
            headers.push({ ...header, index: i });
    }
    return headers;
}
function extentEndOf(headers, targetIndex, lineCount) {
    let end = lineCount;
    for (const h of headers) {
        if (h.index > targetIndex && h.index < end)
            end = h.index;
    }
    return end;
}
/** 读取指定表的键值表（不存在返回 undefined）。顶层拷贝为普通对象。 */
export function getTomlTable(text, tablePath) {
    const parsed = parseToml(text);
    let cur = parsed;
    for (const seg of tablePath) {
        if (cur === null || typeof cur !== 'object')
            return undefined;
        cur = cur[seg];
    }
    if (cur === null || typeof cur !== 'object' || Array.isArray(cur))
        return undefined;
    return { ...cur };
}
function joinLines(lines, eol) {
    const body = lines.join(eol);
    return body.endsWith(eol) || body === '' ? body : body + eol;
}
/**
 * 设置指定表中的若干键值（merge 语义：只动列出的键）。
 * tablePath 为空数组 = 根表（文件头部、任何表头之前的区域）。
 * 表不存在时创建表头与键行；键已存在时原位替换值并保留行尾注释。
 */
export function setTomlEntries(text, tablePath, entries) {
    const eol = eolOf(text);
    const lines = text.trim() === '' ? [] : splitLinesKeepEmpty(text, eol);
    const headers = scanHeaders(lines);
    const isRoot = tablePath.length === 0;
    // 目标区域：root = [0, 首个表头)；具名表 = 表头到下一个表头
    let regionStart;
    let regionEnd;
    if (isRoot) {
        regionStart = 0;
        regionEnd = headers.length > 0 ? headers[0].index : lines.length;
    }
    else {
        const target = headers.find((h) => !h.isArrayOfTable && pathsEqual(h.path, tablePath));
        if (target === undefined) {
            // 表不存在：若存在更深的子表头（隐式父表），插到它前面；否则追加到文件末尾
            const deeper = headers.find((h) => startsWithPath(h.path, tablePath));
            const block = [`[${tablePath.map(serializeTomlKey).join('.')}]`];
            for (const [k, v] of Object.entries(entries)) {
                block.push(`${serializeTomlKey(k)} = ${serializeTomlValue(v)}`);
            }
            let nextLines;
            if (deeper !== undefined) {
                nextLines = [...lines.slice(0, deeper.index), ...block, '', ...lines.slice(deeper.index)];
            }
            else {
                const trimmed = [...lines];
                while (trimmed.length > 0 && trimmed[trimmed.length - 1].trim() === '')
                    trimmed.pop();
                nextLines = trimmed.length === 0 ? block : [...trimmed, '', ...block];
            }
            const next = joinLines(nextLines, eol);
            validateToml(next);
            return { text: next, changed: true };
        }
        regionStart = target.index + 1;
        regionEnd = extentEndOf(headers, target.index, lines.length);
    }
    // 收集区域内已有键
    const existing = new Map();
    for (let i = regionStart; i < regionEnd; i++) {
        const key = parseKeyLine(lines[i]);
        if (key !== undefined) {
            existing.set(key.key, { index: i, prefix: key.prefix, comment: stripComment(lines[i]).comment });
        }
    }
    const nextLines = [...lines];
    let changed = false;
    const toInsert = [];
    for (const [key, value] of Object.entries(entries)) {
        const hit = existing.get(key);
        const rendered = serializeTomlValue(value);
        if (hit !== undefined) {
            const comment = hit.comment.trimStart();
            const candidate = `${hit.prefix}= ${rendered}${comment !== '' ? ` ${comment}` : ''}`;
            if (nextLines[hit.index] !== candidate) {
                nextLines[hit.index] = candidate;
                changed = true;
            }
        }
        else {
            toInsert.push(`${serializeTomlKey(key)} = ${rendered}`);
        }
    }
    if (toInsert.length > 0) {
        let insertAt;
        if (isRoot && existing.size === 0) {
            // 根表还没有任何键：键必须位于所有表头之前
            insertAt = regionStart;
        }
        else {
            insertAt = regionStart;
            for (let i = regionStart; i < regionEnd; i++) {
                if (parseKeyLine(nextLines[i]) !== undefined)
                    insertAt = i + 1;
            }
            while (insertAt < regionEnd && nextLines[insertAt].trim() === '')
                insertAt++;
        }
        const at = Math.min(insertAt, regionEnd);
        nextLines.splice(at, 0, ...toInsert);
        // 根表新键后若紧跟表头，补一个空行分隔
        if (isRoot && nextLines[at + toInsert.length] !== undefined && parseHeader(nextLines[at + toInsert.length]) !== undefined) {
            nextLines.splice(at + toInsert.length, 0, '');
        }
        changed = true;
    }
    const next = joinLines(nextLines, eol);
    validateToml(next);
    return { text: next, changed };
}
/**
 * 删除指定表中的键（给定 keys）或整表（省略 keys）。
 * tablePath 为空数组 = 根表：只删列出的键（根表不能整表删除）。
 */
export function removeTomlEntries(text, tablePath, keys) {
    const eol = eolOf(text);
    const lines = text.trim() === '' ? [] : splitLinesKeepEmpty(text, eol);
    const headers = scanHeaders(lines);
    const isRoot = tablePath.length === 0;
    if (!isRoot && keys === undefined)
        return removeTomlTable(text, tablePath);
    if (isRoot && keys === undefined)
        throw new TomlEditError('根表不支持整表删除：请给出要删除的键');
    const regionStart = isRoot ? 0 : (() => {
        const t = headers.find((h) => !h.isArrayOfTable && pathsEqual(h.path, tablePath));
        return t === undefined ? -1 : t.index + 1;
    })();
    if (regionStart < 0)
        return { text, changed: false };
    const regionEnd = isRoot
        ? headers.length > 0 ? headers[0].index : lines.length
        : extentEndOf(headers, regionStart - 1, lines.length);
    const doomed = new Set(keys ?? []);
    const kept = [];
    let changed = false;
    for (let i = 0; i < lines.length; i++) {
        const inRegion = i >= regionStart && i < regionEnd;
        if (inRegion) {
            const key = parseKeyLine(lines[i]);
            if (key !== undefined && doomed.has(key.key)) {
                changed = true;
                continue; // 跳过 = 删除该行
            }
        }
        kept.push(lines[i]);
    }
    if (!changed)
        return { text, changed: false };
    // 清理连续空行
    const cleaned = [];
    for (const line of kept) {
        if (line.trim() === '' && (cleaned.length === 0 || cleaned[cleaned.length - 1].trim() === ''))
            continue;
        cleaned.push(line);
    }
    while (cleaned.length > 0 && cleaned[cleaned.length - 1].trim() === '')
        cleaned.pop();
    const next = cleaned.length === 0 ? '' : joinLines(cleaned, eol);
    validateToml(next === '' ? '' : next);
    return { text: next, changed: true };
}
/** 删除整个表（表头及其键行，到下一个表头为止）；表不存在时原样返回。 */
export function removeTomlTable(text, tablePath) {
    if (text.trim() === '')
        return { text, changed: false };
    const eol = eolOf(text);
    const lines = splitLinesKeepEmpty(text, eol);
    const headers = scanHeaders(lines);
    const target = headers.find((h) => !h.isArrayOfTable && pathsEqual(h.path, tablePath));
    if (target === undefined)
        return { text, changed: false };
    const extentEnd = extentEndOf(headers, target.index, lines.length);
    const nextLines = [...lines.slice(0, target.index), ...lines.slice(extentEnd)];
    // 清理因删除产生的连续空行与首尾空白
    const cleaned = [];
    for (const line of nextLines) {
        if (line.trim() === '' && (cleaned.length === 0 || cleaned[cleaned.length - 1].trim() === ''))
            continue;
        cleaned.push(line);
    }
    while (cleaned.length > 0 && cleaned[cleaned.length - 1].trim() === '')
        cleaned.pop();
    const next = cleaned.length === 0 ? '' : joinLines(cleaned, eol);
    validateToml(next === '' ? '' : next);
    return { text: next, changed: true };
}
function splitLinesKeepEmpty(text, eol) {
    if (eol === '\r\n')
        return text.split('\r\n');
    return text.split('\n');
}
/** 找到顶层 `#`（字符串外）的位置；没有返回 -1。 */
function findTopLevelHash(line) {
    let inBasic = false;
    let inLiteral = false;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (inBasic) {
            if (ch === '\\')
                i++;
            else if (ch === '"')
                inBasic = false;
        }
        else if (inLiteral) {
            if (ch === "'")
                inLiteral = false;
        }
        else if (ch === '"') {
            inBasic = true;
        }
        else if (ch === "'") {
            inLiteral = true;
        }
        else if (ch === '#') {
            return i;
        }
    }
    return -1;
}
