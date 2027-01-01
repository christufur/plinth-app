// Turns T3 Code and VS Code themes into Plinth themes. Only colours come along: their CSS and
// syntax colours are made for another app. No text from the file reaches CSS, as in parseTheme.
import { COLOR_KEYS, contrastRatio, mix, parseTheme, toRgb, type ColorKey, type Rgb, type Theme } from "./themes";

type Mode = "light" | "dark";
type Raw = Record<string, unknown>;
type Palette = Partial<Record<ColorKey, Rgb>>;
type Sides = Partial<Record<Mode, Palette>>;
export type Converted = { theme: Theme; notes: string[] };

const isRaw = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);
const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [0, 0, 0];
const DEFAULT_GROUND: Record<Mode, Rgb> = { light: WHITE, dark: [18, 18, 18] };
const DEFAULT_ACCENT: Record<Mode, Rgb> = { light: [0, 94, 196], dark: [51, 153, 255] };
const NEGATIVE: Record<Mode, Rgb> = { light: [196, 36, 42], dark: [229, 72, 77] };

const num = (s: string, whole: number) => (s.endsWith("%") ? (Number.parseFloat(s) / 100) * whole : Number.parseFloat(s));
const byte = (x: number) => Math.min(255, Math.max(0, x));

function oklch(l: number, c: number, h: number): Rgb {
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const L = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const M = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const S = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const gamma = (x: number) => byte(255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055));
  return [
    gamma(4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S),
    gamma(-1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S),
    gamma(-0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S),
  ];
}

/** Hex, rgb() or oklch(); a see-through colour is laid over `under`. */
export function readColor(value: unknown, under: Rgb): Rgb | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  let rgb: Rgb;
  let alpha = 1;
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(text)?.[1];
  if (hex) {
    const full = hex.length <= 4 ? [...hex].map((c) => c + c).join("") : hex;
    rgb = toRgb(`#${full}`);
    if (full.length === 8) alpha = Number.parseInt(full.slice(6), 16) / 255;
  } else {
    const fn = /^(rgba?|oklch)\(([^()]*)\)$/i.exec(text);
    if (!fn) return undefined;
    const parts = fn[2].replace(/\bnone\b/g, "0").split(/[\s,/]+/).filter(Boolean);
    if (parts.length < 3 || parts.length > 4) return undefined;
    if (parts[3] !== undefined) alpha = num(parts[3], 1);
    rgb =
      fn[1].toLowerCase() === "oklch"
        ? oklch(num(parts[0], 1), num(parts[1], 0.4), Number.parseFloat(parts[2]))
        : [byte(num(parts[0], 255)), byte(num(parts[1], 255)), byte(num(parts[2], 255))];
  }
  if (![...rgb, alpha].every(Number.isFinite)) return undefined;
  return mix(rgb, under, Math.min(1, Math.max(0, alpha)));
}

// a hair above the limit, because the result is rounded to whole bytes
const passes = (fg: Rgb, grounds: Rgb[], min: number) => grounds.every((g) => contrastRatio(fg, g) >= min + 0.06);

/** `fg`, moved to black or white only as far as it must be to read on every ground. */
function readable(fg: Rgb, grounds: Rgb[], min: number): Rgb {
  const end = contrastRatio(WHITE, grounds[0]) >= contrastRatio(BLACK, grounds[0]) ? WHITE : BLACK;
  for (let t = 0; t < 1; t += 0.05) {
    const c = mix(end, fg, t);
    if (passes(c, grounds, min)) return c;
  }
  return end;
}

/** Fills what the source did not say and makes every text colour readable. */
function complete(given: Palette, mode: Mode): Record<ColorKey, Rgb> {
  const ground = given.ground ?? DEFAULT_GROUND[mode];
  const text = readable(given.text ?? (mode === "dark" ? [242, 242, 242] : [20, 20, 20]), [ground], 7);
  // a ground that the text cannot be read on moves to the page's ground, and keeps what it can of its own look
  const step = (own: Rgb | undefined, share: number, min: number) => {
    const c = own ?? mix(text, ground, share);
    for (let t = 1; t > 0; t -= 0.05) {
      const m = mix(c, ground, t);
      if (passes(text, [m], min)) return m;
    }
    return ground;
  };
  const surface = step(given.surface, 0.05, 7);
  const overlay = step(given.overlay, mode === "dark" ? 0.08 : 0, 7);
  const raised = step(given.raised, 0.11, 4.8);
  const all = [ground, surface, overlay, raised];

  let accent = readable(given.accent ?? DEFAULT_ACCENT[mode], [ground, overlay], 4.5);
  // the playing row is the accent at 14 % over the ground, so it moves with the accent
  for (let i = 0; i < 20 && !passes(accent, [mix(accent, ground, 0.14)], 4.5); i++) {
    accent = mix(mode === "dark" ? WHITE : BLACK, accent, 0.06);
  }
  const primary = given.primary ?? text;
  const control = given.control && passes(given.control, [ground], 1.3) ? given.control : mix(text, ground, 0.28);
  return {
    ground,
    surface,
    raised,
    overlay,
    rule: given.rule ?? mix(text, ground, 0.12),
    control,
    text,
    muted: readable(given.muted ?? mix(text, ground, 0.72), all, 4.5),
    faint: readable(given.faint ?? mix(text, ground, 0.6), [ground, overlay], 4.5),
    accent,
    primary,
    onPrimary: readable(given.onPrimary ?? ground, [primary], 4.5),
    negative: readable(given.negative ?? NEGATIVE[mode], [ground], 4.5),
  };
}

const toHex = (c: Rgb) => `#${c.map((x) => Math.round(x).toString(16).padStart(2, "0")).join("")}`;

function build(name: string, author: string, from: "t3" | "vscode", sides: Sides, notes: string[], description?: string): Converted {
  const has: Mode = sides.dark ? "dark" : "light";
  const missing: Mode | null = sides.light && sides.dark ? null : has === "dark" ? "light" : "dark";
  if (missing) {
    const accent = sides[has]?.accent;
    sides[missing] = { accent, ground: accent && mix(accent, DEFAULT_GROUND[missing], 0.04) };
    notes.push(`It has only a ${has} side, so Plinth made the ${missing} side from its accent colour.`);
  }
  const light = complete(sides.light ?? {}, "light");
  const dark = complete(sides.dark ?? {}, "dark");
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  // a name in another script leaves no slug, and two of those must not replace each other
  const stem = slug || [...name].map((c) => c.codePointAt(0)!.toString(36)).join("");
  const theme = parseTheme({
    format: 1,
    // the suffix keeps an imported theme from replacing one of Plinth's with the same name
    id: `${stem.slice(0, 32).replace(/-+$/, "")}-${from}`,
    name: name.slice(0, 40).trim(),
    author: author.slice(0, 40).trim(),
    version: "1.0.0",
    license: "unknown",
    description: description?.slice(0, 140) || undefined,
    colors: Object.fromEntries(COLOR_KEYS.map((k) => [k, { light: toHex(light[k]), dark: toHex(dark[k]) }])),
  });
  return { theme, notes };
}

const word = (v: unknown, fallback: string) => (typeof v === "string" && v.trim() ? v.trim() : fallback);

/** The first of these roles that the source has, laid over its ground. */
const picker = (colors: Raw, ground: Rgb) => (...keys: string[]) => {
  for (const k of keys) {
    const c = readColor(colors[k], ground);
    if (c) return c;
  }
  return undefined;
};

function t3Side(colors: Raw, seeds: Raw, mode: Mode): Palette {
  const ground = readColor(colors.canvas ?? seeds.canvas, DEFAULT_GROUND[mode]) ?? DEFAULT_GROUND[mode];
  const pick = picker({ ...colors, accent: colors.accent ?? seeds.accent }, ground);
  return {
    ground,
    surface: pick("sidebar", "chrome", "surface"),
    raised: pick("sidebarRowActive", "surfaceRaised", "secondary"),
    overlay: pick("surfaceOverlay", "surfaceRaised"),
    rule: pick("border"),
    control: pick("input", "border"),
    text: pick("text"),
    muted: pick("textMuted", "mutedForeground"),
    faint: pick("placeholder", "iconMuted"),
    accent: pick("accent"),
    primary: pick("messageAction", "accent"),
    onPrimary: pick("messageActionForeground", "accentForeground"),
    negative: pick("error"),
  };
}

function fromT3(raw: Raw): Converted {
  const mode: Mode = raw.appearance === "light" ? "light" : "dark";
  const other: Mode = mode === "light" ? "dark" : "light";
  const sides: Sides = { [mode]: t3Side(isRaw(raw.colors) ? raw.colors : {}, raw, mode) };
  const variant = isRaw(raw.variants) ? raw.variants[other] : undefined;
  if (isRaw(variant)) sides[other] = t3Side(variant, {}, other);
  const notes = raw.css ? ["Its custom CSS is made for T3 Code and was left out."] : [];
  return build(word(raw.name, "T3 Code theme"), word(raw.author, "T3 Code theme"), "t3", sides, notes, word(raw.description, ""));
}

const isGrey = (c: Rgb) => Math.max(...c) - Math.min(...c) < 40;

function fromVsCode(raw: Raw, fileName: string): Converted {
  const colors = isRaw(raw.colors) ? raw.colors : {};
  if (!readColor(colors["editor.background"], BLACK)) {
    throw new Error("This VS Code theme has no editor background colour. It may be only a part of another theme file");
  }
  const ground = readColor(colors["editor.background"], BLACK)!;
  const mode: Mode = contrastRatio(ground, WHITE) >= contrastRatio(ground, BLACK) ? "dark" : "light";
  const pick = picker(colors, ground);
  // themes put their colour in different places, and many buttons are grey
  const accents = ["activityBarBadge.background", "progressBar.background", "textLink.foreground", "button.background", "focusBorder"]
    .map((k) => pick(k))
    .filter((c) => c !== undefined);
  const side: Palette = {
    ground,
    surface: pick("sideBar.background", "activityBar.background"),
    raised: pick("list.activeSelectionBackground", "list.inactiveSelectionBackground"),
    overlay: pick("menu.background", "editorWidget.background", "dropdown.background"),
    rule: pick("sideBar.border", "panel.border", "editorGroup.border"),
    control: pick("input.border", "dropdown.border"),
    text: pick("editor.foreground", "foreground"),
    muted: pick("descriptionForeground", "sideBar.foreground"),
    faint: pick("input.placeholderForeground", "editorLineNumber.foreground"),
    accent: accents.find((c) => !isGrey(c)) ?? accents[0],
    primary: pick("button.background"),
    onPrimary: pick("button.foreground"),
    negative: pick("errorForeground", "editorError.foreground"),
  };
  const fallback = fileName.replace(/\.jsonc?$/i, "").replace(/[-_ ]color[-_ ]theme$/i, "").replace(/[-_]+/g, " ");
  return build(word(raw.name ?? raw.label, fallback || "VS Code theme"), word(raw.author, "VS Code theme"), "vscode", { [mode]: side }, []);
}

/** VS Code's files are JSON with comments and commas at the end. */
function readJson(text: string): unknown {
  const string = String.raw`"(?:\\.|[^"\\])*"`;
  const keepStrings = (m: string) => (m.startsWith('"') ? m : "");
  return JSON.parse(
    text
      .replace(/^\uFEFF/, "")
      .replace(new RegExp(String.raw`${string}|\/\/[^\n\r]*|\/\*[\s\S]*?\*\/`, "g"), keepStrings)
      .replace(new RegExp(String.raw`${string}|,(?=\s*[}\]])`, "g"), keepStrings),
  );
}

/** Reads a Plinth, T3 Code or VS Code theme. */
export function readTheme(text: string, fileName = ""): Converted {
  let raw: unknown;
  try {
    raw = readJson(text);
  } catch {
    throw new Error("Theme file is not valid JSON");
  }
  if (isRaw(raw) && raw.format === undefined) {
    if (raw.version === 1 && (raw.appearance === "light" || raw.appearance === "dark")) return fromT3(raw);
    if (raw.tokenColors !== undefined || (isRaw(raw.colors) && Object.keys(raw.colors).some((k) => k.includes(".")))) {
      return fromVsCode(raw, fileName);
    }
    throw new Error("This is not a Plinth, T3 Code or VS Code theme");
  }
  return { theme: parseTheme(raw), notes: [] };
}
