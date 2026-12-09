// In-memory request limits for the wall screen's voice endpoints. Speech to
// text costs money per call and the screen has no sign-in, so every limit is
// both per household and across the whole server. Never per IP address (see
// CLAUDE.md "Wall screen" for why).

export class SlidingWindowLimiter {
  private hits = new Map<string, number[]>();

  constructor(private readonly limit: number, private readonly windowMs: number) {}

  private recent(key: string, now: number): number[] {
    const kept = (this.hits.get(key) ?? []).filter(at => now - at < this.windowMs);
    if (kept.length === 0) this.hits.delete(key);
    else this.hits.set(key, kept);
    return kept;
  }

  /** Whether another request fits, without counting it. */
  allows(key: string, now = Date.now()): boolean {
    return this.recent(key, now).length < this.limit;
  }

  record(key: string, now = Date.now()): void {
    const kept = this.recent(key, now);
    kept.push(now);
    this.hits.set(key, kept);
  }
}

export interface LimitRule {
  limiter: SlidingWindowLimiter;
  /** false means one bucket shared by every household. */
  perHousehold: boolean;
}

/**
 * Counts the request against every rule if all of them allow it. Returns
 * false (and counts nothing) if any rule is full.
 */
export function takeVoiceSlot(rules: LimitRule[], householdId: number, now = Date.now()): boolean {
  const keyFor = (rule: LimitRule) => (rule.perHousehold ? `household:${householdId}` : "all");
  if (!rules.every(rule => rule.limiter.allows(keyFor(rule), now))) return false;
  for (const rule of rules) rule.limiter.record(keyFor(rule), now);
  return true;
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

// About 10 seconds of audio each with gpt-4o-mini-transcribe: even the
// whole-server daily cap is well under a dollar a day.
export const TRANSCRIBE_LIMITS: LimitRule[] = [
  { limiter: new SlidingWindowLimiter(10, MINUTE), perHousehold: true },
  { limiter: new SlidingWindowLimiter(150, DAY), perHousehold: true },
  { limiter: new SlidingWindowLimiter(30, MINUTE), perHousehold: false },
  { limiter: new SlidingWindowLimiter(500, DAY), perHousehold: false },
];

// Commands are free (no AI) but can write reminders and check off chores.
export const COMMAND_LIMITS: LimitRule[] = [
  { limiter: new SlidingWindowLimiter(20, MINUTE), perHousehold: true },
  { limiter: new SlidingWindowLimiter(60, MINUTE), perHousehold: false },
];
