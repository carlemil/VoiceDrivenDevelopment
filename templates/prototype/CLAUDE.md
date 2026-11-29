# Prototype conventions

This folder is a prototype built through VoiceDrivenDevelopment. A host program runs you, builds and type-checks the code, starts the servers and runs the tests. The user only sees the web frontend.

The user message of every run carries the authoritative decisions and the task. Obey them over anything you infer from the code.

## Stack (fixed)

- `app/web`: Vite + React 19 + TypeScript. Entry `src/main.tsx`, root component `src/App.tsx`.
- `app/api`: Express 5 + TypeScript, run with tsx. Your routes go in `src/routes/` and are mounted under `/api` by the host-owned `src/server.ts`.
- `tests/`: Playwright. Written only in test modes.

## Rules

- You cannot run commands. Do not ask to. The host installs dependencies, type-checks and starts servers.
- Need a package? Declare it in `dependencies` of your structured answer. Never edit any `package.json`.
- The frontend calls the backend with relative URLs (`fetch('/api/todos')`). Never hard-code ports or hosts.
- Persist data only through `app/api/src/host/store.ts` (a JSON file store). Never write files yourself.
- Files under `app/api/src/host/`, `app/api/src/server.ts`, any `*.config.*`, `tests/fixtures/` and `tdd/` are host-owned. Edits to them are denied.
- Every interactive element needs an accessible name: buttons have visible text or `aria-label`, inputs have a `<label>` or `aria-label`, lists of items use `<ul>`/`<li>` or `role="list"`. Tests find elements by role and name.
- Use `data-testid` only as a last resort. Add the key to `contracts/testids.json` (append only, never rename or remove) and reference it as `TESTIDS.key` from `app/web/src/testids.ts`.
- Import TypeScript files without extensions.
