# Plinth next: one player for your subscription and your own files

Status: 2027-01-01. Owner decisions are marked **[owner]**. Everything else is the conductor's pick and can change.

The comparison with Cider and Uzumaki is in [competitors.md](competitors.md).

## ELI5
Plinth plays the music files on your computer. You also pay for Apple Music, so today you need two apps.
The next Plinth shows both in one library. You search once, queue once, and one playlist can hold both kinds of song.
It also gets album covers everywhere, an equalizer, even loudness, a theme gallery, and import for playlists from Apple Music and Spotify.
We keep the present technology. A full rewrite would take the time that these features need.

## Before → after
| | Before | After |
|---|---|---|
| Apple Music | separate app | same library, search, queue and playlists |
| Spotify, Apple playlists | not possible | import from export files, with a match report |
| Albums, Artists | text tables | cover grid and real album pages |
| Sound | volume only | 10-band EQ, ReplayGain, output device that stays selected |
| Formats | Apple Lossless is listed but has no decoder | ALAC and AIFF play |
| Looks | light and dark | themes, a gallery, import and export |
| Settings | two header buttons | one settings page |

## Big decisions
1. **Stay on Tauri 2 + Svelte 5 + Rust [owner].** A native interface needs a full UI rewrite. Rune is pre-release, Blood is pre-alpha.
2. **Apple Music on Mac and Windows, next to local files [owner].** No paid Apple key is needed by the main route **[owner: no account]**. macOS drives the installed Music app through its official scripting interface. The Windows route is open until its study is done.
3. **Never take tokens from Apple's site or another app, never touch protected audio.** Cost: some things that Uzumaki does are not available to us. Reason: it can stop on any day, and it puts the owner's account at risk.
4. **Spotify is import only.** Its policy bars mixing its streams with another service.
5. **A theme is data, not CSS.** It cannot run code, load a URL or break on an update. Cost: a theme cannot move parts of the app.
6. **Homebrew through our own tap [owner].** Free. Without notarization the user must approve the first start by hand.
7. **Design A (Gallery), with the Now Playing page of B (Liner Notes) [owner].** The other looks ship as themes.
8. **Mac engine: the installed Music app**, driven through its scripting interface. Keeps lossless, needs no key. Search of songs outside the library uses Apple's public search; the user adds them in the Music app with one click.
9. **Windows engine: later, only with an official key (99 USD per year).** The Windows app cannot be told to play a given song. Hiding Apple's web page breaks Apple's terms, so it is not built.
10. Bigger outcome (recommended off): iPhone remote for the queue. Needs a server and pairing.

## Implementation plan
A song is a string id everywhere today: the file path. Keep that. An Apple song is `apple:<persistent id>`. Queue, shuffle, history, playlists and session code then need no change. One router sends play, pause, seek and volume to the local engine or the Apple engine, and both report through the same events.

### Wave 1: no design needed (running first)
| Team | Owns (only these files) | Result |
|---|---|---|
| Sound | `src-tauri/**`, `src/lib/audio.svelte.ts` | ALAC, AIFF, ReplayGain, EQ, output device, `isrc` and `genre` on tracks |
| Import | `src/lib/import.ts`, its test and fixtures, `src/lib/playlists.svelte.ts`, `Track` type in `library.svelte.ts` | parse, match, create playlists |
| Themes | `src/lib/themes.ts`, `src/lib/theme.svelte.ts`, tests, `themes/**`, `src/app.css` tokens, hard-coded colours and radii in components | theme format, checks, 8 themes, gallery index |

### Contracts
```ts
// Rust commands (Sound)
audio_devices(): { id: string; name: string; default: boolean }[]
set_audio_device({ id: string | null })            // null = follow the system
set_eq({ enabled: boolean, preamp: number, gains: number[] })   // dB, 10 bands, -12..12
set_replaygain({ mode: "off" | "track" | "album", preamp: number })
// Track gains: isrc: string | null; genre: string | null

// import.ts
parseExport(name: string, bytes: Uint8Array): ImportedPlaylist[]
matchTracks(wanted: ImportedTrack[], library: Track[]): { wanted; path: string | null; near?: string }[]

// themes.ts
parseTheme(json: unknown): Theme            // throws a readable error
contrast(theme: Theme): Check[]
cssVars(theme: Theme): Record<string, string>
```

### Wave 2: after the owner picks a design
Shell (sidebar, header, player bar), cover grid and album page, Now Playing, settings page with sound, themes and import, command palette with sleep timer.

### Wave 2b: the best parts of Sonora
Sonora (sonorahq/sonora, GPL-3.0, Rust and GPUI) is the strongest new rival: eight services, local files, Mac, Windows and Linux. We take ideas and write our own code. Nothing is copied.

| Idea | In Plinth | Data it uses |
|---|---|---|
| Home with quick picks and shelves | Home view: jump back in, quick picks, recently added, favorites not heard for a while | `plays.jsonl`, `Track.added`, favorites |
| Recents and play counts | Recents view, Plays column, smart rules "plays" and "last played" | `plays.jsonl` |
| Quick search | Cmd/Ctrl+K: songs, albums, artists, playlists, commands, settings. Shift+Enter adds to the queue | library |
| Word-by-word lyrics, far lines dimmed | same, from a `.ttml` or `.lrc` file beside the song or its own tag; LRCLIB gives line timing | own files first, then LRCLIB |
| Living full-screen background | slow colour field from the cover, only on Now Playing, with a switch, still with reduced motion | cover |
| Back and forward, pins, sidebar that folds | same | local |
| Background image, interface scale | Appearance settings | local |
| Scrobbling, drag many songs, folder import, M3U | later in wave 4 | local |

Not taken: how Sonora plays Apple Music. It keeps the cookie of an Apple web sign-in and decrypts songs with Google's Widevine module. Apple gives no permission for that, so it can stop on any day and puts the account at risk. Also not taken: comments, social sessions, AI-music filters.

Contracts (done in Rust): `log_play(path, at)`, `load_plays() -> {path, at}[]` oldest first, `clear_plays()`. `fetch_lyrics` and `cached_lyrics` now give the user's own sheet first; `synced` holds LRC, enhanced LRC (`<mm:ss.xx>` before each word) or TTML (starts with `<`).

### Wave 2c: a new shell [owner: new layout, Apple Music plus local files first]
Goal: one place for all your music. The subscription and your own files look and act the same. This replaces the shell of design A. Mockup: `design/e.html` in the session's scratch folder (views home, album, albums).

**Layout**
- **Player at the bottom, 76 px, over the full width, always solid.** Left: cover, title, artist, heart. Middle: transport, and under it a long seek line with both times always visible. Right: lyrics, queue, output, volume. First idea was a player in the header; it was dropped: one row was too full, the seek line was short, and the window buttons on Windows sit there.
- **Top strip, 48 px:** back and forward, search field, source switch. It is also the place to drag the window. Keep free space for the window buttons on Windows.
- **Sidebar, 236 px:** Home, Discover. Pinned (one click to the playlists, albums and artists used every day). Library (+): Recently added, Favorites, Albums, Artists, Songs, Playlists. Playlists is a row like the others; a chevron unfolds the list under it, folded at first. Favorites is a row of its own and does not show again among the playlists. The user can reorder and hide the Library rows; Home, Discover, the group order and the settings entry are fixed. At the bottom one entry, always visible: Sources and settings, with the state of Apple Music and the folders. Under 1000 px width it folds to icons.
- **Source switch** in the strip: All, Apple Music, My files. It filters Home, library pages and search. It hides until there is more than one source. Songs from files carry a small file mark; subscription songs carry none.
- **Side panel, 340 px:** Lyrics or Up next beside the page, so you can browse and read at the same time. The cover in the player opens the full Now Playing page.
- **Home:** three large cards (continue, your week, not heard for a while), then shelves.
- **Album and playlist pages** have a wash of colour from the cover. Lyrics use the interface font, bold, not a serif.

**What moves or goes, and why**

| Today | New | Reason |
|---|---|---|
| "Add from URL" in the header | "+" beside Library: Add folder, Import playlists, Add from a link | It is used now and then. The header is for things used every few minutes. Next to a subscription, a YouTube button as the first thing says the wrong thing about the app |
| Theme button and online-lookup button in the header | Settings and quick search | Set once, then left alone |
| Queue popover | Side panel | It covered the page and closed when you clicked elsewhere |
| Counts in the sidebar | Page title line | Numbers there help nobody to choose |
| Music folder switch in the sidebar | Sources and settings | With Apple Music there is more than one source |
| Logo and name in the sidebar | Gone, window buttons take the place on a Mac | The user knows which app is open |
| Recents in the sidebar | "Recently played" on Home opens it | One way in is enough |
| "Tracks" | "Songs" | The word that Apple Music and Spotify users know |

**Discover:** Apple's public charts and public catalogue search, no account and no key. Honest limit: a song that is not in your library opens in Apple Music, where you add it with one click; then it plays in Plinth.

### Wave 3: Apple Music engine
Router, macOS engine, library merge, catalogue search, Windows engine.

Proved on the owner's Mac (macOS 26.6.2, Music 1.6.6): subscription songs start by persistent ID 5 of 5 times, first sound after 0.7 s (median); seek is right to 0.07 s; all 11 library columns read in 0.27 s; covers are 600 px. Rules from that test:
- Build it in Rust with ScriptingBridge plus the `com.apple.Music.playerInfo` notification, not a child `osascript`.
- `play(track, once: true)`; the end is player state "stopped". The position is the old song's until the current track's ID has changed. Volume writes at least 200 ms apart, last one wins.
- Resume is `play` with no track. After Music quits, the first call starts it again; wait 2 s before `play`.
- A song outside the library cannot start by itself. Plinth opens it in Music and the user adds it there.
- Show clear states: no permission, Music not installed, offline, song not available.

### Wave 4: finish
Library doctor, stats and recap, natural sort, several music folders, Homebrew tap, size and speed trims, README.

### Tests
Every wave: `bun run check`, `bun test`, `cargo test`, browser harness screenshots in both themes and at 720x480, and a review by a different model family. Sound needs real files: ALAC, AIFF, 44.1 and 96 kHz. Apple engines need the owner's Mac and Windows computers.

### What can fail
- Output device unplugged: fall back to the system device, keep the choice, return to it when it comes back.
- EQ boost clips: preamp goes down by the largest boost unless the user sets it.
- Import finds no match: show it in the report. Never add a near match without a yes.
- Theme file is bad or the gallery is offline: keep the present theme, use the built-in index.

### Evidence on the stack (measured 2027-01-01, Linux test machine)
- Plinth v0.1.1 uses 309-326 MB idle; 215-227 MB of that is the web engine. The main program is 14.8 MB. Uzumaki's is 70 MB plus a 235 MB Electron.
- Blood 0.0.29 is as fast as Rust on filter and sort, but has no audio output (#337), no media controls (#1854), and no compatibility promise. Look again when those ship.
- Rune has no tagged release. Look again when it has one and a small Plinth prototype uses less than half the idle memory.
- Trims to do in wave 4, one at a time, each measured: drop the `yt-dlp` crate (30 of 629 packages), smaller `reqwest` features, covers as binary, cached sort keys, `removeUnusedCommands`, deb/rpm before AppImage.

### Alternatives
Rune UI (good evidence, full rewrite), Blood (3 weeks old, full rewrite), MusicKit with a paid key (best on Windows, owner has no account), hidden Electron as in Uzumaki (300 MB and borrowed tokens).

### Trade-offs
The app stays a web view, so memory will be higher than a native one. Apple playback on Mac needs the Music app installed.

### What can't be undone
Nothing in waves 1 and 2: local branch, and the tag cache is rebuilt from the files. Later: a published release and a public theme format.

### What's still uncertain
How well an unsigned Mac app keeps its permission to control Music, and real export files from the owner.

## Review record
