# VoiceDrivenDevelopment

**Describe software in plain words. Get a working prototype. Check every claim the builder makes. Every claim you confirm becomes a test that keeps guarding it.**

VoiceDrivenDevelopment is a local web app that sits between you and an AI builder ([Claude Code](https://claude.com/claude-code), run headless on your own login). You say what you want, the builder writes a working prototype and shows it to you, and then it has to prove itself: it lists what it claims to have built, and it gets no further instructions until you have checked each claim.

[Homepage](https://carlemil.github.io/VoiceDrivenDevelopment/) · [User guide](docs/USER-GUIDE.md) · [Host notes](docs/HOST-NOTES.md)

![The VoiceDrivenDevelopment UI: a one-line status bar and a step rail on top, the conversation on the left, a live notes web app (Python + Flask) in the middle, and its tested claims on the right](docs/assets/screenshot.png)

## Why

AI builders are fast, and they are confident. "Done, it now saves your todos" is easy to write and easy to believe. VoiceDrivenDevelopment makes that claim something you check, not something you take on trust, and keeps checking it after every later change:

- **Claims, not summaries.** After each build the builder must list concrete, observable behaviours ("Pressing Add with an empty box shows *Please enter a todo title.*"), each with a few steps you can follow to check it.
- **A verification gate.** Mark each claim *Works*, *Fails* (with a comment), *Skip*, or *Outdated by my messages* when something you said since makes it moot. Until every claim has a verdict, new requests are queued and not built.
- **Confirmed claims become tests.** Every claim you confirm gets a test, written against what the program shows (in a web app: roles, labels and text), not against the code. Tests run after every build.
- **Not tied to one tech stack.** How a project is installed, checked, run and tested is data in its `stack.json`, not code in the host. The web stack is one preset; see [Any tech stack](#any-tech-stack).
- **Refactor-tolerant by design.** Tests find elements the way a person would, so restructuring the code leaves them green. When a mere rename breaks one, the builder may only fix *how the test finds the element*, never what it asserts, and you review that change.
- **The backend stays visible.** The prototype runs for real, with real storage. The web preset's API log shows every request and response, and a restart button in the cogwheel **Settings** menu (**Restart API**, **Restart program**, …) lets you check that data really survives a restart.
- **You always know where it stands.** One line at the top says what is happening right now and for how long, and a thin step rail under it shows where the round is: done steps green, the current one blue and pulsing while the builder works, amber when it is your turn, red on a failure. Nothing blocks you: keep typing and testing while it works, and your messages queue up.
- **Your layout.** Resize the columns and panels, drag panels to any place in any column, and fold Claims, Tests, Decisions and the logs with their chevrons (they reopen by themselves when something needs you). The page remembers it; **Reset layout** in the Settings menu puts it back. The same menu switches, creates, imports and deletes projects.
- **Nothing is forgotten.** Every message, answer, verdict and decision goes into an append-only log and a readable `DECISIONS.md`. The builder is reminded of all of it on every build. Rejected approaches stay rejected.

## How a round works

```
 you say what you want
        │
        ▼
 builder asks (at most 3 questions) ──► your answers become requirements
        │
        ▼
 builder builds the prototype, the host checks it and runs every existing test
        │
        ▼
 builder lists its claims ──► you check each one: Works / Fails + comment / Skip
        │
        ▼
 the host has tests written for the confirmed claims, runs them, commits
        │
        └──► next request
```

If a later build breaks a confirmed behaviour, the test catches it. If the builder meant to change it, it must say which claim the new one replaces, and the old test is removed only after you confirm the replacement.

## What you get per project

Each project lives in `.projects/<name>/`, with its own git repository and one commit per step:

| Path | What it is |
|---|---|
| `stack.json` | How this project is installed, checked, run and tested (optional; see below) |
| `app/web` | Web preset: the frontend, Vite + React + TypeScript |
| `app/api` | Web preset: the backend, Express + TypeScript, with JSON-file storage |
| `tests/` | One test per confirmed claim, plus their locators (Playwright in the web preset) |
| `tdd/log.jsonl` | The complete, append-only record of the conversation and every decision |
| `tdd/DECISIONS.md` | A readable summary: requirements, assumptions, rejections, confirmed behaviours |

## Any tech stack

The host knows nothing about any particular stack. Everything stack-specific lives in one file, the project's **stack manifest** (`stack.json`):

- **Commands:** which commands install dependencies, check the code (compile, lint), start the program and run the tests. Each is a plain program with arguments, run by the host without a shell.
- **Readiness:** how to tell that the program is up: an HTTP answer, an open port, a line of output or a delay.
- **Preview:** what you look at: a URL shown in the Prototype panel, a window of its own, or nothing but its output.
- **Tests:** where the tests live and which report they write (Playwright JSON, JUnit XML or TAP). Almost every test runner can write JUnit or TAP.
- **File rules:** which files the builder may write when building, when writing tests and when repairing them. The PreToolUse hook and the git check both use these lists.
- **Test rules:** the stack's own rules for refactor-tolerant tests, on top of the generic ones (one test file per claim, the claim id in the test's name, no reaching into the program's source).

The web stack (Vite + React, Express, Playwright) is now just a preset, [`presets/web-react-express/stack.json`](presets/web-react-express/stack.json). A project without a `stack.json` uses it, so existing projects work as before.

**The builder chooses the stack.** Every project you create starts empty, and your first message starts a setup round: the builder picks the stack (a Godot game, a Rust or Java program, an Android app, a command-line tool), writes the skeleton, a test harness and one trivial test, and proposes a manifest.

**Import existing code.** **Import project…** clones a repository (GitHub, any https or git@ address, or a git repository on this computer) or copies a folder. The setup round then works out the stack the code already uses instead of choosing one, keeps the program as it is and adds only the harness and a first test. The project's own `CLAUDE.md` and `.gitignore` are kept and extended, and a `stack.json` it brings becomes `stack.imported.json`, so nothing unapproved runs.

- The host checks the manifest first (every placeholder resolves, every path stays inside the project, a web preview is on 127.0.0.1) and sends problems back to the builder in the same round.
- The **Proposed stack** card shows every command it will run, with its arguments, folder and environment, and every program it needs, marking the ones not found on PATH. Nothing runs until you press **Approve stack**. **Reject…** sends your comment back to the builder, which proposes again.
- A missing program with an install command (for example `winget install …`) is installed after you approve. The host then looks it up again on the refreshed PATH rather than trusting the installer; if it is still missing, install it yourself and press **Retry**.
- What you approved is exactly what runs: the approval names the proposal's hash, and the host writes `stack.json` itself. It reads the file from the last commit only, and its own commits never include a changed `stack.json`, so neither the builder nor the program it wrote can change the stack.
- A program that opens its own window gets **Run** and **Stop** buttons; one without a web page shows its output in the Prototype panel.

![A desktop project (Python + tkinter): Stop and the program's output in the Prototype panel, a failed claim with the user's comment, the tested claims, passing tests and the decisions on the right](docs/assets/screenshot-desktop.png)

Tests work the same way on every stack: the stack's test runner writes a JUnit XML or TAP report, and each result is matched to its claim by the `[C-0001]` at the start of the test's name. One test file per claim, tests that never name the program's own files, locator files that are the only thing a repair may change, an append-only contract of stable handles (with `lint.handlePattern`, every handle a test uses must be listed there) and a harness that is locked after setup are checked by the host for any language. `npm run smoke` covers this with a Node command-line stack as well as the web preset. Real runs on non-web stacks (Python + tkinter, Python + Flask + pip) are written up in [docs/HOST-NOTES.md](docs/HOST-NOTES.md).

## Quick start

You need Windows 11, Node.js 22+, git, and Claude Code installed and signed in.

```powershell
git clone https://github.com/carlemil/VoiceDrivenDevelopment.git
cd VoiceDrivenDevelopment
npm install
npm run dev
```

Open <http://127.0.0.1:4801>, create a project (or import one), and type what you want to build. To try the whole flow without using any Claude usage, start a scripted demo builder instead:

```powershell
$env:TDD_FAKE_BUILDER='1'; npm run dev
```

The [user guide](docs/USER-GUIDE.md) explains every panel and button, how to check backend claims, what happens when a test needs repair, and troubleshooting.

## How the builder is kept in its lane

- The builder has **no shell**. It can only read and edit files. The host runs the install, check and test commands from the stack manifest itself.
- A **PreToolUse hook** confines every file access to the project folder, and to the files the current step is allowed to touch, as listed in the stack manifest. When building, it may not touch tests. When writing tests, it may not touch the app. When repairing a test, it may only touch locator files. The manifest itself, the test harness and the project log are never writable.
- After each run a **git check** undoes any change outside those rules.
- Tests run against a **separate copy** of the prototype, so the data you are checking in the browser is never wiped.

This is confinement, not a sandbox. The prototype's code runs as you on your own machine, and everything binds to `127.0.0.1`.

## Cost

Each build, test-writing or repair step is one headless Claude Code run on your own subscription, capped per run (default 5 USD, `TDD_MAX_BUDGET_USD`). As a reference, a first todo-list build plus its tests, followed by a refactor plus its tests, took about 2.5 minutes and about 0.75 USD of usage.

## Project layout

| Folder | Contents |
|---|---|
| `server/` | Host API (Fastify): project manager, orchestrator, Claude Code runner, test runner, fake builder |
| `web/` | Host UI (Vite + React) |
| `shared/` | Shared zod schemas and types |
| `hooks/` | The PreToolUse guard hook |
| `prompts/` | System prompts for the setup, build, test-author, test-repair and summarize steps |
| `presets/` | Stack manifests that are ready to use (today: `web-react-express`) |
| `templates/prototype/` | The starting files of the web preset |
| `scripts/` | Dev launcher, Claude Code compatibility check (`npm run spike`), end-to-end smoke test (`npm run smoke`) |

## Status

An early, working prototype for personal, local use. Type or speak: the microphone button dictates into the message box (browser speech recognition, so Chrome or Edge). Spoken summaries from the builder are planned. Developed and tested on Windows 11.
