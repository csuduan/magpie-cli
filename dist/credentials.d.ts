import { type MagpieCliConfig, type ResolvedSettings } from './config.js';
export declare function saveKeychain(server: string, key: string): void;
export declare function credentials(env: NodeJS.ProcessEnv, config: MagpieCliConfig, flags?: {
    server?: string;
    key?: string;
}): ResolvedSettings;
