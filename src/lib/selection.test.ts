// @ts-expect-error bun's built-in test module; run with `bun test src/lib` (no @types/bun installed)
import { describe, expect, test } from "bun:test";
import { allSel, clickSel, noSel, oneSel, selectedRows, stepSel } from "./selection";

describe("stepSel", () => {
  test("down and up step one row and stop at the ends", () => {
    expect(stepSel(1, 3, "down")).toBe(2);
    expect(stepSel(1, 3, "up")).toBe(0);
    expect(stepSel(2, 3, "down")).toBe(2);
    expect(stepSel(0, 3, "up")).toBe(0);
  });
  test("home and end jump to the first and last row", () => {
    expect(stepSel(1, 3, "home")).toBe(0);
    expect(stepSel(1, 3, "end")).toBe(2);
  });
  test("the first press with nothing selected lands on a row", () => {
    expect(stepSel(-1, 3, "down")).toBe(0);
    expect(stepSel(-1, 3, "up")).toBe(2);
    expect(stepSel(-1, 3, "home")).toBe(0);
    expect(stepSel(-1, 3, "end")).toBe(2);
  });
  test("an empty list has nothing to select", () => {
    expect(stepSel(-1, 0, "down")).toBe(-1);
    expect(stepSel(0, 0, "end")).toBe(-1);
  });
});

const order = ["a", "b", "c", "d", "1:a"];
const keys = (s: { keys: Set<string> }) => [...s.keys].sort();

test("click selects one, ⌘/Ctrl adds and removes", () => {
  let s = clickSel(noSel(), order, "b", false, false);
  expect(keys(s)).toEqual(["b"]);
  s = clickSel(s, order, "d", false, true);
  expect(keys(s)).toEqual(["b", "d"]);
  s = clickSel(s, order, "b", false, true);
  expect(keys(s)).toEqual(["d"]);
});

test("Shift selects a range from the anchor, both ways", () => {
  const s = clickSel(oneSel("c"), order, "1:a", true, false);
  expect(keys(s)).toEqual(["1:a", "c", "d"]);
  const back = clickSel(s, order, "a", true, false);
  expect(keys(back)).toEqual(["a", "b", "c"]);
  expect(back.anchor).toBe("c");
});

test("⌘+Shift keeps what was selected; a hidden anchor starts over", () => {
  const s = clickSel(clickSel(oneSel("a"), order, "c", false, true), order, "d", true, true);
  expect(keys(s)).toEqual(["a", "c", "d"]);
  expect(keys(clickSel(oneSel("gone"), order, "b", true, false))).toEqual(["b"]);
});

test("select all, and rows come back top to bottom", () => {
  expect(allSel(order, null).keys.size).toBe(5);
  expect(selectedRows(new Set(["d", "a", "gone"]), order)).toEqual([0, 3]);
});
