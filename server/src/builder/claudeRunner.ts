import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.ts';
import { killTree } from '../util/proc.ts';
import { guardSettings } from './settings.ts';
import type { BuilderRunner, RunRequest, RunResult } from './types.ts';

/** Pulls a JSON object out of free text (plain, or inside a ```json fence). */
export function extractJson(text: string | undefined): unknown {
  if (!text) return undefined;
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidates = [fence?.[1], text, text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)];
  for (const c of candidates) {
    if (!c || !c.trim().startsWith('{')) continue;
    try { return JSON.parse(c); } catch { /* try next */ }
  }
  return undefined;
}

const rel = (root: string, p: unknown) => {
  if (typeof p !== 'string') return '';
  const r = path.relative(root, p);
  return r && !r.startsWith('..') ? r.replace(/\\/g, '/') : p;
};

/** Runs `claude -p` headless with the guard hook, streaming progress. */
export class ClaudeRunner implements BuilderRunner {
  async run(req: RunRequest): Promise<RunResult> {
    const started = Date.now();
    const runsDir = path.join(req.projectDir, 'tdd', 'runs');
    fs.mkdirSync(runsDir, { recursive: true });
    const raw = fs.createWriteStream(path.join(runsDir, `${req.runId}.ndjson`), { flags: 'a' });
    raw.write(JSON.stringify({ host: 'prompt', mode: req.mode, prompt: req.prompt }) + '\n');

    const systemPrompt = req.systemPromptFile ?? path.join(config.promptsDir, `${req.mode}.system.md`);
    const args = [
      '-p',
      '--output-format', 'stream-json',
      '--verbose',
      '--include-hook-events',
      '--restricted',
      '--tools', req.tools,
      '--strict-mcp-config',
      '--permission-mode', 'acceptEdits',
      '--permission-prompts', 'none',
      '--settings', JSON.stringify(guardSettings(req.mode, req.projectDir, req.policy)),
      '--append-system-prompt-file', systemPrompt,
      '--system-prompt-snapshot', 'off',
      '--json-schema', JSON.stringify(req.schema),
      '--max-budget-usd', String(config.maxBudgetUsd),
    ];
    if (config.model) args.push('--model', config.model);
    if (req.resumeSessionId) args.push('--resume', req.resumeSessionId);
    else if (req.newSessionId) args.push('--session-id', req.newSessionId);

    const env = { ...process.env };
    // The engine decision is "the user's own Claude Code login"; never fall back to an API key silently.
    delete env.ANTHROPIC_API_KEY;
    for (const k of Object.keys(env)) if (k.startsWith('TDD_')) delete env[k];

    return new Promise<RunResult>((resolve) => {
      const child = spawn(config.claudeBin, args, {
        cwd: req.projectDir,
        env,
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let sessionId = req.resumeSessionId ?? req.newSessionId;
      let result: Record<string, unknown> | undefined;
      let stderr = '';
      let buf = '';
      let timedOut = false;
      let finished = false;

      const kill = (why: string) => {
        if (finished) return;
        timedOut = true;
        req.onProgress('error', why);
        void killTree(child.pid);
      };
      const wall = setTimeout(() => kill(`Builder run exceeded ${Math.round(req.timeoutMs / 60000)} min; stopping it.`), req.timeoutMs);
      let idle = setTimeout(() => kill('Builder produced no output for too long; stopping it.'), config.timeouts.idleMs);
      const bump = () => {
        clearTimeout(idle);
        idle = setTimeout(() => kill('Builder produced no output for too long; stopping it.'), config.timeouts.idleMs);
      };

      const handle = (msg: Record<string, any>) => {
        if (msg.type === 'system' && msg.subtype === 'init' && msg.session_id) sessionId = msg.session_id;
        if (msg.type === 'assistant' && Array.isArray(msg.message?.content)) {
          for (const block of msg.message.content) {
            if (block.type === 'text' && block.text?.trim()) req.onProgress('text', block.text.trim());
            if (block.type === 'tool_use') {
              const input = block.input ?? {};
              const target = rel(req.projectDir, input.file_path ?? input.path ?? input.pattern ?? '');
              req.onProgress('tool', `${block.name}${target ? ` ${target}` : ''}`);
            }
          }
        }
        if (msg.type === 'system' && msg.subtype === 'hook_response' && typeof msg.stdout === 'string' && msg.stdout.includes('"deny"')) {
          try {
            const out = JSON.parse(msg.stdout);
            req.onProgress('hook', `Denied: ${out.hookSpecificOutput?.permissionDecisionReason ?? 'blocked by guard'}`);
          } catch {
            req.onProgress('hook', 'Denied by guard');
          }
        }
        if (msg.type === 'result') result = msg;
      };

      child.stdout.on('data', (d: Buffer) => {
        bump();
        const s = d.toString();
        raw.write(s);
        buf += s;
        const lines = buf.split('\n');
        buf = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.trim()) continue;
          try { handle(JSON.parse(line)); } catch { /* non-JSON noise */ }
        }
      });
      child.stderr.on('data', (d: Buffer) => { stderr += d.toString(); bump(); });
      child.on('error', (err) => { stderr += String(err); });
      child.on('close', (code) => {
        finished = true;
        clearTimeout(wall);
        clearTimeout(idle);
        if (buf.trim()) { try { handle(JSON.parse(buf)); } catch { /* ignore */ } }
        if (stderr) raw.write(JSON.stringify({ host: 'stderr', text: stderr.slice(-8000) }) + '\n');
        raw.end();
        const durationMs = Date.now() - started;
        const costUsd = typeof result?.total_cost_usd === 'number' ? result.total_cost_usd : undefined;
        const resultText = typeof result?.result === 'string' ? result.result : undefined;
        if (typeof result?.session_id === 'string') sessionId = result.session_id;
        if (timedOut) return resolve({ runId: req.runId, status: 'timeout', sessionId, costUsd, durationMs, resultText });
        if (!result || result.is_error) {
          const error = (resultText || stderr || `claude exited with code ${code}`).slice(-2000);
          return resolve({ runId: req.runId, status: 'error', sessionId, costUsd, durationMs, resultText, error });
        }
        const structured = result.structured_output ?? extractJson(resultText);
        resolve({ runId: req.runId, status: 'ok', sessionId, costUsd, durationMs, structured, resultText });
      });
      child.stdin.end(req.prompt);
    });
  }
}
