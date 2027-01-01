// Pure sleep timer: no runes, so `bun test` can import it. Time comes from the clock (`now`, ms),
// so a sleeping computer does not stretch it.

export const SLEEP_MINUTES = [15, 30, 45, 60] as const;
export const FADE_MS = 10_000;

export type Timer = {
  until: number;
  // the volume to put back; null before the fade starts
  from: number | null;
  // what the fade last set; any other volume means the user moved it
  set: number | null;
  // the user took the volume over, so the fade leaves it alone
  held: boolean;
};

export const newTimer = (minutes: number, now: number): Timer => ({
  until: now + minutes * 60_000,
  from: null,
  set: null,
  held: false,
});

export type Step = {
  // null = done
  timer: Timer | null;
  pause?: boolean;
  // set after any pause, so putting the level back is not heard
  volume?: number;
};

const ours = (t: Timer, volume: number) => t.from !== null && !t.held && volume === t.set;
// the level to put back if the timer stops now; undefined = leave the volume alone
export const restore = (t: Timer, volume: number) => (ours(t, volume) ? t.from! : undefined);

export function tickSleep(t: Timer, now: number, volume: number, playing: boolean): Step {
  const left = t.until - now;
  // paused by the user during the fade, or run out while nothing plays
  if (!playing && (t.from !== null || left <= 0)) return { timer: null, volume: restore(t, volume) };
  if (left <= 0) return { timer: null, pause: true, volume: restore(t, volume) };
  if (left > FADE_MS || !playing || t.held) return { timer: t };
  if (t.from !== null && volume !== t.set) return { timer: { ...t, held: true } };
  const from = t.from ?? volume;
  const next = (from * left) / FADE_MS;
  return { timer: { ...t, from, set: next }, volume: next };
}
