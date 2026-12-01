// In-memory stand-in for the Postgres repo used by the Edge Function. Requests for the same room are
// serialised, like the row lock in Postgres. Rooms are stored as JSON so nothing is shared by reference.
import type { RoomData } from '../../src/shared/roomcore';
import type { Repo, RoomRow, WriteResult } from '../../src/shared/service';
import type { HandRecord, MoveRecord } from '../../src/shared/training';

export class MemoryRepo implements Repo {
  rooms = new Map<string, { json: string; version: number }>();
  presence = new Map<string, Record<string, number>>();
  broadcasts: { code: string; version: number }[] = [];
  moves: MoveRecord[] = [];
  hands: HandRecord[] = [];
  private locks = new Map<string, Promise<unknown>>();

  /** Read a room's stored state (a copy). */
  get(code: string): RoomData | undefined {
    const r = this.rooms.get(code);
    return r ? JSON.parse(r.json) : undefined;
  }
  /** Change a room's stored state directly (for setting up test scenarios). */
  mutate(code: string, fn: (d: RoomData) => void) {
    const r = this.rooms.get(code)!;
    const d = JSON.parse(r.json) as RoomData;
    fn(d);
    this.rooms.set(code, { json: JSON.stringify(d), version: r.version + 1 });
  }

  async withRoom<T>(code: string, fn: (row: RoomRow | null, presence: Record<string, number>, touch: (pid: string, at: number) => void) => Promise<WriteResult & { result: T }>): Promise<T> {
    const prev = this.locks.get(code) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((r) => { release = r; });
    this.locks.set(code, prev.then(() => mine));
    await prev;
    try {
      await new Promise((r) => setTimeout(r, 0)); // let concurrent requests really interleave
      const stored = this.rooms.get(code);
      const row = stored ? { data: JSON.parse(stored.json) as RoomData, version: stored.version } : null;
      const presence = { ...(this.presence.get(code) ?? {}) };
      const touches: [string, number][] = [];
      const out = await fn(row, presence, (pid, at) => touches.push([pid, at]));
      if (out.write === 'delete') { this.rooms.delete(code); this.presence.delete(code); }
      else {
        if (out.write === 'save') this.rooms.set(code, { json: JSON.stringify(out.data), version: out.version });
        if (this.rooms.has(code)) {
          const pres = this.presence.get(code) ?? {};
          for (const [pid, at] of touches) pres[pid] = at;
          this.presence.set(code, pres);
        }
      }
      return out.result;
    } finally {
      release();
    }
  }

  async insertRoom(code: string, data: RoomData, playerId: string, at: number) {
    if (this.rooms.has(code)) return false;
    this.rooms.set(code, { json: JSON.stringify(data), version: 1 });
    this.presence.set(code, { [playerId]: at });
    return true;
  }
  async broadcast(code: string, version: number) { this.broadcasts.push({ code, version }); }
  async sweep() {}
  async countRooms() { return this.rooms.size; }
  notes: any[] = [];
  async logNote(n: any) { this.notes.push(structuredClone(n)); }
  async logTraining(moves: MoveRecord[], hands: HandRecord[]) { this.moves.push(...structuredClone(moves)); this.hands.push(...structuredClone(hands)); }
}
