<script lang="ts">
  import { tick } from "svelte";
  import X from "@lucide/svelte/icons/x";
  import Lyrics from "$lib/Lyrics.svelte";
  import QueueList from "$lib/QueueList.svelte";
  import { player } from "$lib/player.svelte";
  import { setPanel, shell, type Panel } from "$lib/nav.svelte";

  let { tab }: { tab: Panel } = $props();

  // focus goes back to the player button that opens this tab
  async function close() {
    const from = shell.panel;
    setPanel(null);
    await tick();
    document.querySelector<HTMLElement>(`[data-panel="${from}"]`)?.focus();
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.key === "Escape") {
      e.stopPropagation();
      close();
      // the sheet scrolls with these; without the stop they would change the volume
    } else if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"].includes(e.key)) e.stopPropagation();
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<aside class="side-panel" aria-label="Lyrics and up next" {onkeydown}>
  <div class="bar">
    <div class="tabs" role="group" aria-label="Panel">
      <button type="button" class:on={tab === "lyrics"} aria-pressed={tab === "lyrics"} onclick={() => setPanel("lyrics")}>
        Lyrics
      </button>
      <button type="button" class:on={tab === "queue"} aria-pressed={tab === "queue"} onclick={() => setPanel("queue")}>
        Up next
      </button>
    </div>
    <button type="button" class="icon close" aria-label="Close panel" title="Close" onclick={close}>
      <X size={16} />
    </button>
  </div>
  <div class="body">
    {#if tab === "lyrics"}
      <Lyrics track={player.track} />
    {:else}
      <QueueList mode="panel" />
    {/if}
  </div>
</aside>

<style>
  .side-panel {
    display: flex;
    flex-direction: column;
    width: var(--panel-w);
    max-width: 100%;
    min-height: 0;
    box-sizing: border-box;
    padding: 12px 20px 0;
    border-left: 1px solid var(--rule);
    background: var(--ground);
  }
  .bar {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: none;
    margin-bottom: 14px;
  }
  .tabs {
    display: flex;
    flex: 1;
    padding: 3px;
    border-radius: var(--radius-row);
    background: var(--surface);
  }
  .tabs button {
    flex: 1;
    height: 28px;
    border: none;
    border-radius: calc(max(0px, var(--radius-row) - 2px));
    background: none;
    color: var(--muted);
    cursor: pointer;
  }
  .tabs button.on {
    background: var(--raised);
    color: var(--text);
    font-weight: 600;
  }
  .close {
    width: 30px;
    height: 30px;
  }
  .body {
    flex: 1;
    min-height: 0;
  }
  /* the tab already says "Up next", so the list's own heading goes; its two actions stay */
  .side-panel :global(.queue-list .q-head) {
    justify-content: flex-end;
    padding-bottom: 0;
    border: none;
  }
  .side-panel :global(.queue-list .kicker) {
    display: none;
  }
  /* the same lyrics as on Now Playing, set in the interface face for reading beside a page */
  .side-panel :global(.lyrics-wrap .kicker) {
    display: none;
  }
  .side-panel :global(.sheet) {
    gap: 12px;
    padding-top: 4px;
  }
  .side-panel :global(.sheet .line),
  .side-panel :global(.sheet .plain) {
    padding: 2px 0;
    border: none;
    font-family: var(--font);
    font-size: 22px;
    font-weight: 700;
    line-height: 1.3;
    letter-spacing: -0.015em;
    filter: none;
  }
  .side-panel :global(.sheet .line.bg) {
    font-size: 17px;
  }
  .side-panel :global(.sheet .plain) {
    font-size: 17px;
    line-height: 1.5;
  }
</style>
