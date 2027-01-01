<script lang="ts">
  import Download from "@lucide/svelte/icons/download";
  import Trash2 from "@lucide/svelte/icons/trash-2";
  import { FONT_LABEL, type Theme } from "$lib/themes";
  import { themeStyleAttr } from "$lib/settings";

  let {
    item,
    mode,
    active = false,
    previewing = false,
    installed = false,
    builtin = false,
    updatable = false,
    installedVersion = null,
    onpreview,
    onapply,
    oninstall,
    onupdate,
    onremove,
    onexport,
  }: {
    item: Theme;
    mode: "light" | "dark";
    active?: boolean;
    previewing?: boolean;
    installed?: boolean;
    builtin?: boolean;
    updatable?: boolean;
    installedVersion?: string | null;
    onpreview: (t: Theme) => void;
    onapply: (t: Theme) => void;
    oninstall?: (t: Theme) => void;
    onupdate?: (t: Theme) => void;
    onremove?: (t: Theme) => void;
    onexport?: (t: Theme) => void;
  } = $props();

  let previewStyle = $derived(themeStyleAttr(item, mode));
  let fontNote = $derived(
    item.font === item.display
      ? FONT_LABEL[item.font]
      : `${FONT_LABEL[item.font]} / ${FONT_LABEL[item.display]}`,
  );
</script>

<article class="card" class:active class:previewing>
  <!-- live miniature drawn solely from cssVars(item) in the current light/dark mode -->
  <div class="mini-app" style={previewStyle} aria-hidden="true">
    <div class="mini-side">
      <div class="mini-nav on">
        <span class="mini-dot"></span>
        <span class="mini-line"></span>
      </div>
      <div class="mini-nav"><span class="mini-line short"></span></div>
      <div class="mini-nav"><span class="mini-line"></span></div>
      <div class="mini-nav"><span class="mini-line short"></span></div>
    </div>

    <div class="mini-main">
      <div class="mini-head">
        <span class="mini-title">Aa Harbor</span>
        <span class="mini-btn">Play</span>
      </div>
      <div class="mini-list">
        <div class="mini-row">
          <span class="mini-track"></span>
          <span class="mini-time"></span>
        </div>
        <div class="mini-row playing">
          <span class="mini-play-mark"></span>
          <span class="mini-track"></span>
          <span class="mini-time"></span>
        </div>
        <div class="mini-row alt">
          <span class="mini-track short"></span>
          <span class="mini-time"></span>
        </div>
      </div>
    </div>

    <div class="mini-bar">
      <span class="mini-cover"></span>
      <span class="mini-play-btn"></span>
      <span class="mini-progress"><span class="mini-progress-fill"></span></span>
    </div>
  </div>

  <div class="info">
    <div class="top-row">
      <div class="heading">
        <h3 class="name">{item.name}</h3>
        {#if previewing}
          <span class="badge">Previewing</span>
        {:else if active}
          <span class="badge">Active</span>
        {/if}
      </div>
      <div class="swatches" style={previewStyle} aria-hidden="true">
        <span class="sw ground"></span>
        <span class="sw surface"></span>
        <span class="sw ink"></span>
        <span class="sw accent"></span>
      </div>
    </div>

    <p class="meta">
      <span>{item.author}</span>
      <span>v{item.version}</span>
      <span>{item.license === "unknown" ? "Imported" : item.license}</span>
      <span>{fontNote}</span>
      {#if builtin}
        <span>Built-in</span>
      {:else if updatable && installedVersion}
        <span>Installed v{installedVersion}</span>
      {/if}
    </p>

    {#if item.description}
      <p class="desc">{item.description}</p>
    {/if}

    {#if item.tags?.length}
      <div class="tags">
        {#each item.tags as tag (tag)}
          <span class="tag">{tag}</span>
        {/each}
      </div>
    {/if}

    <div class="actions">
      {#if updatable && onupdate}
        <button type="button" class="btn sm primary" onclick={() => onupdate(item)}>Update</button>
      {:else if !installed && oninstall}
        <button type="button" class="btn sm primary" onclick={() => oninstall(item)}>Install</button>
      {:else if installed && !active}
        <button type="button" class="btn sm primary" onclick={() => onapply(item)}>Apply</button>
      {/if}

      {#if !active || previewing}
        <button
          type="button"
          class="btn sm"
          aria-pressed={previewing}
          onclick={() => onpreview(item)}
        >
          {previewing ? "Stop preview" : "Preview"}
        </button>
      {/if}

      <div class="end-actions">
        {#if installed && onexport}
          <button
            type="button"
            class="icon sm"
            aria-label={`Export ${item.name}`}
            data-tip="Export theme"
            data-tip-end
            onclick={() => onexport(item)}
          >
            <Download size={14} />
          </button>
        {/if}
        {#if installed && !builtin && onremove}
          <button
            type="button"
            class="icon sm danger"
            aria-label={`Remove ${item.name}`}
            data-tip="Remove theme"
            data-tip-end
            onclick={() => onremove(item)}
          >
            <Trash2 size={14} />
          </button>
        {/if}
      </div>
    </div>
  </div>
</article>

<style>
  .card {
    display: flex;
    flex-direction: column;
    min-width: 0;
    border: 1px solid var(--rule);
    border-radius: var(--radius-row);
    background: var(--ground);
    overflow: hidden;
  }
  .card.active,
  .card.previewing {
    border-color: var(--accent);
  }

  /* miniature app preview styled purely by the card theme's cssVars() */
  .mini-app {
    display: grid;
    grid-template-columns: 46px minmax(0, 1fr);
    grid-template-rows: 1fr 16px;
    height: 108px;
    background: var(--ground);
    color: var(--text);
    font-family: var(--font);
    border-bottom: 1px solid var(--rule);
    user-select: none;
  }
  .mini-side {
    grid-column: 1;
    grid-row: 1;
    display: flex;
    flex-direction: column;
    gap: 5px;
    padding: 8px 6px;
    background: var(--ground);
    border-right: 1px solid var(--rule);
  }
  .mini-nav {
    display: flex;
    align-items: center;
    gap: 4px;
    height: 11px;
    padding: 0 4px;
    border-radius: var(--radius-small);
  }
  .mini-nav.on {
    background: var(--raised);
  }
  .mini-dot {
    width: 4px;
    height: 4px;
    flex: none;
    border-radius: var(--radius-pill);
    background: var(--accent);
  }
  .mini-line {
    height: 4px;
    flex: 1;
    border-radius: var(--radius-small);
    background: var(--muted);
    opacity: 0.55;
  }
  .mini-nav.on .mini-line {
    background: var(--text);
    opacity: 0.9;
  }
  .mini-line.short {
    max-width: 70%;
  }

  .mini-main {
    grid-column: 2;
    grid-row: 1;
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
    padding: 8px 10px 6px;
    background: var(--ground);
  }
  .mini-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }
  .mini-title {
    font-family: var(--font-display);
    font-optical-sizing: auto;
    font-size: 16px;
    font-weight: var(--display-weight, 700);
    letter-spacing: var(--display-tracking, -0.02em);
    line-height: 1.15;
    color: var(--text);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .mini-btn {
    display: inline-flex;
    align-items: center;
    height: 15px;
    padding: 0 7px;
    border-radius: var(--radius-pill);
    background: var(--primary);
    color: var(--on-primary);
    font-size: 9px;
    font-weight: 600;
    line-height: 1;
  }

  .mini-list {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .mini-row {
    display: flex;
    align-items: center;
    gap: 5px;
    height: 14px;
    padding: 0 6px;
    border-radius: var(--radius-small);
  }
  .mini-row.alt {
    background: var(--surface);
  }
  .mini-row.playing {
    background: color-mix(in srgb, var(--accent) 14%, transparent);
  }
  .mini-play-mark {
    width: 5px;
    height: 5px;
    flex: none;
    border-radius: var(--radius-pill);
    background: var(--accent);
  }
  .mini-track {
    height: 4px;
    width: 58%;
    border-radius: var(--radius-small);
    background: var(--text);
    opacity: 0.72;
  }
  .mini-track.short {
    width: 44%;
    background: var(--muted);
  }
  .mini-row.playing .mini-track {
    width: 64%;
    background: var(--accent);
    opacity: 1;
  }
  .mini-time {
    width: 16px;
    height: 3px;
    margin-left: auto;
    border-radius: var(--radius-small);
    background: var(--faint);
    opacity: 0.7;
  }

  .mini-bar {
    grid-column: 1 / -1;
    grid-row: 2;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 0 8px;
    background: var(--surface);
    border-top: 1px solid var(--rule);
  }
  .mini-cover {
    width: 8px;
    height: 8px;
    flex: none;
    border-radius: var(--radius-small);
    background: var(--raised);
    border: 1px solid var(--rule);
  }
  .mini-play-btn {
    width: 7px;
    height: 7px;
    flex: none;
    border-radius: var(--radius-pill);
    background: var(--primary);
  }
  .mini-progress {
    flex: 1;
    height: 3px;
    border-radius: var(--radius-pill);
    background: var(--rule);
    overflow: hidden;
  }
  .mini-progress-fill {
    display: block;
    width: 56%;
    height: 100%;
    background: var(--accent);
  }

  .info {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: 8px;
    padding: 12px;
  }
  .top-row {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
  }
  .heading {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .name {
    font-size: 14px;
    font-weight: 600;
    line-height: 1.3;
    color: var(--text);
    overflow-wrap: anywhere;
  }
  .badge {
    display: inline-flex;
    align-items: center;
    height: 20px;
    padding: 0 8px;
    border-radius: var(--radius-pill);
    background: var(--accent-tint);
    color: var(--accent);
    font-size: 11px;
    font-weight: 600;
  }
  .swatches {
    display: flex;
    flex: none;
    gap: 4px;
    padding-top: 3px;
  }
  .sw {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    border: 1px solid var(--rule);
  }
  .sw.ground {
    background: var(--ground);
  }
  .sw.surface {
    background: var(--surface);
  }
  .sw.ink {
    background: var(--text);
  }
  .sw.accent {
    background: var(--accent);
  }

  .meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px 10px;
    margin: 0;
    font-family: var(--font-num);
    font-size: 11px;
    color: var(--faint);
  }
  .desc {
    margin: 0;
    font-size: var(--fs-small);
    color: var(--muted);
    display: -webkit-box;
    line-clamp: 2;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .tags {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .tag {
    padding: 1px 7px;
    border-radius: var(--radius-small);
    background: var(--surface);
    color: var(--muted);
    font-family: var(--font-num);
    font-size: 11px;
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    margin-top: auto;
    padding-top: 4px;
  }
  .end-actions {
    display: flex;
    align-items: center;
    gap: 2px;
    margin-left: auto;
  }
  .btn.sm {
    height: 28px;
    padding: 0 11px;
    font-size: var(--fs-small);
  }
  .icon.sm {
    width: 28px;
    height: 28px;
  }
  .icon.danger {
    color: var(--negative);
  }
</style>
