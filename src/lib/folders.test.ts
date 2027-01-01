// @ts-expect-error bun's built-in test module; run with `bun test src/lib` (no @types/bun installed)
import { describe, expect, test } from "bun:test";
import { folderName, inFolder, readFolders } from "./folders";

const store = (items: Record<string, string>) => ({ getItem: (k: string) => items[k] ?? null });

describe("music folders", () => {
  test("the old single folder is taken over", () => {
    expect(readFolders(store({ folder: "/m" }))).toEqual(["/m"]);
    expect(readFolders(store({ folder: "/m", folders: "{oops" }))).toEqual(["/m"]);
    expect(readFolders(store({}))).toEqual([]);
  });
  test("the list wins, also when every folder was removed", () => {
    expect(readFolders(store({ folder: "/m", folders: '["/a","/b"]' }))).toEqual(["/a", "/b"]);
    expect(readFolders(store({ folder: "/m", folders: "[]" }))).toEqual([]);
  });
  test("which songs a folder holds", () => {
    expect(inFolder("/m/a.mp3", "/m")).toBe(true);
    expect(inFolder("/music/a.mp3", "/m")).toBe(false);
    expect(inFolder("apple:1", "/m")).toBe(false);
    expect(inFolder("D:\\a.mp3", "D:\\")).toBe(true);
    expect(inFolder("D:\\m\\a.mp3", "D:\\m")).toBe(true);
    expect(folderName("/x/Music/")).toBe("Music");
  });
});
