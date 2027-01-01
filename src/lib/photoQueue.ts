// Who is looked up next. Pure, so `bun test` can import it.

// `run` answers one name. The opened artist goes first, then the newest ask, which is what is on screen;
// asks beyond `limit` are dropped (`drop`), so thousands of artists scrolled past start nothing
export function photoQueue(run: (name: string) => Promise<void>, drop: (name: string) => void, max = 2, limit = 48) {
  const waiting: string[] = [];
  const running = new Set<string>();
  let urgent: string | null = null;

  function pump() {
    while (running.size < max && (urgent !== null || waiting.length)) {
      const name = urgent ?? waiting[0];
      urgent = null;
      const at = waiting.indexOf(name);
      if (at >= 0) waiting.splice(at, 1);
      if (running.has(name)) continue;
      running.add(name);
      void run(name)
        .catch(() => {})
        .finally(() => {
          running.delete(name);
          pump();
        });
    }
  }

  return (name: string, opened: boolean) => {
    if (running.has(name)) return;
    if (!waiting.includes(name)) waiting.unshift(name);
    if (opened) urgent = name;
    while (waiting.length > limit) {
      const old = waiting.pop()!;
      if (old !== urgent) drop(old);
    }
    pump();
  };
}
