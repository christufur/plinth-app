// Colour-field helpers for Now Playing. Scrim strength is chosen so every ink stays at 4.5:1
// against the mixed cover, including white, black and neon.

export type Rgb = [number, number, number];

const MIN = 4.5;

export function parseCssColor(raw: string): Rgb | null {
  const s = raw.trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s);
  if (hex) {
    const h = hex[1].length === 3 ? hex[1].split("").map((c) => c + c).join("") : hex[1];
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  const rgb = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i.exec(s);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  // what a color-mix() computes to
  const srgb = /^color\(srgb\s+([\d.e-]+)\s+([\d.e-]+)\s+([\d.e-]+)/i.exec(s);
  if (srgb) return [Number(srgb[1]) * 255, Number(srgb[2]) * 255, Number(srgb[3]) * 255];
  return null;
}

const linear = (channel: number) => {
  const s = channel / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};

export function luminance([r, g, b]: Rgb): number {
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

export function contrastRatio(a: Rgb, b: Rgb): number {
  const la = luminance(a);
  const lb = luminance(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

export function mix(cover: Rgb, scrim: Rgb, strength: number): Rgb {
  const t = Math.min(1, Math.max(0, strength));
  return [
    cover[0] * (1 - t) + scrim[0] * t,
    cover[1] * (1 - t) + scrim[1] * t,
    cover[2] * (1 - t) + scrim[2] * t,
  ];
}

function readable(samples: Rgb[], inks: Rgb[], scrim: Rgb, strength: number): boolean {
  for (const sample of samples) {
    const bg = mix(sample, scrim, strength);
    for (const ink of inks) {
      if (contrastRatio(ink, bg) < MIN) return false;
    }
  }
  return true;
}

/** Lowest scrim opacity in 0..1 that keeps every ink at 4.5:1 on every sample. */
export function scrimStrength(samples: Rgb[], inks: Rgb[], scrim: Rgb): number {
  if (!samples.length || !inks.length) return 1;
  if (readable(samples, inks, scrim, 0)) return 0;
  if (!readable(samples, inks, scrim, 1)) return 1;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 16; i++) {
    const mid = (lo + hi) / 2;
    if (readable(samples, inks, scrim, mid)) hi = mid;
    else lo = mid;
  }
  return hi;
}

/** Same strength as the CSS filter on the field, so the scrim is measured on what is really shown. */
export const SATURATE = 1.4;

/** The CSS `saturate()` filter for one colour. */
export function saturate([r, g, b]: Rgb, s = SATURATE): Rgb {
  const grey = 0.213 * r + 0.715 * g + 0.072 * b;
  const clamp = (c: number) => Math.min(255, Math.max(0, grey + s * (c - grey)));
  return [clamp(r), clamp(g), clamp(b)];
}

/** Light theme: lift cover samples toward white so the field stays a pale tint. */
export function tintForTheme(samples: Rgb[], light: boolean): Rgb[] {
  if (!light) return samples;
  const white: Rgb = [255, 255, 255];
  return samples.map((s) => mix(s, white, 0.55));
}

export const AMBIENT_KEY = "ambient";

export function ambientEnabled(store: { getItem(k: string): string | null } | null = typeof localStorage === "undefined" ? null : localStorage): boolean {
  return store?.getItem(AMBIENT_KEY) !== "off";
}

export function setAmbientEnabled(
  on: boolean,
  store: { setItem(k: string, v: string): void } | null = typeof localStorage === "undefined" ? null : localStorage,
) {
  store?.setItem(AMBIENT_KEY, on ? "on" : "off");
}
