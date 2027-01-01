<script lang="ts">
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

  const SOURCES: { id: Source; label: string }[] = [
    { id: "all", label: "All" },
    { id: "apple", label: "Apple Music" },
    { id: "files", label: "My files" },
  ];
</script>

<!-- the empty parts drag the window; controls carry no attribute, so they stay clickable -->
<header class="strip" data-tauri-drag-region>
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
  <div class="gap" data-tauri-drag-region></div>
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
    user-select: none;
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
    flex: 1;
    align-self: stretch;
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
