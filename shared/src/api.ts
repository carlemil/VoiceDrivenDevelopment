import type { Claim } from './claims.ts';
import type { Question } from './builder.ts';
import type { DecisionKind, LogEvent, TestResult } from './events.ts';

export type Phase =
  | 'idle' | 'building' | 'interviewing' | 'compiling' | 'starting' | 'verifying'
  | 'authoring_tests' | 'running_tests' | 'repairing' | 'awaiting_repair_review' | 'error';

export interface Decision {
  id: string;
  text: string;
  kind: DecisionKind;
  status: 'active' | 'revoked';
  sourceSeq: number;
  iteration: number;
}

export interface PendingRepair {
  claimId: string;
  runId: string;
  files: string[];
  diff: string;
  explanation?: string;
}

export interface ProjectState {
  name: string;
  iteration: number;
  phase: Phase;
  phaseDetail?: string;
  claims: Record<string, Claim>;
  decisions: Record<string, Decision>;
  pendingQuestions: Question[];
  queuedUtterances: number;          // utterances received but not yet sent to the builder
  lastTestRun?: { ts: string; trigger: string; results: TestResult[]; error?: string };
  pendingRepair?: PendingRepair;
  ports?: { web: number; api: number; testWeb: number; testApi: number };
  lastError?: string;
  transcript: TranscriptEntry[];
}

export interface TranscriptEntry {
  seq: number;
  ts: string;
  who: 'you' | 'builder' | 'host';
  text: string;
}

export interface ProjectSummary { name: string; iteration: number; phase: Phase }

export interface ApiLogEntry {
  ts: string;
  reqId: string;
  method: string;
  path: string;
  status: number;
  ms: number;
  reqBody?: unknown;
  resBody?: unknown;
}

/** Messages pushed from host to UI over the websocket. */
export type WsMessage =
  | { kind: 'state'; project: string; state: ProjectState }
  | { kind: 'event'; project: string; event: LogEvent }
  | { kind: 'progress'; project: string; runId: string; line: ProgressLine }
  | { kind: 'api_log'; project: string; entry: ApiLogEntry }
  | { kind: 'reload'; project: string }
  | { kind: 'projects'; projects: ProjectSummary[] };

export interface ProgressLine {
  ts: string;
  type: 'text' | 'tool' | 'hook' | 'info' | 'error';
  text: string;
}

export interface VerifyRequest {
  claimId: string;
  verdict: 'works' | 'fails' | 'skipped';
  comment?: string;
}
