# Plinth: from a finished branch to something people can install

Made with the pstack "multi-phase plan" playbook, after `plinth-next.md` (made with gstack). That plan covers the
build. This one covers what is left. One step is one change with its own evidence. A step is done only when its unit
box, its live box and its number box are all checked. Tests alone are not enough.

## What changes for a user

Today the new Plinth exists only on the owner's machines. After this plan a person can read what it is, install it
with one Homebrew command, browse and install themes other people made, and send their plays to ListenBrainz.

## Order

| Step | Change | Waits for | May touch |
|---|---|---|---|
| R1 | Mini player with dots costs less | an unlocked Mac screen | `spectrum.rs`, `Visualizer.svelte`, `popout/` |
| R2 | ListenBrainz, off by default | nothing | `listenbrainz.rs`, `lib.rs`, `history.svelte.ts`, `Settings.svelte` |
| R3 | README and pictures of the new app | nothing | `README.md`, `docs/media/` |
| R4 | Homebrew cask file and its check, not published | nothing | `packaging/` |
| G1 | Push and pull request | **owner's yes**, R2, R3 | none |
| G2 | Theme gallery online | G1 merged | `themes/` |
| G3 | Release v0.2.0 and the Homebrew tap | **owner's yes**, G1, R1, R4 | version numbers, tap repository |
| G4 | Windows on a real machine | G3 build | what the test finds |

R1, R2, R3 and R4 do not depend on each other. R and G steps do not change the look.

## R1. Mini player cost

- [ ] Baseline, app process, local song, **screen locked**: mini player open 5.8 % without dots, 14.6 % with dots;
      Now Playing alone 3.4 % and 7.1 %. The limiter seen in a profile is Core Animation commits on the main thread, one
      per level event. The locked screen may cause it, so this baseline decides nothing yet.
- [ ] Number: three runs of 60 s each, unlocked, app + web content + GPU process. Fails above +5 % of one core for the
      app process with both windows open, or a frame time over 20 ms at the 95th percentile.
- [ ] If it fails: send levels to hidden windows never, and to visible ones only when they changed. Measure again.
- [ ] Live: the mini player over another app for five minutes, paused, covered, and after sleep.

## R2. ListenBrainz

- [ ] Change: a play that Plinth already counts is also sent to ListenBrainz. Off until the owner of the app enters a
      token. Works for files and Apple Music songs. Plays made offline wait in a file and go later, each exactly once.
- [ ] Unit: request body, retry queue across a crash, no double send, nothing sent when off.
- [ ] Live: a fake server on this machine receives one "playing now" and one "single" for a real play in the app.
- [ ] Number: a network that never answers adds 0 ms to starting the next song.
- Last.fm waits: it needs an API key that only the owner can make.

## R3. README

- [ ] Change: the README describes the app that exists now. No feature that is not in it, no old picture.
- [ ] Live: every command in "Get started" is run as written; every link and picture opens.
- [ ] Number: a reader finds what it is and how to install it in the first screen (about 40 lines).

## R4. Homebrew

- [ ] Change: a cask for the owner's own tap, filled from a release by a script.
- [ ] Fact to respect: Homebrew's main repository only takes apps that pass Gatekeeper, and `--no-quarantine` is gone. Plinth
      is not notarized, so it goes in our own tap and the user approves the first start by hand in System Settings. The cask says
      so. It does not remove the quarantine mark for the user.
- [ ] Live: `brew audit` and `brew install` from a local tap on the Mac with a locally served build, then uninstall.
- [ ] Number: one command to install, one click path to approve.

## G1. Push and pull request

- [ ] Before: 25 older commits carry `Co-authored-by` lines; the owner decides if they stay. A scan finds no token, e-mail address or
      private path in the diff. The work is over 220 commits, so the pull request opens with what a user gets, not a list.
- [ ] Live: CI passes on macOS, Linux and Windows.

## G2. Theme gallery

- [ ] Already built: the theme format, 8 themes, contrast checks, install, edit, share as a file, the gallery page.
- [ ] Missing: the index is not on GitHub yet, so the gallery shows only the built-in themes.
- [ ] Live: a ninth theme merged on GitHub appears in an installed app without an update, installs, and survives a restart offline.

## G3. Release

- [ ] Live: on a clean macOS user, `brew install --cask` from the tap, approve, play a file, play an Apple Music song.
- [ ] Number: app size and cold start, next to the numbers of the old release.

## G4. Windows

- [ ] Live: install, play, media keys, mini player and dots for local files on a real Windows machine.
- Apple Music on Windows stays out until there is an official key (99 USD a year). Playing Spotify songs stays out: only
  the playlist import is built.

## What can't be undone

A pushed branch can be copied by others before it is deleted. A release can be taken back but stays on the machines that
installed it. Both wait for the owner.
