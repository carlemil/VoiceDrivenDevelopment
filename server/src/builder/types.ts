import type { Mode } from '@tdd/shared';

export interface RunRequest {
  runId: string;
  mode: Mode;
  projectDir: string;
  prompt: string;
  /** JSON schema for the structured answer. */
  schema: object;
  /** Continue this builder conversation instead of starting a new one. */
  resumeSessionId?: string;
  /** Start a new conversation with this id. */
  newSessionId?: string;
  /** Comma-separated tool list; "" disables all tools. */
  tools: string;
  timeoutMs: number;
  /** Claim ids the run is about (used by the fake builder to pick files). */
  claimIds?: string[];
  onProgress: (type: 'text' | 'tool' | 'hook' | 'info' | 'error', text: string) => void;
}

export interface RunResult {
  runId: string;
  status: 'ok' | 'timeout' | 'error';
  sessionId?: string;
  costUsd?: number;
  durationMs: number;
  /** Parsed structured answer, if one was found. */
  structured?: unknown;
  resultText?: string;
  error?: string;
}

export interface BuilderRunner {
  run(req: RunRequest): Promise<RunResult>;
}
