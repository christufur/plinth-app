# Plinth themes

A theme is one JSON file — no CSS, no URLs, no code.

## Submit a theme

1. Copy [`plinth.json`](plinth.json) to `themes/<your-id>.json`.
2. Set `id` to match the filename (lowercase letters, digits, single hyphens).
3. Fill in `name`, `author`, `version` (`major.minor.patch`), `license` (`MIT`, `CC0-1.0`, or `CC-BY-4.0`), and all 13 `colors` pairs (`light` and `dark`, 6-digit `#rrggbb` hex).
4. Optional fields: `description` (up to 140 chars), `tags` (up to 5 from `warm`, `cool`, `mono`, `pastel`, `vivid`, `high-contrast`, `retro`), `radius` (`square`, `soft`, `round`), `density` (`compact`, `normal`, `roomy`), `font` (`system`, `bricolage`, `figtree`, `newsreader`, `fraunces`, `nunito`, `atkinson`, `mono`, `serif`, `rounded`), `display` (same values as `font`, defaults to `font`, used for titles, headings, and lyrics).
5. Rebuild the index and run the checks:

```sh
bun run themes
bun test
```

6. Open a pull request with your theme file and the updated `themes/index.json`.

## Rules

- Every theme must pass all 36 light and dark contrast checks in `src/lib/themes.ts`.
- Unknown keys, alpha hex, named colours, and `url()` are rejected.
- Do not use product or artist names. A well-known colour palette keeps its own name if its license allows the use: name its author in `author`, and add its copyright line to [`static/THEMES-LICENSE.txt`](../static/THEMES-LICENSE.txt).
