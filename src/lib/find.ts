// Pure search ranking for quick search: no runes, so `bun test` can import it

// lower case, no accents, no punctuation. Only Latin-style accents go: other marks (Japanese
// dakuten) change the letter, and both sides are normalised the same way
export const norm = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f'’]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();

// `name` is what the row is called; `all` is every searchable word, each with a space before it
export type Entry<T> = { item: T; name: string; all: string };

export const entry = <T>(item: T, name: string, ...more: (string | null | undefined)[]): Entry<T> => {
  const n = norm(name);
  const rest = more.map((m) => (m ? norm(m) : "")).filter(Boolean);
  return { item, name: n, all: ` ${[n, ...rest].join(" ")}` };
};

export type Hit<T> = { item: T; score: number };

// higher is better; 0 = no match. `q` is normalised, `words` are " word" (so a hit is a word start)
function score(e: Entry<unknown>, q: string, words: string[]) {
  const at = e.name.indexOf(q);
  if (at === 0) return e.name.length === q.length ? 6 : 5;
  if (at > 0) return e.name[at - 1] === " " || e.name.includes(` ${q}`) ? 4 : 3;
  // several words, over title, artist and album
  let starts = true;
  for (const w of words) {
    if (e.all.includes(w)) continue;
    starts = false;
    if (!e.all.includes(w.slice(1))) return 0;
  }
  return starts ? 2 : 1;
}

// the best `limit` entries, best first. One pass with a short sorted list, so no full sort;
// `plays` is asked only for entries good enough to be kept, and only breaks ties
export function rank<T>(entries: readonly Entry<T>[], query: string, limit: number, plays?: (item: T) => number): Hit<T>[] {
  const q = norm(query);
  if (!q || limit < 1) return [];
  const words = q.split(" ").map((w) => ` ${w}`);
  const top: (Hit<T> & { plays: number })[] = [];
  for (const e of entries) {
    const s = score(e, q, words);
    if (!s) continue;
    const full = top.length === limit;
    if (full && s < top[limit - 1].score) continue;
    const p = plays?.(e.item) ?? 0;
    let i = top.length;
    // equal score and plays keeps the list order
    while (i > 0 && (top[i - 1].score < s || (top[i - 1].score === s && top[i - 1].plays < p))) i--;
    if (i === limit) continue;
    top.splice(i, 0, { item: e.item, score: s, plays: p });
    if (full) top.pop();
  }
  return top;
}

const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f'’]/g, "").toLowerCase();

// `text` cut into parts, with the ones the query matched flagged, so they can be set bolder
export function marks(text: string, query: string): { text: string; hit: boolean }[] {
  let folded = "";
  // for each folded unit, the place in `text` it came from
  const from: number[] = [];
  let i = 0;
  for (const ch of text) {
    for (const f of fold(ch)) {
      folded += f;
      for (let k = 0; k < f.length; k++) from.push(i);
    }
    i += ch.length;
  }
  const hit = new Array<boolean>(text.length).fill(false);
  for (const w of norm(query).normalize("NFD").split(" ")) {
    if (!w) continue;
    // a word start reads best; else the first place anywhere
    let at = folded.startsWith(w) ? 0 : folded.indexOf(` ${w}`) + 1 || folded.indexOf(w);
    if (at < 0) continue;
    const end = from[at + w.length] ?? text.length;
    hit.fill(true, from[at], end);
  }
  const parts: { text: string; hit: boolean }[] = [];
  for (let k = 0; k < text.length; k++) {
    const last = parts[parts.length - 1];
    if (last && last.hit === hit[k]) last.text += text[k];
    else parts.push({ text: text[k], hit: hit[k] });
  }
  return parts;
}
