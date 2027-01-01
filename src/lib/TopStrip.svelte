<script lang="ts">
  import { tick } from "svelte";
  import ChevronLeft from "@lucide/svelte/icons/chevron-left";
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import Search from "@lucide/svelte/icons/search";
  import { back, canBack, canForward, forward, nav, search, setSource } from "$lib/nav.svelte";
  import { quick } from "$lib/QuickSearch.svelte";
  import type { Source } from "$lib/source";

  // `source` is the one in force; `sources` says there is more than one to choose from
  let { source, sources }: { source: Source; sources: boolean } = $props();

  let input = $state<HTMLInputElement>();
  export const focusSearch = () => input?.focus();

  // the page under the strip: a hairline once it moved, its title once the large one scrolled away
  let strip: HTMLElement | null = null;
  let scrolled = $state(false);
  let away = $state(false);
  let heading = $state("");
  function measure(el: Element) {
    // a frame asked for just before the strip left the page
    if (!strip) return;
    const edge = strip.getBoundingClientRect().bottom;
    // only a page-sized box that starts at the strip counts, not a shelf or a list inside the page
    if (el.clientHeight < window.innerHeight / 2 || Math.abs(el.getBoundingClientRect().top - edge) > 2) return;
    scrolled = el.scrollTop > 0;
    const h1 = el.querySelector("h1");
    away = !!h1 && h1.getBoundingClientRect().bottom <= edge;
    // the year is a part of its own, set apart by a margin only
    if (away) heading = [...h1!.childNodes].map((n) => n.textContent?.trim()).filter(Boolean).join(" ");
  }
  $effect(() => {
    const on = (e: Event) => e.target instanceof Element && e.target.closest("main") && measure(e.target);
    document.addEventListener("scroll", on, { capture: true, passive: true });
    return () => document.removeEventListener("scroll", on, { capture: true });
  });
  // a new page may sit at the same offset and never fire a scroll
  $effect(() => {
    void [nav.view, nav.sel, nav.query];
    scrolled = away = false;
    void tick().then(() =>
      requestAnimationFrame(() => {
        const main = document.querySelector("main");
        if (main) measure(main);
      }),
    );
  });

  const SOURCES: { id: Source; label: string }[] = [
    { id: "all", label: "All" },
    { id: "apple", label: "Apple Music" },
    { id: "files", label: "My files" },
  ];
</script>

<!-- the empty parts drag the window; controls carry no attribute, so they stay clickable -->
<header class="strip" class:scrolled bind:this={strip} data-tauri-drag-region>
  <div class="history" data-tauri-drag-region>
    <button type="button" class="icon" onclick={back} disabled={!canBack()} aria-label="Back" data-tip="Back (⌘[)" data-tip-below>
      <ChevronLeft size={19} />
    </button>
    <button
      type="button"
      class="icon"
      onclick={forward}
      disabled={!canForward()}
      aria-label="Forward"
      data-tip="Forward (⌘])"
      data-tip-below
    >
      <ChevronRight size={19} />
    </button>
  </div>
  <div class="search">
    <Search size={16} aria-hidden="true" />
    <input
      type="search"
      placeholder="Search your music"
      aria-label="Search your music (⌘F)"
      bind:this={input}
      value={nav.query}
      oninput={(e) => search(e.currentTarget.value)}
      onkeydown={(e) => e.key === "Escape" && (nav.query && search(""), input?.blur())}
    />
    <button type="button" class="key" aria-label="Open quick search (⌘K)" title="Quick search" onclick={() => (quick.open = true)}>
      ⌘K
    </button>
  </div>
  <div class="gap" data-tauri-drag-region>
    <span class="heading" class:away aria-hidden="true">{heading}</span>
  </div>
  {#if sources}
    <div class="source" role="group" aria-label="Music source">
      {#each SOURCES as s (s.id)}
        <button type="button" class:on={source === s.id} aria-pressed={source === s.id} onclick={() => setSource(s.id)}>
          {s.label}
        </button>
      {/each}
    </div>
  {/if}
</header>

<style>
  .strip {
    display: flex;
    align-items: center;
    gap: 14px;
    min-width: 0;
    padding: 0 20px 0 22px;
    background: var(--ground);
    /* drawn inside, so nothing moves when it appears */
    box-shadow: inset 0 -1px 0 transparent;
    user-select: none;
  }
  .strip.scrolled {
    box-shadow: inset 0 -1px 0 var(--rule);
  }
  .history {
    display: flex;
    flex: none;
    gap: 2px;
  }
  .history .icon {
    width: 32px;
    height: 32px;
  }
  .search {
    display: flex;
    align-items: center;
    gap: 9px;
    flex: 0 1 380px;
    min-width: 120px;
    height: 34px;
    box-sizing: border-box;
    padding: 0 5px 0 11px;
    border-radius: var(--radius-row);
    background: var(--raised);
    color: var(--faint);
  }
  .search:focus-within {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .search :global(svg) {
    flex: none;
  }
  input {
    flex: 1;
    min-width: 0;
    border: none;
    outline: none;
    background: none;
    color: var(--text);
  }
  input::placeholder {
    color: var(--faint);
  }
  .key {
    flex: none;
    height: 24px;
    padding: 0 6px;
    border: none;
    border-radius: var(--radius-small);
    background: none;
    font-family: var(--font-num);
    font-size: 11px;
    color: var(--muted);
    cursor: pointer;
  }
  .key:hover {
    background: var(--surface);
    color: var(--text);
  }
  .gap {
    display: flex;
    flex: 1;
    align-items: center;
    justify-content: center;
    align-self: stretch;
    min-width: 0;
    container-type: inline-size;
  }
  /* too little room for a readable title: none at all */
  @container (max-width: 90px) {
    .heading {
      visibility: hidden;
    }
  }
  /* clicks pass to the drag region under it */
  .heading {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 13px;
    font-weight: 600;
    pointer-events: none;
    opacity: 0;
    transform: translateY(4px);
    transition:
      opacity 150ms ease-out,
      transform 150ms ease-out;
  }
  .heading.away {
    opacity: 1;
    transform: none;
  }
  .history .icon:active:not(:disabled),
  .source button:active {
    transform: scale(0.97);
  }
  .source {
    display: flex;
    flex: none;
    padding: 3px;
    border-radius: var(--radius-row);
    background: var(--surface);
  }
  .source button {
    height: 28px;
    padding: 0 13px;
    border: none;
    border-radius: calc(max(0px, var(--radius-row) - 2px));
    background: none;
    color: var(--muted);
    white-space: nowrap;
    cursor: pointer;
  }
  .source button:hover {
    color: var(--text);
  }
  .source button.on {
    background: var(--raised);
    color: var(--text);
    font-weight: 600;
  }
  @media (prefers-reduced-motion: reduce) {
    .heading {
      transition: none;
    }
  }
  @media (max-width: 820px) {
    .strip {
      gap: 10px;
      padding: 0 14px;
    }
    .source button {
      padding: 0 9px;
    }
  }
</style>
