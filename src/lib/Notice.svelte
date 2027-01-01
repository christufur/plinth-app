<script lang="ts">
  import { hide, notice } from "$lib/notices.svelte";
  import { slide } from "$lib/motion";

  let hovered = $state(false);
  let focused = $state(false);

  $effect(() => {
    // a box that went away sends no leave event
    if (!notice.text) {
      hovered = focused = false;
      return;
    }
    void notice.id;
    if (hovered || focused) return;
    const timer = setTimeout(hide, 4000);
    return () => clearTimeout(timer);
  });

  function onkeydown(e: KeyboardEvent) {
    if (e.key !== "Escape" || !notice.text) return;
    // from inside the message it closes only this; elsewhere Escape also does its usual work
    if (focused) e.stopPropagation();
    hide();
  }
</script>

<!-- capture: the side panel keeps its Escape to itself -->
<svelte:window onkeydowncapture={onkeydown} />

<!-- the live region stays in the page, so screen readers hear what appears in it -->
<div class="notice-slot" role="status">
  {#if notice.text}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="notice"
      transition:slide={{ y: 8, duration: 150 }}
      onpointerenter={() => (hovered = true)}
      onpointerleave={() => (hovered = false)}
      onfocusin={() => (focused = true)}
      onfocusout={() => (focused = false)}
    >
      <span>{notice.text}</span>
      <button
        type="button"
        class="btn"
        onclick={() => {
          notice.undo?.();
          hide();
        }}>Undo</button
      >
    </div>
  {/if}
</div>

<style>
  .notice-slot {
    position: fixed;
    left: 0;
    right: 0;
    bottom: calc(var(--bar-h) + 10px);
    z-index: 25;
    display: flex;
    justify-content: center;
    pointer-events: none;
  }
  .notice {
    display: flex;
    align-items: center;
    gap: 14px;
    max-width: calc(100% - 24px);
    padding: 6px 6px 6px 14px;
    border: 1px solid var(--control);
    border-radius: var(--radius-control);
    background: var(--overlay);
    color: var(--text);
    box-shadow: 0 4px 14px light-dark(#0002, #0008);
    font-size: 13px;
    pointer-events: auto;
  }
  span {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .btn {
    flex: none;
  }
</style>
