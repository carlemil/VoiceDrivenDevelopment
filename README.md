# VoiceDrivenDevelopment

**Describe software in plain words, typed or spoken. Get a working web prototype. Check every claim the builder makes. Every claim you confirm becomes a test that keeps guarding it.**

VoiceDrivenDevelopment is a local web app that sits between you and an AI builder ([Claude Code](https://claude.com/claude-code), run headless on your own login). You say what you want, the builder writes a small full-stack web prototype (Vite + React + Express) and shows it to you, and then it has to prove itself: it lists what it claims to have built, and it gets no further instructions until you have checked each claim.

[Homepage](https://carlemil.github.io/VoiceDrivenDevelopment/) · [User guide](docs/USER-GUIDE.md) · [Host notes](docs/HOST-NOTES.md)

![The VoiceDrivenDevelopment UI: a status line and step rail on top, conversation on the left, the live prototype in the middle, claims, tests and decisions on the right](docs/assets/screenshot.png)

## Why

AI builders are fast, and they are confident. "Done, it now saves your todos" is easy to write and easy to believe. VoiceDrivenDevelopment makes that claim something you check, not something you take on trust, and keeps checking it after every later change:

- **Claims, not summaries.** After each build the builder must list concrete, observable behaviours ("Pressing Add with an empty box shows *Please enter a todo title.*"), each with a few steps you can follow to check it.
- **A verification gate.** Mark each claim *Works*, *Fails* (with a comment), *Skip*, or *Outdated by my messages* when something you said since makes it moot. Until every claim has a verdict, new requests are queued and not built.
- **Confirmed claims become tests.** Every claim you confirm gets a Playwright test, written against what is on screen (roles, labels, text), not against the code. Tests run after every build. If a test could not be written yet, it is retried automatically once a later run passes, or you can press **Write test again**.
- **Refactor-tolerant by design.** Tests find elements the way a person would, so restructuring the code leaves them green. When a mere rename breaks one, the builder may only fix *how the test finds the element*, never what it asserts, and you review that change.
- **The backend stays visible.** The prototype has a real API and storage. An API log shows every request and response, and **Restart API** lets you check that data really persists.
- **Talk or type.** The microphone button next to **Send** dictates into the message box (browser speech recognition, so Chrome or Edge). Fix anything it misheard before you send.
- **You always know where it stands.** One line at the top says what is happening right now and for how long, and a step rail under it shows where the round is: blue and pulsing while the builder works, amber when it is your turn. Nothing blocks you: keep typing and testing while it works, and your messages queue up.
- **Your layout.** Resize the columns and panels, drag panels to any place in any column, and fold any panel by its title. The page remembers it.
- **Nothing is forgotten.** Every message, answer, verdict and decision goes into an append-only log and a readable `DECISIONS.md`. The builder is reminded of all of it on every build. Rejected approaches stay rejected.

## The Settings menu

Everything that isn't part of a round lives in the cogwheel menu at the top right:

- **Projects**: the list of your projects, with a ✓ on the open one. Click another to switch.
- **Create project…** and **Delete project…**. Delete asks first, then moves the project's folder to `.projects/.deleted`, so you can move it back.
- **Reload prototype**, **Restart API** and **Open in tab** for the running prototype.
- **Auto-restart** the host when its own code changes, and **Reset layout**.

## How a round works

```
 you say what you want
        │
        ▼
 builder asks (at most 3 questions) ──► your answers become requirements
        │
        ▼
 builder builds the prototype, the host type-checks it and runs every existing test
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

### Interview first

For a new idea or a big feature, write the topic in the message box and press **Interview me** instead of **Send**. VDD asks one question at a time, each following from your last answer, and then writes a short brief. Answer **You decide** to leave a choice to it, or press **That's enough** to go straight to the brief. Nothing is built until you press **Build this**; your answers then become requirements, and what it assumed is listed under Decisions.

## What you get per project

Each project lives in `.projects/<name>/` (lowercase letters, digits, dashes, underscores and dots), with its own git repository and one commit per step:

| Path | What it is |
|---|---|
| `app/web` | The prototype's frontend: Vite + React + TypeScript |
| `app/api` | The prototype's backend: Express + TypeScript, with JSON-file storage |
| `tests/` | Playwright tests, one per confirmed claim, plus their locators |
| `tdd/log.jsonl` | The complete, append-only record of the conversation and every decision |
| `tdd/DECISIONS.md` | A readable summary: requirements, assumptions, rejections, confirmed behaviours |

## Quick start

You need Windows 11, Node.js 22+, git, and Claude Code installed and signed in.

```powershell
git clone https://github.com/carlemil/VoiceDrivenDevelopment.git
cd VoiceDrivenDevelopment
npm install
npm run dev
```

Open <http://127.0.0.1:4801>, create a project, and type or say what you want to build. To try the whole flow without using any Claude usage, start a scripted demo builder instead:

```powershell
$env:TDD_FAKE_BUILDER='1'; npm run dev
```

The [user guide](docs/USER-GUIDE.md) explains every panel and button, how to check backend claims, what happens when a test needs repair, and troubleshooting.

## How the builder is kept in its lane

- Every project uses the **same fixed web stack** (Vite + React + Express from `templates/prototype/`). The builder cannot choose other tools, install programs or change how the prototype is started.
- The builder has **no shell**. It can only read and edit files. The host runs `npm install`, the type checks and the tests itself.
- A **PreToolUse hook** confines every file access to the project folder, and to the files the current step is allowed to touch. When building, it may not touch tests. When writing tests, it may not touch the app. When repairing a test, it may only touch locator files.
- After each run a **git check** undoes any change outside those rules.
- Tests run against a **separate copy** of the prototype, so the data you are checking in the browser is never wiped.

This is confinement, not a sandbox. The prototype's code runs as you on your own machine. The host and the prototype APIs bind to `127.0.0.1`. The live prototype's web page also listens on your local network so you can open it on your phone; start with `TDD_LAN=0` to keep it on this computer.

## Cost

Each build, test-writing or repair step is one headless Claude Code run on your own subscription, capped per run (default 5 USD, `TDD_MAX_BUDGET_USD`). As a reference, a first todo-list build plus its tests, followed by a refactor plus its tests, took about 2.5 minutes and about 0.75 USD of usage.

## Project layout

| Folder | Contents |
|---|---|
| `server/` | Host API (Fastify): project manager, orchestrator, Claude Code runner, test runner, fake builder |
| `web/` | Host UI (Vite + React) |
| `shared/` | Shared zod schemas and types |
| `hooks/` | The PreToolUse guard hook |
| `prompts/` | System prompts for the build, test-author, test-repair and summarize steps |
| `templates/prototype/` | The template every new project starts from |
| `scripts/` | Dev launcher, Claude Code compatibility check (`npm run spike`), end-to-end smoke test (`npm run smoke`) |

## Status

An early, working prototype for personal, local use, for web prototypes only. An earlier version let the builder propose any tech stack (Python, Godot and others); it was taken out because it was not safe enough yet. Spoken summaries from the builder are planned. Developed and tested on Windows 11.
