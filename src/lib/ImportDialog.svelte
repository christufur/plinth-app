<script lang="ts">
  import Dialog from "$lib/Dialog.svelte";
  import { M3U_MAX_BYTES, matchTracks, parseExport, type ImportedTrack, type MatchResult } from "$lib/import";
  import { library, type Track } from "$lib/library.svelte";
  import { importPlaylists, playlists } from "$lib/playlists.svelte";

  let {
    onclose,
    ondone,
  }: {
    onclose: () => void;
    ondone: (firstPlaylistId: string) => void;
  } = $props();

  type Report = {
    name: string;
    liked: boolean;
    results: MatchResult[];
    // indexes in results that the user checked to confirm
    confirmed: Set<number>;
    copied: boolean;
    streams: number;
  };

  type FileError = {
    file: string;
    message: string;
  };

  let reports = $state<Report[]>([]);
  let errors = $state<FileError[]>([]);
  let reading = $state(false);
  let pickedFiles = $state<string[]>([]);

  let byPath = $derived(new Map(library.tracks.map((t) => [t.path, t])));

  const matchedCount = (r: Report) => r.results.filter((m) => m.path !== null).length;
  const nearEntries = (r: Report) =>
    r.results.map((m, i) => ({ index: i, match: m })).filter((e) => e.match.path === null && e.match.near);
  const missingEntries = (r: Report) => r.results.filter((m) => m.path === null && !m.near);

  // preserve original playlist order when mixing exact matches and confirmed near matches
  function selectedPaths(r: Report): string[] {
    const paths: string[] = [];
    for (let i = 0; i < r.results.length; i++) {
      const m = r.results[i];
      if (m.path) paths.push(m.path);
      else if (m.near && r.confirmed.has(i)) paths.push(m.near);
    }
    return paths;
  }

  let readyToImport = $derived(
    reports
      .map((r) => ({ name: r.name, liked: r.liked, paths: selectedPaths(r) }))
      .filter((item) => item.paths.length > 0),
  );
  let totalSongs = $derived(readyToImport.reduce((sum, item) => sum + item.paths.length, 0));

  const formatWanted = (t: ImportedTrack) => (t.artists.length ? `${t.artists.join(", ")} - ${t.title}` : t.title);
  const formatTrack = (t: Track | undefined, fallback: string) => {
    if (!t) return fallback.split(/[\\/]/).pop() ?? fallback;
    const who = t.artist ?? t.album_artist;
    return who ? `${who} - ${t.title}` : t.title;
  };
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

  async function onFiles(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const files = input.files ? [...input.files] : [];
    // reset so choosing the same file again still fires change
    input.value = "";
    if (!files.length) return;

    reading = true;
    errors = [];
    reports = [];
    pickedFiles = files.map((f) => f.name);

    const nextReports: Report[] = [];
    const nextErrors: FileError[] = [];

    for (const file of files) {
      try {
        // do not even read a huge "playlist"; parseExport says why
        const huge = /\.m3u8?$/i.test(file.name) && file.size > M3U_MAX_BYTES;
        const bytes = new Uint8Array(await (huge ? file.slice(0, M3U_MAX_BYTES + 1) : file).arrayBuffer());
        const playlists = parseExport(file.name, bytes);
        if (playlists.length === 0) {
          nextErrors.push({ file: file.name, message: "No playlists were found in this file." });
          continue;
        }
        for (const pl of playlists) {
          nextReports.push({
            name: pl.name,
            liked: pl.liked,
            results: matchTracks(pl.tracks, library.tracks),
            confirmed: new Set(),
            copied: false,
            streams: pl.streams ?? 0,
          });
        }
      } catch (err) {
        nextErrors.push({
          file: file.name,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }

    reports = nextReports;
    errors = nextErrors;
    reading = false;
  }

  function toggleNear(reportIndex: number, trackIndex: number) {
    const rep = reports[reportIndex];
    const next = new Set(rep.confirmed);
    if (next.has(trackIndex)) next.delete(trackIndex);
    else next.add(trackIndex);
    rep.confirmed = next;
  }

  async function copyMissing(reportIndex: number) {
    const rep = reports[reportIndex];
    const lines = missingEntries(rep).map((m) => formatWanted(m.wanted));
    if (!lines.length) return;
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      rep.copied = true;
      setTimeout(() => {
        if (reports[reportIndex] === rep) rep.copied = false;
      }, 2000);
    } catch {
      // clipboard can be blocked in an unfocused frame
    }
  }

  function runImport() {
    if (!readyToImport.length) return;
    const firstId = importPlaylists(readyToImport);
    if (firstId) return ondone(firstId);
    // nothing was saved: keep the report open so the matching is not lost
    errors = [{ file: "Your playlists", message: playlists.error ?? "They are still loading. Try again in a moment." }];
  }
</script>

<Dialog label="import-dialog-title" width="40rem" changed={() => reports.length > 0} {onclose}>
  <div class="body">
    <h2 id="import-dialog-title">Import playlists</h2>
    <p class="intro">
      Bring playlists and liked songs from Apple Music or Spotify and match them against your library.
    </p>

    <div class="picker">
      <label class="btn file-btn">
        <input
          type="file"
          multiple
          accept=".json,.csv,.xml,.txt,.m3u,.m3u8,.xspf,.zip"
          onchange={onFiles}
          disabled={reading}
          {@attach (el: HTMLInputElement) => el.focus()}
        />
        <span>{reading ? "Reading…" : reports.length ? "Choose other files" : "Choose files"}</span>
      </label>
      {#if pickedFiles.length}
        <span class="picked cell">{pickedFiles.join(", ")}</span>
      {/if}
    </div>

    {#if library.tracks.length === 0}
      <p class="note">Your library is empty right now, so songs will not be matched yet.</p>
    {/if}

    {#if errors.length}
      <div class="errors" role="alert">
        {#each errors as err}
          <p class="error"><strong>{err.file}:</strong> {err.message}</p>
        {/each}
      </div>
    {/if}

    {#if reports.length === 0}
      <section class="help" aria-label="Where to get your export">
        <h3>Where to get your export</h3>
        <dl>
          <dt>Apple Music</dt>
          <dd>In the Music app, open File &gt; Library &gt; Export Library (or Export Playlist) and save as XML or text.</dd>
          <dt>Spotify</dt>
          <dd>
            Save playlists as CSV with Exportify, or request your Account data from Spotify's Privacy Settings, unzip it,
            and pick Playlist1.json or YourLibrary.json.
          </dd>
          <dt>Other files</dt>
          <dd>TuneMyMusic or Soundiiz CSV exports, and M3U, M3U8, or XSPF playlists also work.</dd>
        </dl>
      </section>
    {:else}
      <div class="reports">
        {#each reports as rep, rIdx}
          {@const matched = matchedCount(rep)}
          {@const near = nearEntries(rep)}
          {@const missing = missingEntries(rep)}
          <section class="card" aria-label={rep.name}>
            <div class="card-head">
              <div class="card-title">
                <h3>{rep.name}</h3>
                {#if rep.liked}
                  <span class="tag">Adds to Favorites</span>
                {/if}
              </div>
              <p class="counts">
                <span>{matched} matched</span>
                <span>{near.length} to confirm</span>
                <span>{missing.length} not found</span>
                {#if rep.streams}
                  <span>{plural(rep.streams, "web stream")} ignored</span>
                {/if}
              </p>
            </div>

            {#if near.length}
              <div class="group">
                <p class="group-title">To confirm ({near.length}) — check the ones that are the same song</p>
                <ul class="near-list">
                  {#each near as entry}
                    {@const libTrack = byPath.get(entry.match.near!)}
                    <li>
                      <label class="near-row">
                        <input
                          type="checkbox"
                          checked={rep.confirmed.has(entry.index)}
                          onchange={() => toggleNear(rIdx, entry.index)}
                        />
                        <span class="near-text">
                          <span class="wanted">{formatWanted(entry.match.wanted)}</span>
                          <span class="arrow" aria-hidden="true">→</span>
                          <span class="target">{formatTrack(libTrack, entry.match.near!)}</span>
                        </span>
                      </label>
                    </li>
                  {/each}
                </ul>
              </div>
            {/if}

            {#if missing.length}
              <div class="group">
                <div class="group-head">
                  <p class="group-title">Not found ({missing.length})</p>
                  <button type="button" class="btn small" onclick={() => copyMissing(rIdx)}>
                    {rep.copied ? "Copied" : "Copy list"}
                  </button>
                </div>
                <ul class="missing-list">
                  {#each missing as item}
                    <li>{formatWanted(item.wanted)}</li>
                  {/each}
                </ul>
              </div>
            {/if}
          </section>
        {/each}
      </div>
    {/if}

    <div class="actions">
      {#if reports.length}
        <span class="summary">
          {totalSongs > 0
            ? `${plural(totalSongs, "song")} in ${plural(readyToImport.length, "playlist")}`
            : "No songs selected to import"}
        </span>
      {/if}
      <button type="button" class="btn cancel" onclick={onclose}>Cancel</button>
      <button type="button" class="btn primary" disabled={totalSongs === 0} onclick={runImport}>Import</button>
    </div>
  </div>
</Dialog>

<style>
  .body {
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 20px 20px 0;
  }
  h2 {
    font-size: 16px;
  }
  h3 {
    font-size: 13px;
  }
  .intro,
  .note,
  .counts,
  .group-title,
  .summary {
    margin: 0;
    font-size: var(--fs-small);
    color: var(--muted);
  }
  .picker {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }
  /* keep the native file input in the focus order while styling the label as a standard .btn */
  .file-btn {
    position: relative;
    height: 32px;
    padding: 0 14px;
  }
  .file-btn input {
    position: absolute;
    inset: 0;
    width: 1px;
    height: 1px;
    opacity: 0;
    overflow: hidden;
  }
  .file-btn:focus-within {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .picked {
    flex: 1 1 12rem;
    min-width: 0;
    font-size: var(--fs-small);
    color: var(--faint);
  }
  .errors {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 10px 12px;
    border: 1px solid var(--negative);
    border-radius: var(--radius-row);
  }
  .error {
    margin: 0;
    font-size: var(--fs-small);
    color: var(--negative);
  }
  .help {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 12px;
    border-radius: var(--radius-row);
    background: var(--surface);
  }
  .help dl {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin: 0;
    font-size: var(--fs-small);
  }
  .help dt {
    margin-top: 4px;
    font-weight: 600;
    color: var(--text);
  }
  .help dt:first-child {
    margin-top: 0;
  }
  .help dd {
    margin: 0;
    color: var(--muted);
  }
  .reports {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .card {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px;
    border: 1px solid var(--rule);
    border-radius: var(--radius-row);
    background: var(--surface);
  }
  .card-head {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .card-title {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .tag {
    padding: 1px 6px;
    border-radius: 999px;
    background: var(--raised);
    font-size: var(--fs-small);
    color: var(--muted);
  }
  .counts {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
  }
  .group {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding-top: 8px;
    border-top: 1px solid var(--rule);
  }
  .group-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .near-list,
  .missing-list {
    margin: 0;
    padding: 0;
    list-style: none;
    max-height: 11rem;
    overflow-y: auto;
  }
  .near-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .near-row {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    font-size: var(--fs-small);
    cursor: pointer;
  }
  .near-row input {
    flex: none;
    margin-top: 2px;
  }
  .near-text {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 6px;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .wanted {
    color: var(--muted);
  }
  .arrow {
    color: var(--faint);
  }
  .target {
    color: var(--text);
  }
  .missing-list {
    display: flex;
    flex-direction: column;
    gap: 3px;
    font-size: var(--fs-small);
    color: var(--muted);
  }
  .missing-list li {
    overflow-wrap: anywhere;
  }
  .small {
    height: 28px;
    padding: 0 12px;
    font-size: var(--fs-small);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin-top: 4px;
  }
  .cancel {
    margin-left: auto;
  }
  .actions .btn {
    height: 32px;
    padding: 0 14px;
  }
</style>
