// @ts-expect-error run with `bun scripts/themes.ts` (no @types/node installed)
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
// @ts-expect-error run with `bun scripts/themes.ts` (no @types/node installed)
import { basename, join } from "node:path";
// @ts-expect-error run with `bun scripts/themes.ts` (no @types/node installed)
import { fileURLToPath } from "node:url";
import { contrast, parseTheme, type Theme, type ThemeIndex } from "../src/lib/themes";

const dir = fileURLToPath(new URL("../themes", import.meta.url));

export function buildIndex(themesDir = dir): ThemeIndex {
  const files = (readdirSync(themesDir) as string[])
    .filter((f: string) => f.endsWith(".json") && f !== "index.json")
    .sort();
  const themes: Theme[] = [];
  const seen = new Set<string>();

  for (const file of files) {
    const raw = JSON.parse(readFileSync(join(themesDir, file), "utf8")) as unknown;
    const theme = parseTheme(raw);
    const stem = basename(file, ".json");
    if (theme.id !== stem) {
      throw new Error(`${file}: id "${theme.id}" must match filename "${stem}"`);
    }
    if (seen.has(theme.id)) {
      throw new Error(`Duplicate theme id "${theme.id}"`);
    }
    seen.add(theme.id);

    if (theme.license === "unknown") throw new Error(`${file}: a gallery theme needs a license`);

    const failed = contrast(theme).filter((c) => !c.ok);
    if (failed.length) {
      const list = failed.map((c) => `${c.mode} ${c.pair}: ${c.ratio} < ${c.min}`).join(", ");
      throw new Error(`${file}: contrast check failed (${list})`);
    }
    themes.push(theme);
  }

  // keep the default theme first so the gallery always opens on it
  themes.sort((a, b) => (a.id === "plinth" ? -1 : b.id === "plinth" ? 1 : a.id.localeCompare(b.id)));
  return { format: 1, themes };
}

// @ts-expect-error bun's import.meta.main (no @types/bun installed)
if (import.meta.main) {
  const index = buildIndex();
  const out = `${JSON.stringify(index, null, 2)}\n`;
  writeFileSync(join(dir, "index.json"), out);
  console.log(`Built themes/index.json with ${index.themes.length} themes.`);
}
