# VoiceDrivenDevelopment — user guide

How to install, start and use VoiceDrivenDevelopment, step by step. For an overview of the project, see the [README](../README.md).

## 1. What this is

You describe software in plain words, and a builder (Claude Code, running on your own login) turns it into a small web prototype you can click on. After every build it lists what it claims to have built, and it will not build anything further until you have checked every one of those claims. Each claim you confirm becomes an automated test that guards that behaviour from then on, even when the code is later restructured.

## 2. Requirements

- Windows 11 with PowerShell.
- Node.js 22 or newer and git on the PATH.
- Claude Code installed and signed in. Check it with:

```powershell
claude --version
```

The first build checks that headless Claude Code works with your login; `npm run spike` (below) checks it up front.

This is for personal, local use only. Everything binds to 127.0.0.1 and nothing is exposed to your network.

## 3. Install and start

From the folder you cloned this into:

```powershell
npm install
```

Optional but recommended once: check that headless Claude Code behaves the way the host needs. It runs two small real builder runs in a temporary folder (about 20 seconds, a few cents) and prints a table where every row should say `ok`.

```powershell
npm run spike
```

Start the host:

```powershell
npm run dev
```

Then open <http://127.0.0.1:4801> in your browser.

To stop everything, press **Ctrl+C** in the window running `npm run dev`. The prototype servers are stopped together with the host.

**Auto-restart** (a switch in the cogwheel **Settings** menu at the top right, on by default) picks up new versions of the host's own code: when files under `server/src` or `shared/src` change, the host restarts itself as soon as no project is in the middle of a step, and the page reconnects on its own. Nothing is lost, because every project's log is on disk. With the switch off, a **Restart host** button appears instead when a new version is waiting. Changes to the UI (`web/src`) always load immediately and need no restart.

## 4. Your first project

1. Press **Create project** (on the start page, or later in the cogwheel **Settings** menu at the top right, which also lists your **Projects** for switching between them and has **Import project…** and **Delete project…**, which moves the open project's folder to `.projects/.deleted` so you can move it back), type a short name into the dialog (lowercase letters, digits, dashes, underscores and dots, for example `todo` or `godot_test`) and press **Create**. The project gets its own folder, `.projects/<name>`, with its own git repository. It starts empty: from your first message the builder proposes a tech stack (a web app, a desktop program, a command-line tool, a game), and you approve or reject it on the **Proposed stack** card before anything runs.
2. The first project takes a minute or two: dependencies are installed and, the very first time, a Playwright browser is downloaded. The bar at the top says **Ready — describe what to build or change next.** when it is done.
3. Type what you want into **Message input** and press **Send** (or Ctrl+Enter). Or press the **microphone** button next to Send and say it: the words appear in the box as you speak. Press the microphone again to stop, fix anything it misheard, then press **Send**. Spoken messages are marked *spoken* in the conversation.

A good first message says what the software should do, not how: *"A todo list where I can add items and they survive a restart."*

### Importing code you already have

**Import project…** (in the Settings menu, or on the start page) starts a project from existing code. Type where it is:

- a GitHub address (`https://github.com/owner/repo`, `github.com/owner/repo` or just `owner/repo`), or another `https://` or `git@` address: it is cloned with its history. A private repository needs git to be signed in already (for example through Git Credential Manager);
- the full path of a git repository on this computer: it is cloned too, so the original is never changed. Changes you have not committed there are not included;
- the full path of any other folder: it is copied, without `node_modules`, `.venv` and other installed packages.

The dialog says which of these it found and suggests a name. The host keeps the project's own `CLAUDE.md` and `.gitignore` and adds its lines to them; a `stack.json` the code brings is renamed `stack.imported.json`, because only a stack you approve runs. Then say what you want to do with the code: the builder first works out the stack it already uses (without rewriting the program) and shows it on the **Proposed stack** card, and nothing runs until you approve it.

What happens next:

- The **top bar** always says, in one line in the middle, what is going on: what the host is doing, the latest thing it did (for example *Writing tests/locators/C-0001.ts*) and, at the right, how long the step has run. When it is waiting for you, it says what to do (*Your turn: check 3 claims…*). The thin rail under the bar shows where the round is: You describe → Build → You check claims → Write tests → Run tests. Steps already done this round are green; the current one is blue and pulsing while the agent works on it, amber when it is your turn, red when it failed. Nothing in it blocks you: you can keep typing and trying the prototype while it works. Messages you send meanwhile show up as *N queued* (click it for the list) and are built when the current step finishes.
- The **Builder log** (bottom left) shows every step in detail: files the builder reads and writes, compile checks, test runs. It is folded by default; click its heading to open it, and the page remembers your choice.
- The prototype appears in the middle pane. **Reload prototype**, the restart button (**Restart API**, **Restart program**, …) and **Open in tab** are in the cogwheel **Settings** menu at the top right. Claims, Tests, Decisions, the API log and the Builder log fold to their heading with the chevron at the right; a folded panel opens again by itself when something there needs you (new claims to check, a failing test, a filter from *Show in API log*).
- The **API log** (bottom right) fills up with every request the prototype makes to its backend. The backend is invisible otherwise; this is how you see it.
- The builder's summary appears in **Conversation**, and its claims appear under **Claims**.
- **Arrange the layout to taste.** Drag the thin bars between the three columns to change their widths, and drag the small handle under any panel to change its height (the arrow keys work too once a handle has focus). Double-click a bar or handle to go back to the automatic size. To move a panel, point at its top edge (the pointer turns into a hand) and drag it to another place, in any column; a blue line shows where it will land. With that edge focused (Tab to it), the arrow keys move it too (up and down within the column, left and right to the next column). Sizes and positions are remembered in this browser; **Reset layout** in the cogwheel **Settings** menu at the top right puts everything back.

## 5. When it asks you questions

Sometimes the builder needs a decision before it can build, usually about the data (*"Should todos have a done state?"*). It asks at most three questions at a time, in a box under the conversation. Pick an option or type your own answer, then press **Send answers**.

Your answers are recorded as requirements. You will find them under **Decisions**, and the builder is reminded of them on every later build. When a question is not worth your time, the builder decides itself and records the choice as an *assumption* instead (see section 8).

## 6. Verifying claims (the gate)

After each build the **Claims** panel lists what the builder says it built, one observable behaviour per claim, each with a few steps to check it. For each claim, try it and press one of:

- **Mark works** — it does what the claim says.
- **Mark fails** — it does not. You must say what went wrong; this comment is the most valuable input you can give, because it goes straight into the next build as a rejection the builder must not repeat.
- **Skip** — you cannot or do not want to check it now. Give a short reason.
- **Outdated by my messages** (below the other buttons) — something you said in the conversation since this build makes the claim obsolete, so checking it is pointless. No reason is needed; your message is the reason. The claim gets no test, and the next build is told not to keep that behaviour, but to follow what you said instead.

After you choose, the card stays where it is for a moment showing its new state, then moves down to the checked claims, and the cards below it slide up.

Some claims are about the hidden backend:

- *Check in the API log* claims name a request, for example `POST /api/todos → 201`. Press **Show in API log** on the claim to filter the API log to that request, then open the entry to see the request and response bodies.
- *Survives a restart* claims end with a step to press the restart button (**Restart API** in the web preset, **Restart program** or the label the stack gives it otherwise) and then **Reload prototype**. The restart button really stops and starts the process, so the data must come from storage, not from memory. **Reload prototype** on its own only reloads the page.

You cannot get a new build until every claim has a verdict. You can still type: your message is queued (the top bar shows it as queued) and is built as soon as the last claim is checked.

## 7. Tests

When every claim has a verdict, the host asks the builder to write a test for each claim you marked **Works**, runs the tests against a separate copy of the prototype (your data in the middle pane is never touched), and shows the result in the **Tests** panel. Claims that are guarded by a passing test show as *tested*.

- Tests live in `.projects/<name>/tests` (`e2e/` and `api/` for the checks, `locators/` for how they find things on the page). You never need to write or edit them.
- They find elements the way a person does (by role, label and text), so restructuring the page does not break them.
- After every later build the whole suite runs again. If a test fails because something was merely renamed or moved, the builder proposes a fix to how the test finds the element, and a **Repair review** box appears with the change. Press **Accept repair** if the behaviour is still right. **Reject repair** marks that behaviour as broken, and the builder is told to restore it on the next build.
- If a test fails because the behaviour itself is gone, the claim is marked *regressed* and the next build is told to restore it.
- **Run tests** runs the whole suite on demand.

## 8. Decisions and history

- The **Decisions** panel lists requirements (your answers), constraints and assumptions (choices the builder made for you), and rejections (claims you marked as failing, with your comment). If an assumption is wrong, press **Revoke** next to it; the next build is told.
- `.projects/<name>/tdd/DECISIONS.md` is a readable summary of all of this, regenerated after every event. **Open DECISIONS.md** in the Decisions panel shows it.
- `.projects/<name>/tdd/log.jsonl` is the complete record: every message, answer, verdict, build, test run and repair, one JSON object per line, append-only.
- Every iteration is a git commit in the project folder (`iter-3: …`, `tests: C-0001 C-0003`, `repair: C-0001 locators`), so `git log`, `git diff` and `git checkout` work as usual:

```powershell
git -C .projects\todo log --oneline
```

## 9. Changing your mind

Just say what you want instead: *"Todos should be added at the top, not the bottom."* When the builder changes a behaviour you already confirmed, it has to declare that the new claim replaces the old one. The new claim's card then says in plain words which earlier behaviour it replaces; open **Details** at the bottom of that note to see the claim ids and which test files will be removed. The note under the **Claims** heading sums up what your verdict does; click its chevron to fold it once you know it. The old test is only removed when you mark the new claim **Works**. If you mark it **Fails** or **Skip**, the old behaviour stands and its test stays.

If the builder changes a confirmed behaviour without declaring it, the old test fails, and the next build is told it caused a regression.

## 10. Several projects, and the prototype in its own tab

Pick a project in the **Project** list in the cogwheel **Settings** menu; each project keeps its own prototype running on its own ports (four ports per project, taken from 4900-4999). **Open in tab** opens the prototype at its own address, for example `http://127.0.0.1:4900/`, which is handy for browser dev tools or a bigger window.

## 11. Troubleshooting

- **Red error bar with Retry** — a builder run timed out, failed, or did not return its structured answer. Press **Retry**; a timed-out run continues its previous session.
- **"Guard reverted changes" in the conversation** — the builder tried to edit a file it may not touch (for example a test while building, or a config file). The change was undone; nothing for you to do.
- **Compile errors in the Builder log** — the host type-checks after each build and sends errors back to the builder up to two times. If they remain, the prototype is shown anyway and the errors go into the next build.
- **Microphone button is greyed out** — this browser has no speech recognition (Firefox, for example). Use Chrome or Edge. **"Microphone access is blocked"** — allow the microphone for `127.0.0.1:4801` in the browser's site settings (the icon left of the address) and press the microphone again. **"Didn't hear anything"** — it stops after a few seconds of silence; press it again and speak.
- **First project is slow** — `npm install` and the one-time Playwright browser download. Later projects reuse the npm cache.
- **Port already in use** — something else is on 4800/4801. Start on other ports:

```powershell
$env:TDD_HOST_PORT='5800'; $env:TDD_UI_PORT='5801'; npm run dev
```

- **The prototype pane is blank** — press **Reload prototype** in the **Settings** menu; if the project shows an error, use the Retry button, or restart `npm run dev`.
- **What exactly did the builder do?** Raw transcripts of every builder run are in `.projects/<name>/tdd/runs/*.ndjson`, and every allowed or denied file access is in `.projects/<name>/tdd/hook.log`.

## 12. Cost and safety

- Each build, test-writing and repair step is one headless Claude Code run on your own subscription. A typical build takes one to a few minutes. As a reference, a first todo-list build plus its tests, followed by a refactor plus its tests, took about 2.5 minutes and about 0.75 USD worth of usage. Each run is capped by a dollar limit (default 5 USD per run, `TDD_MAX_BUDGET_USD` or `server/src/config.ts`), and by time limits.
- Voice input uses your browser's speech recognition. In Chrome and Edge the audio is sent to Google's or Microsoft's speech service to be turned into text, so it needs an internet connection, and you should not dictate anything you would not send there. Only the resulting text reaches the host. Typing works entirely locally.
- To try the whole flow without spending anything, start with the scripted fake builder. It replays a fixed todo-list story regardless of what you type:

```powershell
$env:TDD_FAKE_BUILDER='1'; npm run dev
```

- The builder has no shell: it can only read and edit files, only inside its own project folder, and only the files its current step is allowed to change. A git check after every run undoes anything that slipped through. This is confinement, not a sandbox: the prototype's code runs as you on your machine, so only build things you would run yourself.

## 13. Coming later

Spoken summaries from the builder, read aloud after each build.
