export declare class ExitMenu extends Error {
}
export interface Choice {
    id: string;
    label: string;
}
export declare class Terminal {
    private originalRaw;
    private color;
    private paint;
    private get rows();
    private queue;
    private waiting?;
    private receive;
    start(): void;
    stop(): void;
    private key;
    private screen;
    busy(message: string): void;
    message(title: string, lines: string[]): Promise<void>;
    input(title: string, label: string, initial?: string, secret?: boolean): Promise<string | undefined>;
    choose(title: string, choices: Choice[], context?: string[], options?: {
        search?: boolean;
        initial?: string;
        checked?: Set<string>;
    }): Promise<string | undefined>;
}
