import { emitKeypressEvents } from 'node:readline';
import { stdin, stdout } from 'node:process';
import { VERSION } from './version.js';
export class ExitMenu extends Error {
}
// Never interpret user files or model names as terminal escape sequences.
function clean(text) {
    return text.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ');
}
export class Terminal {
    originalRaw = stdin.isRaw;
    color = !process.env.NO_COLOR && process.env.TERM !== 'dumb';
    paint(s, code) {
        return this.color ? `\x1b[${code}m${s}\x1b[0m` : s;
    }
    get rows() {
        return Math.max(3, (stdout.rows || 24) - 7);
    }
    queue = [];
    waiting;
    receive = (str, key) => {
        const k = { ...key, sequence: str };
        if (this.waiting) {
            const resolve = this.waiting;
            this.waiting = undefined;
            resolve(k);
        }
        else if (this.queue.length < 4096)
            this.queue.push(k);
    };
    start() {
        emitKeypressEvents(stdin);
        stdin.on('keypress', this.receive);
        stdin.setRawMode(true);
        stdin.resume();
        stdout.write('\x1b[?1049h\x1b[?25l');
    }
    stop() {
        stdin.off('keypress', this.receive);
        stdin.setRawMode(this.originalRaw);
        stdin.pause();
        stdout.write('\x1b[?25h\x1b[?1049l');
    }
    async key() {
        const k = this.queue.shift() ??
            (await new Promise((resolve) => {
                this.waiting = resolve;
            }));
        if (k.ctrl && (k.name === 'c' || k.name === 'd'))
            throw new ExitMenu();
        return k;
    }
    screen(title, lines, footer) {
        stdout.write([
            '\x1b[H\x1b[2J' + this.paint(`  MAGPIE  ${VERSION}  /  ${clean(title)}`, '1;36'),
            '',
            ...lines,
            '',
            this.paint('  ' + footer, '2'),
        ].join('\n'));
    }
    busy(message) {
        this.screen(message, ['  正在处理…'], '');
    }
    async message(title, lines) {
        // Model lists and nested provider deltas can span many terminal rows.
        const width = Math.max(10, (stdout.columns || 80) - 4);
        lines = lines.flatMap((line) => {
            const rows = [];
            let row = '', used = 0;
            for (const character of clean(line)) {
                const size = character.charCodeAt(0) > 127 ? 2 : 1;
                if (used + size > width) {
                    rows.push(row);
                    row = '';
                    used = 0;
                }
                row += character;
                used += size;
            }
            return [...rows, row];
        });
        let offset = 0;
        while (true) {
            this.screen(title, lines.slice(offset, offset + this.rows).map((s) => '  ' + clean(s)), `${lines.length > this.rows ? '↑↓ 滚动   ' : ''}Enter / Esc 返回`);
            const k = await this.key();
            if (k.name === 'up')
                offset = Math.max(0, offset - 1);
            else if (k.name === 'down')
                offset = Math.max(0, Math.min(lines.length - this.rows, offset + 1));
            else if (['return', 'enter', 'escape', 'q'].includes(k.name ?? ''))
                return;
        }
    }
    async input(title, label, initial = '', secret = false) {
        let value = initial;
        for (;;) {
            this.screen(title, [`  ${clean(label)}`, '', `  › ${secret ? '•'.repeat(Math.min(24, value.length)) : clean(value)}▏`], 'Enter 确认   Ctrl+U 清空   Esc 取消');
            const k = await this.key();
            if (k.name === 'escape')
                return undefined;
            if (k.name === 'return' || k.name === 'enter')
                return value.trim();
            if (k.name === 'backspace')
                value = Array.from(value).slice(0, -1).join('');
            else if (k.ctrl && k.name === 'u')
                value = '';
            else if (k.sequence && !k.ctrl && !k.meta && !/[\x00-\x1f\x7f]/.test(k.sequence))
                value += k.sequence;
        }
    }
    async choose(title, choices, context = [], options = {}) {
        let index = Math.max(0, choices.findIndex((c) => c.id === options.initial));
        let query = '';
        for (;;) {
            const filtered = choices.filter((c) => c.label.toLowerCase().includes(query.toLowerCase()));
            const header = context.map((s) => this.paint('  ' + clean(s), '2'));
            if (options.search)
                header.push(`  搜索：${clean(query)}▏   ${filtered.length}/${choices.length}${options.checked ? `  已选 ${options.checked.size}` : ''}`);
            const count = Math.max(2, this.rows - header.length);
            const offset = Math.max(0, Math.min(index - Math.floor(count / 2), filtered.length - count));
            const body = filtered.slice(offset, offset + count).map((c, i) => {
                const mark = options.checked ? (options.checked.has(c.id) ? '[✓] ' : '[ ] ') : '';
                const text = mark + clean(c.label);
                return i + offset === index ? this.paint(`  ❯ ${text}`, '1;36') : `    ${text}`;
            });
            this.screen(title, [...header, '', ...body, ...(filtered.length ? [] : ['    没有匹配项'])], `↑↓ 选择   ${options.checked ? '空格勾选   ' : ''}Enter ${options.checked ? '完成' : '确认'}   Esc 返回${options.search ? '   输入搜索' : '   q 退出'}`);
            const k = await this.key();
            if (!options.search && k.name === 'q')
                throw new ExitMenu();
            if (k.name === 'escape')
                return undefined;
            if (k.name === 'return' || k.name === 'enter') {
                if (options.checked)
                    return 'done';
                if (filtered[index])
                    return filtered[index].id;
            }
            else if (k.name === 'space' && options.checked && filtered[index]) {
                const id = filtered[index].id;
                if (options.checked.has(id))
                    options.checked.delete(id);
                else
                    options.checked.add(id);
            }
            else if (k.name === 'up' || k.name === 'down') {
                const n = filtered.length || 1;
                index = (index + (k.name === 'up' ? n - 1 : 1)) % n;
            }
            else if (options.search && k.name === 'backspace') {
                query = Array.from(query).slice(0, -1).join('');
                index = 0;
            }
            else if (options.search && k.sequence && !k.ctrl && !k.meta && !/[\x00-\x1f\x7f]/.test(k.sequence)) {
                query += k.sequence;
                index = 0;
            }
        }
    }
}
