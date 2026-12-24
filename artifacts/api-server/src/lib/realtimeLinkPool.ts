// Realtime connections opened ahead of the next spoken line (routes/kioskSpeech.ts).
// Opening the WebSocket (TCP, TLS, upgrade) is a noticeable part of the wait
// before the first word, so when someone starts talking a few are opened
// ahead and handed to the next lines spoken. An open connection costs nothing
// until it's asked to speak; unused ones close after `idleMs`.
//
// A connection is opened for one model and carries no instructions (each line
// sends its own, with its style), so connections are kept per model: Homie's
// hype style speaks with a larger model than calm (lib/voiceSpeech.ts
// speechModelFor), and taking one for one model never spends or closes
// another model's.
import type { RealtimeLink } from "./voiceSpeech";

export interface RealtimeLinkPool {
  /** An open connection for `model`, if one is waiting. Dead ones are dropped on the way. */
  take(model: string): RealtimeLink | null;
  /** Opens connections for `model` until `max` of them are open or opening. */
  warm(model: string): void;
  /** How many are open for `model` (for tests). */
  size(model: string): number;
}

interface Pooled { model: string; link: RealtimeLink; dead: boolean; timer: ReturnType<typeof setTimeout> }

export function createRealtimeLinkPool(
  open: (model: string, timeoutMs: number) => Promise<RealtimeLink>,
  { max = 2, idleMs = 20_000, timeoutMs = 4_000 }: { max?: number; idleMs?: number; timeoutMs?: number } = {},
): RealtimeLinkPool {
  const pool: Pooled[] = [];
  const opening = new Map<string, number>();

  const drop = (entry: Pooled) => {
    const at = pool.indexOf(entry);
    if (at >= 0) pool.splice(at, 1);
    clearTimeout(entry.timer);
  };

  return {
    take(model) {
      for (const entry of [...pool]) {
        if (entry.dead) {
          drop(entry);
          entry.link.close();
        } else if (entry.model === model) {
          drop(entry);
          return entry.link;
        }
      }
      return null;
    },
    warm(model) {
      for (const entry of [...pool]) if (entry.dead) { drop(entry); entry.link.close(); }
      const waiting = () => pool.filter(entry => entry.model === model).length + (opening.get(model) ?? 0);
      while (waiting() < max) {
        opening.set(model, (opening.get(model) ?? 0) + 1);
        open(model, timeoutMs).then(link => {
          const entry: Pooled = { model, link, dead: false, timer: setTimeout(() => { drop(entry); link.close(); }, idleMs) };
          entry.timer.unref?.();
          link.onError(() => { entry.dead = true; });
          pool.push(entry);
        }, () => undefined).finally(() => { opening.set(model, (opening.get(model) ?? 1) - 1); });
      }
    },
    size(model) {
      return pool.filter(entry => entry.model === model && !entry.dead).length;
    },
  };
}
