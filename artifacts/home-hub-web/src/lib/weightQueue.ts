// The app's logged-weight requests for one workout view (components/workouts/WorkoutWeights.tsx): removals wait
// together behind one Undo, and a save of the same workout, exercise and person always wins over a removal of it.
// Plain code (no React) so the order of requests can be tested (test/weight-queue.test.mjs).

export interface WeightTarget { workoutId: string; exerciseId: string; memberId: string }
export interface WeightPut extends WeightTarget { lbs: number | null }
export type PutResult = { ok: true } | { ok: false; error: string };

export const weightTargetKey = (target: WeightTarget) => `${target.workoutId}|${target.exerciseId}|${target.memberId}`;

/** What a save found and did: `kept` is the waiting removal it took back (that old weight was never removed). */
export type SaveOutcome<T> = { ok: true; kept: T | null } | { ok: false; error: string; kept: T | null; removed: boolean };

export class WeightQueue<T extends WeightTarget> {
  private waitingItems: T[] = [];
  private onTheirWay = new Map<string, Promise<PutResult>>();
  // Removed on the server but not yet re-read: still hidden, so the old number doesn't flash back ("+ Add", "80 lb",
  // "+ Add"). Cleared by a successful read (`read`) or a new weight saved there.
  private removedUnread = new Set<string>();

  private readonly put: (body: WeightPut) => Promise<PutResult>;
  private readonly changed: () => void;
  constructor(put: (body: WeightPut) => Promise<PutResult>, changed: () => void = () => {}) {
    this.put = put;
    this.changed = changed;
  }

  get waiting(): readonly T[] { return this.waitingItems; }
  /** Hidden in the view: waiting behind Undo, or a removal on its way. */
  hides(target: WeightTarget): boolean {
    const key = weightTargetKey(target);
    return this.onTheirWay.has(key) || this.removedUnread.has(key) || this.waitingItems.some(item => weightTargetKey(item) === key);
  }

  /** A removal behind Undo; false when that one already waits. */
  remove(item: T): boolean {
    if (this.waitingItems.some(other => weightTargetKey(other) === weightTargetKey(item))) return false;
    this.waitingItems = [...this.waitingItems, item];
    this.changed();
    return true;
  }

  /** Undo: every waiting removal comes back, none is sent. */
  undo(): void {
    if (!this.waitingItems.length) return;
    this.waitingItems = [];
    this.changed();
  }

  /** Sends every waiting removal once (the list is emptied first); answers how many failed. */
  async flush(): Promise<{ failed: number }> {
    const items = this.waitingItems;
    if (!items.length) return { failed: 0 };
    this.waitingItems = [];
    const results = await Promise.all(items.map(item => this.send({ workoutId: item.workoutId, exerciseId: item.exerciseId, memberId: item.memberId, lbs: null })));
    return { failed: results.filter(result => !result.ok).length };
  }

  /**
   * Saves a weight. A removal of the same target still waiting is taken back first (only that one; the rest of the
   * Undo line stays), and one already on its way is waited for, so the save always lands last.
   */
  async save(body: WeightPut): Promise<SaveOutcome<T>> {
    const key = weightTargetKey(body);
    const kept = this.waitingItems.find(item => weightTargetKey(item) === key) ?? null;
    if (kept) {
      this.waitingItems = this.waitingItems.filter(item => item !== kept);
      this.changed();
    }
    const before = this.onTheirWay.get(key);
    const removed = before ? (await before).ok : false;
    const result = await this.send(body);
    if (result.ok && this.removedUnread.delete(key)) this.changed();
    return result.ok ? { ok: true, kept } : { ok: false, error: result.error, kept, removed };
  }

  /** The workout's weights were read again: what was removed is gone from them, so it needn't be hidden any more. */
  read(workoutId: string): void {
    let any = false;
    for (const key of [...this.removedUnread]) if (key.startsWith(`${workoutId}|`)) { this.removedUnread.delete(key); any = true; }
    if (any) this.changed();
  }

  private send(body: WeightPut): Promise<PutResult> {
    const key = weightTargetKey(body);
    const previous = this.onTheirWay.get(key) ?? Promise.resolve<PutResult>({ ok: true });
    // One request at a time per target, in the order asked.
    const request = previous.then(() => this.put(body)).catch((): PutResult => ({ ok: false, error: "Couldn't reach HomeHub. Try again." }));
    if (body.lbs === null) this.onTheirWay.set(key, request);
    this.changed();
    void request.then(result => {
      if (body.lbs === null && result.ok) this.removedUnread.add(key);
      if (this.onTheirWay.get(key) === request) this.onTheirWay.delete(key);
      this.changed();
    });
    return request;
  }
}
