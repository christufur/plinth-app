// Order and visibility of the sidebar's Library rows. No runes, so `bun test` can import it.

// the default order; a row added in a later version goes in here at its place
export const LIBRARY_ROWS = ["added", "favorites", "albums", "artists", "genres", "tracks", "playlists"] as const;
export type RowId = (typeof LIBRARY_ROWS)[number];
export type Rows = { order: RowId[]; hidden: RowId[] };

// a saved choice meets the rows this version knows: unknown names drop out, new rows take their default place
export function mergeRows(saved: unknown, known: readonly string[] = LIBRARY_ROWS): Rows {
  const s = (saved && typeof saved === "object" ? saved : {}) as { order?: unknown; hidden?: unknown };
  const clean = (v: unknown) => [...new Set(Array.isArray(v) ? v : [])].filter((id): id is RowId => known.includes(id as string));
  const order = clean(s.order);
  known.forEach((id, i) => {
    if (order.includes(id as RowId)) return;
    // behind the row that precedes it by default
    order.splice(i ? order.indexOf(known[i - 1] as RowId) + 1 : 0, 0, id as RowId);
  });
  let hidden = clean(s.hidden);
  // at least one row stays
  if (hidden.length >= order.length) hidden = hidden.filter((id) => id !== order[0]);
  return { order, hidden };
}

export const shownRows = (r: Rows) => r.order.filter((id) => !r.hidden.includes(id));

// `from` and `to` count the rows on screen; hidden ones keep their neighbours
export function moveRow(r: Rows, from: number, to: number): Rows {
  const shown = shownRows(r);
  const id = shown[from];
  const target = shown[to];
  if (!id || !target || id === target) return r;
  const order = r.order.filter((x) => x !== id);
  order.splice(order.indexOf(target) + (to > from ? 1 : 0), 0, id);
  return { order, hidden: r.hidden };
}

export const SIDEBAR_W = { min: 200, max: 320, start: 236 };
// a dragged or stored width, held inside the limits; anything else is the start width
export const sidebarWidth = (v: unknown) => {
  const n = v === null || v === "" ? NaN : Number(v);
  return Number.isFinite(n) ? Math.round(Math.min(SIDEBAR_W.max, Math.max(SIDEBAR_W.min, n))) : SIDEBAR_W.start;
};
