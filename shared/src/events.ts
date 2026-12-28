import type { ApiLogFilter, ClaimId, ClaimStatus, Evidence, Verdict } from './claims.ts';
import type { Brief, Mode, Question } from './builder.ts';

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

export interface ServerPorts { web: number; api: number }

export type EventBody =
  | { type: 'project_created'; name: string; template: string }
  | { type: 'utterance'; channel: 'text' | 'voice'; text: string }
  | { type: 'question'; runId: string; questions: Question[] }
  | { type: 'answer'; questionId: string; question: string; text: string }
  /** An interview about a topic, before anything is built. Only one is open at a time. */
  | { type: 'interview_started'; channel: 'text' | 'voice'; topic: string }
  | { type: 'interview_question'; runId: string; sessionId?: string; question: Question }
  | { type: 'interview_answer'; questionId: string; question: string; text: string; delegated?: boolean }
  /** The user has answered enough questions: the brief comes next. */
  | { type: 'interview_enough' }
  | { type: 'interview_brief'; runId: string; sessionId?: string; brief: Brief }
  | { type: 'interview_feedback'; text: string }
  | { type: 'interview_ended'; outcome: 'approved' | 'cancelled' }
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
  | { type: 'note'; text: string };

export type LogEvent = Envelope & EventBody;
export type EventType = EventBody['type'];
