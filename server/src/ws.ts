import type { WsMessage } from '@tdd/shared';

interface Socket {
  readyState: number;
  send(data: string): void;
}

/** Fan-out of host events to every connected UI. */
export class Hub {
  private readonly sockets = new Set<Socket>();

  add(sock: Socket & { on(ev: 'close', fn: () => void): void }) {
    this.sockets.add(sock);
    sock.on('close', () => this.sockets.delete(sock));
  }

  broadcast(msg: WsMessage) {
    const data = JSON.stringify(msg);
    for (const s of this.sockets) {
      if (s.readyState === 1) {
        try { s.send(data); } catch { /* socket went away */ }
      }
    }
  }
}

export const hub = new Hub();
