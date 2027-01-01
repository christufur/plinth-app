// Bounded LRU cache for cover art data URLs, and the sizes that a cover is asked for in.

// A small cover is 3-60 KB and a full one can be several MB, so the cap counts characters, not covers.
export const COVER_CACHE_LIMIT = 64_000_000;
// The newest request goes first: after a fast scroll, what is on screen now must not wait for what flew by.
export const COVER_LOADS = 4;

// the sizes the Rust side keeps on disk (see thumbs.rs); 0 is the picture as it is in the file
export const COVER_SIZES = [0, 512, 96] as const;
export type CoverSize = (typeof COVER_SIZES)[number];

/** The size for a box of `width` CSS pixels. A little upscaling is not seen, and saves a whole full-size read. */
export const coverSize = (width: number, ratio: number): CoverSize => {
  const px = width * ratio;
  return px <= 120 ? 96 : px <= 640 ? 512 : 0;
};
export const coverKey = (path: string, size: CoverSize) => (size ? `${size}|${path}` : path);

export class CoverCache {
  readonly limit: number;
  private entries = new Map<string, string | null>();
  private inflight = new Map<string, Promise<string | null>>();
  private chars = 0;
  private running = 0;
  private waiting: (() => void)[] = [];

  constructor(limit = COVER_CACHE_LIMIT) {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new Error("CoverCache limit must be a positive integer");
    }
    this.limit = limit;
  }

  get size(): number {
    return this.entries.size;
  }

  get busy(): boolean {
    return this.inflight.size > 0;
  }

  has(path: string): boolean {
    return this.entries.has(path);
  }

  // Reads without changing recency, useful for tests and synchronous peeks.
  peek(path: string): string | null | undefined {
    return this.entries.get(path);
  }

  // Reads and promotes the entry to most-recently-used.
  get(path: string): string | null | undefined {
    if (!this.entries.has(path)) return undefined;
    const value = this.entries.get(path)!;
    this.entries.delete(path);
    this.entries.set(path, value);
    return value;
  }

  set(path: string, value: string | null): void {
    this.chars += (value?.length ?? 0) - (this.entries.get(path)?.length ?? 0);
    this.entries.delete(path);
    this.entries.set(path, value);
    // the newest stays, even when it is over the cap by itself
    for (const [oldest, old] of this.entries) {
      if (this.chars <= this.limit || oldest === path) break;
      this.entries.delete(oldest);
      this.chars -= old?.length ?? 0;
    }
  }

  // The best picture there is for a song without a load: null when it has none, undefined when not known yet.
  known(path: string): { size: CoverSize; url: string | null } | undefined {
    for (const size of COVER_SIZES) {
      const url = this.entries.get(coverKey(path, size));
      if (url !== undefined) return { size, url };
    }
    return undefined;
  }

  private run(task: () => Promise<string | null>): Promise<string | null> {
    return new Promise((resolve, reject) => {
      const start = () => {
        this.running++;
        new Promise<string | null>((done) => done(task()))
          .then(resolve, reject)
          .finally(() => {
            this.running--;
            this.waiting.pop()?.();
          });
      };
      if (this.running < COVER_LOADS) start();
      else this.waiting.push(start);
    });
  }

  // Deduplicates concurrent loads for the same path and caches settled results.
  load(path: string, fetcher: (path: string) => Promise<string | null>): Promise<string | null> {
    if (this.entries.has(path)) {
      return Promise.resolve(this.get(path)!);
    }
    const existing = this.inflight.get(path);
    if (existing) return existing;

    const pending = this.run(() => fetcher(path))
      .then(
        (url) => {
          const normalized = url ?? null;
          this.set(path, normalized);
          return normalized;
        },
        () => null,
      )
      .finally(() => {
        if (this.inflight.get(path) === pending) {
          this.inflight.delete(path);
        }
      });

    this.inflight.set(path, pending);
    return pending;
  }
}

export const coverCache = new CoverCache(COVER_CACHE_LIMIT);

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

/**
 * Makes the small copies on disk before a page needs them: one at a time, and never while a cover that
 * is on screen loads. `missing` picks the songs that have no copy yet, and `fetch` asks for one cover. A
 * new list replaces what was still to do.
 */
export function coverWarmer(
  missing: (paths: string[]) => Promise<string[]>,
  fetch: (path: string) => Promise<unknown>,
  cache = coverCache,
  pause = 20,
) {
  const asked = new Set<string>();
  let todo: string[] = [];
  let running = false;
  let newest = 0;
  return async (paths: string[]) => {
    const mine = ++newest;
    const fresh = paths.filter((p) => !asked.has(p));
    const found = fresh.length ? await missing(fresh).catch(() => []) : [];
    if (mine !== newest) return;
    todo = found;
    if (running) return;
    running = true;
    for (let path = todo.shift(); path !== undefined; path = todo.shift()) {
      while (cache.busy) await wait(pause);
      asked.add(path);
      await fetch(path).catch(() => {});
      await wait(pause);
    }
    running = false;
  };
}
