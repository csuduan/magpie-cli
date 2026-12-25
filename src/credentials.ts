import { spawnSync } from 'node:child_process';
import { sha256 } from './canon.js';
import { normalizeServer, resolveSettings, type MagpieCliConfig, type ResolvedSettings } from './config.js';
import { CliError } from './ui.js';

const security = '/usr/bin/security';
const service = 'magpie-cli.gateway';
function keychain(server: string, key?: string): string {
  if (process.platform !== 'darwin') throw new CliError('该凭据存储于 macOS 钥匙串，请重新设置网关。');
  const account = sha256(normalizeServer(server));
  if (key !== undefined) {
    // Only fixed strings and hex go to security's interpreter. No secrets in argv or error messages.
    const input = `add-generic-password -U -a ${account} -s ${service} -X ${Buffer.from(key).toString('hex')}\n`;
    const result = spawnSync(security, ['-i'], { input, timeout: 30000 });
    if (result.status !== 0) throw new CliError('钥匙串保存失败。');
  }
  const result = spawnSync(security, ['find-generic-password', '-a', account, '-s', service, '-w'], {
    encoding: 'utf8',
    timeout: 30000,
  });
  const value = result.stdout?.trim();
  if (result.status !== 0 || !value || (key !== undefined && value !== key))
    throw new CliError('无法验证钥匙串凭据，请重新设置网关。');
  return value;
}
export function saveKeychain(server: string, key: string) {
  keychain(server, key);
}

export function credentials(
  env: NodeJS.ProcessEnv,
  config: MagpieCliConfig,
  flags: { server?: string; key?: string } = {},
): ResolvedSettings {
  if (
    config.keychain &&
    config.server &&
    !flags.key &&
    !env.MAGPIE_GATEWAY_KEY?.trim() &&
    normalizeServer(flags.server ?? env.MAGPIE_SERVER ?? config.server) === normalizeServer(config.server)
  ) {
    return { ...resolveSettings(flags, { ...config, key: keychain(config.server) }, env), keySource: 'keychain' };
  }
  return resolveSettings(flags, config, env);
}
