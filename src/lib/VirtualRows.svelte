<script lang="ts" generics="T">
  import { onMount, tick, type Snippet } from "svelte";
  import { visibleRowRange } from "$lib/albums";

  let {
    items,
    key,
    row,
    empty = "Nothing here yet.",
  }: {
    items: T[];
    key: (item: T, index: number) => string;
    row: Snippet<[T, number]>;
    empty?: string;
  } = $props();

  const WINDOW = 120;
  const OVERSCAN = 20;

  let container = $state<HTMLElement | null>(null);
  let probe = $state<HTMLElement | null>(null);
  let scroller: HTMLElement | null = null;
  let view = $state({ top: 0, height: 800, offset: 0, row: 36 });

  function measure() {
    if (!container || !scroller) return;
    const sBox = scroller.getBoundingClientRect();
    const cBox = container.getBoundingClientRect();
    const probeH = probe?.getBoundingClientRect().height ?? 0;
    const measured = probeH > 0 ? probeH : (container.firstElementChild as HTMLElement | null)?.offsetHeight || 36;
    view = {
      top: scroller.scrollTop,
      height: scroller.clientHeight,
      offset: cBox.top - sBox.top + scroller.scrollTop,
      row: measured,
    };
  }

  let virtual = $derived(items.length > WINDOW);
  let range = $derived(
    virtual
      ? visibleRowRange(view.top, view.height, view.offset, view.row, items.length, OVERSCAN)
      : { firstRow: 0, lastRow: items.length },
  );

  onMount(() => {
    scroller = container?.closest("main") ?? null;
    measure();
    scroller?.addEventListener("scroll", measure, { passive: true });
    const ro = new ResizeObserver(measure);
    if (scroller) ro.observe(scroller);
    if (probe) ro.observe(probe);
    return () => {
      scroller?.removeEventListener("scroll", measure);
      ro.disconnect();
    };
  });

  $effect(() => {
    void items.length;
    tick().then(measure);
  });
</script>

<div class="vlist-wrap">
  <!-- invisible probe tied to --row-h so live density changes re-measure immediately -->
  <div class="row-probe" aria-hidden="true" bind:this={probe}></div>
  <div
    class="vlist"
    bind:this={container}
    style:padding-top="{range.firstRow * view.row}px"
    style:padding-bottom="{(items.length - range.lastRow) * view.row}px"
  >
    {#each items.slice(range.firstRow, range.lastRow) as item, j (key(item, range.firstRow + j))}
      {@render row(item, range.firstRow + j)}
    {:else}
      <p class="empty">{empty}</p>
    {/each}
  </div>
</div>

<style>
  .vlist-wrap {
    position: relative;
  }
  .row-probe {
    position: absolute;
    width: 0;
    height: var(--row-h);
    pointer-events: none;
    visibility: hidden;
  }
</style>
