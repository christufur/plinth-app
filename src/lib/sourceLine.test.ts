// @ts-expect-error bun's built-in test module; run with `bun test src/lib` (no @types/bun installed)
import { describe, expect, test } from "bun:test";
import { sourceLine } from "./sourceLine";

const on = { enabled: true, loading: false, error: null, state: "ready" as const };

describe("source line", () => {
  test("folder alone when Apple Music is off or not there", () => {
    expect(sourceLine({ ...on, enabled: false }, ["/x/Music"])).toBe("Music");
    expect(sourceLine({ ...on, state: "unsupported" }, [])).toBe("No music folder yet");
  });
  test("both sources, and a quit Music app is not a problem", () => {
    expect(sourceLine(on, ["/x/Music"])).toBe("Apple Music, 1 folder");
    expect(sourceLine({ ...on, state: "not_running" }, [])).toBe("Apple Music");
  });
  test("any number of folders", () => {
    expect(sourceLine({ ...on, enabled: false }, ["/a", "/b"])).toBe("2 folders");
    expect(sourceLine(on, ["/a", "/b"])).toBe("Apple Music, 2 folders");
  });
  test("problems show in words", () => {
    expect(sourceLine({ ...on, state: "denied", error: "x" }, ["/x/Music"])).toBe("Apple Music: no permission");
    expect(sourceLine({ ...on, error: "x" }, ["/x/Music"])).toBe("Apple Music: could not load");
  });
});
