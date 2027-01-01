// Bounded LRU cache for cover art data URLs so browsing large libraries stays within a predictable memory cap.

// Covers are base64 data URLs (~40-150 KB each); 150 entries holds ~30 rows of a 5-column grid (~6-22 MB).
export const COVER_CACHE_LIMIT = 150;

export class CoverCache {
  readonly limit: number;
  private entries = new Map<string, string | null>();
  private inflight = new Map<string, Promise<string | null>>();

  constructor(limit = COVER_CACHE_LIMIT) {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new Error("CoverCache limit must be a positive integer");
    }
    this.limit = limit;
  }

  get size(): number {
    return this.entries.size;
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
    if (this.entries.has(path)) {
      this.entries.delete(path);
    }
    this.entries.set(path, value);
    while (this.entries.size > this.limit) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  delete(path: string): boolean {
    return this.entries.delete(path);
  }

  clear(): void {
    this.entries.clear();
    this.inflight.clear();
  }

  // Deduplicates concurrent loads for the same path and caches settled results.
  load(path: string, fetcher: (path: string) => Promise<string | null>): Promise<string | null> {
    if (this.entries.has(path)) {
      return Promise.resolve(this.get(path)!);
    }
    const existing = this.inflight.get(path);
    if (existing) return existing;

    let raw: Promise<string | null>;
    try {
      raw = Promise.resolve(fetcher(path));
    } catch {
      return Promise.resolve(null);
    }

    const pending = raw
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
