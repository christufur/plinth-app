// @ts-expect-error bun's built-in test module; run with `bun test src/lib` (no @types/bun installed)
import { describe, expect, test } from "bun:test";
import { LIBRARY_ROWS, mergeRows, moveRow, shownRows, sidebarWidth } from "./sidebarRows";

const all = [...LIBRARY_ROWS];

describe("sidebar rows", () => {
  test("nothing saved, or rubbish, gives the defaults", () => {
    for (const saved of [null, 7, "x", {}, { order: "albums", hidden: 1 }]) {
      expect(mergeRows(saved)).toEqual({ order: all, hidden: [] });
    }
  });
  test("keeps the saved order, drops unknown names and doubles", () => {
    const r = mergeRows({ order: ["tracks", "gone", "tracks", "albums", "added", "favorites", "artists", "genres", "playlists"], hidden: ["gone", "albums"] });
    expect(r.order).toEqual(["tracks", "albums", "added", "favorites", "artists", "genres", "playlists"]);
    expect(r.hidden).toEqual(["albums"]);
  });
  test("a row new in a later version appears at its default place", () => {
    const known = ["added", "favorites", "albums", "genres", "artists"];
    expect(mergeRows({ order: ["artists", "albums", "added", "favorites"] }, known).order).toEqual(["artists", "albums", "genres", "added", "favorites"]);
    expect(mergeRows({ order: ["albums"] }, ["new", "albums"]).order).toEqual(["new", "albums"]);
  });
  test("one row stays visible", () => {
    expect(shownRows(mergeRows({ hidden: all }))).toEqual(["added"]);
  });
  test("moving counts the visible rows only", () => {
    const r = mergeRows({ hidden: ["favorites"] });
    expect(shownRows(moveRow(r, 0, 1))).toEqual(["albums", "added", "artists", "genres", "tracks", "playlists"]);
    expect(shownRows(moveRow(r, 5, 0))[0]).toBe("playlists");
    expect(moveRow(r, 0, -1)).toBe(r);
  });
});

test("sidebar width is held between 200 and 320", () => {
  expect([sidebarWidth(100), sidebarWidth("280"), sidebarWidth(900), sidebarWidth(null), sidebarWidth("x")]).toEqual([200, 280, 320, 236, 236]);
});
