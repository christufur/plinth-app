// what is pinned to the sidebar, in order. A pin whose target is not in the library right now stays:
// a rescan or a replugged disk brings it back
export type Pin = { kind: "album" | "artist" | "genre" | "playlist"; id: string };

const KEY = "pins";

function load(): Pin[] {
  try {
    const saved: Pin[] = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return saved.filter((p) => typeof p?.id === "string");
  } catch {
    return [];
  }
}

export const pins = $state({ list: load() });

const find = (list: Pin[], pin: Pin) => list.findIndex((p) => p.kind === pin.kind && p.id === pin.id);
export const isPinned = (pin: Pin) => find(pins.list, pin) >= 0;

function set(list: Pin[]) {
  pins.list = list;
  localStorage.setItem(KEY, JSON.stringify(list));
}

export const togglePin = (pin: Pin) =>
  set(isPinned(pin) ? pins.list.filter((_, i) => i !== find(pins.list, pin)) : [...pins.list, pin]);

// put `pin` where `target` is; both by identity, since hidden pins make screen positions differ
export function movePin(pin: Pin, target: Pin) {
  const list = [...pins.list];
  const from = find(list, pin);
  const to = find(list, target);
  if (from < 0 || to < 0) return;
  list.splice(to, 0, ...list.splice(from, 1));
  set(list);
}
