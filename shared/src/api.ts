import type { Claim } from './claims.ts';
import type { Question } from './builder.ts';
import type { DecisionKind, LogEvent, MissingTool, TestResult } from './events.ts';
import type { StackManifest } from './stack.ts';

export type Phase =
  | 'idle' | 'setting_up' | 'awaiting_stack_approval' | 'building' | 'interviewing' | 'compiling' | 'starting' | 'verifying'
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

/** A stack the builder proposed and you have not decided on yet. */
export interface StackProposal {
  runId: string;
  hash: string;
  summary: string;
  manifest: StackManifest;
  missing: MissingTool[];
}

/** What the Prototype panel shows, resolved by the host from the stack. */
export interface PreviewInfo {
  kind: 'url' | 'window' | 'none';
  url?: string;
  /** Label of the restart button ("API"), when the stack has a restartable process. */
  restartLabel?: string;
  running: boolean;
}

/** What Import project made of the source you typed (GET /api/import/check). */
export interface ImportSourceInfo {
  kind: 'remote' | 'repo' | 'folder';
  /** The address or the full folder path. */
  label: string;
  /** "A repository to clone", "A folder, to copy" … */
  description: string;
  /** The project name it suggests. */
  name: string;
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
  queuedUtterances: number;          // utterances received but not yet sent to the builder
  lastTestRun?: { ts: string; trigger: string; results: TestResult[]; error?: string };
  pendingRepair?: PendingRepair;
  ports?: Record<string, number>;
  /** The stack's name; "web preset" for older projects. */
  stackName?: string;
  /** Set for a project whose stack the builder chooses, until you approve one. */
  needsStack?: boolean;
  /** Where an imported project's code came from (a GitHub address or a folder). */
  importedFrom?: string;
  stackProposal?: StackProposal;
  preview?: PreviewInfo;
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
  | { kind: 'output'; project: string; line: OutputLine }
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
}

/** Phases in which the host is doing work (as opposed to waiting for the user or idle). */
export const BUSY_PHASES: Phase[] = ['setting_up', 'building', 'compiling', 'starting', 'authoring_tests', 'running_tests', 'repairing'];

/** One line a program of the live instance printed. */
export interface OutputLine { ts: string; proc: string; text: string }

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
