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

/** How much the cover's colours are pushed apart before they are toned. */
export const SATURATE = 1.8;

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

/** Box blur of RGBA pixels, in place. Three passes look like a Gaussian; Safari's canvas has no blur of its own. */
export function blur(px: Uint8ClampedArray, size: number, radius: number, passes = 3) {
  const line = new Float32Array(size * 3);
  for (let pass = 0; pass < passes * 2; pass++) {
    const across = pass % 2 === 0;
    const step = across ? 4 : size * 4;
    for (let row = 0; row < size; row++) {
      const start = across ? row * size * 4 : row * 4;
      for (let i = 0; i < size; i++) for (let c = 0; c < 3; c++) line[i * 3 + c] = px[start + i * step + c];
      for (let c = 0; c < 3; c++) {
        const at = (i: number) => line[Math.min(size - 1, Math.max(0, i)) * 3 + c];
        let sum = 0;
        for (let i = -radius; i <= radius; i++) sum += at(i);
        for (let i = 0; i < size; i++) {
          px[start + i * step + c] = sum / (2 * radius + 1);
          sum += at(i + radius + 1) - at(i - radius);
        }
      }
    }
  }
}

const apart = (a: Rgb, b: Rgb) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Turns the hue of a colour by `deg`; greys stay as they are. */
function turnHue([r, g, b]: Rgb, deg: number): Rgb {
  const a = (deg * Math.PI) / 180;
  const cos = Math.cos(a);
  const k = (1 - cos) / 3;
  const s = Math.sin(a) * Math.sqrt(1 / 3);
  const clamp = (c: number) => Math.min(255, Math.max(0, c));
  return [
    clamp(r * (cos + k) + g * (k - s) + b * (k + s)),
    clamp(r * (k + s) + g * (cos + k) + b * (k - s)),
    clamp(r * (k - s) + g * (k + s) + b * (cos + k)),
  ];
}

/** Three colours of the cover, the leading one first. A cover with fewer gets neighbours of what it has. */
export function coverColours(samples: Rgb[]): [Rgb, Rgb, Rgb] {
  const buckets = new Map<number, { sum: Rgb; n: number }>();
  for (const c of samples) {
    const key = (c[0] >> 6) * 16 + (c[1] >> 6) * 4 + (c[2] >> 6);
    const b = buckets.get(key) ?? { sum: [0, 0, 0] as Rgb, n: 0 };
    for (let i = 0; i < 3; i++) b.sum[i] += c[i];
    b.n++;
    buckets.set(key, b);
  }
  // colourful pixels count for more, so a red mark on a white sleeve is not lost
  const ranked = [...buckets.values()]
    .map(({ sum, n }) => {
      const c = sum.map((v) => v / n) as Rgb;
      return { c, score: n * (0.25 + (Math.max(...c) - Math.min(...c)) / 255) };
    })
    .sort((a, b) => b.score - a.score);
  const picked: Rgb[] = [];
  for (const { c, score } of ranked) {
    if (picked.length < 3 && score > samples.length * 0.01 && picked.every((p) => apart(p, c) > 70)) picked.push(c);
  }
  const first = picked[0] ?? ranked[0]?.c ?? [128, 128, 128];
  const second = picked[1] ?? turnHue(first, -22);
  const third = picked[2] ?? turnHue(picked[1] ?? first, picked[1] ? -20 : -40);
  return [first, second, third];
}

/**
 * A cover colour as the field may show it: never so faint that it vanishes into the ground, never so
 * strong that an ink on it drops under 4.5:1.
 */
export function tone(colour: Rgb, inks: Rgb[], ground: Rgb): Rgb {
  const dark = luminance(ground) < 0.18;
  let c = colour;
  // black on a dark ground, white on a light one: move it far enough to be seen
  const edge = dark ? 0.045 : 0.74;
  const short = (x: Rgb) => (dark ? luminance(x) < edge : luminance(x) > edge);
  // a dim colour is first turned up as it is, so navy stays navy and does not turn grey
  const top = Math.max(...c);
  if (dark && top > 12 && short(c)) {
    const most = Math.min(4, 255 / top);
    let k = 1;
    while (k < most && short(c.map((v) => v * k) as Rgb)) k += 0.1;
    c = c.map((v) => v * Math.min(k, most)) as Rgb;
  }
  if (short(c)) {
    const toward: Rgb = dark ? [150, 150, 158] : [120, 120, 128];
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 10; i++) {
      const mid = (lo + hi) / 2;
      if (short(mix(c, toward, mid))) lo = mid;
      else hi = mid;
    }
    c = mix(c, toward, hi);
  }
  return mix(c, ground, scrimStrength([c], inks, ground));
}

/**
 * One soft area as RGBA pixels: a lopsided cloud, so that turning it is seen, clear at the rim. `seed`
 * changes its outline.
 */
export function cloud(colour: Rgb, size: number, seed: number): Uint8ClampedArray<ArrayBuffer> {
  const px = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = ((x + 0.5) / size) * 2 - 1;
      const v = (((y + 0.5) / size) * 2 - 1) * 1.55;
      const angle = Math.atan2(v, u);
      const rim = 0.82 + 0.11 * Math.sin(2 * angle + seed) + 0.07 * Math.sin(3 * angle - seed * 2);
      // a broad full middle, so the shape and where it goes can be seen
      const t = Math.min(1, Math.max(0, 1 - Math.hypot(u, v) / rim) * 1.35);
      const i = (y * size + x) * 4;
      px.set(colour, i);
      px[i + 3] = 255 * t * t * (3 - 2 * t);
    }
  }
  return px;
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
