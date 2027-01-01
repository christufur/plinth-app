<script lang="ts">
  import Disc3 from "@lucide/svelte/icons/disc-3";
  import { coverOf, fetchedArt } from "$lib/library.svelte";
  import { coverCache, coverSize } from "$lib/covers";

  let {
    path,
    alt = "",
    eager = false,
    iconSize = 28,
    fill = false,
  }: {
    path: string | null | undefined;
    alt?: string;
    // set on above-the-fold hero covers so they do not wait for an intersection tick
    eager?: boolean;
    iconSize?: number;
    // full-bleed inside a parent that owns dimensions and clipping (e.g. Home hero cards)
    fill?: boolean;
  } = $props();

  let box = $state<HTMLElement | null>(null);
  let near = $state(false);
  let loaded = $state<{ path: string; src: string | null } | null>(null);

  // online look-up can land after the initial local cover check returned null
  let fetched = $derived(path ? (fetchedArt.byPath[path] ?? null) : null);

  $effect(() => {
    if (path && fetched) {
      coverCache.set(path, fetched);
    }
  });

  // read synchronously from the bounded LRU when already cached so scrolling back never flashes
  // any size will do until the right one is here
  let cached = $derived(path ? coverCache.known(path)?.url : undefined);

  $effect(() => {
    if (eager || !box || !path || cached !== undefined || fetched) {
      near = true;
      return;
    }
    if (typeof IntersectionObserver === "undefined") {
      near = true;
      return;
    }
    near = false;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          near = true;
          observer.disconnect();
        }
      },
      { rootMargin: "200px 0px" },
    );
    observer.observe(box);
    return () => observer.disconnect();
  });

  $effect(() => {
    const target = path;
    if (!target || fetched) return;
    if ((!near && !eager) || !box) return;
    const size = coverSize(box.clientWidth, devicePixelRatio);
    const known = coverCache.known(target);
    // a larger one than needed is fine, and no art is no art in any size
    if (known && (!known.url || !known.size || known.size >= (size || Infinity))) {
      loaded = { path: target, src: known.url };
      return;
    }

    // cancel stale results when this slot switches path or unmounts before the IPC resolves
    let active = true;
    coverOf(target, size).then((url) => {
      if (!active) return;
      loaded = { path: target, src: url };
    });
    return () => {
      active = false;
    };
  });

  let src = $derived(
    !path
      ? null
      : (fetched ?? (loaded?.path === path ? loaded.src : (cached ?? null))),
  );
</script>

<div class="cover" class:fill bind:this={box}>
  {#if src}
    <img {src} {alt} decoding="async" />
  {:else}
    <div class="placeholder" aria-hidden="true">
      <Disc3 size={iconSize} strokeWidth={1.25} />
    </div>
  {/if}
</div>

<style>
  .cover {
    position: relative;
    width: 100%;
    aspect-ratio: 1;
    overflow: hidden;
    border: 1px solid var(--rule);
    /* 9 px in the default soft theme while staying 0 px in square themes such as Chalk */
    border-radius: var(--cover-radius, calc(var(--radius-row) * 1.125));
    background: var(--surface);
    box-sizing: border-box;
  }
  .cover.fill {
    height: 100%;
    aspect-ratio: auto;
    border: none;
    border-radius: 0;
  }
  img,
  .placeholder {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }
  img {
    display: block;
    object-fit: cover;
  }
  .placeholder {
    display: grid;
    place-items: center;
    color: var(--faint);
    opacity: 0.55;
  }
</style>
