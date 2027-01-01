<script lang="ts">
  import { invoke } from "@tauri-apps/api/core";
  import AlertCircle from "@lucide/svelte/icons/alert-circle";
  import Heart from "@lucide/svelte/icons/heart";
  import Music from "@lucide/svelte/icons/music";
  import ListMusic from "@lucide/svelte/icons/list-music";
  import MessageSquareText from "@lucide/svelte/icons/message-square-text";
  import Speaker from "@lucide/svelte/icons/speaker";
  import Timer from "@lucide/svelte/icons/timer";
  import { Menu } from "@tauri-apps/api/menu";
  import PictureInPicture2 from "@lucide/svelte/icons/picture-in-picture-2";
  import X from "@lucide/svelte/icons/x";
  import { fmt, player, upcoming } from "$lib/player.svelte";
  import { audio, refreshDevices, setDevice } from "$lib/audio.svelte";
  import { cancelSleep, sleep, sleepAtSongEnd, sleepIn } from "$lib/sleep.svelte";
  import { SLEEP_MINUTES } from "$lib/sleep";
  import { setPanel, shell, type Panel } from "$lib/nav.svelte";
  import { library, type Track } from "$lib/library.svelte";
  import { nowCover } from "$lib/popout.svelte";
  import { isFavorite, toggleFavorite } from "$lib/playlists.svelte";
  import { playbackError, dismissPlaybackError } from "$lib/playbackError.svelte";
  import SeekBar from "$lib/SeekBar.svelte";
  import { arrive, linger, pop, pulse } from "$lib/motion";
  import { notice } from "$lib/notices.svelte";
  import { untrack } from "svelte";
  import Transport from "$lib/Transport.svelte";
  import VolumeControl from "$lib/VolumeControl.svelte";

  let { onopen, onnowplaying }: { onopen: (t: Track, kind: "albums" | "artists") => void; onnowplaying: () => void } = $props();

  let current = $derived(library.tracks.find((t) => t.path === player.track));
  let title = $derived(current?.title ?? (player.track ? (player.track.split(/[\\/]/).pop() ?? "") : "Not playing"));
  let fav = $derived(isFavorite(player.track));

  const togglePanel = (p: Panel) => setPanel(shell.panel === p ? null : p);

  // native menus, as everywhere else in the app
  async function outputMenu() {
    await refreshDevices();
    const choice = (text: string, id: string | null) => ({ text, checked: audio.device === id, action: () => void setDevice(id) });
    const menu = await Menu.new({
      items: [choice("System default", null), { item: "Separator" }, ...audio.devices.map((d) => choice(d.name, d.id))],
    });
    await menu.popup();
  }
  async function sleepMenu() {
    const menu = await Menu.new({
      items: [
        { text: "Cancel sleep timer", action: cancelSleep },
        { item: "Separator" },
        ...SLEEP_MINUTES.map((m) => ({ text: `${m} minutes`, action: () => sleepIn(m) })),
        { text: "End of this song", action: sleepAtSongEnd },
      ],
    });
    await menu.popup();
  }

  let shown = $derived(nowCover());

  let queueButton = $state<HTMLElement | null>(null);
  // the count at mount, so songs queued before the bar came back do not pulse
  let seen = notice.queued;
  $effect(() => {
    if (notice.queued === seen) return;
    seen = notice.queued;
    untrack(() => shell.panel !== "queue" && pulse(queueButton));
  });
</script>


<footer class="player-bar">
  <div class="now">
    <!-- same size with or without art, so the bar keeps its height while a cover loads -->
    <button
      type="button"
      class="cover"
      aria-label="Open Now Playing"
      data-tip="Now Playing (⌘5)"
      disabled={!player.track}
      data-morph="now"
      onclick={onnowplaying}
    >
      {#if shown}
        <span class="swap">
          {#each [shown] as src (src)}<img {src} alt="" in:arrive out:linger />{/each}
        </span>
      {:else}<Music size={20} strokeWidth={1.5} />{/if}
    </button>
    <div class="meta">
      <button
        type="button"
        class="title"
        class:idle={!player.track}
        title={player.track ? title : undefined}
        disabled={!current?.album}
        onclick={() => current && onopen(current, "albums")}
      >
        {title}
      </button>
      {#if playbackError.message}
        <div class="error-row" role="alert">
          <AlertCircle size={13} aria-hidden="true" />
          <span class="error-text" title={playbackError.message}>{playbackError.message}</span>
          <button
            type="button"
            class="error-dismiss"
            aria-label="Dismiss error"
            onclick={dismissPlaybackError}
          >
            <X size={12} />
          </button>
        </div>
      {:else if player.track}
        <div class="sub">
          <button
            type="button"
            class="sub-link"
            title={current?.artist ?? undefined}
            disabled={!current}
            onclick={() => current && onopen(current, "artists")}
          >
            {current?.artist ?? "No artist"}
          </button>
        </div>
      {/if}
    </div>
    {#if player.track}
      <button
        type="button"
        class="icon bar-icon heart"
        class:on={fav}
        aria-pressed={fav}
        aria-label={fav ? "Remove from favorites" : "Add to favorites"}
        data-tip={fav ? "Remove from favorites" : "Add to favorites"}
        onclick={(e) => {
          if (!fav) pop(e.currentTarget.querySelector("svg"));
          if (player.track) toggleFavorite(player.track);
        }}
      >
        <Heart size={17} fill={fav ? "currentColor" : "none"} />
      </button>
    {/if}
  </div>

  <div class="center">
    <Transport />
    <SeekBar />
  </div>

  <div class="side">
    {#if sleep.on}
      <button
        type="button"
        class="sleep"
        aria-label="Sleep timer, {sleep.endOfSong ? 'stops after this song' : 'stops in'} {fmt(sleep.left)}"
        data-tip={sleep.endOfSong ? "Stops after this song" : "Sleep timer"}
        onclick={sleepMenu}
      >
        <Timer size={15} aria-hidden="true" />
        <span>{fmt(sleep.left)}</span>
      </button>
    {/if}
    <button
      type="button"
      class="icon bar-icon"
      class:on={shell.panel === "lyrics"}
      data-panel="lyrics"
      aria-pressed={shell.panel === "lyrics"}
      aria-label="Lyrics"
      data-tip="Lyrics"
      onclick={() => togglePanel("lyrics")}
    >
      <MessageSquareText size={18} />
    </button>
    <button
      type="button"
      class="icon bar-icon"
      class:on={shell.panel === "queue"}
      data-panel="queue"
      bind:this={queueButton}
      aria-pressed={shell.panel === "queue"}
      aria-label="Up next, {upcoming()} songs"
      data-tip="Up next"
      onclick={() => togglePanel("queue")}
    >
      <ListMusic size={18} />
    </button>
    <button
      type="button"
      class="icon bar-icon"
      aria-label="Open mini player"
      data-tip="Mini player: small window that stays on top"
      data-tip-end
      onclick={() => invoke("open_popout")}
    >
      <PictureInPicture2 size={18} />
    </button>
    <button type="button" class="icon bar-icon" aria-label="Output device" data-tip="Output device" data-tip-end onclick={outputMenu}>
      <Speaker size={18} />
    </button>
    <VolumeControl />
  </div>
</footer>

<style>
  .player-bar {
    position: relative;
    z-index: 20;
    display: grid;
    grid-template-columns: minmax(240px, 1fr) clamp(240px, 36vw, 560px) minmax(max-content, 1fr);
    gap: 24px;
    align-items: center;
    box-sizing: border-box;
    min-width: 0;
    height: var(--bar-h);
    padding: 0 18px;
    background: var(--surface);
    border-top: 1px solid var(--rule);
  }
  .now {
    display: flex;
    align-items: center;
    gap: 14px;
    min-width: 0;
  }
  .cover {
    padding: 0;
    border: 1px solid var(--rule);
    cursor: pointer;
    width: 64px;
    height: 64px;
    flex: none;
    display: grid;
    place-items: center;
    border-radius: var(--radius-row);
    /* no clipping on the button: the tip hangs outside it, and the image rounds its own corners */
    background: var(--raised);
    color: var(--faint);
  }
  .cover:disabled {
    cursor: default;
  }
  /* at the window's left edge: a centred tip would be cut off */
  .cover::before {
    left: 0;
    transform: none;
  }
  .swap {
    position: relative;
    width: 100%;
    height: 100%;
    border-radius: calc(max(0px, var(--radius-row) - 1px));
  }
  .cover img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    border-radius: inherit;
    object-fit: cover;
  }
  .meta {
    flex: 0 1 auto;
    min-width: 0;
  }
  .title {
    all: unset;
    display: block;
    box-sizing: border-box;
    width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    cursor: pointer;
    font-size: 14px;
    font-weight: 600;
    line-height: 1.35;
    color: var(--text);
  }
  .title:disabled {
    cursor: default;
  }
  /* nothing loaded: the placeholder sits back instead of shouting like a song title */
  .title.idle {
    color: var(--muted);
    font-weight: 500;
  }
  .sub {
    display: flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    margin-top: 2px;
    font-size: var(--fs-small);
    line-height: 1.35;
    color: var(--muted);
  }
  .sub-link {
    all: unset;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    cursor: pointer;
  }
  .sub-link:disabled {
    cursor: default;
  }
  .sub-link:hover:not(:disabled) {
    color: var(--text);
    text-decoration: underline;
  }
  .title:focus-visible,
  .sub-link:focus-visible,
  .error-dismiss:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
    border-radius: var(--radius-small);
  }
  .error-row {
    display: flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    margin-top: 2px;
    font-size: var(--fs-small);
    line-height: 1.35;
    color: var(--negative);
  }
  .error-row :global(svg) {
    flex: none;
  }
  .error-text {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .error-dismiss {
    all: unset;
    display: grid;
    place-items: center;
    flex: none;
    width: 18px;
    height: 18px;
    border-radius: var(--radius-small);
    color: var(--negative);
    cursor: pointer;
  }
  .error-dismiss:hover {
    background: var(--surface);
  }
  .player-bar .bar-icon {
    width: 32px;
    height: 32px;
  }
  .center {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 5px;
    width: 100%;
    min-width: 0;
  }
  /* the heart belongs to the title, not to the middle of the bar */
  .heart {
    margin-left: -8px;
  }
  .player-bar .bar-icon:active:not(:disabled),
  .cover:active:not(:disabled) {
    transform: scale(0.97);
  }
  .side {
    display: flex;
    justify-content: flex-end;
    align-items: center;
    gap: 4px;
  }
  .sleep {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 30px;
    padding: 0 6px;
    border: none;
    border-radius: var(--radius-control);
    background: none;
    font-size: 11.5px;
    font-variant-numeric: tabular-nums;
    color: var(--accent);
    cursor: pointer;
  }
  .sleep:hover {
    background: var(--raised);
  }
  @media (max-height: 599px), (max-width: 900px) {
    .cover {
      width: 54px;
      height: 54px;
    }
    .title {
      font-size: 13.5px;
    }
    .center {
      gap: 0;
    }
    .center :global(.controls .play) {
      width: 34px;
      height: 34px;
    }
    .center :global(.controls .icon) {
      width: 30px;
      height: 30px;
    }
    .center :global(.progress .rail) {
      height: 20px;
    }
  }
  /* narrow windows: the volume line goes first (VolumeControl), then sizes; no control is dropped */
  @media (max-width: 900px) {
    .player-bar {
      grid-template-columns: minmax(230px, 1fr) minmax(0, 1.1fr) max-content;
      gap: 12px;
      padding: 0 12px;
    }
    .now {
      gap: 10px;
    }
    .cover {
      width: 44px;
      height: 44px;
    }
    .side {
      gap: 0;
    }
    .player-bar .bar-icon {
      width: 30px;
      height: 30px;
    }
    .center :global(.controls) {
      gap: 0;
    }
    .center :global(.progress) {
      gap: 6px;
    }
  }
</style>
