# Plinth

**One desktop music player for your Apple Music subscription and your own files: one library, one search, one queue.**

[![Check code quality](https://github.com/christufur/plinth-app/actions/workflows/quality-check.yaml/badge.svg)](https://github.com/christufur/plinth-app/actions/workflows/quality-check.yaml)
![License: MIT](https://img.shields.io/badge/license-MIT-blue)

![Plinth home view](docs/media/home.png)

<sub>Album covers belong to their owners and are shown only to illustrate the app.</sub>

Apple Music works on **macOS**, through the Music app that is already on your Mac. Plinth asks for no account and no key. On Windows and Linux, Plinth plays your local files.

## Install

There is no ready-made download yet, so you build it. You need [Bun](https://bun.com/docs/installation) and [Rust](https://rust-lang.org/tools/install/) (stable). On Linux also:

```sh
sudo apt-get install -y libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libasound2-dev patchelf
```

```sh
git clone https://github.com/christufur/plinth-app.git
cd plinth-app
bun install
bun run tauri build    # app and installer in src-tauri/target/release/bundle
```

<!-- Enable when the tap and the v0.2.0 release exist:
```sh
brew install --cask christufur/tap/plinth
```
-->

The app is not notarized by Apple. On macOS you must approve the first start by hand: open Plinth, then choose **System Settings → Privacy & Security → Open Anyway**.

Plinth began as a semester project by three people. The original is [christufur/plinth](https://github.com/christufur/plinth), and this is its continuation.

## Features

### One library
- Apple Music songs and your files are in the same albums, artists, genres, search and queue. A playlist can hold both. A switch shows All, Apple Music or My files.
- Apple Music playlists show as read-only. Favorites are shared with the Music app.
- Local files: MP3, M4A (AAC and Apple Lossless), FLAC, WAV, OGG, AAC and AIFF, from one or more folders. Plinth sees added, removed and changed files.

### Finding music
- Home, quick search (⌘K / Ctrl+K), pins in the sidebar, recently played and listening statistics.
- Discover shows Apple's public charts and catalogue search. A song that is not in your library opens in the Music app, where you can add it.

![Album page](docs/media/album.png)

![Artist page](docs/media/artist.png)

### Playlists
- Manual playlists, and smart playlists from rules (artist, year, date added, play count and more).
- Import from Apple Music and Spotify export files, M3U, XSPF and CSV. A report shows which songs matched. Export as M3U.

### Now Playing, lyrics and mini player
- Synced lyrics from [LRCLIB](https://lrclib.net). Word-by-word timing when your own `.ttml` or `.lrc` file has it.
- A full-screen Now Playing page and a small always-on-top mini player.
- An optional visualizer: dots behind both that move with the music. It is off by default.

![Now Playing with the queue](docs/media/now-playing.png)

![Now Playing with the queue and the visualizer](docs/media/now-playing-dots.png)

<img src="docs/media/mini-player.png" alt="Mini player with the visualizer" width="400">

### Sound and files
These work on local files only:
- Gapless playback, optional crossfade, 10-band equalizer, ReplayGain and a choice of output device.
- A tag editor. Nothing is written to a file until you save.

For all songs: sleep timer, media keys and keyboard control (the list is in Settings → About).

**Add from a link** saves the audio of a YouTube video to your music folder as `.m4a`. Plinth downloads yt-dlp and ffmpeg the first time you use it.

### Themes
20 built-in themes with light and dark modes, and an online gallery for themes that other people add. You can export a theme as a JSON file, and import themes from Plinth, T3 Code and VS Code. An import takes the colors only. See [themes/README.md](themes/README.md).

![Themes in Settings](docs/media/themes.png)

## Limits
- Apple Music works on macOS only. The first time, macOS asks you to let Plinth control the Music app.
- Apple Music songs play in the Music app. The equalizer, ReplayGain, gapless playback, crossfade, output choice and tag editor do not apply to them.
- Spotify is playlist import only. Plinth does not play Spotify songs.
- The visualizer for Apple Music songs needs macOS 14.2 or later and a permission to read the Music app's sound. Only sound levels are used, in memory. Nothing is recorded.
- The Windows build has not been tried on a real machine.
- Covers, lyrics, artist photos, Discover and the theme gallery use the network. One switch, **Online lookups**, turns them off.
- Optional: send the songs you play to your [ListenBrainz](https://listenbrainz.org) profile. It is off until you enter your token in Settings. Only title, artist, album, length and time are sent.

## How it works

Tauri 2 (Rust back end), SvelteKit with Svelte 5, rodio for playback, lofty for tags.

```mermaid
flowchart LR
  subgraph UI["Svelte front end"]
    views["Main window and mini player"]
    stores["Library, queue, playlists, history"]
    themes["Themes (data only, no CSS or code)"]
    views <--> stores
    themes --> views
  end

  subgraph RS["Rust back end"]
    router["Playback router"]
    local["Local engine: rodio, EQ, ReplayGain"]
    apple["Apple engine (macOS): ScriptingBridge"]
    levels["spectrum.rs: 32 level bands"]
    scan["Folder scan, watcher, tag cache"]
    online["Lookups and catalogue search"]
  end

  music["Music app"]
  files[("Your music folders")]
  net(["LRCLIB, MusicBrainz, Wikimedia, Apple's public charts and search, GitHub"])

  stores -- commands --> router
  router -. events .-> stores
  router --> local
  router --> apple
  apple --> music
  local --> files
  scan --> files
  scan --> stores
  local -- samples --> levels
  music -- "process tap (macOS 14.2+)" --> levels
  levels -- levels only --> views
  online --> net
  themes -. "gallery index" .-> net
```

- A song is a string id: a file path, or `apple:<id>`. The queue, history and playlists treat both the same; only the router knows which engine plays.
- The library opens from a tag cache, then Plinth checks the disk.

## Build and test

```sh
bun run tauri dev                   # dev build with hot reload
bun run check                       # Svelte + TypeScript type check
bun test                            # front-end unit tests
bun run build                       # front end, needed once before cargo test
cd src-tauri && cargo test          # Rust tests
```

CI runs the checks on macOS, Linux and Windows for each pull request.

## Where it comes from

Plinth began as a course project: [christufur/plinth](https://github.com/christufur/plinth). We built that version as a team over one semester. The design started in Figma, and we changed it after **three rounds of user studies** (the last one had 7 participants in 5 sessions). Each round gave us a list of fixes, and each fix went in as its own pull request.

### Team and distribution of labor

| Member | Main contributions |
|---|---|
| **[@christufur](https://github.com/christufur)** | Project lead. Library and metadata view, persistent play queue, playlists and smart playlists, player bar, Figma-to-app restyle, mini player, Now Playing screen, gapless playback, media keys, tag editor, lyrics and cover art, folder watcher, fixes from the user studies |
| **Jason Pena** ([@awkless](https://github.com/awkless)) | YouTube audio stripping back end (yt-dlp), CI workflow for macOS, Linux and Windows, installation docs |
| **Josh** ([@joshmordi](https://github.com/joshmordi)) | Front page wireframe layout (sidebar, list header, player bar), light/dark theme switch, survey 3 UI changes (YouTube styling, tooltips, library labels) |

In the course project, all work went through pull requests, with review and CI on each one. See its [closed PRs](https://github.com/christufur/plinth/pulls?q=is%3Apr+is%3Aclosed) for the history.

## License

[MIT](LICENSE)
