// Host-owned. A tiny JSON-file store. Data survives API restarts; it lives in DATA_DIR/db.json.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

type Row = Record<string, unknown> & { id: string };
type Db = Record<string, Row[]>;

const dataDir = path.resolve(process.env.DATA_DIR ?? '.data/live');
const file = path.join(dataDir, 'db.json');

function load(): Db {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) as Db; } catch { return {}; }
}

function save(db: Db) {
  fs.mkdirSync(dataDir, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, file);
}

export const store = {
  /** All rows of a collection, in insertion order. */
  all<T extends object>(collection: string): (T & { id: string })[] {
    return (load()[collection] ?? []) as (T & { id: string })[];
  },
  get<T extends object>(collection: string, id: string): (T & { id: string }) | undefined {
    return store.all<T>(collection).find(r => r.id === id);
  },
  /** Inserts a row; an id is generated unless the item has one. */
  insert<T extends object>(collection: string, item: T): T & { id: string } {
    const db = load();
    const row = { id: randomUUID(), ...item } as T & { id: string };
    db[collection] = [...(db[collection] ?? []), row as unknown as Row];
    save(db);
    return row;
  },
  update<T extends object>(collection: string, id: string, patch: Partial<T>): (T & { id: string }) | undefined {
    const db = load();
    const rows = db[collection] ?? [];
    const i = rows.findIndex(r => r.id === id);
    if (i < 0) return undefined;
    rows[i] = { ...rows[i], ...patch, id } as Row;
    db[collection] = rows;
    save(db);
    return rows[i] as unknown as T & { id: string };
  },
  remove(collection: string, id: string): boolean {
    const db = load();
    const rows = db[collection] ?? [];
    const next = rows.filter(r => r.id !== id);
    if (next.length === rows.length) return false;
    db[collection] = next;
    save(db);
    return true;
  },
  replaceAll<T extends object>(collection: string, items: (T & { id: string })[]) {
    const db = load();
    db[collection] = items as unknown as Row[];
    save(db);
  },
  /** Wipes everything. Used by the test reset endpoint. */
  clear() {
    save({});
  },
};
