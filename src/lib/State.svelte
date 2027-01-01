<script lang="ts">
  // the one form of "nothing here", "loading" and "that failed": a plain sentence, and one action where it helps
  let {
    text,
    action,
    busy = false,
    error = false,
  }: {
    text: string;
    action?: { label: string; onclick: () => void };
    busy?: boolean;
    error?: boolean;
  } = $props();
</script>

<div class="state" class:busy role={error ? "alert" : busy ? "status" : undefined}>
  <p>{text}</p>
  {#if action}
    <button type="button" class="btn" onclick={action.onclick}>{action.label}</button>
  {/if}
</div>

<style>
  .state {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
    padding: 48px 16px;
    text-align: center;
  }
  p {
    max-width: 22rem;
    margin: 0;
    font-size: 14px;
    color: var(--muted);
  }
  .btn {
    height: 32px;
    color: var(--text);
  }
  /* a quick load shows no flash of "Loading" */
  .busy {
    animation: late 200ms 150ms both;
  }
  @keyframes late {
    from {
      opacity: 0;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .busy {
      animation: none;
    }
  }
</style>
