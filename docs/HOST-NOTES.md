# Host notes

Notes for whoever develops the host itself. The user guide is `docs/USER-GUIDE.md`; the project overview is `README.md`; the GitHub Pages homepage is `docs/index.html`.

There is deliberately no `CLAUDE.md` at the repo root: Claude Code discovers `CLAUDE.md` files in parent folders, and every project in `.projects/` lives below this folder.

## Spike results (2026-11-29, Claude Code 2.1.332, Windows 11)

`npm run spike` runs two real headless invocations in a scratch project. All checks passed on the first run.

| Check | Result |
|---|---|
| (a) `structured_output` in the stream-json `result` line | ok |
| (b) PreToolUse hook from `--settings` fires under `--restricted -p`, deny honoured | ok |
| (c) `--permission-mode acceptEdits` writes an allowed file without prompting | ok |
| (d) hook stdin carries `tool_input.file_path` for Write/Edit/Read | ok |
| (e) `--resume <id>` with a different `--json-schema` and `--tools ""` | ok |
| (f) `--append-system-prompt-file` honoured | ok |
| (g) `package.json` and `vite.config.ts` stay untouched (hook denies) | ok |
| (g2) Edit of `contracts/testids.json` allowed | ok |
| (h) runs on the subscription login with no `ANTHROPIC_API_KEY` | ok |
| (i) Read outside the project root denied by the read-only hook | ok |
| (j) Bash is absent under `--restricted` | ok |

Run 1 took 13 s and cost about 0.09 USD of usage; run 2 (resume) took 6 s. No fallbacks were needed.

## stream-json shape observed

- `system/init` carries `session_id`.
- `assistant` lines carry complete content blocks; `tool_use` blocks have `name` and `input.file_path`.
- `stream_event` lines carry `content_block_delta` with `text_delta`, `thinking_delta` or `input_json_delta`.
- `system/hook_started` and `system/hook_response` (with `hook_name` like `PreToolUse:Write`, `stdout` containing the deny JSON) appear with `--include-hook-events`.
- `result/success` carries `is_error`, `total_cost_usd`, `duration_ms`, `session_id`, `result`, `structured_output`.
- Tool paths arrive absolute (Windows backslashes); the hook normalises them.

## Process and runtime gotchas

- **tsx runs the server in a child process.** The pid tsx's launcher returns is not the pid answering `/__tdd/health`. `PrototypeInstance.waitHealthy` remembers the last health pid and waits for any different one, which is how a real restart is detected.
- **Vite 8 refuses a second dev server in the same folder** ("Found another Vite dev process"). The live and test instances share `app/web`, so both start with `--bypass-lock`.
- **A failed `startLive` must stop what it started**, otherwise orphan node processes keep the ports. `startLive` calls `stop()` before rethrowing.
- **The git guard only polices `app/`, `tests/` and `contracts/`.** Everything else (lockfiles, `.tmp/`, `tdd/`) is host-written, and reverting it broke `package-lock.json`. Projects also get a second commit, `iter-0: install dependencies`, so the lockfile is tracked before the first build.
- **Spawn node entry points, never `.cmd` shims**, and kill with tree-kill (`taskkill /T /F`). Git Bash on this machine has no `node` on PATH; use PowerShell for host scripts.
- **Host self-restart.** `server/src/hostRestart.ts` watches `server/src` and `shared/src`. With Auto-restart on (persisted in `<projectsDir>/.host.json`) it stops the prototypes and exits with code 75 once no project is busy (a busy phase, or an orchestrator step queued or running). `scripts/dev.mjs` respawns the API on 75 and sets `TDD_SUPERVISED=1`; without that variable (the smoke test) the watcher is off. The UI refetches state on every websocket reconnect.
- **tsx `-e` does not support top-level await**; put one-off scripts in a `.mts` file.
- **stack.json is read from HEAD, not the working tree.** The write hook only sees the builder's tool calls, and the git guard only runs after a builder run, but the program the builder wrote runs with access to the project folder and could rewrite its own manifest. So `loadStack` reads `git show HEAD:stack.json`, and `Git.commitAll` leaves stack.json out of every commit except the two where the host has just written it (`withStack`: the preset at creation, the stack you approved). A stack.json in the working tree that HEAD doesn't have is refused; with neither, the default preset applies. Editing a project's stack by hand therefore means committing it yourself in the project's repo (and restarting the host, which caches the stack).
- **"Test could not be written" is not a dead end.** In godot_test (a Godot game) all seven fresh tests failed at authoring because the test port didn't report enough state yet. The next build extended the port and six of them passed in the after-build run, but nothing ever moved a claim out of `test_failed_at_authoring`. (The user's "write the tests that could not be written before" became a build, and the build prompt has no way to author tests.) Now every full-suite run moves such a claim to `tested` once all of its results pass, and otherwise records the first failing title as `statusReason` (new on `Claim`, from `claim_status.reason`). The claims history shows that reason with a **Write test again** button, and **Write all N again** when there are several; `POST /api/projects/:name/tests/rewrite` removes the old tests, puts the claims back to `confirmed`, and the next step writes them in one test-author run. Retrying automatically after a build was left out: one test-author run there cost about 2 USD. While the new test is written the claim is `confirmed`, which the user read as "the test is confirmed", so a confirmed claim without tests is labelled "writing test…" (pulsing, from `phase`/`phaseDetail`) or "confirmed, no test yet"; the status value is unchanged.

## Real acceptance run (2026-11-29, default model)

Project `real1`, utterance "A todo list where I can add items and they survive a restart", every claim marked Works, then "Refactor the UI into separate components without changing behaviour".

| Run | Time | Cost (USD) |
|---|---|---|
| build iter-1 (5 claims, no interview) | 28 s | 0.18 |
| test-author C-0001..C-0005 (6 tests, all passed first time) | 32 s | 0.21 |
| build iter-2 refactor (resumed the same session, 1 new claim) | 24 s | 0.29 |
| test-author C-0006 | 19 s | 0.08 |

About 0.76 USD and 2.5 minutes of wall-clock for the whole loop, excluding project creation. The post-refactor suite passed with `git diff -- tests/` empty across the refactor commit; `hook.log` had 33 allows and no denies; no `guard_revert`.

## Testing the host

- `npm run typecheck` checks all workspaces.
- `npm run smoke` drives the host UI with Playwright against the fake builder (`TDD_FAKE_BUILDER=1`) on its own ports (4820/4821, prototypes from 4960) and projects folder (`.tmp/smoke-projects`). It covers USER-GUIDE sections 4-9: create, interview, verify, tests, refactor with an untouched `tests/`, rename with a locator repair. About 1.5 minutes on this machine (first run longer: npm install and Playwright browser download).
- The fake builder's turns are in `server/fixtures/fake-builder/todo/<mode>-<n>/`; its counter is `tdd/fake-turns.json` in the project.

## First real run on a non-web stack (2026-11-30, Python 3.14 + tkinter)

Project `tk-counter`, created with "Let the builder choose": "a small desktop window app in Python with tkinter: a counter with + and − buttons, tests headless".

- **Stack it chose:** plain Python and tkinter, nothing to install. The logic lives in a controller that never imports tkinter, and the window only draws the controller's list of widgets. Tests use unittest through a host-locked `AppDriver` (a test port), and a small runner prints TAP. Preview `window`; `python -m compileall` as the check; locators are module constants with widget ids; `tests/contracts/handles.json` holds the widget ids.
- **Time and cost:** setup 0.70 USD (two calls, 86 s), build 0.14 USD (23 s), tests for 3 claims 0.16 USD (29 s), refactor build 0.24 USD (26 s), test for 1 claim 0.13 USD (42 s). About 1.37 USD for the whole loop.
- **What the trial caught:**
  - The host's full-suite run passed an empty `${files}`. `node --test` then finds tests by itself (so the CLI smoke test passed), but this TAP runner ran none: "0 passed, 0 failed" after a build. The suite now names every test file.
  - The program's `print()` was buffered because the host reads it through a pipe, so the Output panel stayed empty until exit. Verification caught it (claim rejected, next build flushed). The setup prompt now asks for unbuffered output.
  - The refactor build proposed a "behaviour unchanged" claim; the build prompt now says a pure refactor makes no claims.
  - New widget ids never reached `handles.json`. The builder did add them (in the build and in test authoring), but the guard reverted the file both times (`guard_revert` in the log): its append-only check only accepted flat `key: "string"` files, and this contract is nested. Fixed: a contract may now grow at any depth, as long as nothing it had is removed or changed. The new `lint.handlePattern` also makes the host check that every handle a test or locator uses is listed in a contract (test authors get one round to add missing ones; a repair that brings in an unlisted handle is refused).
- **Not covered:** a locator repair (the ids are protected by the contract, so ordinary text changes don't break tests), and a stack whose tools have to be installed.

## Second real run on a non-web stack (2026-11-30, Python 3.14 + Flask + pip)

Project `py-notes`, created with "Let the builder choose": "a small notes web app in Python with Flask … SQLite … Flask and pytest in a project-local virtual environment from a requirements file … pytest, headless, no browser download". Then, in round 2: "Show the note text as Markdown … Use the Python-Markdown package".

- **Stack it chose:** Flask with `sqlite3`. `install` makes `.venv` with the machine's Python and runs `pip install -r requirements.txt` (marker `.venv/Lib/site-packages/flask`). Preview `url`; `compileall` as the check. pytest's fixture starts the real app as its own process (`useTestInstance: false`) and reads pages over HTTP with a small HTML parser (no browser). Locators use `by_testid`, `by_field` and `route`; `contracts/ui.json` is nested (`routes`, `testids`, `fields`), with a `handlePattern` that names a `handle` group. JUnit report.
- **Time and cost:** setup 0.63 USD (two calls, 162 s), build 0.18 USD (30 s), tests for 5 claims 0.39 USD (two calls, 76 s), Markdown build 0.20 USD (33 s), tests for 4 claims 0.26 USD (53 s). About 1.66 USD for the whole loop. Installing (venv + pip) took under a minute.
- **`costUsd` is cumulative per session.** A `--resume` run's `total_cost_usd` includes the runs before it in that session (the resumed setup call wrote 3k cache tokens and 2.6k output, yet reported 0.63 USD against the first call's 0.55). The figures above are differences. Earlier figures for resumed runs (real1's refactor build, tk-counter's second setup call) are probably overstated the same way.
- **What worked:** the install steps; the nested contract grew in all three sections with no `guard_revert` (the fix from the tkinter run holds); every handle a test used was listed; the full suite stayed green after the Markdown build.
- **What the trial caught (fixed):**
  - Setup and stack approval lit **You describe** instead of **Build** (`setting_up` and `awaiting_stack_approval` were in no step), and the bar had no "Your turn" text while the stack card waited.
  - There was no way to restart the program. **Reload prototype** only reloads the page, and the restart button needs a `restartLabel`, which the setup prompt never mentioned. The builder told the user to "press Reload prototype" to check persistence, which checked nothing. Now a single-process stack is always restartable as "Restart program" (`restartableProcess` in `shared/src/stack.ts`; checked in py-notes), the setup prompt asks for a `restartLabel` (not yet seen in a setup run), and the build prompt says what each button does. The claim label is now "Survives a restart".
  - Stack `lint.forbidden` and `lint.required` patterns never had `${claimId}` filled in (only `importAllow`/`importDeny` did), so every `required` rule using it failed, and the fix round couldn't succeed. The file-name rule also insisted on `C-0001`, but Python test modules use `C_0001`. Both are fixed.
  - Told to fix those, the test author "renamed" its files by writing copies (it can't delete). The old files stayed and were committed, so every claim had two test files. The host now removes a claim's files that an earlier answer in the step gave it but the final answer doesn't (claims the final answer leaves out keep theirs), and the prompt says so. In iteration 4 a fix round ran (an import problem in C-0012's test) and the commit had one file per claim, though the author didn't rename anything that time, so the cleanup itself is still untested for real. py-notes keeps its duplicates from before the fix.
  - With `useTestInstance: false` nothing runs on the test ports, so the test author's snapshot was "connection refused". `observe` now starts a short-lived test instance for it. Round 2 got a real snapshot.
  - **Package lists other than npm.** `dependencies.format` was only `npm`, and `DependencySchema` needed an npm `workspace` and an npm-style name, so the builder couldn't add `Markdown`. It asked the user to edit `requirements.txt`, and even then the host didn't reinstall, because the marker existed. In round 2 I added the line, ran pip and committed it by hand (otherwise the guard would have reverted `requirements.txt`, which is in `never`). Now there is a `requirements` format (pip, one requirement per line; `server/src/pipeline/dependencies.ts`). Names are compared as PEP 503 does, and a bare version becomes `==`. `workspace` is optional, names may use any case and extras, and the dependency file is always host-managed for the guard. The setup and build prompts describe it. Iteration 4 ("show when each note was added … use the humanize package"): the builder listed `humanize`, and the host appended `humanize>=4.9,<5`, reran `pip install` and committed it with the build, with no `guard_revert`. (py-notes got `dependencies` added to its `stack.json` by hand, the way a setup run now writes it.)
- **Open:**
  - C-0012's test failed at authoring with WinError 10048 ("only one usage of each socket address"): a port collision in py-notes' pytest fixture, which starts the app on a fixed port. That is the project's harness, not the host; the setup prompt now asks a harness that starts the program itself for a free port on every run (not yet seen in a setup run).
  - **Locator repairs can't happen in such stacks.** Every finder (test id, field name, route) is a contract handle, so tests only break when behaviour changes. That's what "regressed" is for. The repair flow is still covered by `npm run smoke`.
- **Gotcha: Auto-restart picks up half-applied edits.** A host edit used `restartableProcess` a few seconds before its import was added. The watcher restarted the API in between, tsx (which doesn't type-check) loaded the half-edited code, and it threw as soon as a project's preview was built. The exit code wasn't 75, so `dev.mjs` stopped the API and the UI. When an edit to the host spans files or needs new imports, add the imports first, or switch Auto-restart off until `npm run typecheck` passes.
