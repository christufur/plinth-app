// Pure back and forward history of pages: no runes, so `bun test` can import it

export type Place<V extends string = string> = {
  view: V;
  sel: { kind: "artists" | "albums" | "genres" | "playlist"; v: string } | null;
  query: string;
  scroll: number;
};

export type Nav<V extends string = string> = { list: Place<V>[]; at: number };

const MAX = 50;

export const start = <V extends string>(place: Place<V>): Nav<V> => ({ list: [place], at: 0 });

export const samePlace = (a: Place, b: Place) =>
  a.view === b.view && a.query === b.query && a.sel?.kind === b.sel?.kind && a.sel?.v === b.sel?.v;

// a new step cuts the forward part. Typing on in the search field stays one entry
export function push<V extends string>(nav: Nav<V>, place: Place<V>): Nav<V> {
  const here = nav.list[nav.at];
  if (samePlace(here, place)) return nav;
  const typing = !!here.query && !!place.query;
  const list = [...nav.list.slice(0, typing ? nav.at : nav.at + 1), place];
  // erasing back to the page before would otherwise leave it there twice
  if (list.length > 1 && samePlace(list[list.length - 2], place)) list.pop();
  return { list: list.slice(-MAX), at: Math.min(list.length, MAX) - 1 };
}

export function setScroll<V extends string>(nav: Nav<V>, scroll: number): Nav<V> {
  return { at: nav.at, list: nav.list.map((p, i) => (i === nav.at ? { ...p, scroll } : p)) };
}

// one step back (-1) or forward (1), past entries that are gone or look like this one; null = nowhere
export function step<V extends string>(nav: Nav<V>, dir: -1 | 1, exists: (p: Place<V>) => boolean): Nav<V> | null {
  for (let i = nav.at + dir; i >= 0 && i < nav.list.length; i += dir) {
    if (exists(nav.list[i]) && !samePlace(nav.list[i], nav.list[nav.at])) return { list: nav.list, at: i };
  }
  return null;
}
