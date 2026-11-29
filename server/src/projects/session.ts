import fs from 'node:fs';
import path from 'node:path';

/** Live ports by name, and test ports under testPortKey(name) ("web", "testWeb" …). */
export type Ports = Record<string, number>;

export interface Session {
  builderSessionId?: string;
  /** Build iterations completed in the current builder conversation. */
  builderSessionIterations: number;
  /** Current iteration number; incremented when a build starts. */
  iteration?: number;
  /** Host-side bookkeeping: the next claim number to assign. */
  nextClaim?: number;
  nextDecision?: number;
  ports?: Ports;
  model?: string;
  lastCommit?: string;
  /** Next scripted turn per mode, used only by the fake builder. */
  fakeTurns?: Record<string, number>;
}

export class SessionStore {
  private readonly file: string;
  data: Session;

  constructor(projectDir: string) {
    this.file = path.join(projectDir, 'tdd', 'session.json');
    try {
      this.data = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Session;
    } catch {
      this.data = { builderSessionIterations: 0 };
    }
  }

  update(patch: Partial<Session>) {
    this.data = { ...this.data, ...patch };
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2));
  }
}
