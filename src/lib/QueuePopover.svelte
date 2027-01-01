<script lang="ts">
  import QueueList from "$lib/QueueList.svelte";

  let { onclose }: { onclose: () => void } = $props();
</script>

<svelte:window onkeydown={(e) => e.key === "Escape" && onclose()} />

<section class="queue" aria-label="Queue">
  <QueueList mode="popover" autofocus />
</section>

<style>
  .queue {
    position: absolute;
    right: 0;
    bottom: calc(100% + 10px);
    z-index: 40;
    width: min(24rem, calc(100vw - 24px));
    /* fixed size; the lists scroll inside */
    height: min(28rem, calc(100vh - var(--bar-h) - 24px));
    display: flex;
    flex-direction: column;
    overflow: hidden;
    background: var(--overlay);
    border: 1px solid var(--rule);
    border-radius: var(--radius-dialog);
    box-shadow: 0 12px 32px rgb(0 0 0 / 24%);
  }
</style>
