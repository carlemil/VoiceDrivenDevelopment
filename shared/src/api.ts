import type { Claim } from './claims.ts';
import type { Brief, Question } from './builder.ts';
import type { DecisionKind, LogEvent, TestResult } from './events.ts';

export type Phase =
  | 'idle' | 'interviewer_thinking' | 'interview' | 'building' | 'interviewing' | 'compiling' | 'starting' | 'verifying'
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

/** The interview in progress. `waitingFor` says whose move it is. */
export interface Interview {
  topic: string;
  waitingFor: 'interviewer' | 'answer' | 'approval';
  answers: { question: string; text: string; delegated?: boolean }[];
  /** The user asked for the brief instead of more questions. */
  enough: boolean;
  question?: Question;
  brief?: Brief;
  /** What the user wants changed in `brief`; set while the interviewer revises it. */
  feedback?: string;
  /** The interviewer's Claude conversation, to continue it. */
  sessionId?: string;
}

export interface ProjectState {
  name: string;
  iteration: number;
  phase: Phase;
  phaseDetail?: string;
  phaseSince?: string;               // when the current phase started (ISO)
  lastActivity?: ProgressLine;       // the newest thing the builder or host reported doing
  queued: { seq: number; ts: string; text: string }[]; // the queued utterances themselves
  claims: Record<string, Claim>;
  decisions: Record<string, Decision>;
  pendingQuestions: Question[];
  interview?: Interview;
  queuedUtterances: number;          // utterances received but not yet sent to the builder
  lastTestRun?: { ts: string; trigger: string; results: TestResult[]; error?: string };
  pendingRepair?: PendingRepair;
  ports?: { web: number; api: number; testWeb: number; testApi: number };
  lastError?: string;
  /** The phase that was running when the error happened. */
  failedPhase?: Phase;
  transcript: TranscriptEntry[];
}

export interface TranscriptEntry {
  seq: number;
  ts: string;
  who: 'you' | 'builder' | 'host';
  text: string;
  /** Set when you spoke the message instead of typing it. */
  via?: 'voice';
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
  | { kind: 'projects'; projects: ProjectSummary[] }
  | { kind: 'host'; host: HostStatus };

/** The host process itself: whether a newer version of its code is waiting to be started. */
export interface HostStatus {
  startedAt: string;
  /** False when nothing would start the host again (only scripts/dev.mjs does). */
  canRestart: boolean;
  autoRestart: boolean;
  /** Host source files changed since this process started; a restart picks them up. */
  pendingRestart: boolean;
  changedFiles: string[];
  /** Projects in the middle of a step; a restart waits for them. */
  busyProjects: string[];
  /** This computer's address on the local network when live prototypes listen there ("192.168.1.23"). */
  lanAddress?: string;
}

/** Phases in which the host is doing work (as opposed to waiting for the user or idle). */
export const BUSY_PHASES: Phase[] = ['interviewer_thinking', 'building', 'compiling', 'starting', 'authoring_tests', 'running_tests', 'repairing'];

export interface ProgressLine {
  ts: string;
  type: 'text' | 'tool' | 'hook' | 'info' | 'error';
  text: string;
}

export interface VerifyRequest {
  claimId: string;
  verdict: 'works' | 'fails' | 'skipped' | 'deprecated';
  comment?: string;
}
