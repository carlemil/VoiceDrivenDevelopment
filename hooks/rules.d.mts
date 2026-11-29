export interface WritePolicy {
  never: string[];
  allow: Partial<Record<'setup' | 'build' | 'test-author' | 'test-repair', string[]>>;
  hostManaged: string[];
  appendOnly: string[];
}
export interface StackPaths {
  app?: string[]; tests?: string[]; locators?: string[]; contracts?: string[];
  harness?: string[]; never?: string[]; hostManaged?: string[];
}
export declare const NEVER: string[];
export declare const READ_DENY: string[];
export declare function policyFrom(paths: StackPaths): WritePolicy;
export declare function defaultPolicyFor(): WritePolicy;
export declare function setupPolicy(): WritePolicy;
export declare function globToRegExp(glob: string): RegExp;
export declare function matchAny(rel: string, globs: string[]): boolean;
export declare function mayWrite(mode: string, rel: string, policy?: WritePolicy): { ok: true } | { ok: false; reason: string };
