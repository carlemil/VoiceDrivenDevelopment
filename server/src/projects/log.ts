import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import type { Actor, EventBody, LogEvent } from '@tdd/shared';

/**
 * Append-only event log (tdd/log.jsonl). The log is the source of truth for a project.
 * Every append checks that the file has not been changed behind the host's back.
 */
export class EventLog extends EventEmitter {
  readonly file: string;
  private events: LogEvent[] = [];
  private size = 0;

  constructor(projectDir: string) {
    super();
    this.file = path.join(projectDir, 'tdd', 'log.jsonl');
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    if (fs.existsSync(this.file)) {
      const text = fs.readFileSync(this.file, 'utf8');
      this.size = Buffer.byteLength(text);
      for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        try { this.events.push(JSON.parse(line) as LogEvent); } catch { /* a torn last line is ignored */ }
      }
    }
  }

  get nextSeq(): number {
    return (this.events.at(-1)?.seq ?? 0) + 1;
  }

  all(): readonly LogEvent[] {
    return this.events;
  }

  since(seq: number): LogEvent[] {
    return this.events.filter(e => e.seq > seq);
  }

  append(body: EventBody, actor: Actor, iteration: number): LogEvent {
    const current = fs.existsSync(this.file) ? fs.statSync(this.file).size : 0;
    if (current !== this.size) {
      throw new Error(`tdd/log.jsonl was modified outside the host (expected ${this.size} bytes, found ${current}). Refusing to append.`);
    }
    const event = { seq: this.nextSeq, ts: new Date().toISOString(), iteration, actor, ...body } as LogEvent;
    const line = JSON.stringify(event) + '\n';
    const fd = fs.openSync(this.file, 'a');
    try {
      fs.writeSync(fd, line);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    this.size += Buffer.byteLength(line);
    this.events.push(event);
    this.emit('event', event);
    return event;
  }
}
