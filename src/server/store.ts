// Persistent room storage. PostgreSQL when DATABASE_URL is set, otherwise JSON files on disk (or memory in tests).
import fs from 'node:fs/promises';
import path from 'node:path';

export interface RoomStore {
  init(): Promise<void>;
  save(code: string, data: unknown): Promise<void>;
  remove(code: string): Promise<void>;
  loadAll(): Promise<{ code: string; data: unknown }[]>;
  close(): Promise<void>;
}

export class MemoryStore implements RoomStore {
  rooms = new Map<string, string>();
  async init() {}
  async save(code: string, data: unknown) { this.rooms.set(code, JSON.stringify(data)); }
  async remove(code: string) { this.rooms.delete(code); }
  async loadAll() { return [...this.rooms].map(([code, d]) => ({ code, data: JSON.parse(d) })); }
  async close() {}
}

export class FileStore implements RoomStore {
  constructor(private dir: string) {}
  async init() { await fs.mkdir(this.dir, { recursive: true }); }
  private file(code: string) { return path.join(this.dir, `${code.replace(/[^A-Z0-9]/g, '')}.json`); }
  async save(code: string, data: unknown) {
    const tmp = this.file(code) + '.tmp';
    await fs.writeFile(tmp, JSON.stringify(data));
    await fs.rename(tmp, this.file(code));
  }
  async remove(code: string) { await fs.rm(this.file(code), { force: true }); }
  async loadAll() {
    const out: { code: string; data: unknown }[] = [];
    for (const f of await fs.readdir(this.dir)) {
      if (!f.endsWith('.json')) continue;
      try { out.push({ code: f.slice(0, -5), data: JSON.parse(await fs.readFile(path.join(this.dir, f), 'utf8')) }); } catch { /* skip corrupt */ }
    }
    return out;
  }
  async close() {}
}

export class PgStore implements RoomStore {
  private pool: import('pg').Pool | null = null;
  constructor(private url: string) {}
  async init() {
    const pg = await import('pg');
    const ssl = /sslmode=require|ssl=true/.test(this.url) || process.env.PGSSL === '1' ? { rejectUnauthorized: false } : undefined;
    this.pool = new pg.default.Pool({ connectionString: this.url, ssl, max: 5 });
    await this.pool.query(`CREATE TABLE IF NOT EXISTS rooms (
      code CHAR(6) PRIMARY KEY,
      data JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
  }
  async save(code: string, data: unknown) {
    await this.pool!.query(
      `INSERT INTO rooms (code, data, updated_at) VALUES ($1, $2, now())
       ON CONFLICT (code) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
      [code, JSON.stringify(data)]
    );
  }
  async remove(code: string) { await this.pool!.query('DELETE FROM rooms WHERE code = $1', [code]); }
  async loadAll() {
    const r = await this.pool!.query(`SELECT code, data FROM rooms WHERE updated_at > now() - interval '1 day'`);
    return r.rows.map((row) => ({ code: row.code as string, data: row.data as unknown }));
  }
  async close() { await this.pool?.end(); }
}

export function createStore(): RoomStore {
  if (process.env.DATABASE_URL) return new PgStore(process.env.DATABASE_URL);
  if (process.env.STORE === 'memory') return new MemoryStore();
  return new FileStore(process.env.DATA_DIR ?? path.resolve('data/rooms'));
}
