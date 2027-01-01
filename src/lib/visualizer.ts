// Pure parts of the visualizer: smoothing and the single switch.

export const BINS = 32;

export type VisualizerStatus = "live" | "idle" | "no-sound" | "unsupported";

/** Moves `shown` (0..1) toward a `spectrum` array (0..255): fast up, slow down. Returns the highest level left. */
export function follow(shown: Float32Array, target: ArrayLike<number>, dtMs: number): number {
  const up = 1 - Math.exp(-dtMs / 45);
  const down = 1 - Math.exp(-dtMs / 320);
  let max = 0;
  for (let i = 0; i < shown.length; i++) {
    const to = (target[i] ?? 0) / 255;
    shown[i] += (to - shown[i]) * (to > shown[i] ? up : down);
    if (shown[i] > max) max = shown[i];
  }
  return max;
}

/** Mean level of the bins `from`..`to` (end not counted). */
export function band(levels: Float32Array, from: number, to: number): number {
  let sum = 0;
  for (let i = from; i < to; i++) sum += levels[i];
  return sum / (to - from);
}

/** Three-pass [1, 2, 1]/4 spatial smoothing across bins so adjacent levels form continuous hills. */
export function smooth(src: Float32Array, dst: Float32Array, scratch: Float32Array): void {
  dst.set(src);
  const n = dst.length;
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 0; i < n; i++) {
      const l = i > 0 ? dst[i - 1] : dst[i];
      const r = i + 1 < n ? dst[i + 1] : dst[i];
      scratch[i] = (dst[i] * 2 + l + r) * 0.25;
    }
    dst.set(scratch);
  }
}

/** Single switch in Settings for Now Playing and the mini player, off by default. */
export const VISUALIZER_KEY = "visualizer";

const storage = () => (typeof localStorage === "undefined" ? null : localStorage);

export function visualizerEnabled(key = VISUALIZER_KEY, store: { getItem(k: string): string | null } | null = storage()): boolean {
  return store?.getItem(key) === "on";
}

export function setVisualizerEnabled(key: string, on: boolean, store: { setItem(k: string, v: string): void } | null = storage()) {
  store?.setItem(key, on ? "on" : "off");
}
