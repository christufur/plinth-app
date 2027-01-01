export const COLOR_KEYS = [
  "ground",
  "surface",
  "raised",
  "overlay",
  "rule",
  "control",
  "text",
  "muted",
  "faint",
  "accent",
  "primary",
  "onPrimary",
  "negative",
] as const;

export type ColorKey = (typeof COLOR_KEYS)[number];
export type ColorPair = { light: string; dark: string };
export type ThemeColors = Record<ColorKey, ColorPair>;

// "unknown" is for a theme imported from another app; the gallery does not take it
export const LICENSES = ["MIT", "CC0-1.0", "CC-BY-4.0", "unknown"] as const;
export type ThemeLicense = (typeof LICENSES)[number];

export const TAGS = ["warm", "cool", "mono", "pastel", "vivid", "high-contrast", "retro"] as const;
export type ThemeTag = (typeof TAGS)[number];

export const RADII = ["square", "soft", "round"] as const;
export type RadiusChoice = (typeof RADII)[number];

export const DENSITIES = ["compact", "normal", "roomy"] as const;
export type DensityChoice = (typeof DENSITIES)[number];

export const FONTS = [
  "system",
  "bricolage",
  "figtree",
  "newsreader",
  "fraunces",
  "nunito",
  "atkinson",
  "mono",
  "serif",
  "rounded",
] as const;
export type FontChoice = (typeof FONTS)[number];

export const isFontChoice = (v: unknown): v is FontChoice =>
  typeof v === "string" && (FONTS as readonly string[]).includes(v);

export const FONT_LABEL: Record<FontChoice, string> = {
  system: "System",
  bricolage: "Bricolage Grotesque",
  figtree: "Figtree",
  newsreader: "Newsreader",
  fraunces: "Fraunces",
  nunito: "Nunito",
  atkinson: "Atkinson Hyperlegible Next",
  mono: "JetBrains Mono",
  serif: "System serif",
  rounded: "System rounded",
};

export type Theme = {
  format: 1;
  id: string;
  name: string;
  author: string;
  version: string;
  license: ThemeLicense;
  description?: string;
  tags?: ThemeTag[];
  colors: ThemeColors;
  radius: RadiusChoice;
  density: DensityChoice;
  font: FontChoice;
  display: FontChoice;
};

export type ContrastCheck = {
  mode: "light" | "dark";
  pair: string;
  ratio: number;
  min: number;
  ok: boolean;
};

export type ThemeIndex = {
  format: 1;
  themes: Theme[];
  removed?: { id: string; reason: string }[];
};

const ROOT_KEYS = new Set([
  "$schema",
  "format",
  "id",
  "name",
  "author",
  "version",
  "license",
  "description",
  "tags",
  "colors",
  "radius",
  "density",
  "font",
  "display",
]);
const COLOR_KEY_SET = new Set<string>(COLOR_KEYS);
const PAIR_KEYS = new Set(["light", "dark"]);
const ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const VERSION_RE = /^\d+\.\d+\.\d+$/;
const HEX_RE = /^#[0-9a-fA-F]{6}$/;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function checkKeys(obj: Record<string, unknown>, allowed: Set<string>, where: string) {
  for (const k of Object.keys(obj)) {
    if (!allowed.has(k)) throw new Error(`Unknown key "${k}" in ${where}`);
  }
}

function parseHex(value: unknown, where: string): string {
  if (typeof value !== "string" || !HEX_RE.test(value)) {
    throw new Error(`${where} must be a 6-digit hex colour like #1a2b3c`);
  }
  // rebuild the hex string from parsed bytes so no author text ever reaches CSS
  const r = Number.parseInt(value.slice(1, 3), 16);
  const g = Number.parseInt(value.slice(3, 5), 16);
  const b = Number.parseInt(value.slice(5, 7), 16);
  const h = (n: number) => n.toString(16).padStart(2, "0");
  return `#${h(r)}${h(g)}${h(b)}`;
}

function parseChoice<T extends string>(value: unknown, allowed: readonly T[], fallback: T, name: string): T {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
    throw new Error(`${name} must be one of: ${allowed.join(", ")}`);
  }
  return value as T;
}

function parseText(value: unknown, name: string, min: number, max: number): string {
  if (typeof value !== "string") throw new Error(`${name} must be text`);
  if (value.length < min || (min > 0 && value.trim().length === 0)) {
    throw new Error(`${name} cannot be empty`);
  }
  if (value.length > max) {
    throw new Error(`${name} must be at most ${max} characters`);
  }
  return value;
}

export function parseTheme(json: unknown): Theme {
  if (!isRecord(json)) throw new Error("Theme must be a JSON object");
  checkKeys(json, ROOT_KEYS, "theme");

  if (json.$schema !== undefined && typeof json.$schema !== "string") {
    throw new Error("$schema must be text");
  }
  if (json.format !== 1) {
    throw new Error("format must be 1");
  }

  const id = parseText(json.id, "id", 1, 40);
  if (!ID_RE.test(id)) {
    throw new Error("id must use lowercase letters, digits, and single hyphens");
  }
  const name = parseText(json.name, "name", 1, 40);
  const author = parseText(json.author, "author", 1, 40);

  if (typeof json.version !== "string" || !VERSION_RE.test(json.version)) {
    throw new Error("version must be major.minor.patch (for example 1.0.0)");
  }
  const version = json.version;

  if (typeof json.license !== "string" || !(LICENSES as readonly string[]).includes(json.license)) {
    throw new Error(`license must be one of: ${LICENSES.join(", ")}`);
  }
  const license = json.license as ThemeLicense;

  let description: string | undefined;
  if (json.description !== undefined) {
    description = parseText(json.description, "description", 0, 140);
  }

  let tags: ThemeTag[] | undefined;
  if (json.tags !== undefined) {
    if (!Array.isArray(json.tags)) throw new Error("tags must be a list");
    if (json.tags.length > 5) throw new Error("tags may have at most 5 items");
    const seen = new Set<string>();
    const out: ThemeTag[] = [];
    for (const item of json.tags) {
      if (typeof item !== "string" || !(TAGS as readonly string[]).includes(item)) {
        throw new Error(`Unknown tag "${String(item)}"; allowed: ${TAGS.join(", ")}`);
      }
      if (seen.has(item)) throw new Error(`Duplicate tag "${item}"`);
      seen.add(item);
      out.push(item as ThemeTag);
    }
    tags = out;
  }

  if (!isRecord(json.colors)) throw new Error("colors must be an object");
  checkKeys(json.colors, COLOR_KEY_SET, "colors");

  const colors = {} as ThemeColors;
  for (const key of COLOR_KEYS) {
    const pair = json.colors[key];
    if (!isRecord(pair)) throw new Error(`colors.${key} must be an object with light and dark hex colours`);
    checkKeys(pair, PAIR_KEYS, `colors.${key}`);
    colors[key] = {
      light: parseHex(pair.light, `colors.${key}.light`),
      dark: parseHex(pair.dark, `colors.${key}.dark`),
    };
  }

  const radius = parseChoice(json.radius, RADII, "soft", "radius");
  const density = parseChoice(json.density, DENSITIES, "normal", "density");
  const font = parseChoice(json.font, FONTS, "system", "font");
  const display = parseChoice(json.display, FONTS, font, "display");

  const theme: Theme = {
    format: 1,
    id,
    name,
    author,
    version,
    license,
    colors,
    radius,
    density,
    font,
    display,
  };
  if (description !== undefined) theme.description = description;
  if (tags !== undefined) theme.tags = tags;
  return theme;
}

// locked YouTube brand red from src/app.css; themes must keep readable contrast against it
const YT = { light: "#c4302b", dark: "#ff4e45" } as const;

export type Rgb = [number, number, number];

export const toRgb = (hex: string): Rgb => [
  Number.parseInt(hex.slice(1, 3), 16),
  Number.parseInt(hex.slice(3, 5), 16),
  Number.parseInt(hex.slice(5, 7), 16),
];

const linear = (channel: number) => {
  const s = channel / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};

const luminance = ([r, g, b]: Rgb) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);

export const contrastRatio = (a: Rgb, b: Rgb) => {
  const la = luminance(a);
  const lb = luminance(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
};

export const mix = (a: Rgb, b: Rgb, t: number): Rgb => [
  a[0] * t + b[0] * (1 - t),
  a[1] * t + b[1] * (1 - t),
  a[2] * t + b[2] * (1 - t),
];

export function contrast(theme: Theme): ContrastCheck[] {
  const out: ContrastCheck[] = [];
  for (const mode of ["light", "dark"] as const) {
    const c = {} as Record<ColorKey, Rgb>;
    for (const k of COLOR_KEYS) c[k] = toRgb(theme.colors[k][mode]);
    const yt = toRgb(YT[mode]);
    // playing row tint matches color-mix(in srgb, var(--accent) 14%, transparent) in src/app.css
    const active = mix(c.accent, c.ground, 0.14);

    const need: [string, string, Rgb, Rgb, number][] = [];
    for (const bg of ["ground", "surface", "overlay"] as const) {
      need.push(["text", bg, c.text, c[bg], 7], ["muted", bg, c.muted, c[bg], 4.5]);
    }
    need.push(["text", "raised", c.text, c.raised, 4.5], ["muted", "raised", c.muted, c.raised, 4.5]);
    need.push(["faint", "ground", c.faint, c.ground, 4.5], ["faint", "overlay", c.faint, c.overlay, 4.5]);
    need.push(
      ["accent", "ground", c.accent, c.ground, 4.5],
      ["accent", "playing row", c.accent, active, 4.5],
      ["text", "playing row", c.text, active, 4.5],
      ["accent", "overlay", c.accent, c.overlay, 3],
    );
    need.push(["onPrimary", "primary", c.onPrimary, c.primary, 4.5]);
    need.push(["negative", "ground", c.negative, c.ground, 4.5], ["yt (locked)", "ground", yt, c.ground, 4.5]);
    need.push(["control", "ground", c.control, c.ground, 1.3]);

    for (const [fg, bg, x, y, min] of need) {
      const r = contrastRatio(x, y);
      out.push({ mode, pair: `${fg} on ${bg}`, ratio: +r.toFixed(2), min, ok: r >= min });
    }
  }
  return out;
}

const COLOR_VAR: Record<ColorKey, string> = {
  ground: "--ground",
  surface: "--surface",
  raised: "--raised",
  overlay: "--overlay",
  rule: "--rule",
  control: "--control",
  text: "--text",
  muted: "--muted",
  faint: "--faint",
  accent: "--accent",
  primary: "--primary",
  onPrimary: "--on-primary",
  negative: "--negative",
};

const RADIUS_VARS: Record<RadiusChoice, Record<string, string>> = {
  square: {
    "--radius-small": "0px",
    "--radius-control": "0px",
    "--radius-row": "0px",
    "--radius-dialog": "0px",
    "--radius-pill": "0px",
  },
  soft: {
    "--radius-small": "4px",
    "--radius-control": "6px",
    "--radius-row": "8px",
    "--radius-dialog": "16px",
    "--radius-pill": "999px",
  },
  round: {
    "--radius-small": "8px",
    "--radius-control": "12px",
    "--radius-row": "14px",
    "--radius-dialog": "24px",
    "--radius-pill": "999px",
  },
};

const DENSITY_VARS: Record<DensityChoice, Record<string, string>> = {
  compact: { "--row-h": "28px", "--pad": "20px" },
  normal: { "--row-h": "36px", "--pad": "28px" },
  roomy: { "--row-h": "44px", "--pad": "36px" },
};

export const FONT_VAR: Record<FontChoice, string> = {
  mono: '"JetBrains Mono", ui-monospace, monospace',
  system: "system-ui, -apple-system, sans-serif",
  serif: "ui-serif, Georgia, serif",
  rounded: "ui-rounded, system-ui, sans-serif",
  bricolage: '"Bricolage Grotesque", system-ui, -apple-system, sans-serif',
  figtree: '"Figtree", system-ui, -apple-system, sans-serif',
  newsreader: '"Newsreader", ui-serif, Georgia, system-ui, serif',
  fraunces: '"Fraunces", ui-serif, Georgia, system-ui, serif',
  nunito: '"Nunito", ui-rounded, system-ui, -apple-system, sans-serif',
  atkinson: '"Atkinson Hyperlegible Next", system-ui, -apple-system, sans-serif',
};

const DISPLAY_TUNE: Record<FontChoice, { tracking: string; weight: string }> = {
  system: { tracking: "-0.025em", weight: "700" },
  bricolage: { tracking: "-0.025em", weight: "700" },
  figtree: { tracking: "-0.02em", weight: "700" },
  newsreader: { tracking: "-0.015em", weight: "600" },
  fraunces: { tracking: "-0.02em", weight: "600" },
  nunito: { tracking: "-0.01em", weight: "700" },
  atkinson: { tracking: "-0.005em", weight: "700" },
  mono: { tracking: "-0.02em", weight: "600" },
  serif: { tracking: "-0.015em", weight: "600" },
  rounded: { tracking: "-0.015em", weight: "700" },
};

export function fontVars(font: FontChoice, display: FontChoice = font): Record<string, string> {
  const tune = DISPLAY_TUNE[display];
  return {
    "--font": FONT_VAR[font],
    "--font-display": FONT_VAR[display],
    "--display-tracking": tune.tracking,
    "--display-weight": tune.weight,
  };
}

export function cssVars(theme: Theme): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const key of COLOR_KEYS) {
    const pair = theme.colors[key];
    vars[COLOR_VAR[key]] = `light-dark(${pair.light}, ${pair.dark})`;
  }
  Object.assign(vars, RADIUS_VARS[theme.radius]);
  Object.assign(vars, DENSITY_VARS[theme.density]);
  Object.assign(vars, fontVars(theme.font, theme.display ?? theme.font));
  return vars;
}

export function cmpVersion(a: string, b: string): number {
  const pa = a.split(".").map((n) => Number.parseInt(n, 10));
  const pb = b.split(".").map((n) => Number.parseInt(n, 10));
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return 0;
}
