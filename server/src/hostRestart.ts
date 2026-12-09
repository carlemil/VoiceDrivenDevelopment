// Picks up new versions of the host's own code without interrupting work.
// The server watches its sources; when they change it marks a restart as pending, and (with Auto-restart on,
// or after the user asks) it stops the prototypes and exits with RESTART_EXIT_CODE once no project is in the
// middle of a step. scripts/dev.mjs starts it again; the UI reconnects and reloads its state.
// Restarting is safe between steps because the project log is the source of truth.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BUSY_PHASES, type HostStatus } from '@tdd/shared';
import { config } from './config.ts';
import { hub } from './ws.ts';
import { projects } from './projects/manager.ts';
import { busyProjectNames } from './pipeline/orchestrator.ts';

export const RESTART_EXIT_CODE = 75;

const settingsFile = path.join(config.projectsDir, '.host.json');
const watched = ['server/src', 'shared/src'].map(d => path.join(config.hostRoot, d));
const startedAt = new Date().toISOString();
const canRestart = process.env.TDD_SUPERVISED === '1';

function readSettings(): { autoRestart: boolean } {
  try {
    const s = JSON.parse(fs.readFileSync(settingsFile, 'utf8')) as { autoRestart?: boolean };
    return { autoRestart: s.autoRestart ?? true };
  } catch {
    return { autoRestart: true };
  }
}

let autoRestart = readSettings().autoRestart;
let restartRequested = false;
let restarting = false;
const changed = new Set<string>();
let lastSent = '';

function busy(): string[] {
  const names = new Set(busyProjectNames());
  for (const p of projects.loaded()) if (BUSY_PHASES.includes(p.phase)) names.add(p.name);
  return [...names].sort();
}

export function hostStatus(): HostStatus {
  return {
    startedAt,
    canRestart,
    autoRestart,
    pendingRestart: changed.size > 0 || restartRequested,
    changedFiles: [...changed].sort(),
    busyProjects: busy(),
    lanAddress: config.lan ? lanAddress() : undefined,
  };
}

/** The address other devices on the Wi-Fi or LAN reach this computer at: a private IPv4 on a real adapter. */
function lanAddress(): string | undefined {
  const virtual = /vEthernet|WSL|VirtualBox|VMware|Hyper-V|Loopback|Bluetooth|Tailscale|ZeroTier|docker|vpn/i;
  const found: string[] = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    if (virtual.test(name)) continue;
    for (const a of addrs ?? []) {
      if (a.family === 'IPv4' && !a.internal && /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address)) found.push(a.address);
    }
  }
  // home routers usually hand out 192.168.x.x; prefer those over 10.x and 172.x
  return found.sort((a, b) => Number(b.startsWith('192.168.')) - Number(a.startsWith('192.168.')))[0];
}

function broadcast(force = false) {
  const s = hostStatus();
  const key = JSON.stringify(s);
  if (!force && key === lastSent) return;
  lastSent = key;
  hub.broadcast({ kind: 'host', host: s });
}

export function setAutoRestart(on: boolean) {
  autoRestart = on;
  fs.writeFileSync(settingsFile, JSON.stringify({ autoRestart: on }, null, 2));
  check();
}

/** The user asked for a restart: do it now, or as soon as the current steps finish. */
export function requestRestart() {
  restartRequested = true;
  check();
}

let shutdown: () => Promise<void> = async () => {};

function check() {
  broadcast();
  if (restarting || !canRestart) return;
  const due = restartRequested || (autoRestart && changed.size > 0);
  if (!due || busy().length > 0) return;
  restarting = true;
  console.log(`[host] restarting to pick up: ${[...changed].join(', ') || 'restart requested'}`);
  void shutdown().finally(() => process.exit(RESTART_EXIT_CODE));
}

/** Starts watching the host sources. `stop` closes the server and the prototypes before the restart. */
export function startRestartWatcher(stop: () => Promise<void>) {
  shutdown = stop;
  // Only scripts/dev.mjs starts us again after RESTART_EXIT_CODE; anywhere else (the smoke test) we never exit on our own.
  if (!canRestart) return;
  let debounce: ReturnType<typeof setTimeout> | undefined;
  for (const dir of watched) {
    if (!fs.existsSync(dir)) continue;
    fs.watch(dir, { recursive: true }, (_ev, file) => {
      if (!file || !/\.(ts|mts|tsx|json)$/.test(String(file))) return;
      changed.add(path.relative(config.hostRoot, path.join(dir, String(file))).replace(/\\/g, '/'));
      clearTimeout(debounce);
      debounce = setTimeout(check, 1000); // let a multi-file edit land before deciding
    });
  }
  setInterval(check, 2000).unref();
}
