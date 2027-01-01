// @ts-expect-error bun's built-in test module; run with `bun test src/lib` (no @types/bun installed)
import { describe, expect, test } from "bun:test";
import { push, setScroll, start, step, type Nav, type Place } from "./nav";

const at = (view: string, v?: string, query = ""): Place => ({
  view,
  sel: v ? { kind: "albums", v } : null,
  query,
  scroll: 0,
});
const walk = (...places: Place[]) => places.slice(1).reduce(push, start(places[0]));
const here = (n: Nav) => n.list[n.at];
const all = () => true;

describe("nav", () => {
  test("back and forward restore the page and its scroll", () => {
    let n = push(setScroll(start(at("albums")), 400), at("albums", "a"));
    n = step(n, -1, all)!;
    expect(here(n)).toEqual({ ...at("albums"), scroll: 400 });
    expect(here(step(n, 1, all)!).sel?.v).toBe("a");
    expect(step(n, -1, all)).toBeNull();
  });
  test("a new step cuts the forward part", () => {
    let n = walk(at("home"), at("albums"), at("tracks"));
    n = push(step(n, -1, all)!, at("artists"));
    expect(n.list.map((p) => p.view)).toEqual(["home", "albums", "artists"]);
    expect(step(n, 1, all)).toBeNull();
  });
  test("no double entries", () => {
    expect(walk(at("home"), at("home")).list).toHaveLength(1);
  });
  test("typing in the search field is one entry", () => {
    const n = walk(at("home"), at("tracks", undefined, "b"), at("tracks", undefined, "bl"), at("tracks", undefined, "blu"));
    expect(n.list.map((p) => p.query)).toEqual(["", "blu"]);
  });
  test("at most 50", () => {
    const n = walk(...Array.from({ length: 80 }, (_, i) => at("albums", String(i))));
    expect(n.list).toHaveLength(50);
    expect(n.at).toBe(49);
    expect(here(n).sel?.v).toBe("79");
  });
  test("skips what is gone, and doubles that leaves", () => {
    const n = walk(at("albums"), at("albums", "gone"), at("albums"), at("home"));
    const exists = (p: Place) => p.sel?.v !== "gone";
    const back = step(n, -1, exists)!;
    expect(back.at).toBe(2);
    expect(step(back, -1, exists)).toBeNull();
  });
});
