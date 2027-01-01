// Pure helpers for the artists view: list order and letter heads, and what kind of release an album is.

export const sortName = (name: string) => name.trim().replace(/^the\s+/i, "") || name.trim();

export function letterOf(name: string): string {
  // accents fold into their base letter; digits, symbols and other scripts share "#"
  const first = sortName(name).normalize("NFD").charAt(0).toUpperCase();
  return first >= "A" && first <= "Z" ? first : "#";
}

export function sortArtists<T>(list: readonly [string, T][]): [string, T][] {
  const rank = (name: string) => (letterOf(name) === "#" ? 1 : 0);
  const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
  // by head first: a locale can sort a name away from its letter (Å after Z, ß inside S), and a head that
  // comes twice is a duplicate key in the list
  return [...list].sort(
    (a, b) =>
      rank(a[0]) - rank(b[0]) ||
      letterOf(a[0]).localeCompare(letterOf(b[0]), "en") ||
      collator.compare(sortName(a[0]), sortName(b[0])),
  );
}

export type ListRow<T> =
  | { kind: "letter"; letter: string; top: number }
  | { kind: "artist"; name: string; value: T; index: number; top: number };

export const LETTER_H = 28;
export const ARTIST_H = 52;

// `list` is already in sortArtists order; `top` is the row's offset, so the visible slice needs no measuring
export function listRows<T>(list: readonly [string, T][]): { rows: ListRow<T>[]; height: number } {
  const rows: ListRow<T>[] = [];
  let top = 0;
  let letter = "";
  list.forEach(([name, value], index) => {
    const next = letterOf(name);
    if (next !== letter) {
      letter = next;
      rows.push({ kind: "letter", letter, top });
      top += LETTER_H;
    }
    rows.push({ kind: "artist", name, value, index, top });
    top += ARTIST_H;
  });
  return { rows, height: top };
}

// the letter that stays at the top of the list, and how far (in px, 0 or less) the next head has pushed it
export function stuckLetter(rows: readonly { kind: string; letter?: string; top: number }[], y: number) {
  const at = rowAtOffset(rows, y);
  let i = at;
  while (i >= 0 && rows[i]?.kind !== "letter") i--;
  let next = at + 1;
  while (next < rows.length && rows[next].top < y + LETTER_H && rows[next].kind !== "letter") next++;
  const push = rows[next]?.kind === "letter" ? Math.min(0, rows[next].top - y - LETTER_H) : 0;
  return { letter: rows[i]?.letter ?? "", shift: push };
}

// index of the last row that starts at or above `y`
export function rowAtOffset(rows: readonly { top: number }[], y: number): number {
  let lo = 0;
  let hi = rows.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (rows[mid].top <= y) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

// the typed letters jump to the first name that starts with them; -1 = none
export function jumpTo(names: readonly string[], typed: string): number {
  const want = typed.toLocaleLowerCase();
  return names.findIndex((n) => sortName(n).toLocaleLowerCase().startsWith(want));
}

export type ReleaseKind = "album" | "single" | "live" | "compilation";

// only clear wording counts: "Live Through This" is not a live album
const LIVE = /\blive (at|in|from|on)\b|[([]live\b|[-–:] live$|\bunplugged\b/i;
const COMPILATION = /\bgreatest hits\b|\bbest of\b|\banthology\b|\bcompilation\b|\bessentials\b|\bcollected (works|singles)\b/i;

export function releaseKind(
  title: string,
  tracks: readonly { title: string; secs: number; genre?: string | null }[],
): ReleaseKind {
  if (/ - (single|ep)$/i.test(title)) return "single";
  if (COMPILATION.test(title) || (!!tracks.length && tracks.every((t) => /^compilation$/i.test(t.genre?.trim() ?? "")))) {
    return "compilation";
  }
  if (LIVE.test(title) || (tracks.length > 1 && tracks.every((t) => LIVE.test(t.title)))) return "live";
  const secs = tracks.reduce((s, t) => s + t.secs, 0);
  if (tracks.length <= 3 || (tracks.length <= 6 && secs < 30 * 60)) return "single";
  return "album";
}
