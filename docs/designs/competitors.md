# Plinth against Cider and Uzumaki

Status: 2027-01-01. Plinth is the `feat/plinth-next` branch. Cider is 4.1.0 and Uzumaki is 0.6.2, read from their
release notes, pages and source. Neither was run. "Not found" means that it was not in those sources.

## Feature by feature

| | Plinth | Cider | Uzumaki |
|---|---|---|---|
| Apple Music in the library | macOS only, through the Music app | macOS, Windows, Linux | macOS, Windows, Linux |
| Apple songs outside your library | open in the Music app | play in the app | play in the app |
| Your own files | yes | announced, not found shipped | yes |
| Both in one queue and one playlist | yes | no local files | not checked |
| Spotify | playlist import | not checked | not checked |
| Equalizer, loudness, output device | local files only | yes; users report that the device does not stay selected | equalizer and ReplayGain for local files and Subsonic |
| Gapless | local files | yes | local files |
| Crossfade | **no** | yes | local files |
| Word-by-word lyrics | from your own files; LRCLIB gives line timing | yes | yes |
| Mini player | yes | yes | not found |
| Visualizer | yes, also for Apple Music (macOS 14.2+) | yes | not found |
| Themes | 8 built in, files, gallery (not online yet) | marketplace | light, dark, backgrounds |
| Smart playlists | yes | yes | not found |
| Listening statistics | yes | yes | yes |
| Scrobbling | ListenBrainz | several services | only through Subsonic |
| Discord status | **no** | yes | yes |
| Phone remote, command line | **no** | phone app, local API | command line |
| Tag editor | yes | no | not found |
| Sleep timer | yes | yes | not found |
| Price | free, MIT | from 8.49 USD | free, GPL-3.0 |

## Where Plinth is the better choice
- Your subscription and your files share one library, search, queue and playlist. Cider has only announced local files.
- It takes no token from Apple's site, so a change there cannot lock you out. Lossless stays, because the Music app plays.
- A theme holds data, not code. It cannot break after an update or trap you, which happened to a
  [Cider user](https://github.com/ciderapp/Cider-2/issues/1843).
- No account and no price.

## Where Plinth is behind
| Gap | What it needs |
|---|---|
| Apple Music on Windows | an official key, 99 USD per year |
| Theme gallery online | the new repository |
| A download to install | a release, then the Homebrew tap |
| Crossfade for local files | a second sound source in the player; it must not harm gapless |
| Discord status | an application ID that the owner makes at Discord; off by default, because other people see what you play |
| Last.fm | an API key from the owner |
| Equalizer for Apple songs | not planned: the Music app plays them, with its own equalizer |
| Spotify playback | not planned: Spotify's rules do not allow its streams to be mixed with another service |

## Sources
[Cider 4.1.0](https://cider.sh/changelogs/4.1.0), [4.0.0](https://cider.sh/changelogs/4.0.0),
[price](https://cidercollective.itch.io/cider), [device fault](https://github.com/ciderapp/Cider-2/issues/1938);
[Uzumaki](https://github.com/hanami117/uzumaki) README, change log and source.
