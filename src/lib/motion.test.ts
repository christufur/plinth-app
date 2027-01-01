// @ts-expect-error bun's built-in test module; run with `bun test src/lib` (no @types/bun installed)
import { expect, test } from "bun:test";
import { cut, morph } from "./motion";

test("a second step makes a waiting change at once, and only once", async () => {
  const style = { setProperty() {} };
  const art = { style: {} as Record<string, string>, querySelector: (s: string) => (s === "img" ? {} : null), getBoundingClientRect: () => ({ top: 10, height: 10, width: 10 }), closest: () => null };
  let late = async () => {};
  Object.assign(globalThis, {
    innerHeight: 100,
    matchMedia: () => ({ matches: false }),
    document: {
      documentElement: { style, classList: { add() {}, remove() {}, toggle() {} } },
      querySelectorAll: () => [{ dataset: { morph: "now" }, firstElementChild: art }],
      startViewTransition: (run: () => Promise<void>) => {
        late = run;
        return { ready: Promise.resolve(), finished: new Promise(() => {}), skipTransition() {} };
      },
    },
  });
  let changes = 0;
  morph("now", 200, () => changes++);
  expect(changes).toBe(0);
  cut();
  expect(changes).toBe(1);
  await late();
  expect(changes).toBe(1);
  expect(art.style.viewTransitionName).toBe("");
});
