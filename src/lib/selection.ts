// pure row-selection helpers: no runes, so `bun test` can import them

export type StepKey = "up" | "down" | "home" | "end";

// the row a key moves to; with nothing selected ↓ starts at the top and ↑ at the foot, so the first
// press lands on a row instead of doing nothing
export function stepSel(at: number, count: number, key: StepKey): number {
  if (count === 0) return -1;
  if (key === "home") return 0;
  if (key === "end") return count - 1;
  if (at < 0) return key === "down" ? 0 : count - 1;
  return key === "down" ? Math.min(count - 1, at + 1) : Math.max(0, at - 1);
}

// which rows are selected, by row key. `anchor` is where a Shift range starts, `lead` the row the keys move
export type Sel = { keys: Set<string>; anchor: string | null; lead: string | null };
export const noSel = (): Sel => ({ keys: new Set(), anchor: null, lead: null });
export const oneSel = (key: string): Sel => ({ keys: new Set([key]), anchor: key, lead: key });

// `order` is every shown row's key, top to bottom. Shift = the range from the anchor, ⌘/Ctrl = add or remove one
export function clickSel(sel: Sel, order: string[], key: string, shift: boolean, mod: boolean): Sel {
  const from = shift && sel.anchor !== null ? order.indexOf(sel.anchor) : -1;
  if (from >= 0) {
    const to = order.indexOf(key);
    const range = order.slice(Math.min(from, to), Math.max(from, to) + 1);
    return { keys: new Set(mod ? [...sel.keys, ...range] : range), anchor: sel.anchor, lead: key };
  }
  if (!mod) return oneSel(key);
  const keys = new Set(sel.keys);
  if (!keys.delete(key)) keys.add(key);
  return { keys, anchor: key, lead: key };
}

export const allSel = (order: string[], lead: string | null): Sel => ({
  keys: new Set(order),
  anchor: order[0] ?? null,
  lead: lead ?? order[0] ?? null,
});

// selected row numbers, top to bottom; keys of rows a search hides are left out
export const selectedRows = (keys: Set<string>, order: string[]) => order.flatMap((k, i) => (keys.has(k) ? [i] : []));
