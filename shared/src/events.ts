import type { ApiLogFilter, ClaimId, ClaimStatus, Evidence, Verdict } from './claims.ts';
import type { Mode, Question } from './builder.ts';
import type { StackManifest } from './stack.ts';

export type Actor = 'user' | 'host' | 'builder';

export interface Envelope {
  seq: number;
  ts: string;
  iteration: number;
  actor: Actor;
}

export type DecisionKind = 'requirement' | 'constraint' | 'rejection' | 'assumption';

export interface ClaimRecord {
  id: ClaimId;
  iteration: number;
  text: string;
  verifyHow: string[];
  evidence: Evidence;
  apiLogFilter?: ApiLogFilter;
  supersedes: ClaimId[];
}

export interface TestResult {
  claimId: ClaimId | null;
  file: string;
  title: string;
  status: 'passed' | 'failed' | 'skipped';
  error?: string;
}

export type ServerPorts = Record<string, number>;

/** A program the proposed stack needs that is not on PATH, and how the host would install it. */
export interface MissingTool { cmd: string; why: string; install?: { cmd: string; args: string[] } }

export type EventBody =
  /** `importedFrom`: the GitHub address or folder an imported project's code came from. */
  | { type: 'project_created'; name: string; template: string; importedFrom?: string }
  | { type: 'utterance'; channel: 'text' | 'voice'; text: string }
  | { type: 'question'; runId: string; questions: Question[] }
  | { type: 'answer'; questionId: string; question: string; text: string }
  | { type: 'builder_run'; runId: string; mode: Mode; sessionId?: string;
      status: 'started' | 'ok' | 'timeout' | 'error' | 'recovered'; durationMs?: number; costUsd?: number; error?: string }
  | { type: 'guard_revert'; runId: string; paths: string[] }
  /** inputSeq: the last log seq the builder had seen when this build started; later utterances are still pending. */
  | { type: 'build'; runId: string; summary: string; changedFiles: string[]; commit: string; compileFixAttempts: number; inputSeq: number }
  | { type: 'compile_errors'; runId: string; errors: string }
  | { type: 'claim'; claim: ClaimRecord }
  | { type: 'verification'; claimId: ClaimId; verdict: Verdict }
  | { type: 'claim_status'; claimId: ClaimId; status: ClaimStatus; reason?: string }
  | { type: 'decision'; decisionId: string; text: string; kind: DecisionKind; source: { seq: number };
      status: 'active' | 'revoked'; revokes?: string }
  | { type: 'test_authored'; runId: string; claimId: ClaimId; files: string[]; commit: string }
  | { type: 'test_removed'; claimId: ClaimId; files: string[]; reason: string }
  | { type: 'test_run'; runId?: string; trigger: 'after_authoring' | 'after_build' | 'manual' | 'after_repair';
      results: TestResult[]; error?: string }
  | { type: 'test_repair'; runId: string; claimId: ClaimId; files: string[]; diff: string; accepted?: boolean;
      explanation?: string }
  | { type: 'servers'; live: ServerPorts; test: ServerPorts; action: 'start' | 'restart_api' | 'stop' }
  /** The builder's stack for a new project; nothing in it runs before stack_approved names the same hash. */
  | { type: 'stack_proposed'; runId: string; sessionId?: string; summary: string; manifest: StackManifest; hash: string;
      missing: MissingTool[] }
  | { type: 'stack_approved'; hash: string }
  | { type: 'stack_rejected'; hash: string; comment: string }
  | { type: 'tool_install'; cmd: string; ok: boolean; detail: string }
  | { type: 'note'; text: string };

export type LogEvent = Envelope & EventBody;
export type EventType = EventBody['type'];
