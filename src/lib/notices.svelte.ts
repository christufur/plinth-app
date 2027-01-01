// the one short message above the player bar, with the way to take that action back
type Kind = "queue" | "context" | "list";

export const notice = $state({
  text: "",
  kind: "queue" as Kind,
  undo: null as (() => void) | null,
  // counts messages, so the same words again restart the clock
  id: 0,
  // counts songs going into the queue; the queue button pulses on it
  queued: 0,
});

export function say(text: string, undo: () => void, kind: Kind) {
  Object.assign(notice, { text, undo, kind, id: notice.id + 1 });
  if (kind !== "list") notice.queued++;
}

// with kinds: only if the message is about one of them, as its undo no longer fits after a hand edit
export function hide(...kinds: Kind[]) {
  if (!kinds.length || kinds.includes(notice.kind)) Object.assign(notice, { text: "", undo: null });
}
