import { listBackups } from '../backup.js';
import { cliHome } from '../config.js';
import { displayPath } from '../fsx.js';
import { readState } from '../state.js';
import { say } from '../ui.js';
import { runStatus } from './status.js';
export async function runDoctor(env, args) {
    const result = await runStatus(env, args, true);
    const { state } = await readState(env);
    const backups = await listBackups(env);
    say(`${displayPath(cliHome(env))}：${Object.keys(state.entries).length} 条托管记录，${backups.length} 份备份。`);
    return result;
}
