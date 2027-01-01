import { invoke } from "@tauri-apps/api/core";
import { online } from "$lib/online.svelte";
import {
  countryFromLocale,
  errorKind,
  type CatalogItem,
} from "$lib/catalog";

const COUNTRY_KEY = "discoverCountry";

function savedCountry(): string {
  try {
    const saved = localStorage.getItem(COUNTRY_KEY);
    if (saved && /^[a-z]{2}$/.test(saved)) return saved;
  } catch {
    // private mode
  }
  return countryFromLocale(typeof navigator === "undefined" ? "en-US" : navigator.language);
}

export const discover = $state({
  country: savedCountry(),
  albums: [] as CatalogItem[],
  songs: [] as CatalogItem[],
  playlists: [] as CatalogItem[],
  results: [] as CatalogItem[],
  query: "",
  loading: false,
  searching: false,
  error: null as string | null,
  errorKind: null as "wait" | "offline" | "other" | null,
  opened: false,
});

let searchGen = 0;
let searchTimer: ReturnType<typeof setTimeout> | null = null;

function fail(e: unknown) {
  const message = e instanceof Error ? e.message : String(e);
  discover.error = message;
  discover.errorKind = errorKind(message);
}

export function setCountry(code: string) {
  const next = code.trim().toLowerCase();
  if (!/^[a-z]{2}$/.test(next) || next === discover.country) return;
  discover.country = next;
  try {
    localStorage.setItem(COUNTRY_KEY, next);
  } catch {
    // ignore
  }
  if (discover.opened && online.enabled) void loadCharts();
}

export async function loadCharts() {
  discover.opened = true;
  if (!online.enabled) {
    discover.albums = [];
    discover.songs = [];
    discover.playlists = [];
    discover.error = null;
    discover.errorKind = null;
    discover.loading = false;
    return;
  }
  discover.loading = true;
  discover.error = null;
  discover.errorKind = null;
  const country = discover.country;
  try {
    const [albums, songs, playlists] = await Promise.all([
      invoke<CatalogItem[]>("catalog_charts", { country, kind: "albums" }),
      invoke<CatalogItem[]>("catalog_charts", { country, kind: "songs" }),
      invoke<CatalogItem[]>("catalog_charts", { country, kind: "playlists" }),
    ]);
    if (country !== discover.country) return;
    discover.albums = albums;
    discover.songs = songs;
    discover.playlists = playlists;
  } catch (e) {
    if (country !== discover.country) return;
    fail(e);
  } finally {
    if (country === discover.country) discover.loading = false;
  }
}

export function searchCatalog(query: string) {
  discover.query = query;
  if (searchTimer) clearTimeout(searchTimer);
  const q = query.trim();
  if (!q) {
    searchGen += 1;
    discover.results = [];
    discover.searching = false;
    return;
  }
  if (!online.enabled) return;
  discover.searching = true;
  const gen = ++searchGen;
  searchTimer = setTimeout(() => {
    void runSearch(q, gen);
  }, 300);
}

async function runSearch(query: string, gen: number) {
  try {
    const items = await invoke<CatalogItem[]>("catalog_search", { country: discover.country, query });
    if (gen !== searchGen) return;
    discover.results = items;
    discover.error = null;
    discover.errorKind = null;
  } catch (e) {
    if (gen !== searchGen) return;
    fail(e);
    discover.results = [];
  } finally {
    if (gen === searchGen) discover.searching = false;
  }
}

export async function loadAlbum(id: string): Promise<CatalogItem[]> {
  if (!online.enabled) return [];
  return invoke<CatalogItem[]>("catalog_album", { id });
}
