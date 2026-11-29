export declare const NEVER: string[];
export declare const ALLOW: Record<'build' | 'test-author' | 'test-repair', string[]>;
export declare const BUILD_DENY: string[];
export declare const READ_DENY: string[];
export declare function globToRegExp(glob: string): RegExp;
export declare function matchAny(rel: string, globs: string[]): boolean;
export declare function mayWrite(mode: string, rel: string): { ok: true } | { ok: false; reason: string };
