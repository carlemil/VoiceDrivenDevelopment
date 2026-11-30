import { z } from 'zod';

/**
 * How the host works with one project, whatever its tech stack: which commands install, check, run and
 * test it, which files each builder mode may write, and how tests are linted. The host knows nothing
 * about any stack beyond this file. Strings may use placeholders:
 *   ${port.<name>}  a port of the instance the command belongs to (live or test)
 *   ${dataDir}      that instance's data folder (absolute)
 *   ${instance}     "live" or "test"
 *   ${testOnly:v}   v in the test instance, empty in the live one (an env value that comes out empty is not set)
 *   ${files}        (test command only, as a whole argument) the test files to run; dropped when running all
 *   ${claimId}      (lint patterns, locator path) the claim being checked
 */

/** One program run by the host. Never through a shell; `cmd` "node" and "npm" use the host's own Node. */
export const CommandSchema = z.object({
  cmd: z.string().min(1),
  args: z.array(z.string()).default([]),
  /** Folder to run in, relative to the project (default: the project folder). */
  cwd: z.string().optional(),
  env: z.record(z.string(), z.string()).optional(),
  /** Shown in the Builder log. */
  label: z.string().optional(),
  timeoutMs: z.number().int().positive().optional(),
});
export type StackCommand = z.infer<typeof CommandSchema>;

export const ReadySchema = z.union([
  /** Polls the URL until it answers 2xx; with pidField, until the JSON body reports a new process id. */
  z.object({ http: z.string(), pidField: z.string().optional() }),
  /** Waits until something listens on this named port. */
  z.object({ port: z.string() }),
  /** Waits for a matching line of output (regular expression). */
  z.object({ logLine: z.string() }),
  z.object({ delayMs: z.number().int().nonnegative() }),
]);
export type Ready = z.infer<typeof ReadySchema>;

export const ProcessSchema = CommandSchema.extend({
  /** Short id, e.g. "api". */
  id: z.string().regex(/^[a-z][a-z0-9-]*$/),
  ready: ReadySchema.optional(),
  /** Gives the user a "Restart <restartLabel>" button that restarts only this process. */
  restartLabel: z.string().optional(),
  /** Start it again whenever it exits on its own, in the test instance (tests can restart it that way). */
  respawnInTest: z.boolean().optional(),
  /** Output lines starting with this prefix are HTTP log entries (JSON) for the API log panel. */
  apiLogPrefix: z.string().optional(),
});
export type StackProcess = z.infer<typeof ProcessSchema>;

/**
 * The process the user's "Restart <label>" button restarts: the one with a restartLabel, else the only process
 * (labelled "program"), so a one-process stack can always be restarted to check that data survives.
 */
export function restartableProcess(processes: StackProcess[]): { def: StackProcess; label: string } | undefined {
  const labelled = processes.find(p => p.restartLabel);
  if (labelled) return { def: labelled, label: labelled.restartLabel! };
  return processes.length === 1 ? { def: processes[0], label: 'program' } : undefined;
}

export const PreviewSchema = z.union([
  /** Shown in an iframe; the URL may use ${port.<name>}. */
  z.object({ kind: z.literal('url'), url: z.string() }),
  /** The program opens its own window on your desktop. */
  z.object({ kind: z.literal('window') }),
  /** Nothing to look at; its output is shown instead. */
  z.object({ kind: z.literal('none') }),
]);
export type Preview = z.infer<typeof PreviewSchema>;

export const TestReportSchema = z.object({
  format: z.enum(['playwright-json', 'junit', 'tap']),
  /** Report file, relative to the project; for "tap" the command's output is read when absent. */
  file: z.string().optional(),
  /** Prefix that turns the file names in the report into project-relative paths. */
  pathPrefix: z.string().optional(),
});

export const LintRuleSchema = z.object({
  /** Regular expression. */
  pattern: z.string(),
  why: z.string(),
  /** Which files it applies to (default: both). */
  in: z.enum(['spec', 'locator', 'all']).optional(),
  /** Only for claims with this evidence kind. */
  evidence: z.string().optional(),
});

export const StackManifestSchema = z.object({
  /** e.g. "Web: Vite + React + Express". */
  name: z.string(),
  /** Where the starting files come from, relative to the host (presets only). */
  template: z.string().optional(),
  /**
   * Programs that must be on this machine. Only looked up on PATH before you approve. A missing one with an
   * `install` command (e.g. winget) is installed by the host after you approve the stack.
   */
  requires: z.array(z.object({ cmd: z.string(), why: z.string(), install: CommandSchema.optional() })).default([]),
  /** Named ports, given out per instance (live and test). */
  ports: z.array(z.string().regex(/^[a-z][a-z0-9-]*$/)).default([]),
  install: z.object({
    steps: z.array(CommandSchema).default([]),
    /** Installed when this path exists; a project without it is installed on open. */
    marker: z.string().optional(),
    /** Run once per host process, after the first install (e.g. a browser download). */
    once: z.array(CommandSchema).default([]),
  }).default({ steps: [], once: [] }),
  /** Package list the builder may extend through its answer; the host edits the file and installs. */
  /**
   * npm: a package.json (dependencies / devDependencies). requirements: one requirement per line, as pip's
   * requirements.txt. The host owns the file (the guard never reverts its edits) and runs install.steps after adding.
   */
  dependencies: z.object({ format: z.enum(['npm', 'requirements']), file: z.string() }).optional(),
  /** Compile or static checks after every build; their output goes back to the builder. */
  check: z.array(CommandSchema).default([]),
  /** Same, over the tests after they are written. */
  checkTests: z.array(CommandSchema).default([]),
  /** What the compile step is called in messages to the builder ("the TypeScript compiler"). */
  checkName: z.string().default('the build check'),
  /** Started in this order for the live instance and, separately, for the test instance. */
  processes: z.array(ProcessSchema).default([]),
  preview: PreviewSchema.default({ kind: 'none' }),
  test: z.object({
    /** Globs of the test files, one or more per claim. */
    files: z.array(z.string()),
    command: CommandSchema,
    report: TestReportSchema,
    /** Run against a separate running test instance (default true when there are processes). */
    useTestInstance: z.boolean().optional(),
  }),
  /** Prints a text picture of the running test instance (an ARIA snapshot, a UI dump, a state dump). */
  observe: CommandSchema.extend({ title: z.string().default('Snapshot of the running program') }).optional(),
  paths: z.object({
    /** Build mode may write these. */
    app: z.array(z.string()),
    /** Test-author mode may write these (one spec per claim). */
    tests: z.array(z.string()),
    /** Locator modules: test-author and test-repair may write these. */
    locators: z.array(z.string()).default([]),
    /** Where a claim's locator module lives (may use ${claimId}). */
    locatorFile: z.string().optional(),
    /** Append-only JSON objects of stable handles (test ids, state keys); build and test-author may add. */
    contracts: z.array(z.string()).default([]),
    /** Host-locked files the tests and the program rely on; nobody may change them. */
    harness: z.array(z.string()).default([]),
    /** Never written by the builder (tool configs, installed packages, …). */
    never: z.array(z.string()).default([]),
    /** Changed by the host itself (package lists, lock files); the git check leaves them alone. */
    hostManaged: z.array(z.string()).default([]),
  }),
  lint: z.object({
    /** Finds test titles; the named group "title" must start with [C-id]. */
    titlePattern: z.string().optional(),
    /** Finds imports; the first non-empty group is the imported path. */
    importPattern: z.string().optional(),
    /** Imports must match one of these (may use ${claimId}). */
    importAllow: z.array(z.string()).default([]),
    /** Imports matching these are always refused. */
    importDeny: z.array(z.string()).default([]),
    /**
     * Finds the stable handles a test or locator uses (test ids, widget ids, state keys); the named group "handle"
     * (or the first non-empty group) must be listed in a contract file, as a key at any depth or a string value.
     */
    handlePattern: z.string().optional(),
    forbidden: z.array(LintRuleSchema).default([]),
    required: z.array(LintRuleSchema).default([]),
  }).default({ importAllow: [], importDeny: [], forbidden: [], required: [] }),
  /** Extra verify step the host appends to claims of an evidence kind. */
  verifySteps: z.record(z.string(), z.string()).default({}),
  /** Build output and caches (gitignore patterns); the host adds them to .gitignore and the git check skips them. */
  ignore: z.array(z.string()).default([]),
  /**
   * Conventions for the builder, added to its instructions for this project: how the code is laid out (build),
   * how tests reach the program through its public surface (tests), and how locators are repaired (repair).
   */
  notes: z.object({
    build: z.string().optional(),
    tests: z.string().optional(),
    repair: z.string().optional(),
  }).default({}),
});
export type StackManifest = z.infer<typeof StackManifestSchema>;
export type StackManifestInput = z.input<typeof StackManifestSchema>;

/** Key under which a port of the test instance is kept beside the live ones ("web" → "testWeb"). */
export const testPortKey = (name: string) => `test${name[0].toUpperCase()}${name.slice(1)}`;
