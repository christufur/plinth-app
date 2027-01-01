<script lang="ts">
  import { player, seek, fmt } from "$lib/player.svelte";
  import {
    SEEK_SETTLE_MS,
    clampTooltipX,
    percentOf,
    resolveSeekPos,
    stepKey,
    timeFromPointer,
    type PendingSeek,
  } from "$lib/seek";

  let {
    variant = "inline",
    onscrub,
  }: {
    variant?: "inline" | "rail";
    onscrub?: (pos: number | null) => void;
  } = $props();

  let railEl = $state<HTMLElement | null>(null);
  let scrubbing = $state(false);
  let scrubPos = $state(0);
  let pending = $state<PendingSeek | null>(null);
  let pendingTimer: ReturnType<typeof setTimeout> | undefined;

  let hovering = $state(false);
  let hoverTime = $state(0);
  let tipX = $state(0);
  // near the right end the label in the player bar goes to the pointer's left
  let tipLeft = $state(false);

  let showLeft = $state(localStorage.getItem("timeLeft") === "1");
  function toggleTimeLeft() {
    showLeft = !showLeft;
    localStorage.setItem("timeLeft", showLeft ? "1" : "0");
  }

  let disabled = $derived(!player.track || player.duration <= 0);

  // Drop any optimistic lock when switching tracks so a previous track's seek never lingers.
  $effect(() => {
    void player.track;
    clearTimeout(pendingTimer);
    pending = null;
    scrubbing = false;
    onscrub?.(null);
  });

  // Clean up timer on destroy.
  $effect(() => () => clearTimeout(pendingTimer));

  let resolved = $derived(resolveSeekPos(player.pos, scrubbing, scrubPos, pending, Date.now()));
  let shownPos = $derived(resolved.shown);
  let pct = $derived(percentOf(shownPos, player.duration));

  // Clear pending once backend ticks confirm the seek target.
  $effect(() => {
    if (pending && resolved.pending === null) {
      clearTimeout(pendingTimer);
      pending = null;
    }
  });

  function commitSeek(target: number) {
    clearTimeout(pendingTimer);
    pending = { target, until: Date.now() + SEEK_SETTLE_MS };
    pendingTimer = setTimeout(() => {
      pending = null;
    }, SEEK_SETTLE_MS);
    seek(target);
  }

  function pointerMetrics(clientX: number) {
    if (!railEl) return { time: 0, x: 0 };
    const rect = railEl.getBoundingClientRect();
    const time = timeFromPointer(clientX, rect.left, rect.width, player.duration);
    const at = Math.min(rect.width, Math.max(0, clientX - rect.left));
    // in the player bar the label sits beside the pointer: above it would lie on the play button
    const x = variant === "rail" ? clampTooltipX(at, rect.width) : at;
    // room for the widest time, "0:00:00", and its gap
    tipLeft = at > rect.width - 84;
    return { time, x };
  }

  function onPointerDown(e: PointerEvent) {
    if (disabled || e.button !== 0 || !railEl) return;
    e.preventDefault();
    railEl.focus({ preventScroll: true });
    railEl.setPointerCapture(e.pointerId);
    const { time, x } = pointerMetrics(e.clientX);
    scrubbing = true;
    scrubPos = time;
    hoverTime = time;
    tipX = x;
    onscrub?.(time);
  }

  function onPointerMove(e: PointerEvent) {
    if (disabled || !railEl) return;
    const { time, x } = pointerMetrics(e.clientX);
    hoverTime = time;
    tipX = x;
    if (scrubbing) {
      scrubPos = time;
      onscrub?.(time);
    }
  }

  function onPointerUp(e: PointerEvent) {
    if (!scrubbing) return;
    const { time } = pointerMetrics(e.clientX);
    scrubbing = false;
    onscrub?.(null);
    commitSeek(time);
  }

  function onPointerCancel() {
    if (!scrubbing) return;
    scrubbing = false;
    onscrub?.(null);
  }

  function onKeyDown(e: KeyboardEvent) {
    if (disabled) return;
    const target = stepKey(e.key, e.shiftKey, shownPos, player.duration);
    if (target === null) return;
    e.preventDefault();
    // Window-level arrows also seek/adjust volume; keep this key press from firing twice.
    e.stopPropagation();
    commitSeek(target);
  }
</script>

{#snippet slider()}
  <div
    class="rail"
    class:edge={variant === "rail"}
    class:dragging={scrubbing}
    class:disabled
    bind:this={railEl}
    role="slider"
    tabindex={disabled ? -1 : 0}
    aria-label="Seek position"
    aria-valuemin={0}
    aria-valuemax={Math.round(player.duration)}
    aria-valuenow={Math.round(shownPos)}
    aria-valuetext={player.track ? `${fmt(shownPos)} of ${fmt(player.duration)}` : "No song"}
    aria-disabled={disabled}
    aria-keyshortcuts="ArrowLeft ArrowRight Home End"
    onpointerenter={(e) => {
      hovering = true;
      if (!disabled) {
        const { time, x } = pointerMetrics(e.clientX);
        hoverTime = time;
        tipX = x;
      }
    }}
    onpointerleave={() => {
      hovering = false;
    }}
    onpointerdown={onPointerDown}
    onpointermove={onPointerMove}
    onpointerup={onPointerUp}
    onpointercancel={onPointerCancel}
    onkeydown={onKeyDown}
  >
    <div class="track" aria-hidden="true">
      <div class="fill" style:width="{disabled ? 0 : pct}%"></div>
    </div>
    <div class="thumb" aria-hidden="true" style:left="{pct}%"></div>
    {#if (hovering || scrubbing) && !disabled}
      <span class="time-tip" class:before={tipLeft} aria-hidden="true" style:left="{tipX}px">
        {fmt(scrubbing ? scrubPos : hoverTime)}
      </span>
    {:else if !disabled}
      <span class="kbd-tip" aria-hidden="true">Seek (←/→)</span>
    {/if}
  </div>
{/snippet}

{#if variant === "rail"}
  {@render slider()}
{:else}
  <div class="progress">
    <span class="time start" class:gone={!player.track}>{fmt(shownPos)}</span>
    {@render slider()}
    <button
      type="button"
      class="time total"
      class:gone={!player.track}
      aria-label={showLeft ? "Show total time" : "Show time left"}
      data-tip={showLeft ? "Show total time" : "Show time left"}
      data-tip-end
      disabled={!player.track}
      onclick={toggleTimeLeft}
    >
      {#if showLeft}-{fmt(Math.max(0, player.duration - shownPos))}{:else}{fmt(player.duration)}{/if}
    </button>
  </div>
{/if}

<style>
  .progress {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    min-width: 0;
  }
  .time {
    flex: none;
    min-width: 2.6rem;
    font-variant-numeric: tabular-nums;
    font-size: 11px;
    line-height: 1;
    color: var(--faint);
  }
  .time.start {
    text-align: right;
  }
  .total {
    all: unset;
    flex: none;
    min-width: 2.6rem;
    font-variant-numeric: tabular-nums;
    font-size: 11px;
    line-height: 1;
    color: var(--faint);
    cursor: pointer;
    text-align: left;
  }
  .total:disabled {
    cursor: default;
  }
  .total:hover:not(:disabled) {
    color: var(--text);
  }
  .total:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
    border-radius: var(--radius-small);
  }

  .rail {
    position: relative;
    flex: 1;
    min-width: 0;
    height: 18px;
    display: flex;
    align-items: center;
    cursor: pointer;
    touch-action: none;
    user-select: none;
    outline: none;
  }
  /* no song keeps the row's size, without saying anything */
  .time.gone,
  .total.gone {
    visibility: hidden;
  }
  /* unknown length: a plain bar */
  .rail.disabled {
    opacity: 0.6;
    cursor: default;
  }
  .rail:focus-visible .track {
    outline: 2px solid var(--accent);
    outline-offset: 3px;
  }
  .track {
    position: relative;
    width: 100%;
    height: 4px;
    border-radius: var(--radius-pill);
    background: var(--raised);
    overflow: hidden;
    transition: transform 140ms ease;
  }
  .fill {
    position: absolute;
    inset: 0 auto 0 0;
    background: var(--accent);
    border-radius: var(--radius-pill);
  }
  .thumb {
    position: absolute;
    top: 50%;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--accent);
    transform: translate(-50%, -50%) scale(1);
    opacity: 1;
    pointer-events: none;
    transition: transform 140ms ease, opacity 140ms ease;
  }
  .rail.disabled .thumb {
    opacity: 0;
  }
  .rail:not(.disabled):hover .thumb,
  .rail.dragging .thumb,
  .rail:focus-visible .thumb {
    transform: translate(-50%, -50%) scale(1.25);
  }

  /* the bar's seek line: a tall target, and the dot only when it is in use */
  .progress .rail {
    height: 22px;
  }
  .progress .track {
    height: 4px;
    /* seen on the player bar's surface in every theme */
    background: color-mix(in srgb, var(--text) 16%, transparent);
  }
  .progress .thumb {
    opacity: 0;
  }
  .progress .rail:not(.disabled):hover .track,
  .progress .rail.dragging .track,
  .progress .rail:focus-visible .track {
    transform: scaleY(1.5);
  }
  .progress .rail:not(.disabled):hover .thumb,
  .progress .rail.dragging .thumb,
  .progress .rail:focus-visible .thumb {
    opacity: 1;
  }
  .progress .time,
  .progress .total {
    font-size: 11.5px;
    color: var(--muted);
  }

  /* Top-edge full-width seek rail used on the Now Playing control bar */
  .rail.edge {
    position: absolute;
    top: -8px;
    left: 0;
    right: 0;
    width: 100%;
    height: 16px;
    z-index: 4;
  }
  .rail.edge .track {
    height: 3px;
    border-radius: 0;
    background: var(--rule);
  }
  .rail.edge .fill {
    border-radius: 0;
  }
  .rail.edge:not(.disabled):hover .track,
  .rail.edge.dragging .track,
  .rail.edge:focus-visible .track {
    transform: scaleY(1.65);
  }
  .rail.edge .thumb {
    width: 10px;
    height: 10px;
    transform: translate(-50%, -50%) scale(0.85);
  }
  .rail.edge:not(.disabled):hover .thumb,
  .rail.edge.dragging .thumb,
  .rail.edge:focus-visible .thumb {
    transform: translate(-50%, -50%) scale(1.15);
  }

  .time-tip,
  .kbd-tip {
    position: absolute;
    bottom: calc(50% + 9px);
    z-index: 50;
    padding: 3px 7px;
    border: 1px solid var(--control);
    border-radius: var(--radius-control);
    background: var(--overlay);
    color: var(--text);
    box-shadow: 0 3px 10px rgb(0 0 0 / 28%);
    font-variant-numeric: tabular-nums;
    font-size: 11px;
    font-weight: 500;
    line-height: 1.3;
    white-space: nowrap;
    pointer-events: none;
    transform: translateX(-50%);
  }
  .time-tip {
    animation: tip-in 100ms ease-out;
  }
  @keyframes tip-in {
    from {
      opacity: 0;
    }
  }
  .progress .time-tip {
    top: 50%;
    bottom: auto;
    padding: 0 6px;
    transform: translate(14px, -50%);
  }
  .progress .time-tip.before {
    transform: translate(calc(-100% - 14px), -50%);
  }
  .rail.edge .time-tip,
  .rail.edge .kbd-tip {
    bottom: calc(100% + 4px);
  }
  .kbd-tip {
    left: 50%;
    font-family: var(--font);
    opacity: 0;
    visibility: hidden;
    transition: opacity 120ms ease;
  }
  .rail:focus-visible .kbd-tip {
    opacity: 1;
    visibility: visible;
  }

  @media (prefers-reduced-motion: reduce) {
    .track,
    .thumb,
    .kbd-tip {
      transition: none;
    }
    .time-tip {
      animation: none;
    }
  }
</style>
