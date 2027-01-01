<script lang="ts">
  import Play from "@lucide/svelte/icons/play";
  import ListPlus from "@lucide/svelte/icons/list-plus";
  import { artistOf, type Track } from "$lib/library.svelte";
  import { albumOrder } from "$lib/albums";
  import { artistCoverPath } from "$lib/mosaic";
  import { history } from "$lib/history.svelte";
  import { drill, openPlaylist } from "$lib/nav.svelte";
  import { play } from "$lib/player.svelte";
  import { add, addTracks } from "$lib/playlists.svelte";
  import { collectionMenu } from "$lib/menu";
  import { PERIODS, firstWeekday, listeningStats, parsePeriod, type Period, type Top } from "$lib/stats";
  import Cover from "$lib/Cover.svelte";

  let {
    byPath,
    onmenu,
  }: {
    // the songs of the source in force: plays of any other song are not counted
    byPath: Map<string, Track>;
    onmenu: (t: Track) => void;
  } = $props();

  const KEY = "listeningPeriod";
  let period = $state<Period>(parsePeriod(localStorage.getItem(KEY)));
  function setPeriod(next: Period) {
    period = next;
    focused = null;
    try {
      localStorage.setItem(KEY, next);
    } catch {
      // the choice still holds for this run
    }
  }

  const weekStart = firstWeekday(navigator.language);
  let stats = $derived(listeningStats(history.plays, byPath, period, Math.floor(Date.now() / 1000), weekStart));
  let topPaths = $derived(stats.topSongs.map((s) => s.key));

  const number = new Intl.NumberFormat();
  const plays = (n: number) => `${number.format(n)} ${n === 1 ? "play" : "plays"}`;
  let time = $derived(
    stats.secs < 3600
      ? { value: Math.round(stats.secs / 60), unit: "minutes" }
      : { value: stats.secs < 36_000 ? Math.round(stats.secs / 360) / 10 : Math.round(stats.secs / 3600), unit: "hours" },
  );

  const fmt = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(undefined, o);
  const dayName = fmt({ weekday: "short", day: "numeric", month: "short" });
  const monthName = fmt({ month: "long", year: "numeric" });
  const weekday = fmt({ weekday: "short" });
  const month = fmt({ month: "short" });
  const monthYear = fmt({ month: "short", year: "2-digit" });
  const clock = fmt({ hour: "numeric", minute: "2-digit" });
  const date = fmt({ day: "numeric", month: "short", year: "numeric" });

  const barName = (d: Date) => (stats.per === "day" ? dayName : monthName).format(d);
  const tick = (d: Date) =>
    period === "week"
      ? weekday.format(d)
      : period === "month"
        ? String(d.getDate())
        : (period === "year" ? month : monthYear).format(d);

  let peak = $derived(Math.max(1, ...stats.buckets.map((b) => b.plays)));
  // about a dozen names under the bars, whatever their number
  let every = $derived(Math.ceil(stats.buckets.length / 12));
  let hourText = $derived(
    stats.topHour === null
      ? ""
      : `You listen most between ${clock.format(new Date(2000, 0, 1, stats.topHour))} and ${clock.format(new Date(2000, 0, 1, stats.topHour + 1))}.`,
  );

  // one tab stop for the chart; the arrows move between its bars
  let focused = $state<number | null>(null);
  let stop = $derived(
    focused !== null && focused < stats.buckets.length
      ? focused
      : Math.max(0, stats.buckets.findLastIndex((b) => b.plays > 0)),
  );
  function onBarKey(e: KeyboardEvent, i: number) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const last = stats.buckets.length - 1;
    const to =
      e.key === "ArrowLeft" ? i - 1 : e.key === "ArrowRight" ? i + 1 : e.key === "Home" ? 0 : e.key === "End" ? last : null;
    if (to === null) return;
    // the window would seek with these keys
    e.preventDefault();
    e.stopPropagation();
    const next = Math.max(0, Math.min(last, to));
    ((e.currentTarget as HTMLElement).parentElement!.children[next] as HTMLElement).focus();
  }

  const playTop = (i: number) => play(topPaths[i], [...topPaths], i);

  function playlistName() {
    if (period === "week") return `Top songs, week of ${date.format(stats.start)}`;
    if (period === "month") return `Top songs, ${monthName.format(stats.start)}`;
    if (period === "year") return `Top songs, ${stats.start.getFullYear()}`;
    return `Top songs, all time to ${date.format(new Date())}`;
  }
  function save() {
    const id = add(playlistName());
    if (!id) return;
    addTracks(id, topPaths);
    openPlaylist(id);
  }

  function groupMenu(e: MouseEvent, kind: "artist" | "album", top: Top<Track>) {
    e.preventDefault();
    // the whole artist or album as the library has it, not only the songs heard
    const all = [...byPath.values()].filter((t) =>
      kind === "artist" ? artistOf(t) === top.key : artistOf(t) === artistOf(top.tracks[0]) && t.album === top.name,
    );
    collectionMenu({ kind, id: top.key }, (kind === "album" ? albumOrder(all) : all).map((t) => t.path));
  }
</script>

{#snippet measure(count: number, most: number)}
  <span class="count">{plays(count)}</span>
  <span class="measure" aria-hidden="true"><span style:transform="scaleX({count / most})"></span></span>
{/snippet}

{#snippet groups(kind: "artist" | "album", title: string, items: Top<Track>[])}
  <section aria-label={title}>
    <h2>{title}</h2>
    <ol class="list">
      {#each items as top (top.key)}
        <li>
          <button
            type="button"
            class="item"
            onclick={() => drill(`${kind}s`, top.key)}
            oncontextmenu={(e) => groupMenu(e, kind, top)}
          >
            <span class="art" class:round={kind === "artist"}>
              <Cover path={kind === "artist" ? artistCoverPath(top.tracks) : albumOrder(top.tracks)[0].path} iconSize={18} />
            </span>
            <span class="names">
              <span class="name">{top.name}</span>
              {#if kind === "album"}<span class="meta">{artistOf(top.tracks[0])}</span>{/if}
            </span>
            {@render measure(top.count, items[0].count)}
          </button>
        </li>
      {/each}
    </ol>
  </section>
{/snippet}

<div class="listening">
  <div class="page-head">
    <h1 class="page-title">Your listening</h1>
    <div class="seg-group" role="group" aria-label="Period">
      {#each PERIODS as p (p.id)}
        <button type="button" class="seg-btn" class:active={period === p.id} aria-pressed={period === p.id} onclick={() => setPeriod(p.id)}>
          {p.label}
        </button>
      {/each}
    </div>
  </div>

  {#if history.error}
    <p class="error" role="alert">Play history has a problem: {history.error}</p>
  {/if}

  {#if stats.plays}
    <dl class="totals">
      <div><dt>{stats.plays === 1 ? "play" : "plays"}</dt><dd>{number.format(stats.plays)}</dd></div>
      <div><dt>{time.unit} listened, about</dt><dd>{number.format(time.value)}</dd></div>
      <div><dt>different {stats.songs === 1 ? "song" : "songs"}</dt><dd>{number.format(stats.songs)}</dd></div>
      <div><dt>different {stats.artists === 1 ? "artist" : "artists"}</dt><dd>{number.format(stats.artists)}</dd></div>
    </dl>

    <section class="chart" aria-label="Plays per {stats.per}">
      <div class="chart-head">
        <h2>Plays per {stats.per}</h2>
        <span class="peak">Most in one {stats.per}: <span class="num">{number.format(peak)}</span></span>
      </div>
      <div class="bars" class:tight={stats.buckets.length > 40} role="group" aria-label="Plays per {stats.per}. Arrow keys move between bars.">
        {#each stats.buckets as b, i (b.start.getTime())}
          <button
            type="button"
            class="bar"
            tabindex={i === stop ? 0 : -1}
            aria-label="{barName(b.start)}: {plays(b.plays)}"
            data-tip="{barName(b.start)}: {plays(b.plays)}"
            data-tip-start={i < stats.buckets.length / 4 ? "" : undefined}
            data-tip-end={i >= (stats.buckets.length * 3) / 4 ? "" : undefined}
            onfocus={() => (focused = i)}
            onkeydown={(e) => onBarKey(e, i)}
          >
            <span class="fill" class:none={!b.plays} style:height="{(b.plays / peak) * 100}%"></span>
            {#if i % every === 0}<span class="tick" aria-hidden="true">{tick(b.start)}</span>{/if}
          </button>
        {/each}
      </div>
      <p class="hour">{hourText}</p>
    </section>

    <section aria-label="Top songs">
      <div class="songs-head">
        <h2>Top songs</h2>
        <div class="actions">
          <button type="button" class="btn primary" onclick={() => playTop(0)}>
            <Play size={14} fill="currentColor" aria-hidden="true" /> Play these songs
          </button>
          <button type="button" class="btn" onclick={save}><ListPlus size={15} aria-hidden="true" /> Save as playlist</button>
        </div>
      </div>
      <ol class="list">
        {#each stats.topSongs as song, i (song.key)}
          {@const t = song.tracks[0]}
          <li>
            <button
              type="button"
              class="item"
              onclick={() => playTop(i)}
              oncontextmenu={(e) => {
                e.preventDefault();
                onmenu(t);
              }}
            >
              <span class="art"><Cover path={t.path} iconSize={18} /></span>
              <span class="names">
                <span class="name">{t.title}</span>
                <span class="meta">{t.artist ?? artistOf(t)}</span>
              </span>
              {@render measure(song.count, stats.topSongs[0].count)}
            </button>
          </li>
        {/each}
      </ol>
    </section>

    <div class="pair">
      {@render groups("artist", "Top artists", stats.topArtists)}
      {#if stats.topAlbums.length}
        {@render groups("album", "Top albums", stats.topAlbums)}
      {/if}
    </div>
  {:else if history.loaded}
    <div class="nothing">
      <p>Nothing to show for {period === "all" ? "your listening" : `this ${period}`} yet.</p>
      <p class="hint">A song shows here after you hear half of it, or 4 minutes of it.</p>
    </div>
  {/if}
</div>

<style>
  .listening {
    container-type: inline-size;
    min-width: 0;
  }
  .page-head,
  .songs-head,
  .chart-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 10px 16px;
  }
  .page-head {
    margin-bottom: 22px;
  }
  .page-title {
    font-size: var(--fs-title);
    font-weight: var(--display-weight, 700);
    letter-spacing: var(--display-tracking, -0.025em);
    line-height: 1.15;
    color: var(--text);
  }
  h2 {
    font-family: var(--font-display);
    font-size: 18px;
    font-weight: var(--display-weight);
    letter-spacing: var(--display-tracking);
  }
  .seg-group {
    display: inline-flex;
    flex-wrap: wrap;
    gap: 2px;
    padding: 3px;
    border-radius: var(--radius-pill);
    background: var(--surface);
  }
  .seg-btn {
    height: 28px;
    padding: 0 12px;
    border: none;
    border-radius: var(--radius-pill);
    background: transparent;
    color: var(--muted);
    font-size: var(--fs-small);
    font-weight: 500;
    white-space: nowrap;
    cursor: pointer;
  }
  .seg-btn:hover:not(.active) {
    color: var(--text);
  }
  .seg-btn.active {
    background: var(--ground);
    color: var(--text);
    font-weight: 600;
  }
  .error {
    margin: 0 0 12px;
    font-size: var(--fs-small);
    color: var(--negative);
  }
  .totals {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 14px 20px;
    margin: 0 0 28px;
  }
  .totals div {
    display: flex;
    flex-direction: column-reverse;
    justify-content: flex-end;
  }
  .totals dt {
    font-size: 12.5px;
    color: var(--muted);
  }
  .totals dd {
    margin: 0;
    font-family: var(--font-num);
    font-variant-numeric: tabular-nums;
    font-size: 28px;
    line-height: 1.2;
    color: var(--text);
  }
  .chart {
    margin-bottom: 30px;
  }
  .peak {
    font-size: var(--fs-small);
    color: var(--muted);
  }
  .num,
  .count {
    font-family: var(--font-num);
    font-variant-numeric: tabular-nums;
  }
  .bars {
    display: flex;
    gap: 4px;
    height: 130px;
    margin: 14px 0 24px;
    border-bottom: 1px solid var(--rule);
  }
  .bars.tight {
    gap: 1px;
  }
  .bar {
    all: unset;
    position: relative;
    display: flex;
    align-items: flex-end;
    justify-content: center;
    flex: 1;
    min-width: 0;
  }
  .bar:hover {
    background: var(--surface);
  }
  .bar:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .bar[data-tip][data-tip-start]::before {
    left: 0;
    transform: none;
  }
  .fill {
    width: 100%;
    max-width: 44px;
    border-radius: var(--radius-small) var(--radius-small) 0 0;
    background: var(--accent);
  }
  .fill:not(.none) {
    min-height: 2px;
  }
  .tick {
    position: absolute;
    top: calc(100% + 6px);
    font-family: var(--font-num);
    font-size: 11px;
    white-space: nowrap;
    color: var(--faint);
  }
  .hour {
    margin: 0;
    min-height: 1.4em;
    color: var(--muted);
  }
  .songs-head {
    margin-bottom: 10px;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .list {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .item {
    all: unset;
    box-sizing: border-box;
    display: grid;
    grid-template-columns: 40px minmax(0, 1fr) auto;
    grid-template-rows: auto auto;
    column-gap: 12px;
    align-items: center;
    width: calc(100% + 12px);
    margin: 0 -6px;
    padding: 5px 6px;
    border-radius: var(--radius-row);
    cursor: pointer;
  }
  .item:hover {
    background: var(--surface);
  }
  .item:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .art {
    grid-row: 1 / 3;
    width: 40px;
    height: 40px;
    --cover-radius: min(7px, var(--radius-row));
  }
  .art.round {
    --cover-radius: 50%;
  }
  .names {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .name,
  .meta {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .name {
    color: var(--text);
    font-size: 13.5px;
    line-height: 1.3;
  }
  .meta {
    color: var(--muted);
    font-size: 12.5px;
    line-height: 1.35;
  }
  .count {
    font-size: var(--fs-small);
    color: var(--muted);
    white-space: nowrap;
  }
  .measure {
    grid-column: 2 / 4;
    /* short enough to read as a bar, not as a line between rows */
    max-width: 320px;
    height: 3px;
    margin-top: 3px;
  }
  .measure span {
    display: block;
    height: 100%;
    background: var(--accent);
    transform-origin: left;
  }
  .pair {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 28px 32px;
    margin-top: 28px;
  }
  .pair h2 {
    margin-bottom: 10px;
  }
  .nothing p {
    margin: 0;
  }
  .hint {
    margin-top: 4px;
    color: var(--muted);
  }
  @container (max-width: 620px) {
    .totals {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
    .pair {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
