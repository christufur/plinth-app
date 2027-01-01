// @ts-expect-error bun's built-in test module; run with `bun test src/lib` (no @types/bun installed)
import { expect, test } from "bun:test";
import { photoQueue } from "./photoQueue";

test("two at a time, the opened artist first, old asks dropped", async () => {
  const started: string[] = [];
  const done: (() => void)[] = [];
  const dropped: string[] = [];
  const ask = photoQueue(
    (name) => new Promise<void>((resolve) => (started.push(name), done.push(resolve))),
    (name) => dropped.push(name),
    2,
    3,
  );
  for (const name of ["a", "b", "c", "d", "e", "f"]) ask(name, false);
  ask("d", true);
  expect(started).toEqual(["a", "b"]);
  expect(dropped).toEqual(["c"]);
  done.shift()!();
  await new Promise((r) => setTimeout(r, 1));
  expect(started).toEqual(["a", "b", "d"]);
  done.shift()!();
  await new Promise((r) => setTimeout(r, 1));
  expect(started).toEqual(["a", "b", "d", "f"]);
});
