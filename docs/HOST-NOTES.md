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
