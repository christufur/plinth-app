<script lang="ts">
  import type { Snippet } from "svelte";
  import { openUrl } from "@tauri-apps/plugin-opener";
  import type { Credit } from "$lib/artistPhoto.svelte";
  import Ellipsis from "@lucide/svelte/icons/ellipsis";
  import Pin from "@lucide/svelte/icons/pin";
  import Play from "@lucide/svelte/icons/play";
  import Shuffle from "@lucide/svelte/icons/shuffle";
  import { coverOf, fetchedArt } from "$lib/library.svelte";
  import { isPinned, togglePin, type Pin as PinTarget } from "$lib/pins.svelte";
  import { theme } from "$lib/theme.svelte";
  import { heroTitleSize } from "$lib/wash";

  let {
    title,
    year = null,
    eyebrow,
    coverPath,
    photo = null,
    credit = null,
    round = false,
    pin,
    empty = false,
    onplay,
    onshuffle,
    onmore,
    art,
    heading,
    children,
  }: {
    title: string;
    year?: number | null;
    eyebrow?: string;
    // the cover that colours the background
    coverPath: string | null;
    // an artist's picture: it fills the header in place of the cover art
    photo?: string | null;
    // who made the photo: licences ask for it to be seen
    credit?: Credit | null;
    round?: boolean;
    pin: PinTarget;
    empty?: boolean;
    onplay: () => void;
    onshuffle: () => void;
    onmore: () => void;
    art: Snippet;
    // replaces the title, for the rename field
    heading?: Snippet;
    children: Snippet;
  } = $props();

  let pinned = $derived(isPinned(pin));

  let loaded = $state<{ path: string; src: string | null } | null>(null);
  $effect(() => {
    const path = coverPath;
    if (!path) return;
    let active = true;
    coverOf(path, 512).then((src) => {
      if (active) loaded = { path, src };
    });
    return () => {
      active = false;
    };
  });
  let backdrop = $derived(
    !coverPath ? null : (fetchedArt.byPath[coverPath] ?? (loaded?.path === coverPath ? loaded.src : null)),
  );

  // by URL, so a new picture gets its own chance to load or to fail
  let broken = $state<string | null>(null);
  let shown = $state<string | null>(null);
  let picture = $derived(photo && photo !== broken ? photo : null);
  let hasPhoto = $derived(!!picture && shown === picture);
</script>

<section
  class="header"
  class:photo={hasPhoto}
  class:light={theme.resolved === "light"}
  aria-label={title}
  oncontextmenu={(e) => {
    // the rename field keeps its own cut and paste menu
    if (e.target instanceof HTMLInputElement) return;
    e.preventDefault();
    onmore();
  }}
>
  <div class="backdrop" aria-hidden="true">
    {#if backdrop && !hasPhoto}
      <img class="blur" src={backdrop} alt="" />
    {/if}
    {#if picture}
      <img class="picture" class:in={hasPhoto} src={picture} alt="" onload={() => (shown = picture)} onerror={() => (broken = picture)} />
      <div class="scrim"></div>
    {/if}
  </div>
  {#if hasPhoto && credit}
    {@const c = credit}
    <button type="button" class="credit" onclick={() => c.page.startsWith("https://commons.wikimedia.org/") && openUrl(c.page)}>
      Photo: {c.author}, {c.license}
    </button>
  {/if}
  {#if !hasPhoto}
    <div class="art" class:round data-morph="{pin.kind}:{pin.id}">{@render art()}</div>
  {/if}
  <div class="info">
    {#if eyebrow}<p class="eyebrow">{eyebrow}</p>{/if}
    {#if heading}
      {@render heading()}
    {:else}
      <h1 class="title" data-scale={heroTitleSize(title)}>
        {title}{#if year}<span class="year">{year}</span>{/if}
      </h1>
    {/if}
    {@render children()}
    <div class="actions">
      <button type="button" class="btn primary play-btn" onclick={onplay} disabled={empty}>
        <Play size={15} fill="currentColor" aria-hidden="true" /> Play
      </button>
      <button type="button" class="btn quiet" onclick={onshuffle} disabled={empty}>
        <Shuffle size={15} aria-hidden="true" /> Shuffle
      </button>
      <button
        type="button"
        class="icon"
        class:on={pinned}
        aria-pressed={pinned}
        aria-label={pinned ? `Unpin ${pin.kind}` : `Pin ${pin.kind} to sidebar`}
        data-tip={pinned ? "Unpin" : "Pin to sidebar"}
        onclick={() => togglePin(pin)}
      >
        <Pin size={16} aria-hidden="true" />
      </button>
      <button type="button" class="icon" aria-label="More {pin.kind} actions" data-tip="More" onclick={onmore}>
        <Ellipsis size={17} aria-hidden="true" />
      </button>
    </div>
  </div>
</section>

<style>
  /* full bleed: the page around it carries the side padding */
  .header {
    position: relative;
    display: flex;
    align-items: flex-end;
    gap: 24px;
    box-sizing: border-box;
    min-height: 320px;
    margin: 0 calc(-1 * var(--pad)) 24px;
    padding: 24px var(--pad);
    min-width: 0;
  }
  .backdrop {
    position: absolute;
    inset: 0;
    overflow: hidden;
    background: var(--surface);
    /* the whole backdrop dissolves into the page, whatever the theme's ground is */
    -webkit-mask-image: linear-gradient(to bottom, #000 62%, transparent);
    mask-image: linear-gradient(to bottom, #000 62%, transparent);
  }
  .backdrop img {
    position: absolute;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  /* scaled past the box so the soft edge of the blur never shows; one still element, never in a list */
  .blur {
    inset: 0;
    transform: scale(1.2);
    filter: blur(26px) brightness(0.32) saturate(1.3);
  }
  /* the blur sits on the theme's ground, so a dark cover does not become a black slab in light mode */
  .light .backdrop {
    background: var(--ground);
  }
  /* weak enough that the muted text keeps 4.5:1 over a black or a white cover */
  .light .blur {
    filter: blur(26px) saturate(1.6);
    opacity: 0.2;
  }
  /* a photo holds further down, so the white text never sits on the faded part */
  .photo .backdrop {
    -webkit-mask-image: linear-gradient(to bottom, #000 84%, transparent);
    mask-image: linear-gradient(to bottom, #000 84%, transparent);
  }
  .picture {
    inset: 0;
    object-position: 50% 30%;
    opacity: 0;
    transition: opacity 180ms ease-out;
  }
  .picture.in {
    opacity: 1;
  }
  .scrim {
    position: absolute;
    inset: 0;
    opacity: 0;
    background: linear-gradient(to top right, rgb(0 0 0 / 0.82) 8%, rgb(0 0 0 / 0.55) 40%, rgb(0 0 0 / 0.08) 72%);
    transition: opacity 180ms ease-out;
  }
  .picture.in + .scrim {
    opacity: 1;
  }
  .credit {
    all: unset;
    position: absolute;
    top: 8px;
    right: var(--pad);
    max-width: 60%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    padding: 2px 6px;
    border-radius: var(--radius-small);
    background: rgb(0 0 0 / 0.5);
    color: rgb(255 255 255 / 0.85);
    font-size: 11px;
    cursor: pointer;
  }
  .credit:hover {
    text-decoration: underline;
  }
  .credit:focus-visible {
    outline: 2px solid #fff;
  }
  .art {
    position: relative;
    flex: none;
    width: 230px;
    height: 230px;
    border-radius: var(--radius-small);
    --cover-radius: var(--radius-small);
    box-shadow: 0 10px 30px rgb(0 0 0 / 0.4);
  }
  .art.round {
    border-radius: 50%;
    --cover-radius: 50%;
  }
  .info {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    min-width: 0;
    flex: 1;
    color: var(--text);
  }
  /* over a photo the header is dark in every theme */
  .photo .info {
    --text: #fff;
    --muted: rgb(255 255 255 / 0.85);
    --faint: rgb(255 255 255 / 0.75);
    --primary: #fff;
    --on-primary: #111;
    --surface: rgb(255 255 255 / 0.16);
    --accent: #fff;
    /* keeps white text off the faded foot, where a light theme shows through */
    padding-bottom: 40px;
  }
  .header.photo {
    padding-bottom: 20px;
  }
  .eyebrow {
    margin: 0 0 4px;
    font-size: 13px;
    font-weight: 600;
    color: var(--muted);
  }
  .title {
    margin: 0 0 6px;
    font-family: var(--font-display, var(--font));
    font-size: clamp(28px, 4.4cqw, 44px);
    font-weight: var(--display-weight, 700);
    letter-spacing: var(--display-tracking, -0.025em);
    line-height: 1.1;
    overflow-wrap: anywhere;
    /* a very long title ends in an ellipsis instead of pushing the buttons away */
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    overflow: hidden;
    padding-bottom: 2px;
  }
  .title[data-scale="long"] {
    font-size: clamp(24px, 3.4cqw, 34px);
    line-height: 1.15;
  }
  .title[data-scale="very-long"] {
    font-size: clamp(20px, 2.6cqw, 26px);
    line-height: 1.2;
  }
  .year {
    margin-left: 12px;
    font-size: 0.72em;
    font-weight: 300;
    letter-spacing: 0;
    color: var(--muted);
    white-space: nowrap;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin-top: 16px;
  }
  .actions .btn,
  .actions .icon {
    transition: opacity 150ms ease-out, transform 150ms ease-out;
  }
  .actions .btn:active:not(:disabled),
  .actions .icon:active {
    transform: scale(0.97);
  }
  .actions .quiet {
    border-color: transparent;
    background: color-mix(in srgb, var(--text) 14%, transparent);
    color: var(--text);
    font-weight: 500;
  }
  .actions .quiet:hover:not(:disabled) {
    background: color-mix(in srgb, var(--text) 22%, transparent);
  }
  .actions .icon {
    width: 32px;
    height: 32px;
    color: var(--muted);
  }
  .actions .icon.on {
    color: var(--accent);
  }
  .actions .icon:hover {
    color: var(--text);
    background: color-mix(in srgb, var(--text) 14%, transparent);
  }
  @container (max-width: 680px) {
    .header {
      min-height: 260px;
      gap: 16px;
    }
    .art {
      width: 168px;
      height: 168px;
    }
  }
  @container (max-width: 460px) {
    .header {
      flex-direction: column;
      align-items: flex-start;
    }
    .info {
      flex: none;
      width: 100%;
    }
    .art {
      width: 144px;
      height: 144px;
    }
    .photo {
      justify-content: flex-end;
    }
  }
  @media (max-height: 560px) {
    .header {
      min-height: 220px;
      padding-block: 16px;
    }
    .art {
      width: 156px;
      height: 156px;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .picture,
    .scrim,
    .actions .btn,
    .actions .icon {
      transition: none;
    }
    .actions .btn:active:not(:disabled),
    .actions .icon:active {
      transform: none;
    }
  }
</style>
