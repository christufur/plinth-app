//! macOS Apple Music engine: drives the installed Music app in-process via ScriptingBridge
//! (`objc2`) on one dedicated worker thread, listening to `com.apple.Music.playerInfo` and
//! polling position ~4 times a second only while an Apple Music song is playing.
//!
//! All decision logic (ID parsing/formatting, library row mapping, and the playback state machine)
//! lives in pure functions at the top of this module so it is tested on every platform without
//! touching the Music app.
//!
//! On non-macOS targets, a small stub is compiled that reports Apple Music as unavailable.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use crate::Track;
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
#[cfg(target_os = "macos")]
use std::sync::mpsc::Receiver;
use std::sync::mpsc::{self, Sender};
#[cfg(target_os = "macos")]
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

/// Prefix identifying an Apple Music library track everywhere in Plinth.
pub const APPLE_PREFIX: &str = "apple:";

/// Prefix identifying a read-only Apple Music playlist everywhere in Plinth.
pub const APPLE_PLAYLIST_PREFIX: &str = "apple-pl:";

/// Four-char code for `MusicEMdKSong` (`'kMdS'`).
pub const MEDIA_KIND_SONG: u32 = u32::from_be_bytes(*b"kMdS");

/// Four-char code for `MusicESpKNone` (`'kNon'`): plain user and smart playlists.
pub const SPECIAL_KIND_NONE: u32 = u32::from_be_bytes(*b"kNon");

/// Four-char codes for unavailable cloud tracks (`MusicEClS`).
pub const CLOUD_STATUS_INELIGIBLE: u32 = u32::from_be_bytes(*b"kRej");
pub const CLOUD_STATUS_REMOVED: u32 = u32::from_be_bytes(*b"kRem");
pub const CLOUD_STATUS_ERROR: u32 = u32::from_be_bytes(*b"kErr");
pub const CLOUD_STATUS_NO_LONGER_AVAILABLE: u32 = u32::from_be_bytes(*b"kRev");

/// Whether a track's `cloudStatus` allows playback in Music.app.
pub fn is_playable_cloud_status(status: u32) -> bool {
    !matches!(
        status,
        CLOUD_STATUS_NO_LONGER_AVAILABLE
            | CLOUD_STATUS_REMOVED
            | CLOUD_STATUS_ERROR
            | CLOUD_STATUS_INELIGIBLE
    )
}

/// Clear, actionable message shown when macOS Automation permission is denied.
pub const PERMISSION_DENIED_MESSAGE: &str =
    "Permission to control Apple Music was denied. Allow Plinth in System Settings → Privacy & Security → Automation.";

/// How long after an unexpected `Paused` notification a subsequent `Stopped` still counts as
/// part of Music's end-of-track notification sequence.
const END_PAUSE_WINDOW_MS: u64 = 500;

/// How close to the end of a track (in seconds) a `Stopped` notification counts as natural end
/// even if an external pause arrived just before it.
const END_PROXIMITY_SECS: f64 = 2.5;

/// Worker sleep duration when idle (nothing playing, no pending volume write, no startup wait).
pub const IDLE_WAIT: Duration = Duration::from_secs(60);
/// Minimum sleep floor so `recv_timeout` can never spin at `Duration::ZERO`.
pub const MIN_WAIT: Duration = Duration::from_millis(5);
/// Position poll interval while an Apple Music song is playing (~4 Hz).
pub const POLL_INTERVAL: Duration = Duration::from_millis(250);
/// Minimum interval between Music volume writes.
pub const VOLUME_MIN_INTERVAL: Duration = Duration::from_millis(200);
/// Maximum time to wait for Music to confirm playback start.
pub const STARTUP_TIMEOUT: Duration = Duration::from_secs(8);

/// Pure computation of how long the Apple worker should sleep in `rx.recv_timeout`.
///
/// - Idle: [`IDLE_WAIT`] (60 s).
/// - Playing: remaining time until the next 250 ms poll tick.
/// - Pending throttled volume write: remaining time until the 200 ms cooldown expires.
/// - Unconfirmed start: remaining time until the 8 s startup timeout.
///
/// Always clamped to at least [`MIN_WAIT`] (5 ms) so the loop can never spin at 0.
pub fn compute_next_wait(
    poll_elapsed: Option<Duration>,
    vol_write_elapsed: Option<Option<Duration>>,
    startup_elapsed: Option<Duration>,
) -> Duration {
    let mut wait = IDLE_WAIT;
    if let Some(elapsed) = poll_elapsed {
        wait = wait.min(POLL_INTERVAL.saturating_sub(elapsed));
    }
    if let Some(since_write) = vol_write_elapsed {
        let rem = since_write
            .map_or(Duration::ZERO, |e| VOLUME_MIN_INTERVAL.saturating_sub(e));
        wait = wait.min(rem);
    }
    if let Some(elapsed) = startup_elapsed {
        wait = wait.min(STARTUP_TIMEOUT.saturating_sub(elapsed));
    }
    wait.max(MIN_WAIT)
}

/// Status state returned by `apple_status`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AppleStatusState {
    Ready,
    NotInstalled,
    Denied,
    NotRunning,
    Unsupported,
}

/// Answer of the `apple_status` command.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
pub struct AppleStatus {
    pub state: AppleStatusState,
    pub message: String,
}

/// Payload emitted with `playback_error` so the frontend can surface clear Apple Music messages.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
pub struct PlaybackErrorPayload {
    pub path: Option<String>,
    pub message: String,
}

/// Whether `path` belongs to the Apple Music engine.
pub fn is_apple_path(path: &str) -> bool {
    path.starts_with(APPLE_PREFIX)
}

/// Validates and normalizes a 16-hex-character Apple Music persistent ID to uppercase.
pub fn normalize_persistent_id(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.len() == 16 && trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        Some(trimmed.to_ascii_uppercase())
    } else {
        None
    }
}

/// Formats a 64-bit integer persistent ID (as sent in `com.apple.Music.playerInfo` `NSNumber`s)
/// into its canonical 16-character uppercase hex string.
pub fn format_persistent_id_u64(id: u64) -> String {
    format!("{id:016X}")
}

/// Parses an `"apple:<16 hex>"` path into its canonical 16-character uppercase persistent ID.
pub fn parse_apple_id(path: &str) -> Option<String> {
    let rest = path.strip_prefix(APPLE_PREFIX)?;
    normalize_persistent_id(rest)
}

/// Formats a Music persistent ID into `"apple:<16 upper-case hex>"`.
pub fn format_apple_id(persistent_id: &str) -> Option<String> {
    let norm = normalize_persistent_id(persistent_id)?;
    Some(format!("{APPLE_PREFIX}{norm}"))
}

/// Whether `id` identifies a read-only Apple Music playlist.
pub fn is_apple_playlist_id(id: &str) -> bool {
    id.starts_with(APPLE_PLAYLIST_PREFIX)
}

/// Formats a Music playlist persistent ID into `"apple-pl:<16 upper-case hex>"`.
pub fn format_apple_playlist_id(persistent_id: &str) -> Option<String> {
    let norm = normalize_persistent_id(persistent_id)?;
    Some(format!("{APPLE_PLAYLIST_PREFIX}{norm}"))
}

/// Validates an `"apple:<16 hex>"` path for `apple_set_favorite`.
pub fn validate_favorite_path(path: &str) -> Result<String, String> {
    parse_apple_id(path).ok_or_else(|| "Only Apple Music songs can be favorited in Music.".into())
}

/// One user or smart playlist returned by `apple_playlists`.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
pub struct ApplePlaylist {
    pub id: String,
    pub name: String,
    pub smart: bool,
    pub tracks: Vec<String>,
}

/// Result of `apple_playlists`: user/smart playlists plus deduplicated `extra: true` [`Track`]
/// rows for playable playlist songs that are not in the user's Apple Music library.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct ApplePlaylistsResult {
    pub playlists: Vec<ApplePlaylist>,
    pub songs: Vec<Track>,
}

/// Index built during library and playlist reads so playlist tracks resolve cleanly to either
/// `"apple:<id>"` or a local file path inside Plinth's music folder, and `play`/`cover_art` know
/// which playlist holds a playlist-only song.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LibraryIndex {
    pub apple_song_ids: HashSet<String>,
    pub local_by_pid: HashMap<String, String>,
    pub playlist_by_song_pid: HashMap<String, String>,
    pub local_folders: Vec<PathBuf>,
}

/// Raw fields extracted from one playlist in Music.app.
#[cfg(test)]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RawApplePlaylist {
    pub persistent_id: String,
    pub name: Option<String>,
    pub smart: bool,
    pub special_kind: u32,
    pub visible: bool,
    pub track_ids: Vec<String>,
}

/// A music folder as chosen, and where it really is. Made once per read (see [`music_folders`]).
pub type MusicFolder = (PathBuf, PathBuf);

/// Canonicalizes each folder. One that is not there keeps its written path.
pub fn music_folders(folders: &[PathBuf]) -> Vec<MusicFolder> {
    folders
        .iter()
        .map(|f| (f.clone(), std::fs::canonicalize(f).unwrap_or_else(|_| f.clone())))
        .collect()
}

/// Resolves `file` to a path rooted under the folder that holds it, if one of `folders` does
/// (accounting for macOS symlinks such as `/var` vs `/private/var`).
pub fn resolve_inside_folder(file: &Path, folders: &[MusicFolder]) -> Option<String> {
    if folders.iter().any(|(folder, _)| file.starts_with(folder)) {
        return Some(file.to_string_lossy().into_owned());
    }
    if folders.is_empty() {
        return None;
    }
    let real = std::fs::canonicalize(file).ok()?;
    folders
        .iter()
        .find_map(|(folder, dir)| Some(folder.join(real.strip_prefix(dir).ok()?).to_string_lossy().into_owned()))
}

/// Maps one raw Music playlist to an [`ApplePlaylist`] using `index`, returning
/// `(mapped_playlist, unmatched_song_count)`.
///
/// Leaves out system playlists, library, folders (`special_kind != 'kNon'`), hidden playlists,
/// and playlists with zero songs that Plinth can show. Preserves playlist order and duplicates,
/// mapping local files inside Plinth's folder back to their local file path.
#[cfg(test)]
pub fn map_apple_playlist(
    raw: RawApplePlaylist,
    index: &LibraryIndex,
) -> (Option<ApplePlaylist>, usize) {
    if raw.special_kind != SPECIAL_KIND_NONE || !raw.visible {
        return (None, 0);
    }
    let Some(id) = format_apple_playlist_id(&raw.persistent_id) else {
        return (None, 0);
    };
    let name = raw
        .name
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Untitled".into());

    let mut tracks = Vec::with_capacity(raw.track_ids.len());
    let mut unmatched = 0usize;
    for raw_pid in &raw.track_ids {
        let Some(pid) = normalize_persistent_id(raw_pid) else {
            unmatched += 1;
            continue;
        };
        if let Some(local_path) = index.local_by_pid.get(&pid) {
            tracks.push(local_path.clone());
        } else if index.apple_song_ids.contains(&pid) {
            tracks.push(format!("{APPLE_PREFIX}{pid}"));
        } else {
            unmatched += 1;
        }
    }

    if tracks.is_empty() {
        return (None, unmatched);
    }

    (
        Some(ApplePlaylist {
            id,
            name,
            smart: raw.smart,
            tracks,
        }),
        unmatched,
    )
}

/// Raw fields extracted from one row of the Music app's library.
#[derive(Clone, Debug, PartialEq)]
pub struct RawAppleRow {
    pub persistent_id: String,
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album_artist: Option<String>,
    pub album: Option<String>,
    pub track_no: Option<i64>,
    pub disc: Option<i64>,
    pub year: Option<i64>,
    pub genre: Option<String>,
    pub secs: f64,
    pub added: Option<u64>,
    pub media_kind: u32,
    pub location: Option<String>,
}

/// Maps one raw Music library row to a Plinth [`Track`].
///
/// Returns `None` for non-songs, rows with invalid persistent IDs, and local files whose known
/// location already lies inside one of `local_folders` (Plinth's own music folders).
pub fn map_apple_row(row: RawAppleRow, local_folders: &[MusicFolder]) -> Option<Track> {
    if row.media_kind != MEDIA_KIND_SONG {
        return None;
    }
    let path = format_apple_id(&row.persistent_id)?;
    if let Some(loc) = row.location.as_deref() {
        let loc_trimmed = loc.trim();
        if !loc_trimmed.is_empty() && resolve_inside_folder(Path::new(loc_trimmed), local_folders).is_some() {
            return None;
        }
    }
    let clean = |s: Option<String>| {
        s.map(|v| v.trim().to_owned()).filter(|v| !v.is_empty())
    };
    let pos_u32 = |n: Option<i64>| n.filter(|&v| v > 0).and_then(|v| u32::try_from(v).ok());
    let secs = if row.secs.is_finite() && row.secs > 0.0 {
        row.secs
    } else {
        0.0
    };
    Some(Track {
        path,
        title: clean(row.title).unwrap_or_default(),
        artist: clean(row.artist),
        album_artist: clean(row.album_artist),
        album: clean(row.album),
        track_no: pos_u32(row.track_no),
        disc: pos_u32(row.disc),
        year: pos_u32(row.year),
        isrc: None,
        genre: clean(row.genre),
        secs,
        added: row.added.unwrap_or(0),
        extra: false,
    })
}

/// Maps one playlist-only catalogue song (not in the user's library) to an `extra: true` [`Track`].
/// Returns `None` for non-songs or unplayable cloud statuses (such as `NoLongerAvailable`).
pub fn map_extra_playlist_song(row: RawAppleRow, cloud_status: u32) -> Option<Track> {
    if !is_playable_cloud_status(cloud_status) {
        return None;
    }
    let mut track = map_apple_row(row, &[])?;
    track.extra = true;
    Some(track)
}

/// Playback state reported to the frontend via `state_changed`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PlaybackState {
    Playing,
    Paused,
}

impl PlaybackState {
    pub fn as_str(self) -> &'static str {
        match self {
            PlaybackState::Playing => "playing",
            PlaybackState::Paused => "paused",
        }
    }
}

/// Player state reported by Music.app (via notification or ScriptingBridge).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MusicPlayerState {
    Playing,
    Paused,
    Stopped,
    Other,
}

impl MusicPlayerState {
    pub fn from_notification_str(s: &str) -> Self {
        match s {
            "Playing" => Self::Playing,
            "Paused" => Self::Paused,
            "Stopped" => Self::Stopped,
            _ => Self::Other,
        }
    }

    pub fn from_four_cc(code: u32) -> Self {
        const PLAYING: u32 = u32::from_be_bytes(*b"kPSP");
        const PAUSED: u32 = u32::from_be_bytes(*b"kPSp");
        const STOPPED: u32 = u32::from_be_bytes(*b"kPSS");
        match code {
            PLAYING => Self::Playing,
            PAUSED => Self::Paused,
            STOPPED => Self::Stopped,
            _ => Self::Other,
        }
    }
}

/// Parsed `com.apple.Music.playerInfo` distributed notification.
#[derive(Clone, Debug, PartialEq)]
pub struct PlayerInfoNotification {
    pub state: MusicPlayerState,
    pub persistent_id: Option<String>,
    pub total_time_secs: Option<f64>,
    pub now_ms: u64,
}

/// Inputs fed into the pure [`AppleStateMachine`].
#[derive(Clone, Debug, PartialEq)]
pub enum SmInput {
    CmdPlay {
        gen: u64,
        path: String,
        persistent_id: String,
        start_at: f64,
        duration: f64,
        now_ms: u64,
    },
    PlayStarted {
        gen: u64,
        duration: f64,
    },
    PlayFailed {
        gen: u64,
        path: String,
        message: String,
        /// Fatal errors (permission denied, Music not installed, offline stall) pause without
        /// firing `play_failed`, preventing the frontend queue from skip-looping.
        fatal: bool,
    },
    CmdPause {
        gen: u64,
    },
    CmdResume {
        gen: u64,
    },
    CmdStop {
        gen: u64,
    },
    CmdSeek {
        gen: u64,
        secs: f64,
    },
    Notification(PlayerInfoNotification),
    PositionPoll {
        gen: u64,
        persistent_id: Option<String>,
        state: MusicPlayerState,
        pos: f64,
        duration: f64,
        music_running: bool,
        now_ms: u64,
    },
    MusicTerminated,
    StartupTimeout {
        gen: u64,
    },
}

/// Events emitted by [`AppleStateMachine`].
#[derive(Clone, Debug, PartialEq)]
pub enum SmEvent {
    TrackChanged(String),
    StateChanged(PlaybackState),
    Position(f64, f64),
    TrackEnded(String),
    PlayFailed { path: String, message: String },
    PlaybackError { path: Option<String>, message: String },
}

#[derive(Clone, Debug)]
struct ActiveTrack {
    path: String,
    persistent_id: String,
    duration: f64,
    last_pos: f64,
    confirmed: bool,
    announced: bool,
    playing: bool,
    paused_by_plinth: bool,
    paused_externally_at_ms: Option<u64>,
    started_at_ms: u64,
}

fn sanitize_duration(d: f64) -> f64 {
    if d.is_finite() && d > 0.0 {
        d
    } else {
        0.0
    }
}

fn clamp_pos(pos: f64, duration: f64) -> f64 {
    let p = if pos.is_finite() && pos > 0.0 { pos } else { 0.0 };
    if duration > 0.0 {
        p.min(duration)
    } else {
        p
    }
}

/// Returns `true` when `incoming` is strictly older than `current` using wrapping serial-number
/// arithmetic (handles `u64::MAX -> 0` wrap-around cleanly).
pub fn is_older_gen(incoming: u64, current: u64) -> bool {
    incoming != current && current.wrapping_sub(incoming) < (1u64 << 63)
}

/// Whether `StartupTimeout` is allowed to send `stop` to Music.app: only if Music's current
/// track is still our requested song, the previous song Plinth itself played, or nothing is
/// playing. Never stops a song the owner started in Music.
pub fn should_stop_music_on_timeout(
    expected_pid: &str,
    previous_plinth_pid: Option<&str>,
    current_pid: Option<&str>,
    current_state: MusicPlayerState,
) -> bool {
    if current_state == MusicPlayerState::Stopped {
        return true;
    }
    let Some(cur) = current_pid.and_then(normalize_persistent_id) else {
        return true;
    };
    if normalize_persistent_id(expected_pid).is_some_and(|exp| exp == cur) {
        return true;
    }
    previous_plinth_pid
        .and_then(normalize_persistent_id)
        .is_some_and(|prev| prev == cur)
}

/// Tracks muted volume while waiting to apply a `start_at > 0` seek so the opening of a restored
/// track is never heard before jumping, and guarantees Music's volume is always restored (also on
/// Plinth shutdown or if Music quits during the mute).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct StartSeekMute {
    /// `(gen, seek_secs, play_volume, cancel_restore_volume)`.
    pending: Option<(u64, f64, f32, f32)>,
    /// Saved volume when Music quit while muted; written back the next time Music is running and
    /// we talk to it (never launches Music just for this).
    deferred_restore: Option<f32>,
}

impl StartSeekMute {
    /// Arms a muted start seek for `gen` when `start_at > 0.0`, returning `true` when Music's
    /// volume should be set to 0 before calling `playOnce:YES`.
    /// `pre_mute_volume` is Music's volume before muting (restored on cancel/shutdown/quit).
    pub fn arm(
        &mut self,
        gen: u64,
        start_at: f64,
        target_volume: f32,
        pre_mute_volume: f32,
    ) -> bool {
        self.deferred_restore = None;
        if start_at.is_finite() && start_at > 0.0 {
            self.pending = Some((
                gen,
                start_at,
                target_volume.clamp(0.0, 1.0),
                pre_mute_volume.clamp(0.0, 1.0),
            ));
            true
        } else {
            self.pending = None;
            false
        }
    }

    /// Updates the volume that will be restored if the user adjusts volume while muted.
    /// Returns `true` if currently muted (caller should not unmute Music yet).
    pub fn update_volume(&mut self, target_volume: f32) -> bool {
        let clamped = target_volume.clamp(0.0, 1.0);
        if let Some((_, _, play_vol, cancel_vol)) = &mut self.pending {
            *play_vol = clamped;
            *cancel_vol = clamped;
            true
        } else {
            self.deferred_restore = None;
            false
        }
    }

    /// Consumes the pending seek when `gen` is confirmed playing, returning `(seek_secs, play_vol)`.
    pub fn take_ready(&mut self, gen: u64) -> Option<(f64, f32)> {
        let (pgen, secs, play_vol, _) = self.pending?;
        if pgen == gen {
            self.pending = None;
            self.deferred_restore = None;
            Some((secs, play_vol))
        } else {
            None
        }
    }

    /// Cancels any pending muted start (or deferred restore) when Music is running, returning the
    /// volume to write back immediately.
    pub fn cancel(&mut self) -> Option<f32> {
        self.pending
            .take()
            .map(|(_, _, _, cancel_vol)| cancel_vol)
            .or_else(|| self.deferred_restore.take())
    }

    /// Called when Music quits during a muted start: preserves the saved volume to restore the
    /// next time Music is running and we talk to it.
    pub fn on_music_terminated(&mut self) {
        if let Some((_, _, _, cancel_vol)) = self.pending.take() {
            self.deferred_restore = Some(cancel_vol);
        }
    }

    pub fn take_deferred_restore(&mut self) -> Option<f32> {
        self.deferred_restore.take()
    }

    pub fn has_deferred_restore(&self) -> bool {
        self.deferred_restore.is_some()
    }

    pub fn is_muted(&self) -> bool {
        self.pending.is_some()
    }
}

/// Whether quitting Plinth pauses Music: only while it plays the song Plinth itself started.
pub fn pauses_on_quit(plinth_song: Option<&str>, music_song: Option<&str>) -> bool {
    plinth_song.is_some_and(|p| music_song.is_some_and(|m| p.eq_ignore_ascii_case(m)))
}

/// Reads the values of the songs whose key lies in `lo..=hi`, by persistent ID. Music leaves a song with
/// no value out of a bulk column, so a short column does not say which value belongs to which song:
/// the range is halved until every part is full (or empty), and a value never moves to another song.
///
/// `read` answers the IDs and the values of one range, each in Music's order.
// shortcut: about 2·log2(range) reads per song with no value; read such a column song by song if many lack it
pub fn read_aligned<V>(
    lo: i64,
    hi: i64,
    read: &mut dyn FnMut(i64, i64) -> (Vec<String>, Vec<V>),
    out: &mut HashMap<String, V>,
) {
    let (ids, values) = read(lo, hi);
    if ids.len() == values.len() {
        out.extend(ids.into_iter().zip(values));
        return;
    }
    // no value at all: nothing to find in here
    if values.is_empty() || lo >= hi {
        return;
    }
    let mid = lo + (hi - lo) / 2;
    read_aligned(lo, mid, read, out);
    read_aligned(mid + 1, hi, read, out);
}

/// Pure playback state machine for the Apple Music engine.
#[derive(Clone, Debug, Default)]
pub struct AppleStateMachine {
    active_gen: Option<u64>,
    active: Option<ActiveTrack>,
    /// Last persistent ID that Plinth itself played in Music; cleared if the owner takes over
    /// Music with another track or Music quits.
    last_plinth_pid: Option<String>,
    /// Remembered `(path, last_pos)` when Plinth lets go (user switched song in Music or Music
    /// quit), so an explicit Resume click in Plinth can restart it.
    detached: Option<(String, f64)>,
    /// The last poll did not find Music running. The system's list of apps can be stale for a
    /// moment, so only a second such poll in a row means that Music quit.
    missed: bool,
}

impl AppleStateMachine {
    pub fn new() -> Self {
        Self::default()
    }

    /// Whether the worker thread should poll Music's position (~4 Hz).
    pub fn should_poll(&self) -> bool {
        self.active.as_ref().is_some_and(|t| t.playing)
    }

    /// Current generation number owned by the state machine.
    pub fn active_gen(&self) -> u64 {
        self.active_gen.unwrap_or(0)
    }

    /// Whether `gen` is strictly older than the last accepted generation (handles wrapping).
    pub fn is_older_than_active(&self, gen: u64) -> bool {
        self.active_gen.is_some_and(|cur| is_older_gen(gen, cur))
    }

    /// Timestamp (ms) when an unconfirmed `CmdPlay` began, for startup timeout checks.
    pub fn unconfirmed_started_at(&self) -> Option<(u64, u64)> {
        let gen = self.active_gen?;
        self.active
            .as_ref()
            .filter(|t| !t.confirmed && t.playing)
            .map(|t| (gen, t.started_at_ms))
    }

    /// Whether the state machine currently tracks an active Apple song.
    pub fn has_active(&self) -> bool {
        self.active.is_some()
    }

    /// Persistent ID of the currently active track, if any.
    pub fn active_persistent_id(&self) -> Option<&str> {
        self.active.as_ref().map(|t| t.persistent_id.as_str())
    }

    /// Persistent ID of the previous song Plinth itself played in Music, if still owned by Plinth.
    pub fn previous_plinth_pid(&self) -> Option<&str> {
        self.last_plinth_pid.as_deref()
    }

    /// Takes any detached track so an explicit Resume can re-play it from its saved position.
    pub fn take_detached(&mut self) -> Option<(String, f64)> {
        self.detached.take()
    }

    /// Processes one input and returns the events to emit in order.
    pub fn handle(&mut self, input: SmInput) -> Vec<SmEvent> {
        let mut out = Vec::new();
        match input {
            SmInput::CmdPlay {
                gen,
                path,
                persistent_id,
                start_at,
                duration,
                now_ms,
            } => {
                if self.is_older_than_active(gen) {
                    return out;
                }
                if let Some(prev) = &self.active {
                    self.last_plinth_pid = Some(prev.persistent_id.clone());
                }
                self.active_gen = Some(gen);
                self.detached = None;
                let dur = sanitize_duration(duration);
                let pos = clamp_pos(start_at, dur);
                self.active = Some(ActiveTrack {
                    path,
                    persistent_id: normalize_persistent_id(&persistent_id).unwrap_or(persistent_id),
                    duration: dur,
                    last_pos: pos,
                    confirmed: false,
                    announced: false,
                    playing: true,
                    paused_by_plinth: false,
                    paused_externally_at_ms: None,
                    started_at_ms: now_ms,
                });
            }
            SmInput::PlayStarted { gen, duration } => {
                if Some(gen) != self.active_gen {
                    return out;
                }
                if let Some(t) = &mut self.active {
                    let dur = sanitize_duration(duration);
                    if dur > 0.0 {
                        t.duration = dur;
                    }
                    if !t.announced {
                        t.announced = true;
                        out.push(SmEvent::TrackChanged(t.path.clone()));
                        out.push(SmEvent::StateChanged(PlaybackState::Playing));
                    }
                }
            }
            SmInput::PlayFailed {
                gen,
                path,
                message,
                fatal,
            } => {
                if Some(gen) != self.active_gen {
                    return out;
                }
                let prev_pos = self.active.take().map_or(0.0, |t| t.last_pos);
                if fatal {
                    self.detached = Some((path.clone(), prev_pos));
                    out.push(SmEvent::StateChanged(PlaybackState::Paused));
                    out.push(SmEvent::PlaybackError {
                        path: Some(path),
                        message,
                    });
                } else {
                    out.push(SmEvent::PlaybackError {
                        path: Some(path.clone()),
                        message: message.clone(),
                    });
                    out.push(SmEvent::PlayFailed { path, message });
                }
            }
            SmInput::CmdStop { gen } => {
                if self.is_older_than_active(gen) {
                    return out;
                }
                self.active_gen = Some(gen);
                if let Some(prev) = self.active.take() {
                    self.last_plinth_pid = Some(prev.persistent_id);
                }
                self.detached = None;
            }
            SmInput::CmdPause { gen } => {
                if Some(gen) != self.active_gen {
                    return out;
                }
                if let Some(t) = &mut self.active {
                    t.playing = false;
                    t.paused_by_plinth = true;
                    t.paused_externally_at_ms = None;
                    out.push(SmEvent::StateChanged(PlaybackState::Paused));
                }
            }
            SmInput::CmdResume { gen } => {
                if Some(gen) != self.active_gen {
                    return out;
                }
                if let Some(t) = &mut self.active {
                    t.playing = true;
                    t.paused_by_plinth = false;
                    t.paused_externally_at_ms = None;
                    out.push(SmEvent::StateChanged(PlaybackState::Playing));
                }
            }
            SmInput::CmdSeek { gen, secs } => {
                if Some(gen) != self.active_gen {
                    return out;
                }
                if let Some(t) = &mut self.active {
                    let target = clamp_pos(secs, t.duration);
                    t.last_pos = target;
                    out.push(SmEvent::Position(target, t.duration));
                }
            }
            SmInput::Notification(n) => {
                self.handle_notification(n, &mut out);
            }
            SmInput::PositionPoll {
                gen,
                persistent_id,
                state,
                pos,
                duration,
                music_running,
                now_ms,
            } => {
                if Some(gen) != self.active_gen || self.active.is_none() {
                    return out;
                }
                if !music_running {
                    if std::mem::replace(&mut self.missed, true) {
                        self.handle_terminated(&mut out);
                    }
                    return out;
                }
                self.missed = false;
                let norm_id = persistent_id
                    .as_deref()
                    .and_then(normalize_persistent_id);
                self.handle_poll(norm_id, state, pos, duration, now_ms, &mut out);
            }
            SmInput::MusicTerminated => {
                self.handle_terminated(&mut out);
            }
            SmInput::StartupTimeout { gen } => {
                if Some(gen) != self.active_gen {
                    return out;
                }
                if self.active.as_ref().is_some_and(|t| !t.confirmed) {
                    let t = self.active.take().unwrap();
                    let path = t.path.clone();
                    self.detached = Some((t.path, t.last_pos));
                    out.push(SmEvent::StateChanged(PlaybackState::Paused));
                    out.push(SmEvent::PlaybackError {
                        path: Some(path),
                        message: "Apple Music did not start playback. Check your internet connection and Apple Music subscription.".into(),
                    });
                }
            }
        }
        out
    }

    fn handle_notification(&mut self, n: PlayerInfoNotification, out: &mut Vec<SmEvent>) {
        if self.active.is_none() {
            return;
        }
        let norm_id = n.persistent_id.as_deref().and_then(normalize_persistent_id);

        match n.state {
            MusicPlayerState::Playing => {
                let t = self.active.as_mut().unwrap();
                if norm_id.as_deref() == Some(t.persistent_id.as_str()) {
                    t.confirmed = true;
                    if let Some(dur) = n.total_time_secs.map(sanitize_duration).filter(|&d| d > 0.0) {
                        t.duration = dur;
                    }
                    if !t.announced {
                        t.announced = true;
                        out.push(SmEvent::TrackChanged(t.path.clone()));
                        out.push(SmEvent::StateChanged(PlaybackState::Playing));
                    } else if !t.playing {
                        t.playing = true;
                        t.paused_by_plinth = false;
                        t.paused_externally_at_ms = None;
                        out.push(SmEvent::StateChanged(PlaybackState::Playing));
                    }
                } else if norm_id.is_some() && t.confirmed {
                    // User switched to a different song inside Music.app: report paused and let go.
                    let t = self.active.take().unwrap();
                    self.last_plinth_pid = None;
                    self.detached = Some((t.path, t.last_pos));
                    if t.playing {
                        out.push(SmEvent::StateChanged(PlaybackState::Paused));
                    }
                }
            }
            MusicPlayerState::Paused => {
                let t = self.active.as_mut().unwrap();
                if !t.confirmed {
                    if norm_id.as_deref() == Some(t.persistent_id.as_str()) && t.announced {
                        t.confirmed = true;
                        if t.playing {
                            t.playing = false;
                            t.paused_externally_at_ms = Some(n.now_ms);
                            out.push(SmEvent::StateChanged(PlaybackState::Paused));
                        }
                    }
                    return;
                }
                if norm_id.is_some() && norm_id.as_deref() != Some(t.persistent_id.as_str()) {
                    let t = self.active.take().unwrap();
                    self.last_plinth_pid = None;
                    self.detached = Some((t.path, t.last_pos));
                    if t.playing {
                        out.push(SmEvent::StateChanged(PlaybackState::Paused));
                    }
                } else if t.playing {
                    t.playing = false;
                    t.paused_externally_at_ms = Some(n.now_ms);
                    out.push(SmEvent::StateChanged(PlaybackState::Paused));
                }
            }
            MusicPlayerState::Stopped => {
                let t = self.active.as_ref().unwrap();
                if !t.confirmed {
                    // Stale Stopped from the previous track during a Plinth song change.
                    return;
                }
                if norm_id.is_some() && norm_id.as_deref() != Some(t.persistent_id.as_str()) {
                    return;
                }
                if t.paused_by_plinth {
                    let t = self.active.take().unwrap();
                    self.last_plinth_pid = Some(t.persistent_id);
                    self.detached = Some((t.path, t.last_pos));
                    return;
                }
                let recent_ext_pause = t
                    .paused_externally_at_ms
                    .is_some_and(|at| n.now_ms.saturating_sub(at) <= END_PAUSE_WINDOW_MS);
                let near_end = t.duration > 0.0 && t.last_pos >= (t.duration - END_PROXIMITY_SECS).max(0.0);
                if t.playing || recent_ext_pause || near_end {
                    let ended = self.active.take().unwrap();
                    self.last_plinth_pid = Some(ended.persistent_id);
                    self.detached = None;
                    out.push(SmEvent::TrackEnded(ended.path));
                } else {
                    let t = self.active.take().unwrap();
                    self.last_plinth_pid = Some(t.persistent_id);
                    self.detached = Some((t.path, t.last_pos));
                }
            }
            MusicPlayerState::Other => {}
        }
    }

    fn handle_poll(
        &mut self,
        norm_id: Option<String>,
        state: MusicPlayerState,
        pos: f64,
        duration: f64,
        now_ms: u64,
        out: &mut Vec<SmEvent>,
    ) {
        let t = self.active.as_mut().unwrap();
        let dur = sanitize_duration(duration);

        if !t.confirmed {
            // Position belongs to the old song until Music's currentTrack persistentID matches.
            if norm_id.as_deref() == Some(t.persistent_id.as_str()) && state == MusicPlayerState::Playing {
                t.confirmed = true;
                if dur > 0.0 {
                    t.duration = dur;
                }
                if !t.announced {
                    t.announced = true;
                    out.push(SmEvent::TrackChanged(t.path.clone()));
                    out.push(SmEvent::StateChanged(PlaybackState::Playing));
                }
                let clamped = clamp_pos(pos, t.duration);
                t.last_pos = clamped;
                out.push(SmEvent::Position(clamped, t.duration));
            }
            return;
        }

        match state {
            MusicPlayerState::Stopped => {
                if t.paused_by_plinth {
                    let t = self.active.take().unwrap();
                    self.last_plinth_pid = Some(t.persistent_id);
                    self.detached = Some((t.path, t.last_pos));
                } else if t.playing {
                    let ended = self.active.take().unwrap();
                    self.last_plinth_pid = Some(ended.persistent_id);
                    self.detached = None;
                    out.push(SmEvent::TrackEnded(ended.path));
                }
            }
            MusicPlayerState::Paused => {
                if norm_id.is_some() && norm_id.as_deref() != Some(t.persistent_id.as_str()) {
                    let t = self.active.take().unwrap();
                    self.last_plinth_pid = None;
                    self.detached = Some((t.path, t.last_pos));
                    if t.playing {
                        out.push(SmEvent::StateChanged(PlaybackState::Paused));
                    }
                } else if t.playing {
                    t.playing = false;
                    t.paused_externally_at_ms = Some(now_ms);
                    out.push(SmEvent::StateChanged(PlaybackState::Paused));
                }
            }
            MusicPlayerState::Playing => {
                if norm_id.is_some() && norm_id.as_deref() != Some(t.persistent_id.as_str()) {
                    let t = self.active.take().unwrap();
                    self.last_plinth_pid = None;
                    self.detached = Some((t.path, t.last_pos));
                    if t.playing {
                        out.push(SmEvent::StateChanged(PlaybackState::Paused));
                    }
                    return;
                }
                if dur > 0.0 {
                    t.duration = dur;
                }
                if t.playing {
                    let clamped = clamp_pos(pos, t.duration);
                    t.last_pos = clamped;
                    out.push(SmEvent::Position(clamped, t.duration));
                }
            }
            MusicPlayerState::Other => {}
        }
    }

    fn handle_terminated(&mut self, out: &mut Vec<SmEvent>) {
        self.last_plinth_pid = None;
        self.missed = false;
        if let Some(t) = self.active.take() {
            self.detached = Some((t.path.clone(), t.last_pos));
            out.push(SmEvent::StateChanged(PlaybackState::Paused));
            out.push(SmEvent::PlaybackError {
                path: Some(t.path),
                message: "Apple Music quit during playback.".into(),
            });
        }
    }
}

/// Commands accepted by the dedicated Apple Music worker thread.
pub enum Cmd {
    Status(Sender<AppleStatus>),
    Library {
        local_folders: Vec<std::path::PathBuf>,
        reply: Sender<Result<Vec<Track>, String>>,
    },
    Favorites {
        local_folders: Vec<std::path::PathBuf>,
        reply: Sender<Result<Vec<String>, String>>,
    },
    Playlists {
        local_folders: Vec<std::path::PathBuf>,
        reply: Sender<Result<(ApplePlaylistsResult, usize), String>>,
    },
    SetFavorite {
        path: String,
        on: bool,
        reply: Sender<Result<(), String>>,
    },
    CoverArt {
        path: String,
        reply: Sender<Option<Vec<u8>>>,
    },
    Play {
        gen: u64,
        path: String,
        start_at: f64,
        volume: f32,
    },
    Pause {
        gen: u64,
    },
    Resume {
        gen: u64,
        volume: f32,
    },
    Stop {
        gen: u64,
        ack: Option<Sender<()>>,
    },
    Seek {
        gen: u64,
        secs: f64,
    },
    Volume {
        vol: f32,
    },
    /// Called on Plinth exit: pauses the song Plinth started and restores a muted `start_at`
    /// volume, if Music is running (never launches it, never touches the owner's own music).
    Shutdown(Sender<()>),
}

impl Cmd {
    /// Transport commands always run ahead of bulk library/playlist/cover reads.
    pub fn is_transport(&self) -> bool {
        matches!(
            self,
            Cmd::Play { .. }
                | Cmd::Pause { .. }
                | Cmd::Resume { .. }
                | Cmd::Stop { .. }
                | Cmd::Seek { .. }
                | Cmd::Volume { .. }
                | Cmd::Shutdown(_)
        )
    }
}

/// Whether an incoming command supersedes an in-progress `Play(current_gen)` (during launch wait
/// or cold-start playlist scan) so the older `Play` gives up without re-entering `Play` inside `Play`.
pub fn supersedes_play(cmd: &Cmd, current_gen: u64) -> bool {
    match cmd {
        Cmd::Play { gen, .. } => *gen != current_gen && !is_older_gen(*gen, current_gen),
        Cmd::Stop { gen, .. } => !is_older_gen(*gen, current_gen),
        Cmd::Shutdown(_) => true,
        _ => false,
    }
}

/// Priority queue separating waiting transport messages from bulk reads so playback controls never
/// queue behind slow library, playlist, or cover-art fetches.
struct PriorityQueue<T> {
    transport: VecDeque<T>,
    bulk: VecDeque<T>,
}

impl<T> Default for PriorityQueue<T> {
    fn default() -> Self {
        Self {
            transport: VecDeque::new(),
            bulk: VecDeque::new(),
        }
    }
}

impl<T> PriorityQueue<T> {
    fn push(&mut self, item: T, is_transport: bool) {
        if is_transport {
            self.transport.push_back(item);
        } else {
            self.bulk.push_back(item);
        }
    }

    fn pop_transport(&mut self) -> Option<T> {
        self.transport.pop_front()
    }

    fn any_transport(&self, pred: impl Fn(&T) -> bool) -> bool {
        self.transport.iter().any(pred)
    }

    fn pop_next(&mut self) -> Option<T> {
        self.transport.pop_front().or_else(|| self.bulk.pop_front())
    }

    fn is_empty(&self) -> bool {
        self.transport.is_empty() && self.bulk.is_empty()
    }
}

#[cfg(target_os = "macos")]
struct HandleDropGuard {
    tx: Sender<WorkerMsg>,
    notif_tx: Arc<Mutex<Option<Sender<WorkerMsg>>>>,
}

#[cfg(target_os = "macos")]
impl Drop for HandleDropGuard {
    fn drop(&mut self) {
        // Release the notification sender when the last AppleHandle is dropped so the worker's
        // `rx.recv_timeout` receives `Disconnected` and exits cleanly.
        if let Ok(mut slot) = self.notif_tx.lock() {
            *slot = None;
        }
    }
}

/// Thread-safe handle to the Apple Music worker thread.
#[derive(Clone)]
pub struct AppleHandle {
    #[cfg(target_os = "macos")]
    inner: Arc<HandleDropGuard>,
    #[cfg(not(target_os = "macos"))]
    tx: Sender<WorkerMsg>,
}

enum WorkerMsg {
    Cmd(Cmd),
    #[cfg(target_os = "macos")]
    Notification(PlayerInfoNotification),
    #[cfg(target_os = "macos")]
    Terminated,
}

impl AppleHandle {
    pub fn send(&self, cmd: Cmd) {
        #[cfg(target_os = "macos")]
        let _ = self.inner.tx.send(WorkerMsg::Cmd(cmd));
        #[cfg(not(target_os = "macos"))]
        let _ = self.tx.send(WorkerMsg::Cmd(cmd));
    }

    /// Stops Apple playback and waits up to `timeout` for the worker to confirm Music stopped.
    /// Returns `true` when confirmed, `false` on timeout or disconnected worker.
    pub fn stop_and_wait(&self, gen: u64, timeout: Duration) -> bool {
        let (tx, rx) = mpsc::channel();
        self.send(Cmd::Stop {
            gen,
            ack: Some(tx),
        });
        rx.recv_timeout(timeout).is_ok()
    }

    /// Pauses Plinth's song and restores a muted `start_at` volume on exit, waiting at most `timeout`.
    /// Never launches Music.
    pub fn shutdown(&self, timeout: Duration) {
        let (tx, rx) = mpsc::channel();
        self.send(Cmd::Shutdown(tx));
        let _ = rx.recv_timeout(timeout);
    }

    /// Queries `apple_status` on the worker thread (never launches Music).
    pub async fn status(&self) -> AppleStatus {
        let (tx, rx) = mpsc::channel();
        self.send(Cmd::Status(tx));
        tauri::async_runtime::spawn_blocking(move || rx.recv())
            .await
            .ok()
            .and_then(Result::ok)
            .unwrap_or_else(|| AppleStatus {
                state: AppleStatusState::Unsupported,
                message: "Apple Music engine is not running.".into(),
            })
    }

    /// Reads the Music library on the worker thread.
    pub async fn library(&self, local_folders: Vec<std::path::PathBuf>) -> Result<Vec<Track>, String> {
        let (tx, rx) = mpsc::channel();
        self.send(Cmd::Library {
            local_folders,
            reply: tx,
        });
        tauri::async_runtime::spawn_blocking(move || rx.recv())
            .await
            .map_err(|e| e.to_string())?
            .map_err(|_| "Apple Music worker stopped.".to_string())?
    }

    /// Reads favorited song IDs from Music on the worker thread.
    pub async fn favorites(&self, local_folders: Vec<std::path::PathBuf>) -> Result<Vec<String>, String> {
        let (tx, rx) = mpsc::channel();
        self.send(Cmd::Favorites {
            local_folders,
            reply: tx,
        });
        tauri::async_runtime::spawn_blocking(move || rx.recv())
            .await
            .map_err(|e| e.to_string())?
            .map_err(|_| "Apple Music worker stopped.".to_string())?
    }

    /// Reads user and smart playlists plus extra playlist-only songs from Music on the worker thread.
    pub async fn playlists(
        &self,
        local_folders: Vec<std::path::PathBuf>,
    ) -> Result<ApplePlaylistsResult, String> {
        let (tx, rx) = mpsc::channel();
        self.send(Cmd::Playlists {
            local_folders,
            reply: tx,
        });
        tauri::async_runtime::spawn_blocking(move || rx.recv())
            .await
            .map_err(|e| e.to_string())?
            .map_err(|_| "Apple Music worker stopped.".to_string())?
            .map(|(res, _)| res)
    }

    /// Sets `favorited` on one Apple Music track in Music.app.
    pub async fn set_favorite(&self, path: String, on: bool) -> Result<(), String> {
        let (tx, rx) = mpsc::channel();
        self.send(Cmd::SetFavorite {
            path,
            on,
            reply: tx,
        });
        tauri::async_runtime::spawn_blocking(move || rx.recv())
            .await
            .map_err(|e| e.to_string())?
            .map_err(|_| "Apple Music worker stopped.".to_string())?
    }

    /// Reads cover art bytes for an `"apple:"` track on the worker thread.
    pub async fn cover_art(&self, path: String) -> Option<Vec<u8>> {
        let (tx, rx) = mpsc::channel();
        self.send(Cmd::CoverArt { path, reply: tx });
        tauri::async_runtime::spawn_blocking(move || rx.recv())
            .await
            .ok()
            .and_then(Result::ok)
            .flatten()
    }
}

/// Emits one [`SmEvent`] through a Tauri [`AppHandle`].
fn emit_event(app: &AppHandle, ev: SmEvent) {
    match ev {
        SmEvent::TrackChanged(path) => {
            let _ = app.emit("track_changed", path);
        }
        SmEvent::StateChanged(st) => {
            let _ = app.emit("state_changed", st.as_str());
        }
        SmEvent::Position(pos, dur) => {
            let _ = app.emit("position", (pos, dur));
        }
        SmEvent::TrackEnded(path) => {
            let _ = app.emit("track_ended", path);
        }
        SmEvent::PlayFailed { path, .. } => {
            let _ = app.emit("play_failed", path);
        }
        SmEvent::PlaybackError { path, message } => {
            let _ = app.emit("playback_error", PlaybackErrorPayload { path, message });
        }
    }
}

/// Spawns the dedicated Apple Music worker thread (or non-macOS stub thread).
pub fn spawn(app: AppHandle) -> AppleHandle {
    #[cfg(target_os = "macos")]
    {
        macos::spawn_with_emitter(move |ev| emit_event(&app, ev))
    }
    #[cfg(not(target_os = "macos"))]
    {
        stub::spawn(app)
    }
}

#[cfg(all(test, target_os = "macos"))]
pub(crate) fn spawn_test<F>(emit: F) -> AppleHandle
where
    F: Fn(SmEvent) + Send + 'static,
{
    macos::spawn_with_emitter(emit)
}

#[cfg(not(target_os = "macos"))]
mod stub {
    use super::*;

    pub fn spawn(app: AppHandle) -> AppleHandle {
        let (tx, rx) = mpsc::channel::<WorkerMsg>();
        std::thread::spawn(move || {
            let unsupported = || AppleStatus {
                state: AppleStatusState::Unsupported,
                message: "not available".into(),
            };
            while let Ok(WorkerMsg::Cmd(cmd)) = rx.recv() {
                match cmd {
                    Cmd::Status(reply) => {
                        let _ = reply.send(unsupported());
                    }
                    Cmd::Library { reply, .. } => {
                        let _ = reply.send(Err("not available".into()));
                    }
                    Cmd::Favorites { reply, .. } => {
                        let _ = reply.send(Err("not available".into()));
                    }
                    Cmd::Playlists { reply, .. } => {
                        let _ = reply.send(Err("not available".into()));
                    }
                    Cmd::SetFavorite { reply, .. } => {
                        let _ = reply.send(Err("not available".into()));
                    }
                    Cmd::CoverArt { reply, .. } => {
                        let _ = reply.send(None);
                    }
                    Cmd::Play { path, .. } => {
                        emit_event(&app, SmEvent::StateChanged(PlaybackState::Paused));
                        emit_event(
                            &app,
                            SmEvent::PlaybackError {
                                path: Some(path),
                                message: "not available".into(),
                            },
                        );
                    }
                    Cmd::Stop { ack, .. } => {
                        if let Some(tx) = ack {
                            let _ = tx.send(());
                        }
                    }
                    Cmd::Shutdown(reply) => {
                        let _ = reply.send(());
                    }
                    Cmd::Pause { .. }
                    | Cmd::Resume { .. }
                    | Cmd::Seek { .. }
                    | Cmd::Volume { .. } => {}
                }
            }
        });
        AppleHandle { tx }
    }
}

#[cfg(target_os = "macos")]
mod macos {
    use super::*;
    use block2::RcBlock;
    use objc2::rc::{autoreleasepool, Retained};
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use objc2::{msg_send, sel, ClassType};
    use objc2_app_kit::{
        NSBitmapImageFileType, NSBitmapImageRep, NSImage, NSRunningApplication, NSWorkspace,
        NSWorkspaceOpenConfiguration,
    };
    use objc2_foundation::{
        NSArray, NSData, NSDate, NSDictionary, NSDistributedNotificationCenter, NSError,
        NSNotification, NSNumber, NSPredicate, NSString, NSURL,
    };
    use std::collections::HashMap;
    use std::ffi::c_void;
    use std::ptr::NonNull;
    use std::time::{Duration, Instant};

    const MUSIC_BUNDLE_ID: &str = "com.apple.Music";
    const LAUNCH_SETTLE: Duration = Duration::from_secs(2);
    const TYPE_APPLICATION_BUNDLE_ID: u32 = 0x6275_6E64; // 'bund'
    const TYPE_WILD_CARD: u32 = 0x2A2A_2A2A; // '****'
    const ERR_AE_EVENT_NOT_PERMITTED: i32 = -1743;
    const ERR_AE_WOULD_REQUIRE_CONSENT: i32 = -1744;
    const ERR_PROC_NOT_FOUND: i32 = -600;
    const MUSIC_SRC_LIBRARY: u32 = u32::from_be_bytes(*b"kLib");

    #[link(name = "ScriptingBridge", kind = "framework")]
    extern "C" {}

    #[link(name = "CoreServices", kind = "framework")]
    extern "C" {
        fn AECreateDesc(
            type_code: u32,
            data_ptr: *const c_void,
            data_size: isize,
            result: *mut AEDesc,
        ) -> i32;
        fn AEDisposeDesc(the_ae_desc: *mut AEDesc) -> i32;
        fn AEDeterminePermissionToAutomateTarget(
            target: *const AEDesc,
            the_ae_event_class: u32,
            the_ae_event_id: u32,
            ask_user_if_needed: bool,
        ) -> i32;
    }

    /// Carbon `AEDesc` has 2-byte alignment (`sizeof == 12`, `offset(data_handle) == 4`) on macOS.
    #[repr(C, packed(2))]
    struct AEDesc {
        descriptor_type: u32,
        data_handle: *mut c_void,
    }

    fn is_music_installed() -> bool {
        let ws = NSWorkspace::sharedWorkspace();
        let bid = NSString::from_str(MUSIC_BUNDLE_ID);
        ws.URLForApplicationWithBundleIdentifier(&bid).is_some()
    }

    fn is_music_running() -> bool {
        let bid = NSString::from_str(MUSIC_BUNDLE_ID);
        !NSRunningApplication::runningApplicationsWithBundleIdentifier(&bid).is_empty()
    }

    fn determine_permission(ask_user_if_needed: bool) -> i32 {
        let mut desc = AEDesc {
            descriptor_type: 0,
            data_handle: std::ptr::null_mut(),
        };
        let bytes = MUSIC_BUNDLE_ID.as_bytes();
        let rc = unsafe {
            AECreateDesc(
                TYPE_APPLICATION_BUNDLE_ID,
                bytes.as_ptr().cast(),
                bytes.len() as isize,
                &mut desc,
            )
        };
        if rc != 0 {
            return rc;
        }
        let status = unsafe {
            AEDeterminePermissionToAutomateTarget(
                &desc,
                TYPE_WILD_CARD,
                TYPE_WILD_CARD,
                ask_user_if_needed,
            )
        };
        unsafe {
            AEDisposeDesc(&mut desc);
        }
        status
    }

    /// Queries Apple Music status without ever launching Music or prompting the user.
    fn query_status() -> AppleStatus {
        autoreleasepool(|_| {
            if !is_music_installed() {
                return AppleStatus {
                    state: AppleStatusState::NotInstalled,
                    message: "The Apple Music app is not installed on this Mac.".into(),
                };
            }
            let running = is_music_running();
            let perm = determine_permission(false);
            if perm == ERR_AE_EVENT_NOT_PERMITTED {
                return AppleStatus {
                    state: AppleStatusState::Denied,
                    message: PERMISSION_DENIED_MESSAGE.into(),
                };
            }
            if !running || perm == ERR_PROC_NOT_FOUND {
                return AppleStatus {
                    state: AppleStatusState::NotRunning,
                    message: "Apple Music is not running. Turn this on to start it in the background.".into(),
                };
            }
            match perm {
                0 => AppleStatus {
                    state: AppleStatusState::Ready,
                    message: "Connected to Apple Music.".into(),
                },
                ERR_AE_WOULD_REQUIRE_CONSENT => AppleStatus {
                    state: AppleStatusState::Ready,
                    message: "Ready to connect. macOS will ask for permission when you turn this on.".into(),
                },
                code => AppleStatus {
                    state: AppleStatusState::Denied,
                    message: format!("{PERMISSION_DENIED_MESSAGE} (error {code})"),
                },
            }
        })
    }

    enum BridgeErr {
        NotInstalled,
        PermissionDenied,
        Cancelled,
        NotFound(String),
        Other(String),
    }

    impl BridgeErr {
        fn message(&self) -> String {
            match self {
                BridgeErr::NotInstalled => "The Apple Music app is not installed on this Mac.".into(),
                BridgeErr::PermissionDenied => PERMISSION_DENIED_MESSAGE.into(),
                BridgeErr::Cancelled => "Cancelled by a newer command.".into(),
                BridgeErr::NotFound(m) | BridgeErr::Other(m) => m.clone(),
            }
        }

        fn is_fatal(&self) -> bool {
            matches!(self, BridgeErr::NotInstalled | BridgeErr::PermissionDenied)
        }
    }

    fn hide_running_music() {
        let bid = NSString::from_str(MUSIC_BUNDLE_ID);
        let apps = NSRunningApplication::runningApplicationsWithBundleIdentifier(&bid);
        for i in 0..apps.count() {
            let app = apps.objectAtIndex(i);
            let _ = app.hide();
        }
    }

    /// Launches Music hidden without stealing focus. Returns `Ok(true)` if this call launched it.
    /// Calls `on_yield` every 50 ms while waiting for launch; returning `true` cancels the wait.
    fn launch_music_hidden(on_yield: &mut dyn FnMut() -> bool) -> Result<bool, BridgeErr> {
        if !is_music_installed() {
            return Err(BridgeErr::NotInstalled);
        }
        if is_music_running() {
            return Ok(false);
        }
        let ws = NSWorkspace::sharedWorkspace();
        let bid = NSString::from_str(MUSIC_BUNDLE_ID);
        let Some(url) = ws.URLForApplicationWithBundleIdentifier(&bid) else {
            return Err(BridgeErr::NotInstalled);
        };
        let cfg = NSWorkspaceOpenConfiguration::configuration();
        cfg.setActivates(false);
        cfg.setHides(true);
        ws.openApplicationAtURL_configuration_completionHandler(&url, &cfg, None);

        let deadline = Instant::now() + Duration::from_secs(6);
        while Instant::now() < deadline {
            if on_yield() {
                return Err(BridgeErr::Cancelled);
            }
            if is_music_running() {
                hide_running_music();
                return Ok(true);
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        if is_music_running() {
            hide_running_music();
            Ok(true)
        } else {
            Err(BridgeErr::Other("Could not start the Apple Music app.".into()))
        }
    }

    fn sb_application() -> Result<Retained<AnyObject>, BridgeErr> {
        let cls = AnyClass::get(c"SBApplication")
            .ok_or_else(|| BridgeErr::Other("ScriptingBridge framework is unavailable.".into()))?;
        let bid = NSString::from_str(MUSIC_BUNDLE_ID);
        let app: Option<Retained<AnyObject>> =
            unsafe { msg_send![cls, applicationWithBundleIdentifier: &*bid] };
        app.ok_or_else(|| BridgeErr::Other("Could not connect to Apple Music.".into()))
    }

    fn check_last_error(sb_app: &AnyObject) -> Result<(), BridgeErr> {
        let err: Option<Retained<NSError>> = unsafe { msg_send![sb_app, lastError] };
        if let Some(err) = err {
            let code = err.code();
            if code == ERR_AE_EVENT_NOT_PERMITTED as isize {
                return Err(BridgeErr::PermissionDenied);
            }
            let desc = err.localizedDescription().to_string();
            return Err(BridgeErr::Other(format!("Apple Music error ({code}): {desc}")));
        }
        Ok(())
    }

    fn hide_music_windows(sb_app: &AnyObject) {
        let windows: Option<Retained<NSArray<AnyObject>>> = unsafe { msg_send![sb_app, windows] };
        if let Some(windows) = windows {
            for i in 0..windows.count() {
                let win = windows.objectAtIndex(i);
                let _: () = unsafe { msg_send![&*win, setVisible: Bool::NO] };
            }
        }
        hide_running_music();
    }

    fn obj_to_string(obj: &AnyObject) -> Option<String> {
        let is_str: Bool = unsafe { msg_send![obj, isKindOfClass: NSString::class()] };
        if is_str.as_bool() {
            let s = unsafe { &*(obj as *const AnyObject as *const NSString) };
            return Some(s.to_string());
        }
        None
    }

    fn obj_to_i64(obj: &AnyObject) -> Option<i64> {
        let is_num: Bool = unsafe { msg_send![obj, isKindOfClass: NSNumber::class()] };
        if is_num.as_bool() {
            let n = unsafe { &*(obj as *const AnyObject as *const NSNumber) };
            return Some(n.longLongValue());
        }
        None
    }

    fn obj_to_u32(obj: &AnyObject) -> Option<u32> {
        let is_num: Bool = unsafe { msg_send![obj, isKindOfClass: NSNumber::class()] };
        if is_num.as_bool() {
            let n = unsafe { &*(obj as *const AnyObject as *const NSNumber) };
            return Some(n.unsignedIntValue());
        }
        if let Some(aed_cls) = AnyClass::get(c"NSAppleEventDescriptor") {
            let is_aed: Bool = unsafe { msg_send![obj, isKindOfClass: aed_cls] };
            if is_aed.as_bool() {
                let code: u32 = unsafe { msg_send![obj, enumCodeValue] };
                if code != 0 {
                    return Some(code);
                }
                let int_val: i32 = unsafe { msg_send![obj, int32Value] };
                return Some(int_val as u32);
            }
        }
        None
    }

    fn obj_to_bool(obj: &AnyObject) -> bool {
        let is_num: Bool = unsafe { msg_send![obj, isKindOfClass: NSNumber::class()] };
        if is_num.as_bool() {
            let n = unsafe { &*(obj as *const AnyObject as *const NSNumber) };
            return n.boolValue();
        }
        false
    }

    fn obj_to_f64(obj: &AnyObject) -> Option<f64> {
        let is_num: Bool = unsafe { msg_send![obj, isKindOfClass: NSNumber::class()] };
        if is_num.as_bool() {
            let n = unsafe { &*(obj as *const AnyObject as *const NSNumber) };
            return Some(n.doubleValue());
        }
        None
    }

    fn obj_to_unix_secs(obj: &AnyObject) -> Option<u64> {
        let is_date: Bool = unsafe { msg_send![obj, isKindOfClass: NSDate::class()] };
        if is_date.as_bool() {
            let d = unsafe { &*(obj as *const AnyObject as *const NSDate) };
            let secs = d.timeIntervalSince1970();
            if secs.is_finite() && secs > 0.0 {
                return Some(secs as u64);
            }
        }
        None
    }

    fn obj_to_file_path(obj: &AnyObject) -> Option<String> {
        let is_url: Bool = unsafe { msg_send![obj, isKindOfClass: NSURL::class()] };
        if is_url.as_bool() {
            let u = unsafe { &*(obj as *const AnyObject as *const NSURL) };
            return u.path().map(|p| p.to_string());
        }
        if let Some(aed_cls) = AnyClass::get(c"NSAppleEventDescriptor") {
            let is_aed: Bool = unsafe { msg_send![obj, isKindOfClass: aed_cls] };
            if is_aed.as_bool() {
                let url: Option<Retained<NSURL>> = unsafe { msg_send![obj, fileURLValue] };
                if let Some(u) = url {
                    return u.path().map(|p| p.to_string());
                }
            }
        }
        None
    }

    fn extract_persistent_id_obj(obj: &AnyObject) -> Option<String> {
        if let Some(s) = obj_to_string(obj) {
            return normalize_persistent_id(&s);
        }
        let is_num: Bool = unsafe { msg_send![obj, isKindOfClass: NSNumber::class()] };
        if is_num.as_bool() {
            let n = unsafe { &*(obj as *const AnyObject as *const NSNumber) };
            return Some(format_persistent_id_u64(n.unsignedLongLongValue()));
        }
        None
    }

    fn library_source(sb_app: &AnyObject) -> Result<Retained<AnyObject>, BridgeErr> {
        let sources: Option<Retained<NSArray<AnyObject>>> = unsafe { msg_send![sb_app, sources] };
        let Some(sources) = sources else {
            check_last_error(sb_app)?;
            return Err(BridgeErr::Other("Could not access Apple Music sources.".into()));
        };
        let count = sources.count();
        if count == 0 {
            check_last_error(sb_app)?;
            return Err(BridgeErr::Other("Apple Music has no library sources.".into()));
        }
        let mut chosen = None;
        for i in 0..count {
            let src = sources.objectAtIndex(i);
            let kind: u32 = unsafe { msg_send![&*src, kind] };
            if kind == MUSIC_SRC_LIBRARY {
                chosen = Some(src);
                break;
            }
        }
        Ok(chosen.unwrap_or_else(|| sources.objectAtIndex(0)))
    }

    fn library_playlist(sb_app: &AnyObject) -> Result<Retained<AnyObject>, BridgeErr> {
        let src = library_source(sb_app)?;
        let lib_playlists: Option<Retained<NSArray<AnyObject>>> =
            unsafe { msg_send![&*src, libraryPlaylists] };
        let Some(lib_playlists) = lib_playlists else {
            check_last_error(sb_app)?;
            return Err(BridgeErr::Other("Could not access Apple Music library playlist.".into()));
        };
        if lib_playlists.count() == 0 {
            check_last_error(sb_app)?;
            return Err(BridgeErr::Other("Apple Music library playlist is empty.".into()));
        }
        Ok(lib_playlists.objectAtIndex(0))
    }

    fn bulk_column(
        arr: &AnyObject,
        sel: objc2::runtime::Sel,
    ) -> Option<Retained<NSArray<AnyObject>>> {
        unsafe { msg_send![arr, arrayByApplyingSelector: sel] }
    }

    type Column = Vec<Option<Retained<AnyObject>>>;

    /// One bulk column lined up with `ids`, `None` where that item has no value. `key` is a number
    /// every item has (`databaseID` for tracks, `index` for playlists), used to read parts of `arr`.
    /// Calls `on_yield` after each Apple Event so transport commands get through.
    fn aligned_column(
        arr: &AnyObject,
        ids: &NSArray<AnyObject>,
        sel: objc2::runtime::Sel,
        key: &str,
        on_yield: &mut dyn FnMut(),
    ) -> Column {
        let count = ids.count();
        let column = bulk_column(arr, sel);
        on_yield();
        if let Some(c) = column.as_ref().filter(|c| c.count() == count) {
            return (0..count).map(|i| Some(c.objectAtIndex(i))).collect();
        }
        let none = || (0..count).map(|_| None).collect();
        let key_sel = if key == "index" { sel!(index) } else { sel!(databaseID) };
        let Some(keys) = bulk_column(arr, key_sel) else {
            return none();
        };
        on_yield();
        let keys: Vec<i64> = (0..keys.count())
            .filter_map(|i| obj_to_i64(&keys.objectAtIndex(i)))
            .collect();
        let (Some(&lo), Some(&hi)) = (keys.iter().min(), keys.iter().max()) else {
            return none();
        };
        let mut read = |lo: i64, hi: i64| {
            let format = NSString::from_str(&format!("{key} >= {lo} AND {key} <= {hi}"));
            let predicate: Retained<AnyObject> = unsafe {
                msg_send![objc2::class!(NSPredicate), predicateWithFormat: &*format, argumentArray: std::ptr::null::<AnyObject>()]
            };
            let part: Option<Retained<AnyObject>> =
                unsafe { msg_send![arr, filteredArrayUsingPredicate: &*predicate] };
            let part_ids = part.as_deref().and_then(|p| bulk_column(p, sel!(persistentID)));
            on_yield();
            let part_ids: Vec<String> = part_ids
                .map(|a| {
                    (0..a.count())
                        .map(|i| obj_to_string(&a.objectAtIndex(i)).unwrap_or_default())
                        .collect()
                })
                .unwrap_or_default();
            if part_ids.is_empty() {
                return (part_ids, Vec::new());
            }
            let values = part.as_deref().and_then(|p| bulk_column(p, sel));
            on_yield();
            let values: Vec<Retained<AnyObject>> = values
                .map(|a| (0..a.count()).map(|i| a.objectAtIndex(i)).collect())
                .unwrap_or_default();
            (part_ids, values)
        };
        let mut found = HashMap::new();
        read_aligned(lo, hi, &mut read, &mut found);
        (0..count)
            .map(|i| obj_to_string(&ids.objectAtIndex(i)).and_then(|id| found.get(&id).cloned()))
            .collect()
    }

    fn file_track_locations(lib_pl: &AnyObject, on_yield: &mut dyn FnMut()) -> HashMap<String, String> {
        let mut map = HashMap::new();
        let file_tracks: Option<Retained<AnyObject>> = unsafe { msg_send![lib_pl, fileTracks] };
        let Some(file_tracks) = file_tracks else {
            return map;
        };
        let Some(ids) = bulk_column(&file_tracks, sel!(persistentID)) else {
            return map;
        };
        on_yield();
        let locs = aligned_column(&file_tracks, &ids, sel!(location), "databaseID", on_yield);
        for (i, loc) in locs.iter().enumerate() {
            if let (Some(id), Some(loc)) = (
                obj_to_string(&ids.objectAtIndex(i)).and_then(|s| normalize_persistent_id(&s)),
                loc.as_deref().and_then(obj_to_file_path),
            ) {
                map.insert(id, loc);
            }
        }
        map
    }

    fn read_library(
        sb_app: &AnyObject,
        local_folders: &[PathBuf],
        on_yield: &mut dyn FnMut(),
    ) -> Result<(Vec<Track>, LibraryIndex), BridgeErr> {
        let mut index = LibraryIndex {
            apple_song_ids: HashSet::new(),
            local_by_pid: HashMap::new(),
            playlist_by_song_pid: HashMap::new(),
            local_folders: local_folders.to_vec(),
        };
        let lib_pl = library_playlist(sb_app)?;
        on_yield();
        let tracks: Option<Retained<AnyObject>> = unsafe { msg_send![&*lib_pl, tracks] };
        let Some(tracks) = tracks else {
            check_last_error(sb_app)?;
            return Ok((Vec::new(), index));
        };
        let Some(ids) = bulk_column(&tracks, sel!(persistentID)) else {
            check_last_error(sb_app)?;
            return Ok((Vec::new(), index));
        };
        on_yield();
        let count = ids.count();
        if count == 0 {
            check_last_error(sb_app)?;
            return Ok((Vec::new(), index));
        }

        let mut fetch_col = |s: objc2::runtime::Sel| aligned_column(&tracks, &ids, s, "databaseID", on_yield);

        let names = fetch_col(sel!(name));
        let artists = fetch_col(sel!(artist));
        let album_artists = fetch_col(sel!(albumArtist));
        let albums = fetch_col(sel!(album));
        let track_nos = fetch_col(sel!(trackNumber));
        let discs = fetch_col(sel!(discNumber));
        let years = fetch_col(sel!(year));
        let genres = fetch_col(sel!(genre));
        let durations = fetch_col(sel!(duration));
        let dates_added = fetch_col(sel!(dateAdded));
        let media_kinds = fetch_col(sel!(mediaKind));

        let folders = music_folders(local_folders);
        let locations = if !folders.is_empty() {
            let locs = file_track_locations(&lib_pl, on_yield);
            on_yield();
            locs
        } else {
            HashMap::new()
        };

        let at = |col: &Column, idx: usize| col[idx].clone();

        let mut out = Vec::with_capacity(count);
        for i in 0..count {
            let Some(pid) = obj_to_string(&ids.objectAtIndex(i)) else {
                continue;
            };
            let norm_pid = normalize_persistent_id(&pid);
            let location = norm_pid.as_ref().and_then(|k| locations.get(k).cloned());
            let media_kind = at(&media_kinds, i)
                .and_then(|o| obj_to_u32(&o))
                .unwrap_or(0);
            if media_kind == MEDIA_KIND_SONG {
                if let (Some(norm), Some(loc)) = (norm_pid.as_ref(), location.as_deref()) {
                    if let Some(resolved) = resolve_inside_folder(Path::new(loc), &folders) {
                        index.local_by_pid.insert(norm.clone(), resolved);
                    }
                }
            }
            let row = RawAppleRow {
                persistent_id: pid,
                title: at(&names, i).and_then(|o| obj_to_string(&o)),
                artist: at(&artists, i).and_then(|o| obj_to_string(&o)),
                album_artist: at(&album_artists, i).and_then(|o| obj_to_string(&o)),
                album: at(&albums, i).and_then(|o| obj_to_string(&o)),
                track_no: at(&track_nos, i).and_then(|o| obj_to_i64(&o)),
                disc: at(&discs, i).and_then(|o| obj_to_i64(&o)),
                year: at(&years, i).and_then(|o| obj_to_i64(&o)),
                genre: at(&genres, i).and_then(|o| obj_to_string(&o)),
                secs: at(&durations, i)
                    .and_then(|o| obj_to_f64(&o))
                    .unwrap_or(0.0),
                added: at(&dates_added, i).and_then(|o| obj_to_unix_secs(&o)),
                media_kind,
                location,
            };
            if let Some(track) = map_apple_row(row, &folders) {
                if let Some(norm) = norm_pid {
                    index.apple_song_ids.insert(norm);
                }
                out.push(track);
            }
        }
        Ok((out, index))
    }

    fn read_library_index(
        sb_app: &AnyObject,
        local_folders: &[PathBuf],
        on_yield: &mut dyn FnMut(),
    ) -> Result<LibraryIndex, BridgeErr> {
        let mut index = LibraryIndex {
            apple_song_ids: HashSet::new(),
            local_by_pid: HashMap::new(),
            playlist_by_song_pid: HashMap::new(),
            local_folders: local_folders.to_vec(),
        };
        let lib_pl = library_playlist(sb_app)?;
        on_yield();
        let tracks: Option<Retained<AnyObject>> = unsafe { msg_send![&*lib_pl, tracks] };
        let Some(tracks) = tracks else {
            check_last_error(sb_app)?;
            return Ok(index);
        };
        let Some(ids) = bulk_column(&tracks, sel!(persistentID)) else {
            check_last_error(sb_app)?;
            return Ok(index);
        };
        on_yield();
        let media_kinds = aligned_column(&tracks, &ids, sel!(mediaKind), "databaseID", on_yield);
        let folders = music_folders(local_folders);
        let locations = if !folders.is_empty() {
            let locs = file_track_locations(&lib_pl, on_yield);
            on_yield();
            locs
        } else {
            HashMap::new()
        };
        for (i, kind) in media_kinds.iter().enumerate() {
            let mk = kind.as_deref().and_then(obj_to_u32).unwrap_or(0);
            if mk != MEDIA_KIND_SONG {
                continue;
            }
            let Some(norm) = obj_to_string(&ids.objectAtIndex(i)).and_then(|s| normalize_persistent_id(&s)) else {
                continue;
            };
            if let Some(loc) = locations.get(&norm) {
                if let Some(resolved) = resolve_inside_folder(Path::new(loc), &folders) {
                    index.local_by_pid.insert(norm, resolved);
                    continue;
                }
            }
            index.apple_song_ids.insert(norm);
        }
        Ok(index)
    }

    fn read_playlists(
        sb_app: &AnyObject,
        index: &mut LibraryIndex,
        on_yield: &mut dyn FnMut(),
    ) -> Result<(ApplePlaylistsResult, usize), BridgeErr> {
        let empty = || ApplePlaylistsResult {
            playlists: Vec::new(),
            songs: Vec::new(),
        };
        let src = library_source(sb_app)?;
        on_yield();
        let user_pls: Option<Retained<NSArray<AnyObject>>> =
            unsafe { msg_send![&*src, userPlaylists] };
        let Some(user_pls) = user_pls else {
            check_last_error(sb_app)?;
            return Ok((empty(), 0));
        };
        let user_pls_obj: &AnyObject = user_pls.as_ref();
        let Some(ids) = bulk_column(user_pls_obj, sel!(persistentID)) else {
            check_last_error(sb_app)?;
            return Ok((empty(), 0));
        };
        on_yield();
        let count = ids.count();
        if count == 0 {
            check_last_error(sb_app)?;
            return Ok((empty(), 0));
        }

        let names = aligned_column(user_pls_obj, &ids, sel!(name), "index", on_yield);
        let special_kinds = aligned_column(user_pls_obj, &ids, sel!(specialKind), "index", on_yield);
        let visibles = aligned_column(user_pls_obj, &ids, sel!(visible), "index", on_yield);
        let smarts = aligned_column(user_pls_obj, &ids, sel!(smart), "index", on_yield);

        let at = |col: &Column, idx: usize| col[idx].clone();

        let mut playlists = Vec::new();
        let mut extra_by_pid: HashMap<String, Track> = HashMap::new();
        let mut extra_order: Vec<String> = Vec::new();
        let mut unplayable_pids: HashSet<String> = HashSet::new();
        let mut total_unmatched = 0usize;

        let k_pid = NSString::from_str("persistentID");
        let k_name = NSString::from_str("name");
        let k_artist = NSString::from_str("artist");
        let k_album_artist = NSString::from_str("albumArtist");
        let k_album = NSString::from_str("album");
        let k_track_no = NSString::from_str("trackNumber");
        let k_disc = NSString::from_str("discNumber");
        let k_year = NSString::from_str("year");
        let k_genre = NSString::from_str("genre");
        let k_dur = NSString::from_str("duration");
        let k_mk = NSString::from_str("mediaKind");
        let k_cs = NSString::from_str("cloudStatus");

        for i in 0..count {
            on_yield();
            let special_kind = at(&special_kinds, i)
                .and_then(|o| obj_to_u32(&o))
                .unwrap_or(0);
            let visible = at(&visibles, i).is_some_and(|o| obj_to_bool(&o));
            if special_kind != SPECIAL_KIND_NONE || !visible {
                continue;
            }
            let Some(pl_raw_pid) = obj_to_string(&ids.objectAtIndex(i)) else {
                continue;
            };
            let Some(pl_norm_pid) = normalize_persistent_id(&pl_raw_pid) else {
                continue;
            };
            let Some(pl_id) = format_apple_playlist_id(&pl_norm_pid) else {
                continue;
            };
            let pl_name = at(&names, i)
                .and_then(|o| obj_to_string(&o))
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "Untitled".into());
            let smart = at(&smarts, i).is_some_and(|o| obj_to_bool(&o));

            // One single bulk `properties` Apple Event per eligible playlist (~1.1s for 3,700 tracks).
            let pl = user_pls.objectAtIndex(i);
            let tracks: Option<Retained<AnyObject>> = unsafe { msg_send![&*pl, tracks] };
            let Some(tracks) = tracks else {
                continue;
            };
            let Some(props_arr) = bulk_column(&tracks, sel!(properties)) else {
                continue;
            };
            on_yield();
            let n = props_arr.count();
            if n == 0 {
                continue;
            }

            let mut mapped_tracks = Vec::with_capacity(n);
            for k in 0..n {
                let item = props_arr.objectAtIndex(k);
                let is_dict: Bool = unsafe {
                    msg_send![&*item, isKindOfClass: NSDictionary::<NSString, AnyObject>::class()]
                };
                if !is_dict.as_bool() {
                    total_unmatched += 1;
                    continue;
                }
                let dict = unsafe { &*(Retained::as_ptr(&item) as *const NSDictionary<NSString, AnyObject>) };
                let Some(pid) = dict
                    .objectForKey(&k_pid)
                    .and_then(|o| obj_to_string(&o))
                    .and_then(|s| normalize_persistent_id(&s))
                else {
                    total_unmatched += 1;
                    continue;
                };

                if let Some(local_path) = index.local_by_pid.get(&pid) {
                    mapped_tracks.push(local_path.clone());
                    continue;
                }
                if index.apple_song_ids.contains(&pid) {
                    mapped_tracks.push(format!("{APPLE_PREFIX}{pid}"));
                    continue;
                }
                if extra_by_pid.contains_key(&pid) {
                    index
                        .playlist_by_song_pid
                        .entry(pid.clone())
                        .or_insert_with(|| pl_norm_pid.clone());
                    mapped_tracks.push(format!("{APPLE_PREFIX}{pid}"));
                    continue;
                }
                if unplayable_pids.contains(&pid) {
                    total_unmatched += 1;
                    continue;
                }

                let cs = dict
                    .objectForKey(&k_cs)
                    .and_then(|o| obj_to_u32(&o))
                    .unwrap_or(0);
                let row = RawAppleRow {
                    persistent_id: pid.clone(),
                    title: dict.objectForKey(&k_name).and_then(|o| obj_to_string(&o)),
                    artist: dict.objectForKey(&k_artist).and_then(|o| obj_to_string(&o)),
                    album_artist: dict.objectForKey(&k_album_artist).and_then(|o| obj_to_string(&o)),
                    album: dict.objectForKey(&k_album).and_then(|o| obj_to_string(&o)),
                    track_no: dict.objectForKey(&k_track_no).and_then(|o| obj_to_i64(&o)),
                    disc: dict.objectForKey(&k_disc).and_then(|o| obj_to_i64(&o)),
                    year: dict.objectForKey(&k_year).and_then(|o| obj_to_i64(&o)),
                    genre: dict.objectForKey(&k_genre).and_then(|o| obj_to_string(&o)),
                    secs: dict
                        .objectForKey(&k_dur)
                        .and_then(|o| obj_to_f64(&o))
                        .unwrap_or(0.0),
                    added: None,
                    media_kind: dict
                        .objectForKey(&k_mk)
                        .and_then(|o| obj_to_u32(&o))
                        .unwrap_or(0),
                    location: None,
                };
                if let Some(track) = map_extra_playlist_song(row, cs) {
                    index
                        .playlist_by_song_pid
                        .entry(pid.clone())
                        .or_insert_with(|| pl_norm_pid.clone());
                    extra_order.push(pid.clone());
                    extra_by_pid.insert(pid.clone(), track);
                    mapped_tracks.push(format!("{APPLE_PREFIX}{pid}"));
                } else {
                    unplayable_pids.insert(pid);
                    total_unmatched += 1;
                }
            }

            if !mapped_tracks.is_empty() {
                playlists.push(ApplePlaylist {
                    id: pl_id,
                    name: pl_name,
                    smart,
                    tracks: mapped_tracks,
                });
            }
        }

        let songs = extra_order
            .into_iter()
            .filter_map(|pid| extra_by_pid.remove(&pid))
            .collect();
        Ok((ApplePlaylistsResult { playlists, songs }, total_unmatched))
    }

    fn set_track_favorite(
        sb_app: &AnyObject,
        persistent_id: &str,
        on: bool,
        index: &mut Option<LibraryIndex>,
        on_yield: &mut dyn FnMut() -> bool,
    ) -> Result<(), BridgeErr> {
        let track = find_track(sb_app, persistent_id, index, on_yield)?;
        let _: () = unsafe { msg_send![&*track, setFavorited: Bool::new(on)] };
        check_last_error(sb_app)
    }

    fn read_favorites(
        sb_app: &AnyObject,
        local_folders: &[PathBuf],
        on_yield: &mut dyn FnMut(),
    ) -> Result<Vec<String>, BridgeErr> {
        let lib_pl = library_playlist(sb_app)?;
        on_yield();
        let tracks: Option<Retained<AnyObject>> = unsafe { msg_send![&*lib_pl, tracks] };
        let Some(tracks) = tracks else {
            check_last_error(sb_app)?;
            return Ok(Vec::new());
        };
        let Some(ids) = bulk_column(&tracks, sel!(persistentID)) else {
            check_last_error(sb_app)?;
            return Ok(Vec::new());
        };
        on_yield();
        let favs = aligned_column(&tracks, &ids, sel!(favorited), "databaseID", on_yield);
        let media_kinds = aligned_column(&tracks, &ids, sel!(mediaKind), "databaseID", on_yield);
        let folders = music_folders(local_folders);
        let locations = if !folders.is_empty() {
            let locs = file_track_locations(&lib_pl, on_yield);
            on_yield();
            locs
        } else {
            HashMap::new()
        };

        let mut out = Vec::new();
        for i in 0..ids.count() {
            if !favs[i].as_deref().is_some_and(obj_to_bool) {
                continue;
            }
            if let Some(mk) = media_kinds[i].as_deref().and_then(obj_to_u32) {
                if mk != MEDIA_KIND_SONG {
                    continue;
                }
            }
            let Some(pid) = obj_to_string(&ids.objectAtIndex(i)) else {
                continue;
            };
            let Some(norm) = normalize_persistent_id(&pid) else {
                continue;
            };
            if let Some(loc) = locations.get(&norm) {
                if resolve_inside_folder(Path::new(loc), &folders).is_some() {
                    continue;
                }
            }
            out.push(format!("{APPLE_PREFIX}{norm}"));
        }
        Ok(out)
    }

    fn find_by_persistent_id(
        sb_app: &AnyObject,
        collection: &AnyObject,
        persistent_id: &str,
    ) -> Result<Option<Retained<AnyObject>>, BridgeErr> {
        let format = NSString::from_str("persistentID == %@");
        let id_ns = NSString::from_str(persistent_id);
        let id_obj: &AnyObject = id_ns.as_ref();
        let args = NSArray::from_slice(&[id_obj]);
        let pred = unsafe {
            NSPredicate::predicateWithFormat_argumentArray(&format, Some(&args))
        };
        let matched: Option<Retained<NSArray<AnyObject>>> =
            unsafe { msg_send![collection, filteredArrayUsingPredicate: &*pred] };
        let Some(matched) = matched else {
            check_last_error(sb_app)?;
            return Ok(None);
        };
        if matched.count() == 0 {
            check_last_error(sb_app)?;
            return Ok(None);
        }
        Ok(Some(matched.objectAtIndex(0)))
    }

    fn find_track_in_playlist(
        sb_app: &AnyObject,
        pl: &AnyObject,
        persistent_id: &str,
    ) -> Result<Option<Retained<AnyObject>>, BridgeErr> {
        let tracks: Option<Retained<AnyObject>> = unsafe { msg_send![pl, tracks] };
        let Some(tracks) = tracks else {
            check_last_error(sb_app)?;
            return Ok(None);
        };
        find_by_persistent_id(sb_app, &tracks, persistent_id)
    }

    /// Finds a track by persistent ID: looks in the library first, then in the indexed playlist
    /// that holds it, and finally scans visible user playlists (for restored sessions right after
    /// restart before `apple_playlists` has built the index). Calls `on_yield` between steps and
    /// playlists; returning `true` cancels the scan (e.g. a newer `Play` or `Stop` arrived).
    fn find_track(
        sb_app: &AnyObject,
        persistent_id: &str,
        index: &mut Option<LibraryIndex>,
        on_yield: &mut dyn FnMut() -> bool,
    ) -> Result<Retained<AnyObject>, BridgeErr> {
        let lib_pl = library_playlist(sb_app)?;
        if let Some(found) = find_track_in_playlist(sb_app, &lib_pl, persistent_id)? {
            return Ok(found);
        }
        if on_yield() {
            return Err(BridgeErr::Cancelled);
        }

        let src = library_source(sb_app)?;
        let user_pls: Option<Retained<NSArray<AnyObject>>> =
            unsafe { msg_send![&*src, userPlaylists] };
        let Some(user_pls) = user_pls else {
            check_last_error(sb_app)?;
            return Err(BridgeErr::NotFound(
                "This Apple Music song was not found in your library or playlists.".into(),
            ));
        };
        let user_pls_obj: &AnyObject = user_pls.as_ref();

        // Fast path: jump straight to the playlist remembered in the index.
        if let Some(pl_pid) = index
            .as_ref()
            .and_then(|idx| idx.playlist_by_song_pid.get(persistent_id))
            .cloned()
        {
            if let Some(pl) = find_by_persistent_id(sb_app, user_pls_obj, &pl_pid)? {
                if let Some(found) = find_track_in_playlist(sb_app, &pl, persistent_id)? {
                    return Ok(found);
                }
            }
            if on_yield() {
                return Err(BridgeErr::Cancelled);
            }
        }

        // Cold-start fallback (restored session before playlist index is built): scan visible user playlists.
        let Some(ids) = bulk_column(user_pls_obj, sel!(persistentID)) else {
            return Err(BridgeErr::NotFound(
                "This Apple Music song was not found in your library or playlists.".into(),
            ));
        };
        let mut cancelled = on_yield();
        let mut step = || cancelled |= on_yield();
        let special_kinds = aligned_column(user_pls_obj, &ids, sel!(specialKind), "index", &mut step);
        let visibles = aligned_column(user_pls_obj, &ids, sel!(visible), "index", &mut step);
        if cancelled {
            return Err(BridgeErr::Cancelled);
        }
        let count = ids.count();
        for i in 0..count {
            if on_yield() {
                return Err(BridgeErr::Cancelled);
            }
            let sk = special_kinds.get(i).and_then(|o| obj_to_u32(o.as_deref()?)).unwrap_or(0);
            let vis = visibles.get(i).and_then(Option::as_deref).is_some_and(obj_to_bool);
            if sk != SPECIAL_KIND_NONE || !vis {
                continue;
            }
            let pl = user_pls.objectAtIndex(i);
            if let Some(found) = find_track_in_playlist(sb_app, &pl, persistent_id)? {
                if let Some(pl_pid) = obj_to_string(&ids.objectAtIndex(i))
                    .and_then(|s| normalize_persistent_id(&s))
                {
                    let idx = index.get_or_insert_with(LibraryIndex::default);
                    idx.playlist_by_song_pid
                        .insert(persistent_id.to_owned(), pl_pid);
                }
                return Ok(found);
            }
        }

        Err(BridgeErr::NotFound(
            "This Apple Music song was not found in your library or playlists.".into(),
        ))
    }

    /// For covers only: the tracks of one playlist and the place of each song in it, so that Music
    /// does not search the whole playlist again for each cover in a list.
    struct CoverPlaylist {
        tracks: Retained<NSArray<AnyObject>>,
        at: HashMap<String, usize>,
    }

    impl CoverPlaylist {
        /// Stands for the library itself, in place of a playlist's id.
        const LIBRARY: &str = "";

        fn read(sb_app: &AnyObject, pid: &str) -> Option<Self> {
            let pl = if pid == Self::LIBRARY {
                library_playlist(sb_app).ok()?
            } else {
                let src = library_source(sb_app).ok()?;
                let user: Option<Retained<NSArray<AnyObject>>> = unsafe { msg_send![&*src, userPlaylists] };
                let user = user?;
                find_by_persistent_id(sb_app, user.as_ref(), pid).ok()??
            };
            let tracks: Option<Retained<NSArray<AnyObject>>> = unsafe { msg_send![&*pl, tracks] };
            let tracks = tracks?;
            let ids = bulk_column(&tracks, sel!(persistentID))?;
            let at = (0..ids.count())
                .filter_map(|i| Some((normalize_persistent_id(&obj_to_string(&ids.objectAtIndex(i))?)?, i)))
                .collect();
            // the library's "track N" is not the Nth of the bulk ids; its `get` list is, in one request
            let tracks = if pid == Self::LIBRARY {
                let list: Option<Retained<NSArray<AnyObject>>> = unsafe { msg_send![&*tracks, get] };
                // a real array, which throws past its end: the library may have changed in between
                list.filter(|l| l.count() == ids.count())?
            } else {
                tracks
            };
            Some(Self { tracks, at })
        }

        /// `None` when the playlist has changed since it was read.
        fn track(&self, song: &str) -> Option<Retained<AnyObject>> {
            // no check against the count: that asks Music again. Past the end, the id reads as nil
            let track = self.tracks.objectAtIndex(*self.at.get(song)?);
            let id: Option<Retained<AnyObject>> = unsafe { msg_send![&*track, persistentID] };
            let id = id?;
            (normalize_persistent_id(&obj_to_string(&id)?)? == song).then_some(track)
        }
    }

    /// The song by its place in the library, or in the playlist that the index names.
    fn cover_track(
        sb_app: &AnyObject,
        song: &str,
        index: Option<&LibraryIndex>,
        playlists: &mut HashMap<String, CoverPlaylist>,
    ) -> Option<Retained<AnyObject>> {
        let index = index?;
        let pid = match index.playlist_by_song_pid.get(song) {
            Some(pid) => pid.as_str(),
            None if index.apple_song_ids.contains(song) => CoverPlaylist::LIBRARY,
            None => return None,
        };
        if !playlists.contains_key(pid) {
            playlists.insert(pid.to_owned(), CoverPlaylist::read(sb_app, pid)?);
        }
        let track = playlists[pid].track(song);
        if track.is_none() {
            playlists.remove(pid);
        }
        track
    }

    fn read_cover_bytes(
        sb_app: &AnyObject,
        persistent_id: &str,
        index: &mut Option<LibraryIndex>,
        playlists: &mut HashMap<String, CoverPlaylist>,
        on_yield: &mut dyn FnMut() -> bool,
    ) -> Option<Vec<u8>> {
        let track = match cover_track(sb_app, persistent_id, index.as_ref(), playlists) {
            Some(track) => track,
            None => find_track(sb_app, persistent_id, index, on_yield).ok()?,
        };
        let artworks: Option<Retained<NSArray<AnyObject>>> = unsafe { msg_send![&*track, artworks] };
        // no `count` first, which is one more request: with no artwork, the reads below give nothing
        let art = artworks?.objectAtIndex(0);

        // Try rawData first (NSData or NSAppleEventDescriptor containing JPEG/PNG directly). Other
        // formats go through the fallback, which makes a JPEG.
        let known = |b: &[u8]| b.starts_with(&[0xFF, 0xD8]) || b.starts_with(&[0x89, b'P', b'N', b'G']);
        let raw: Option<Retained<AnyObject>> = unsafe { msg_send![&*art, rawData] };
        // Music gives only a reference here, until it is asked for the value
        let raw = raw.and_then(|r| {
            let reference: Bool = unsafe { msg_send![&*r, respondsToSelector: sel!(get)] };
            if reference.as_bool() { unsafe { msg_send![&*r, get] } } else { Some(r) }
        });
        if let Some(raw) = raw {
            let is_data: Bool = unsafe { msg_send![&*raw, isKindOfClass: NSData::class()] };
            if is_data.as_bool() {
                let data = unsafe { &*(Retained::as_ptr(&raw) as *const NSData) };
                let bytes = data.to_vec();
                if known(&bytes) {
                    return Some(bytes);
                }
            }
            if let Some(aed_cls) = AnyClass::get(c"NSAppleEventDescriptor") {
                let is_aed: Bool = unsafe { msg_send![&*raw, isKindOfClass: aed_cls] };
                if is_aed.as_bool() {
                    let data: Option<Retained<NSData>> = unsafe { msg_send![&*raw, data] };
                    if let Some(data) = data {
                        let bytes = data.to_vec();
                        if known(&bytes) {
                            return Some(bytes);
                        }
                    }
                }
            }
        }

        // Fallback: NSImage -> TIFFRepresentation -> NSBitmapImageRep -> JPEG.
        let img: Option<Retained<AnyObject>> = unsafe { msg_send![&*art, data] };
        let img = img?;
        let is_img: Bool = unsafe { msg_send![&*img, isKindOfClass: NSImage::class()] };
        if !is_img.as_bool() {
            return None;
        }
        let ns_img = unsafe { &*(Retained::as_ptr(&img) as *const NSImage) };
        let tiff = ns_img.TIFFRepresentation()?;
        let rep = NSBitmapImageRep::imageRepWithData(&tiff)?;
        let props: Retained<NSDictionary<NSString, AnyObject>> = NSDictionary::new();
        let jpeg = unsafe {
            rep.representationUsingType_properties(NSBitmapImageFileType::JPEG, &props)
        }?;
        let bytes = jpeg.to_vec();
        (!bytes.is_empty()).then_some(bytes)
    }

    fn poll_music_state(sb_app: &AnyObject) -> (Option<String>, MusicPlayerState, f64, f64) {
        let code: u32 = unsafe { msg_send![sb_app, playerState] };
        let state = MusicPlayerState::from_four_cc(code);
        if state == MusicPlayerState::Stopped {
            return (None, state, 0.0, 0.0);
        }
        let pos: f64 = unsafe { msg_send![sb_app, playerPosition] };
        let current: Option<Retained<AnyObject>> = unsafe { msg_send![sb_app, currentTrack] };
        let (pid, dur) = match current {
            Some(tr) => {
                let p: Option<Retained<AnyObject>> = unsafe { msg_send![&*tr, persistentID] };
                let d: f64 = unsafe { msg_send![&*tr, duration] };
                (p.and_then(|o| obj_to_string(&o)), d)
            }
            None => (None, 0.0),
        };
        (pid, state, pos, dur)
    }

    fn parse_notification(notif: &NSNotification, now_ms: u64) -> Option<PlayerInfoNotification> {
        let info = notif.userInfo()?;
        let state_key = NSString::from_str("Player State");
        let state_obj = info.objectForKey(&state_key)?;
        let state_str = obj_to_string(&state_obj)?;
        let state = MusicPlayerState::from_notification_str(&state_str);

        let pid_key = NSString::from_str("PersistentID");
        let persistent_id = info
            .objectForKey(&pid_key)
            .and_then(|o| extract_persistent_id_obj(&o));

        let total_key = NSString::from_str("Total Time");
        let total_time_secs = info
            .objectForKey(&total_key)
            .and_then(|o| obj_to_f64(&o))
            .map(|ms| ms / 1000.0);

        Some(PlayerInfoNotification {
            state,
            persistent_id,
            total_time_secs,
            now_ms,
        })
    }

    fn msg_is_transport(msg: &WorkerMsg) -> bool {
        match msg {
            WorkerMsg::Cmd(cmd) => cmd.is_transport(),
            WorkerMsg::Notification(_) | WorkerMsg::Terminated => true,
        }
    }

    struct Worker<F> {
        emit: F,
        rx: Receiver<WorkerMsg>,
        queue: PriorityQueue<WorkerMsg>,
        disconnected: bool,
        in_play: bool,
        sm: AppleStateMachine,
        sb_app: Option<Retained<AnyObject>>,
        library_index: Option<LibraryIndex>,
        cover_playlists: HashMap<String, CoverPlaylist>,
        epoch: Instant,
        launched_at: Option<Instant>,
        hid_on_launch: bool,
        last_poll: Instant,
        last_vol_write: Option<Instant>,
        pending_vol: Option<f32>,
        start_seek_mute: StartSeekMute,
    }

    impl<F: Fn(SmEvent)> Worker<F> {
        fn new(emit: F, rx: Receiver<WorkerMsg>) -> Self {
            let now = Instant::now();
            Self {
                emit,
                rx,
                queue: PriorityQueue::default(),
                disconnected: false,
                in_play: false,
                sm: AppleStateMachine::new(),
                sb_app: None,
                library_index: None,
                cover_playlists: HashMap::new(),
                epoch: now,
                launched_at: None,
                hid_on_launch: false,
                last_poll: now,
                last_vol_write: None,
                pending_vol: None,
                start_seek_mute: StartSeekMute::default(),
            }
        }

        /// Drains all waiting channel messages into the priority queue (transport ahead of bulk).
        fn drain_incoming(&mut self) {
            loop {
                match self.rx.try_recv() {
                    Ok(msg) => {
                        let high = msg_is_transport(&msg);
                        self.queue.push(msg, high);
                    }
                    Err(mpsc::TryRecvError::Empty) => break,
                    Err(mpsc::TryRecvError::Disconnected) => {
                        self.disconnected = true;
                        break;
                    }
                }
            }
        }

        /// Immediately services any waiting transport commands or notifications between bulk calls.
        /// Never re-enters transport execution while already inside `handle_play`.
        fn service_pending_transport(&mut self) {
            self.drain_incoming();
            if self.in_play {
                return;
            }
            while let Some(msg) = self.queue.pop_transport() {
                self.handle_msg(msg);
                self.drain_incoming();
            }
        }

        /// Used inside `handle_play` (launch wait, settle wait, and playlist scan): drains waiting
        /// messages and returns `true` if a newer `Play`, current/newer `Stop`, or `Shutdown` has
        /// arrived, so the older `Play` aborts immediately without re-entering `Play` inside `Play`.
        fn check_play_preempted(&mut self, gen: u64) -> bool {
            self.drain_incoming();
            self.queue
                .any_transport(|m| matches!(m, WorkerMsg::Cmd(cmd) if supersedes_play(cmd, gen)))
        }

        fn handle_msg(&mut self, msg: WorkerMsg) {
            match msg {
                WorkerMsg::Cmd(cmd) => self.handle_cmd(cmd),
                WorkerMsg::Notification(n) => {
                    self.dispatch(SmInput::Notification(n));
                    self.apply_pending_start_seek();
                }
                WorkerMsg::Terminated => {
                    // another Music process can end while this one plays on; the poll sees a real quit
                    if is_music_running() {
                        return;
                    }
                    self.sb_app = None;
                    self.cover_playlists.clear();
                    self.launched_at = None;
                    self.hid_on_launch = false;
                    self.start_seek_mute.on_music_terminated();
                    self.dispatch(SmInput::MusicTerminated);
                }
            }
        }

        fn now_ms(&self) -> u64 {
            self.epoch.elapsed().as_millis() as u64
        }

        fn dispatch(&mut self, input: SmInput) {
            for ev in self.sm.handle(input) {
                (self.emit)(ev);
            }
        }

        /// Sleeps for `total` in 50 ms slices, yielding to transport (or aborting a superseded
        /// `Play(gen)`) between slices.
        fn sleep_yielding(&mut self, total: Duration, play_gen: Option<u64>) -> Result<(), BridgeErr> {
            let deadline = Instant::now() + total;
            while Instant::now() < deadline {
                if let Some(gen) = play_gen {
                    if self.check_play_preempted(gen) {
                        return Err(BridgeErr::Cancelled);
                    }
                } else {
                    self.service_pending_transport();
                }
                let rem = deadline.saturating_duration_since(Instant::now());
                std::thread::sleep(rem.min(Duration::from_millis(50)));
            }
            if let Some(gen) = play_gen {
                if self.check_play_preempted(gen) {
                    return Err(BridgeErr::Cancelled);
                }
            }
            Ok(())
        }

        /// Ensures Music is installed, running (launched hidden if needed), and authorized
        /// (`askUserIfNeeded = true` on this worker thread, never on the main thread).
        /// `play_gen = Some(gen)` runs the 2 s post-launch settle and aborts without re-entry if
        /// a newer `Play`, `Stop`, or `Shutdown` arrives; `None` services waiting transport.
        fn ensure_ready(&mut self, play_gen: Option<u64>) -> Result<Retained<AnyObject>, BridgeErr> {
            let we_launched = {
                let mut yield_fn = || match play_gen {
                    Some(gen) => self.check_play_preempted(gen),
                    None => {
                        self.service_pending_transport();
                        false
                    }
                };
                launch_music_hidden(&mut yield_fn)?
            };
            if we_launched {
                self.launched_at = Some(Instant::now());
                self.hid_on_launch = false;
                self.sb_app = None;
                self.cover_playlists.clear();
            }

            let mut perm = determine_permission(true);
            if perm == ERR_PROC_NOT_FOUND {
                // Music just started and hasn't registered its Mach port yet.
                self.sleep_yielding(Duration::from_millis(400), play_gen)?;
                perm = determine_permission(true);
            }
            if perm == ERR_AE_EVENT_NOT_PERMITTED {
                return Err(BridgeErr::PermissionDenied);
            }
            if perm != 0 {
                return Err(BridgeErr::Other(format!(
                    "{PERMISSION_DENIED_MESSAGE} (error {perm})"
                )));
            }

            let app = match &self.sb_app {
                Some(a) => a.clone(),
                None => {
                    let a = sb_application()?;
                    self.sb_app = Some(a.clone());
                    a
                }
            };

            if self.launched_at.is_some() && !self.hid_on_launch {
                hide_music_windows(&app);
                self.hid_on_launch = true;
            }

            self.flush_deferred_volume_restore();

            if play_gen.is_some() {
                if let Some(launched) = self.launched_at {
                    let elapsed = launched.elapsed();
                    if elapsed < LAUNCH_SETTLE {
                        self.sleep_yielding(LAUNCH_SETTLE - elapsed, play_gen)?;
                    }
                    // Hide once more in case Music opened a window during startup.
                    hide_music_windows(&app);
                    self.launched_at = None;
                }
            }

            Ok(app)
        }

        fn write_volume_now(&mut self, vol: f32) {
            if !is_music_running() {
                return;
            }
            if let Some(app) = &self.sb_app {
                let pct = (vol.clamp(0.0, 1.0) * 100.0).round() as isize;
                let _: () = unsafe { msg_send![&**app, setSoundVolume: pct] };
                self.last_vol_write = Some(Instant::now());
                self.pending_vol = None;
            }
        }

        fn read_music_volume(app: &AnyObject, fallback: f32) -> f32 {
            let pct: isize = unsafe { msg_send![app, soundVolume] };
            if (0..=100).contains(&pct) {
                pct as f32 / 100.0
            } else {
                fallback.clamp(0.0, 1.0)
            }
        }

        /// If Music previously quit during a `start_at` mute and is now running, writes the saved
        /// volume back without ever launching Music or prompting for permission.
        fn flush_deferred_volume_restore(&mut self) {
            if !self.start_seek_mute.has_deferred_restore()
                || !is_music_running()
                || determine_permission(false) != 0
            {
                return;
            }
            if self.sb_app.is_none() {
                if let Ok(a) = sb_application() {
                    self.sb_app = Some(a);
                }
            }
            if self.sb_app.is_some() {
                if let Some(vol) = self.start_seek_mute.take_deferred_restore() {
                    self.write_volume_now(vol);
                }
            }
        }

        fn schedule_volume(&mut self, vol: f32) {
            let clamped = vol.clamp(0.0, 1.0);
            if self.start_seek_mute.update_volume(clamped) {
                return;
            }
            let can_write_now = self
                .last_vol_write
                .is_none_or(|t| t.elapsed() >= VOLUME_MIN_INTERVAL);
            if can_write_now {
                self.write_volume_now(clamped);
            } else {
                // Last one wins once the 200 ms window passes.
                self.pending_vol = Some(clamped);
            }
        }

        fn restore_muted_volume(&mut self) {
            if let Some(vol) = self.start_seek_mute.cancel() {
                self.write_volume_now(vol);
            }
        }

        fn flush_volume_if_due(&mut self) {
            if self.start_seek_mute.is_muted() {
                return;
            }
            if let Some(vol) = self.pending_vol {
                if self
                    .last_vol_write
                    .is_none_or(|t| t.elapsed() >= VOLUME_MIN_INTERVAL)
                {
                    self.write_volume_now(vol);
                }
            }
        }

        fn handle_play(&mut self, gen: u64, path: String, start_at: f64, volume: f32) {
            self.in_play = true;
            self.handle_play_inner(gen, path, start_at, volume);
            self.in_play = false;
        }

        fn handle_play_inner(&mut self, gen: u64, path: String, start_at: f64, volume: f32) {
            self.restore_muted_volume();
            let now_ms = self.now_ms();
            let Some(pid) = parse_apple_id(&path) else {
                self.dispatch(SmInput::CmdPlay {
                    gen,
                    path: path.clone(),
                    persistent_id: String::new(),
                    start_at: 0.0,
                    duration: 0.0,
                    now_ms,
                });
                self.dispatch(SmInput::PlayFailed {
                    gen,
                    path,
                    message: "Invalid Apple Music track identifier.".into(),
                    fatal: false,
                });
                return;
            };

            self.dispatch(SmInput::CmdPlay {
                gen,
                path: path.clone(),
                persistent_id: pid.clone(),
                start_at,
                duration: 0.0,
                now_ms,
            });

            let app = match self.ensure_ready(Some(gen)) {
                Ok(a) => a,
                Err(BridgeErr::Cancelled) => {
                    self.restore_muted_volume();
                    return;
                }
                Err(e) => {
                    self.dispatch(SmInput::PlayFailed {
                        gen,
                        path,
                        message: e.message(),
                        fatal: e.is_fatal(),
                    });
                    return;
                }
            };

            let mut idx_opt = self.library_index.take();
            let found = {
                let mut check = || self.check_play_preempted(gen);
                find_track(&app, &pid, &mut idx_opt, &mut check)
            };
            self.library_index = idx_opt;
            let track = match found {
                Ok(t) => t,
                Err(BridgeErr::Cancelled) => {
                    self.restore_muted_volume();
                    return;
                }
                Err(e) => {
                    self.dispatch(SmInput::PlayFailed {
                        gen,
                        path,
                        message: e.message(),
                        fatal: e.is_fatal(),
                    });
                    return;
                }
            };

            if self.check_play_preempted(gen) {
                self.restore_muted_volume();
                return;
            }

            let cloud_status: u32 = unsafe { msg_send![&*track, cloudStatus] };
            if !is_playable_cloud_status(cloud_status) {
                self.dispatch(SmInput::PlayFailed {
                    gen,
                    path,
                    message: "This Apple Music song is no longer available in your library.".into(),
                    fatal: false,
                });
                return;
            }

            let dur: f64 = unsafe { msg_send![&*track, duration] };
            let pre_mute_vol = Self::read_music_volume(&app, volume);
            if self.start_seek_mute.arm(gen, start_at, volume, pre_mute_vol) {
                // Mute briefly so the start of the track isn't heard before seeking to start_at.
                self.write_volume_now(0.0);
            } else {
                self.schedule_volume(volume);
            }
            let _: () = unsafe { msg_send![&*track, playOnce: Bool::YES] };
            if let Err(e) = check_last_error(&app) {
                self.restore_muted_volume();
                self.dispatch(SmInput::PlayFailed {
                    gen,
                    path,
                    message: e.message(),
                    fatal: e.is_fatal(),
                });
                return;
            }

            self.last_poll = Instant::now();
            self.dispatch(SmInput::PlayStarted { gen, duration: dur });
        }

        fn apply_pending_start_seek(&mut self) {
            if !self.start_seek_mute.is_muted() {
                return;
            }
            if !self.sm.has_active() {
                self.restore_muted_volume();
                return;
            }
            if self.sm.unconfirmed_started_at().is_none() {
                let gen = self.sm.active_gen();
                if let Some((target, restore_vol)) = self.start_seek_mute.take_ready(gen) {
                    if let Some(app) = &self.sb_app {
                        let _: () = unsafe { msg_send![&**app, setPlayerPosition: target] };
                    }
                    self.write_volume_now(restore_vol);
                } else {
                    self.restore_muted_volume();
                }
            }
        }

        fn handle_cmd(&mut self, cmd: Cmd) {
            autoreleasepool(|_| {
                if !matches!(cmd, Cmd::Shutdown(_)) {
                    self.flush_deferred_volume_restore();
                }
                match cmd {
                Cmd::Status(reply) => {
                    let _ = reply.send(query_status());
                }
                Cmd::Library {
                    local_folders,
                    reply,
                } => {
                    let res = self
                        .ensure_ready(None)
                        .and_then(|app| {
                            let mut yield_fn = || self.service_pending_transport();
                            read_library(&app, &local_folders, &mut yield_fn)
                        })
                        .map(|(tracks, mut idx)| {
                            // Preserve remembered playlist locations until the next playlist refresh.
                            if let Some(prev) = self.library_index.as_ref() {
                                idx.playlist_by_song_pid = prev.playlist_by_song_pid.clone();
                            }
                            self.library_index = Some(idx);
                            tracks
                        })
                        .map_err(|e| e.message());
                    let _ = reply.send(res);
                }
                Cmd::Favorites {
                    local_folders,
                    reply,
                } => {
                    let res = self
                        .ensure_ready(None)
                        .and_then(|app| {
                            let mut yield_fn = || self.service_pending_transport();
                            read_favorites(&app, &local_folders, &mut yield_fn)
                        })
                        .map_err(|e| e.message());
                    let _ = reply.send(res);
                }
                Cmd::Playlists {
                    local_folders,
                    reply,
                } => {
                    let res = self
                        .ensure_ready(None)
                        .and_then(|app| {
                            let use_cached = self
                                .library_index
                                .as_ref()
                                .is_some_and(|idx| idx.local_folders == local_folders);
                            let mut idx = if use_cached {
                                self.library_index.clone().unwrap()
                            } else {
                                let mut yield_fn = || self.service_pending_transport();
                                read_library_index(&app, &local_folders, &mut yield_fn)?
                            };
                            idx.playlist_by_song_pid.clear();
                            let mut yield_fn = || self.service_pending_transport();
                            let out = read_playlists(&app, &mut idx, &mut yield_fn)?;
                            self.library_index = Some(idx);
                            Ok(out)
                        })
                        .map_err(|e| e.message());
                    let _ = reply.send(res);
                }
                Cmd::SetFavorite { path, on, reply } => {
                    let res = match validate_favorite_path(&path) {
                        Ok(pid) => self
                            .ensure_ready(None)
                            .and_then(|app| {
                                let mut idx_opt = self.library_index.take();
                                let mut yield_fn = || {
                                    self.service_pending_transport();
                                    false
                                };
                                let r = set_track_favorite(&app, &pid, on, &mut idx_opt, &mut yield_fn);
                                self.library_index = idx_opt;
                                r
                            })
                            .map_err(|e| e.message()),
                        Err(msg) => Err(msg),
                    };
                    let _ = reply.send(res);
                }
                Cmd::CoverArt { path, reply } => {
                    let bytes = parse_apple_id(&path).and_then(|pid| {
                        // Never pop a permission dialog or start Music just for cover art.
                        if !is_music_running() || determine_permission(false) != 0 {
                            return None;
                        }
                        let app = match &self.sb_app {
                            Some(a) => a.clone(),
                            None => {
                                let a = sb_application().ok()?;
                                self.sb_app = Some(a.clone());
                                a
                            }
                        };
                        let mut idx_opt = self.library_index.take();
                        let mut playlists = std::mem::take(&mut self.cover_playlists);
                        let mut yield_fn = || {
                            self.service_pending_transport();
                            false
                        };
                        let out = read_cover_bytes(&app, &pid, &mut idx_opt, &mut playlists, &mut yield_fn);
                        self.library_index = idx_opt;
                        self.cover_playlists = playlists;
                        out
                    });
                    let _ = reply.send(bytes);
                }
                Cmd::Play {
                    gen,
                    path,
                    start_at,
                    volume,
                } => {
                    if !self.sm.is_older_than_active(gen) {
                        self.handle_play(gen, path, start_at, volume);
                    }
                }
                Cmd::Pause { gen } => {
                    if gen == self.sm.active_gen() && self.sm.has_active() {
                        if is_music_running() {
                            if let Some(app) = &self.sb_app {
                                let _: () = unsafe { msg_send![&**app, pause] };
                            }
                        }
                        self.restore_muted_volume();
                        self.dispatch(SmInput::CmdPause { gen });
                    }
                }
                Cmd::Resume { gen, volume } => {
                    if gen == self.sm.active_gen() && self.sm.has_active() {
                        if !is_music_running() {
                            // Music quit while paused: fall through to detached re-play if available.
                            self.dispatch(SmInput::MusicTerminated);
                        } else if let Some(app) = &self.sb_app {
                            // Design doc: resume is `play` with no track (`playOnce:YES` on app).
                            let _: () = unsafe { msg_send![&**app, playOnce: Bool::YES] };
                            self.last_poll = Instant::now();
                            self.dispatch(SmInput::CmdResume { gen });
                            return;
                        }
                    }
                    if let Some((path, last_pos)) = self.sm.take_detached() {
                        self.handle_play(gen, path, last_pos, volume);
                    }
                }
                Cmd::Stop { gen, ack } => {
                    if self.sm.is_older_than_active(gen) {
                        // Stale Stop (a newer Play already took over): leave Music and state alone,
                        // but still wake the waiting local-handoff thread.
                        if let Some(tx) = ack {
                            let _ = tx.send(());
                        }
                        return;
                    }
                    let had_active = self.sm.has_active();
                    self.dispatch(SmInput::CmdStop { gen });
                    if had_active && is_music_running() {
                        if let Some(app) = &self.sb_app {
                            let _: () = unsafe { msg_send![&**app, stop] };
                        }
                    }
                    self.restore_muted_volume();
                    if let Some(tx) = ack {
                        let _ = tx.send(());
                    }
                }
                Cmd::Seek { gen, secs } => {
                    if gen == self.sm.active_gen() && self.sm.has_active() {
                        if is_music_running() {
                            if let Some(app) = &self.sb_app {
                                let target = secs.max(0.0);
                                let _: () = unsafe { msg_send![&**app, setPlayerPosition: target] };
                            }
                        }
                        self.dispatch(SmInput::CmdSeek { gen, secs });
                    }
                }
                Cmd::Volume { vol } => {
                    self.schedule_volume(vol);
                }
                Cmd::Shutdown(reply) => {
                    // Quit pauses Plinth's own song and undoes a `start_at` mute. Never launches Music.
                    let active = self.sm.active_persistent_id().map(str::to_owned);
                    let muted = self.start_seek_mute.is_muted() || self.start_seek_mute.has_deferred_restore();
                    if (active.is_some() || muted) && is_music_running() && determine_permission(false) == 0 {
                        if self.sb_app.is_none() {
                            if let Ok(a) = sb_application() {
                                self.sb_app = Some(a);
                            }
                        }
                        if let Some(app) = self.sb_app.clone() {
                            // The owner may have picked another song since the last poll: ask Music.
                            if active.is_some() && pauses_on_quit(active.as_deref(), poll_music_state(&app).0.as_deref()) {
                                let _: () = unsafe { msg_send![&*app, pause] };
                            }
                            if let Some(vol) = self.start_seek_mute.cancel() {
                                self.write_volume_now(vol);
                            }
                        }
                    }
                    let _ = reply.send(());
                }
            }});
        }

        fn tick(&mut self) {
            autoreleasepool(|_| {
                self.flush_volume_if_due();

                if let Some((gen, started_at)) = self.sm.unconfirmed_started_at() {
                    if self.now_ms().saturating_sub(started_at) >= STARTUP_TIMEOUT.as_millis() as u64 {
                        if is_music_running() {
                            if let (Some(app), Some(expected_pid)) = (
                                self.sb_app.clone(),
                                self.sm.active_persistent_id().map(str::to_owned),
                            ) {
                                let prev_pid = self.sm.previous_plinth_pid().map(str::to_owned);
                                let (cur_pid, cur_state, _, _) = poll_music_state(&app);
                                if should_stop_music_on_timeout(
                                    &expected_pid,
                                    prev_pid.as_deref(),
                                    cur_pid.as_deref(),
                                    cur_state,
                                ) {
                                    let _: () = unsafe { msg_send![&*app, stop] };
                                }
                            }
                        }
                        self.restore_muted_volume();
                        self.dispatch(SmInput::StartupTimeout { gen });
                        return;
                    }
                }

                if self.sm.should_poll() && self.last_poll.elapsed() >= POLL_INTERVAL {
                    self.last_poll = Instant::now();
                    let running = is_music_running();
                    let (pid, state, pos, dur) = if running {
                        if let Some(app) = &self.sb_app {
                            poll_music_state(app)
                        } else {
                            (None, MusicPlayerState::Other, 0.0, 0.0)
                        }
                    } else {
                        (None, MusicPlayerState::Stopped, 0.0, 0.0)
                    };
                    let now_ms = self.now_ms();
                    self.dispatch(SmInput::PositionPoll {
                        gen: self.sm.active_gen(),
                        persistent_id: pid,
                        state,
                        pos,
                        duration: dur,
                        music_running: running,
                        now_ms,
                    });
                    self.apply_pending_start_seek();
                }
            });
        }

        fn next_wait(&self) -> Duration {
            let poll_elapsed = self.sm.should_poll().then(|| self.last_poll.elapsed());
            let vol_write_elapsed = self
                .pending_vol
                .map(|_| self.last_vol_write.map(|t| t.elapsed()));
            let startup_elapsed = self
                .sm
                .unconfirmed_started_at()
                .map(|(_, started_at)| Duration::from_millis(self.now_ms().saturating_sub(started_at)));
            compute_next_wait(poll_elapsed, vol_write_elapsed, startup_elapsed)
        }
    }

    pub(super) fn spawn_with_emitter<F>(emit: F) -> AppleHandle
    where
        F: Fn(SmEvent) + Send + 'static,
    {
        let (tx, rx) = mpsc::channel::<WorkerMsg>();
        let notif_tx = Arc::new(Mutex::new(Some(tx.clone())));
        let info_tx = Arc::clone(&notif_tx);
        let term_tx = Arc::clone(&notif_tx);

        std::thread::Builder::new()
            .name("plinth-apple-music".into())
            .spawn(move || {
                let mut worker = Worker::new(emit, rx);
                let epoch = worker.epoch;

                // Observe `com.apple.Music.playerInfo` distributed notifications.
                let dist_center = NSDistributedNotificationCenter::defaultCenter();
                let player_info_name = NSString::from_str("com.apple.Music.playerInfo");
                let info_block = RcBlock::new(move |notif: NonNull<NSNotification>| {
                    let notif = unsafe { notif.as_ref() };
                    let now_ms = epoch.elapsed().as_millis() as u64;
                    if let Some(parsed) = parse_notification(notif, now_ms) {
                        if let Ok(guard) = info_tx.lock() {
                            if let Some(sender) = guard.as_ref() {
                                let _ = sender.send(WorkerMsg::Notification(parsed));
                            }
                        }
                    }
                });
                let info_observer = unsafe {
                    dist_center.addObserverForName_object_queue_usingBlock(
                        Some(&player_info_name),
                        None,
                        None,
                        &info_block,
                    )
                };

                // Observe Music.app termination so quitting mid-song is caught immediately.
                let ws_center = NSWorkspace::sharedWorkspace().notificationCenter();
                let term_name = NSString::from_str("NSWorkspaceDidTerminateApplicationNotification");
                let term_block = RcBlock::new(move |notif: NonNull<NSNotification>| {
                    let notif = unsafe { notif.as_ref() };
                    if let Some(info) = notif.userInfo() {
                        let key = NSString::from_str("NSWorkspaceApplicationKey");
                        if let Some(obj) = info.objectForKey(&key) {
                            let is_app: Bool = unsafe {
                                msg_send![&*obj, isKindOfClass: NSRunningApplication::class()]
                            };
                            if is_app.as_bool() {
                                let app = unsafe {
                                    &*(Retained::as_ptr(&obj) as *const NSRunningApplication)
                                };
                                if app
                                    .bundleIdentifier()
                                    .is_some_and(|b| b.to_string() == MUSIC_BUNDLE_ID)
                                {
                                    if let Ok(guard) = term_tx.lock() {
                                        if let Some(sender) = guard.as_ref() {
                                            let _ = sender.send(WorkerMsg::Terminated);
                                        }
                                    }
                                }
                            }
                        }
                    }
                });
                let term_observer = unsafe {
                    ws_center.addObserverForName_object_queue_usingBlock(
                        Some(&term_name),
                        None,
                        None,
                        &term_block,
                    )
                };

                loop {
                    worker.drain_incoming();
                    while let Some(msg) = worker.queue.pop_next() {
                        worker.handle_msg(msg);
                        worker.drain_incoming();
                    }
                    if worker.disconnected && worker.queue.is_empty() {
                        unsafe {
                            dist_center.removeObserver(&*(Retained::as_ptr(&info_observer) as *const AnyObject));
                            ws_center.removeObserver(&*(Retained::as_ptr(&term_observer) as *const AnyObject));
                        }
                        return;
                    }

                    worker.tick();

                    let wait = worker.next_wait();
                    match worker.rx.recv_timeout(wait) {
                        Ok(msg) => {
                            let high = msg_is_transport(&msg);
                            worker.queue.push(msg, high);
                        }
                        Err(mpsc::RecvTimeoutError::Timeout) => {}
                        Err(mpsc::RecvTimeoutError::Disconnected) => {
                            worker.disconnected = true;
                        }
                    }
                }
            })
            .expect("failed to spawn Apple Music worker thread");

        AppleHandle {
            inner: Arc::new(HandleDropGuard { tx, notif_tx }),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID_A: &str = "0123456789ABCDEF";
    const ID_B: &str = "FEDCBA9876543210";
    const ID_C: &str = "1122334455667788";

    /// Songs keyed 10, 20, … with the values Music would give: none for the keys in `bare`.
    fn split_source(bare: &[i64], songs: i64) -> (HashMap<String, i64>, usize) {
        let bare = bare.to_vec();
        let mut reads = 0;
        let mut read = |lo: i64, hi: i64| {
            reads += 1;
            let keys: Vec<i64> = (1..=songs).map(|n| n * 10).filter(|k| (lo..=hi).contains(k)).collect();
            let ids = keys.iter().map(|k| format!("id{k}")).collect();
            (ids, keys.into_iter().filter(|k| !bare.contains(k)).collect())
        };
        let mut found = HashMap::new();
        read_aligned(10, songs * 10, &mut read, &mut found);
        (found, reads)
    }

    #[test]
    fn quit_pauses_only_plinths_own_song() {
        assert!(pauses_on_quit(Some("00AB"), Some("00ab")));
        assert!(!pauses_on_quit(Some("00AB"), Some("00CD")), "the owner changed the song");
        assert!(!pauses_on_quit(None, Some("00AB")), "the owner's own music");
        assert!(!pauses_on_quit(Some("00AB"), None), "Music is stopped");
    }

    /// `cargo test --lib live_dates_and_quit -- --ignored --nocapture`: counts dates, then quits mid-song.
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "controls live macOS Music.app"]
    fn live_dates_and_quit() {
        let osa = |script: &str| {
            let out = std::process::Command::new("osascript").args(["-e", script]).output().unwrap();
            String::from_utf8_lossy(&out.stdout).trim().to_owned()
        };
        let state = || osa(r#"tell application "Music" to return player state as text"#);
        assert_ne!(state(), "playing", "the owner is listening");
        let volume = osa(r#"tell application "Music" to return sound volume"#);
        let apple = macos::spawn_with_emitter(|_| {});

        let t = std::time::Instant::now();
        let songs = tauri::async_runtime::block_on(apple.library(Vec::new())).unwrap();
        let dated = songs.iter().filter(|s| s.added > 0).count();
        println!("library: {} songs, {dated} with a date, {} ms", songs.len(), t.elapsed().as_millis());

        let song = songs.iter().find(|s| s.secs > 60.0).unwrap();
        apple.send(Cmd::Play { gen: 1, path: song.path.clone(), start_at: 0.0, volume: 0.1 });
        std::thread::sleep(Duration::from_secs(5));
        let before = state();
        let t = std::time::Instant::now();
        apple.shutdown(Duration::from_millis(500));
        let ms = t.elapsed().as_millis();
        std::thread::sleep(Duration::from_millis(500));
        println!("quit: {before} -> {} in {ms} ms", state());

        // the owner's own music: Plinth has no song, so quit leaves it playing
        let idle = macos::spawn_with_emitter(|_| {});
        osa(r#"tell application "Music" to play"#);
        std::thread::sleep(Duration::from_secs(2));
        idle.shutdown(Duration::from_millis(500));
        println!("owner's music after quit: {}", state());
        osa(r#"tell application "Music" to stop"#);
        osa(&format!(r#"tell application "Music" to set sound volume to {volume}"#));
        println!("restored: {} volume {}", state(), osa(r#"tell application "Music" to return sound volume"#));
    }

    #[test]
    fn a_short_column_is_split_and_never_shifts_a_value() {
        let (found, reads) = split_source(&[370, 380, 9000], 1000);
        assert_eq!(found.len(), 997);
        assert!(found.iter().all(|(id, v)| id == &format!("id{v}")));
        assert!(!found.contains_key("id370") && !found.contains_key("id9000"));
        assert!(reads < 60, "{reads} reads for 3 odd songs in 1000");
    }

    #[test]
    fn a_full_or_empty_column_takes_one_read() {
        assert_eq!(split_source(&[], 500).1, 1);
        let all: Vec<i64> = (1..=500).map(|n| n * 10).collect();
        let (found, reads) = split_source(&all, 500);
        assert!(found.is_empty() && reads == 1);
    }

    #[test]
    fn id_parse_and_format() {
        assert!(is_apple_path("apple:0123456789ABCDEF"));
        assert!(!is_apple_path("/music/song.mp3"));

        assert_eq!(
            format_apple_id(" 0123456789abcdef "),
            Some("apple:0123456789ABCDEF".into())
        );
        assert_eq!(
            parse_apple_id("apple:0123456789abcdef"),
            Some("0123456789ABCDEF".into())
        );
        assert_eq!(
            format_persistent_id_u64(0x0012_3456_789A_BCDE),
            "00123456789ABCDE"
        );

        // Reject wrong length, non-hex, or missing prefix.
        assert_eq!(format_apple_id("012345"), None);
        assert_eq!(format_apple_id("0123456789ABCDEG"), None);
        assert_eq!(parse_apple_id("0123456789ABCDEF"), None);
        assert_eq!(parse_apple_id("apple:not-hex"), None);
        assert_eq!(parse_apple_id("apple:"), None);
    }

    fn one(folder: &str) -> Vec<MusicFolder> {
        music_folders(&[PathBuf::from(folder)])
    }

    #[test]
    fn a_song_in_any_music_folder_is_the_local_file() {
        let dir = std::env::temp_dir().join("plinth_apple_folders_test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("a")).unwrap();
        std::fs::create_dir_all(dir.join("b")).unwrap();
        let song = dir.join("b/song.m4a");
        std::fs::write(&song, b"x").unwrap();
        let folders = music_folders(&[dir.join("a"), dir.join("b")]);
        let row = RawAppleRow {
            persistent_id: "0123456789abcdef".into(),
            title: None,
            artist: None,
            album_artist: None,
            album: None,
            track_no: None,
            disc: None,
            year: None,
            genre: None,
            secs: 1.0,
            added: None,
            media_kind: MEDIA_KIND_SONG,
            location: Some(song.to_string_lossy().into_owned()),
        };
        // in the second folder: not listed again, and playlists get the file's path
        assert!(map_apple_row(row.clone(), &folders).is_none());
        assert_eq!(resolve_inside_folder(&song, &folders), Some(song.to_string_lossy().into_owned()));
        // no folder chosen: the Apple song stays
        assert!(map_apple_row(row.clone(), &[]).is_some());
        assert_eq!(resolve_inside_folder(&song, &[]), None);
        // a folder that is missing does not stop the others, and still claims its own paths
        let gone = music_folders(&[dir.join("gone"), dir.join("b")]);
        assert!(map_apple_row(row, &gone).is_none());
        assert!(resolve_inside_folder(&dir.join("gone/x.m4a"), &gone).is_some());
        assert_eq!(resolve_inside_folder(&dir.join("a/x.m4a"), &gone), None);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn maps_library_row_and_filters_non_songs_and_local_folder() {
        let base_row = || RawAppleRow {
            persistent_id: "0123456789abcdef".into(),
            title: Some("  Track One  ".into()),
            artist: Some("  Artist  ".into()),
            album_artist: Some("   ".into()),
            album: Some("Record".into()),
            track_no: Some(3),
            disc: Some(0),
            year: Some(2024),
            genre: Some("Electronic".into()),
            secs: 215.5,
            added: Some(1_700_000_000),
            media_kind: MEDIA_KIND_SONG,
            location: None,
        };

        let t = map_apple_row(base_row(), &one("/Users/me/Music/Plinth")).unwrap();
        assert_eq!(t.path, "apple:0123456789ABCDEF");
        assert_eq!(t.title, "Track One");
        assert_eq!(t.artist.as_deref(), Some("Artist"));
        // Blank string becomes null.
        assert_eq!(t.album_artist, None);
        assert_eq!(t.album.as_deref(), Some("Record"));
        assert_eq!(t.track_no, Some(3));
        // Zero disc becomes null.
        assert_eq!(t.disc, None);
        assert_eq!(t.year, Some(2024));
        assert_eq!(t.isrc, None);
        assert_eq!(t.genre.as_deref(), Some("Electronic"));
        assert_eq!(t.secs, 215.5);
        assert_eq!(t.added, 1_700_000_000);

        // Non-song media kind (e.g., music video 'kVdV') is skipped.
        let mut video = base_row();
        video.media_kind = u32::from_be_bytes(*b"kVdV");
        assert!(map_apple_row(video, &[]).is_none());

        // Local file already inside Plinth's folder is skipped.
        let mut local_dup = base_row();
        local_dup.location = Some("/Users/me/Music/Plinth/Album/03.m4a".into());
        assert!(map_apple_row(local_dup.clone(), &one("/Users/me/Music/Plinth")).is_none());
        // Local file outside Plinth's folder is kept.
        assert!(map_apple_row(local_dup, &one("/Users/me/Other")).is_some());

        // Negative or NaN duration becomes 0.0; missing added becomes 0.
        let mut bad_nums = base_row();
        bad_nums.secs = f64::NAN;
        bad_nums.added = None;
        bad_nums.year = Some(-1);
        let t2 = map_apple_row(bad_nums, &[]).unwrap();
        assert_eq!(t2.secs, 0.0);
        assert_eq!(t2.added, 0);
        assert_eq!(t2.year, None);
    }

    fn start_confirmed(sm: &mut AppleStateMachine, gen: u64, id: &str, dur: f64) {
        let path = format!("apple:{id}");
        assert!(sm
            .handle(SmInput::CmdPlay {
                gen,
                path: path.clone(),
                persistent_id: id.into(),
                start_at: 0.0,
                duration: dur,
                now_ms: 1000,
            })
            .is_empty());
        assert_eq!(
            sm.handle(SmInput::PlayStarted { gen, duration: dur }),
            vec![
                SmEvent::TrackChanged(path),
                SmEvent::StateChanged(PlaybackState::Playing),
            ]
        );
        assert!(sm
            .handle(SmInput::Notification(PlayerInfoNotification {
                state: MusicPlayerState::Playing,
                persistent_id: Some(id.into()),
                total_time_secs: Some(dur),
                now_ms: 1200,
            }))
            .is_empty());
    }

    #[test]
    fn sm_normal_end_with_two_notifications_90ms_apart() {
        let mut sm = AppleStateMachine::new();
        start_confirmed(&mut sm, 1, ID_A, 180.0);
        assert!(sm.should_poll());

        // First Stopped notification at natural end -> exactly one TrackEnded with path.
        let ev1 = sm.handle(SmInput::Notification(PlayerInfoNotification {
            state: MusicPlayerState::Stopped,
            persistent_id: Some(ID_A.into()),
            total_time_secs: Some(180.0),
            now_ms: 181_000,
        }));
        assert_eq!(ev1, vec![SmEvent::TrackEnded(format!("apple:{ID_A}"))]);
        assert!(!sm.should_poll());

        // Second Stopped notification ~90 ms later -> ignored, never a second TrackEnded.
        let ev2 = sm.handle(SmInput::Notification(PlayerInfoNotification {
            state: MusicPlayerState::Stopped,
            persistent_id: None,
            total_time_secs: None,
            now_ms: 181_090,
        }));
        assert!(ev2.is_empty());
    }

    #[test]
    fn sm_pause_and_resume() {
        let mut sm = AppleStateMachine::new();
        start_confirmed(&mut sm, 1, ID_A, 200.0);

        let ev = sm.handle(SmInput::CmdPause { gen: 1 });
        assert_eq!(ev, vec![SmEvent::StateChanged(PlaybackState::Paused)]);
        assert!(!sm.should_poll());

        // Echoed Paused notification from Music does not duplicate events or end the track.
        assert!(sm
            .handle(SmInput::Notification(PlayerInfoNotification {
                state: MusicPlayerState::Paused,
                persistent_id: Some(ID_A.into()),
                total_time_secs: Some(200.0),
                now_ms: 5000,
            }))
            .is_empty());

        // Resume restores polling and emits Playing.
        let ev = sm.handle(SmInput::CmdResume { gen: 1 });
        assert_eq!(ev, vec![SmEvent::StateChanged(PlaybackState::Playing)]);
        assert!(sm.should_poll());
    }

    #[test]
    fn sm_seek_near_the_end_still_ends_once() {
        let mut sm = AppleStateMachine::new();
        start_confirmed(&mut sm, 1, ID_A, 200.0);

        let ev = sm.handle(SmInput::CmdSeek { gen: 1, secs: 199.5 });
        assert_eq!(ev, vec![SmEvent::Position(199.5, 200.0)]);
        assert!(sm.should_poll());

        // Natural end arrives right after the seek (with the 90 ms double-notification).
        let ev1 = sm.handle(SmInput::Notification(PlayerInfoNotification {
            state: MusicPlayerState::Stopped,
            persistent_id: Some(ID_A.into()),
            total_time_secs: Some(200.0),
            now_ms: 10_000,
        }));
        assert_eq!(ev1, vec![SmEvent::TrackEnded(format!("apple:{ID_A}"))]);
        let ev2 = sm.handle(SmInput::Notification(PlayerInfoNotification {
            state: MusicPlayerState::Stopped,
            persistent_id: Some(ID_A.into()),
            total_time_secs: Some(200.0),
            now_ms: 10_090,
        }));
        assert!(ev2.is_empty());
    }

    #[test]
    fn sm_song_change_by_plinth_emits_no_track_ended_and_drops_stale_gen() {
        let mut sm = AppleStateMachine::new();
        start_confirmed(&mut sm, 1, ID_A, 200.0);

        // Plinth switches to song B (gen 2).
        assert!(sm
            .handle(SmInput::CmdPlay {
                gen: 2,
                path: format!("apple:{ID_B}"),
                persistent_id: ID_B.into(),
                start_at: 0.0,
                duration: 150.0,
                now_ms: 20_000,
            })
            .is_empty());

        // Late poll from gen 1 is ignored.
        assert!(sm
            .handle(SmInput::PositionPoll {
                gen: 1,
                persistent_id: Some(ID_A.into()),
                state: MusicPlayerState::Playing,
                pos: 45.0,
                duration: 200.0,
                music_running: true,
                now_ms: 20_050,
            })
            .is_empty());

        // Stopped notification for song A during switch emits NO TrackEnded.
        assert!(sm
            .handle(SmInput::Notification(PlayerInfoNotification {
                state: MusicPlayerState::Stopped,
                persistent_id: Some(ID_A.into()),
                total_time_secs: Some(200.0),
                now_ms: 20_060,
            }))
            .is_empty());

        // Song B starts cleanly.
        assert_eq!(
            sm.handle(SmInput::PlayStarted {
                gen: 2,
                duration: 150.0,
            }),
            vec![
                SmEvent::TrackChanged(format!("apple:{ID_B}")),
                SmEvent::StateChanged(PlaybackState::Playing),
            ]
        );

        // Stopping Plinth (e.g. switching to a local file) also emits NO TrackEnded.
        assert!(sm.handle(SmInput::CmdStop { gen: 3 }).is_empty());
        assert!(sm
            .handle(SmInput::Notification(PlayerInfoNotification {
                state: MusicPlayerState::Stopped,
                persistent_id: Some(ID_B.into()),
                total_time_secs: Some(150.0),
                now_ms: 25_000,
            }))
            .is_empty());
    }

    #[test]
    fn sm_late_stop_ignores_older_gen_including_wraparound() {
        assert!(is_older_gen(5, 6));
        assert!(!is_older_gen(6, 6));
        assert!(!is_older_gen(7, 6));
        assert!(is_older_gen(u64::MAX, 0));
        assert!(is_older_gen(u64::MAX - 1, 1));
        assert!(!is_older_gen(0, u64::MAX));

        // Play(gen 3) handled before Stop(gen 2): late Stop must leave gen 3 playing.
        let mut sm = AppleStateMachine::new();
        start_confirmed(&mut sm, 3, ID_B, 150.0);
        assert!(sm.handle(SmInput::CmdStop { gen: 2 }).is_empty());
        assert_eq!(sm.active_gen(), 3);
        assert!(sm.has_active());
        assert!(sm.should_poll());

        // Same across u64::MAX -> 0 wrap-around: Stop(u64::MAX) must not stop Play(0).
        let mut wrapped = AppleStateMachine::new();
        start_confirmed(&mut wrapped, u64::MAX, ID_A, 120.0);
        start_confirmed(&mut wrapped, 0, ID_B, 150.0);
        assert!(wrapped.handle(SmInput::CmdStop { gen: u64::MAX }).is_empty());
        assert_eq!(wrapped.active_gen(), 0);
        assert!(wrapped.has_active());
        assert!(wrapped.should_poll());
    }

    #[test]
    fn sm_song_change_by_user_in_music_pauses_and_lets_go() {
        let mut sm = AppleStateMachine::new();
        start_confirmed(&mut sm, 1, ID_A, 200.0);

        // User picks song C inside Music.app directly.
        let ev = sm.handle(SmInput::Notification(PlayerInfoNotification {
            state: MusicPlayerState::Playing,
            persistent_id: Some(ID_C.into()),
            total_time_secs: Some(240.0),
            now_ms: 30_000,
        }));
        assert_eq!(ev, vec![SmEvent::StateChanged(PlaybackState::Paused)]);
        assert!(!sm.should_poll());
        assert!(!sm.has_active());

        // Later end of song C in Music does NOT advance Plinth's queue.
        assert!(sm
            .handle(SmInput::Notification(PlayerInfoNotification {
                state: MusicPlayerState::Stopped,
                persistent_id: Some(ID_C.into()),
                total_time_secs: Some(240.0),
                now_ms: 270_000,
            }))
            .is_empty());
    }

    #[test]
    fn sm_ignores_old_position_right_after_start() {
        let mut sm = AppleStateMachine::new();
        sm.handle(SmInput::CmdPlay {
            gen: 1,
            path: format!("apple:{ID_B}"),
            persistent_id: ID_B.into(),
            start_at: 0.0,
            duration: 150.0,
            now_ms: 1000,
        });
        sm.handle(SmInput::PlayStarted {
            gen: 1,
            duration: 150.0,
        });

        // Poll right after start still reports old song A's ID and position -> must be ignored!
        assert!(sm
            .handle(SmInput::PositionPoll {
                gen: 1,
                persistent_id: Some(ID_A.into()),
                state: MusicPlayerState::Playing,
                pos: 142.3,
                duration: 200.0,
                music_running: true,
                now_ms: 1200,
            })
            .is_empty());

        // Once currentTrack's persistentID matches B, position flows normally.
        let ev = sm.handle(SmInput::PositionPoll {
            gen: 1,
            persistent_id: Some(ID_B.into()),
            state: MusicPlayerState::Playing,
            pos: 0.4,
            duration: 150.0,
            music_running: true,
            now_ms: 1450,
        });
        assert_eq!(ev, vec![SmEvent::Position(0.4, 150.0)]);
    }

    #[test]
    fn sm_music_quit_in_the_middle_pauses_with_message_and_no_track_ended() {
        let mut sm = AppleStateMachine::new();
        start_confirmed(&mut sm, 1, ID_A, 200.0);
        let _ = sm.handle(SmInput::PositionPoll {
            gen: 1,
            persistent_id: Some(ID_A.into()),
            state: MusicPlayerState::Playing,
            pos: 42.0,
            duration: 200.0,
            music_running: true,
            now_ms: 5000,
        });

        let ev = sm.handle(SmInput::MusicTerminated);
        assert_eq!(ev.len(), 2);
        assert_eq!(ev[0], SmEvent::StateChanged(PlaybackState::Paused));
        assert!(matches!(
            &ev[1],
            SmEvent::PlaybackError { path: Some(p), message }
                if p == &format!("apple:{ID_A}") && message.contains("quit")
        ));
        assert!(!sm.should_poll());
        assert!(!sm.has_active());
        // Saved position so explicit Resume in Plinth can recover cleanly.
        assert_eq!(sm.take_detached(), Some((format!("apple:{ID_A}"), 42.0)));
    }

    #[test]
    fn sm_permission_denied_pauses_with_actionable_message_and_no_skip_loop() {
        let mut sm = AppleStateMachine::new();
        sm.handle(SmInput::CmdPlay {
            gen: 1,
            path: format!("apple:{ID_A}"),
            persistent_id: ID_A.into(),
            start_at: 0.0,
            duration: 200.0,
            now_ms: 1000,
        });

        let ev = sm.handle(SmInput::PlayFailed {
            gen: 1,
            path: format!("apple:{ID_A}"),
            message: PERMISSION_DENIED_MESSAGE.into(),
            fatal: true,
        });
        assert_eq!(ev.len(), 2);
        assert_eq!(ev[0], SmEvent::StateChanged(PlaybackState::Paused));
        assert!(matches!(
            &ev[1],
            SmEvent::PlaybackError { path: Some(p), message }
                if p == &format!("apple:{ID_A}")
                    && message.contains("System Settings")
                    && message.contains("Privacy & Security")
                    && message.contains("Automation")
        ));
        assert!(!ev.iter().any(|e| matches!(e, SmEvent::PlayFailed { .. })));
        assert!(!sm.should_poll());
        assert!(!sm.has_active());
        // Detached keeps (path, pos) so pressing Play/Resume later can retry.
        assert_eq!(sm.take_detached(), Some((format!("apple:{ID_A}"), 0.0)));
    }

    #[test]
    fn sm_music_closed_poll_and_startup_timeout_emit_clear_messages() {
        let mut sm = AppleStateMachine::new();
        start_confirmed(&mut sm, 1, ID_A, 180.0);

        let poll = |sm: &mut AppleStateMachine, music_running: bool, now_ms: u64| {
            sm.handle(SmInput::PositionPoll {
                gen: 1,
                persistent_id: music_running.then(|| ID_A.to_string()),
                state: if music_running { MusicPlayerState::Playing } else { MusicPlayerState::Stopped },
                pos: 4.0,
                duration: 180.0,
                music_running,
                now_ms,
            })
        };
        // One poll that misses Music is not a quit, also not when it happens again later.
        assert!(poll(&mut sm, false, 4250).is_empty());
        poll(&mut sm, true, 4500);
        assert!(poll(&mut sm, false, 4750).is_empty());
        assert!(sm.should_poll());

        // Music closed mid-song: two polls in a row (`music_running: false`).
        let ev = poll(&mut sm, false, 5000);
        assert_eq!(ev.len(), 2);
        assert_eq!(ev[0], SmEvent::StateChanged(PlaybackState::Paused));
        assert!(matches!(
            &ev[1],
            SmEvent::PlaybackError { path: Some(p), message }
                if p == &format!("apple:{ID_A}") && message.contains("quit")
        ));
        assert!(!ev.iter().any(|e| matches!(e, SmEvent::TrackEnded(_))));
        assert!(!sm.should_poll());

        // Offline / startup stall timeout emits paused + clear message, preserves detached, no crash or loop.
        sm.handle(SmInput::CmdPlay {
            gen: 2,
            path: format!("apple:{ID_B}"),
            persistent_id: ID_B.into(),
            start_at: 25.0,
            duration: 180.0,
            now_ms: 10_000,
        });
        let timeout_ev = sm.handle(SmInput::StartupTimeout { gen: 2 });
        assert_eq!(timeout_ev.len(), 2);
        assert_eq!(timeout_ev[0], SmEvent::StateChanged(PlaybackState::Paused));
        assert!(matches!(
            &timeout_ev[1],
            SmEvent::PlaybackError { path: Some(p), message }
                if p == &format!("apple:{ID_B}") && message.contains("internet connection")
        ));
        assert!(!sm.should_poll());
        assert_eq!(sm.take_detached(), Some((format!("apple:{ID_B}"), 25.0)));
    }

    #[test]
    fn timeout_stop_guard_stops_expected_or_previous_plinth_song_never_owner_song() {
        assert!(should_stop_music_on_timeout(ID_A, None, Some(ID_A), MusicPlayerState::Playing));
        assert!(should_stop_music_on_timeout(
            ID_A,
            None,
            Some(&ID_A.to_lowercase()),
            MusicPlayerState::Paused
        ));
        assert!(should_stop_music_on_timeout(ID_A, None, None, MusicPlayerState::Playing));
        assert!(should_stop_music_on_timeout(ID_A, None, Some(ID_C), MusicPlayerState::Stopped));
        // When Plinth played ID_A before requesting ID_B and ID_B times out while Music is still
        // on ID_A, we must stop Music so ID_B cannot start later under a paused Plinth.
        assert!(should_stop_music_on_timeout(
            ID_B,
            Some(ID_A),
            Some(ID_A),
            MusicPlayerState::Playing
        ));
        // Never stop a different song the owner started inside Music.app.
        assert!(!should_stop_music_on_timeout(
            ID_B,
            Some(ID_A),
            Some(ID_C),
            MusicPlayerState::Playing
        ));
        assert!(!should_stop_music_on_timeout(
            ID_B,
            None,
            Some(ID_C),
            MusicPlayerState::Paused
        ));

        // State machine tracks Plinth's previous song across song changes, and clears it if the
        // owner takes over Music directly.
        let mut sm = AppleStateMachine::new();
        start_confirmed(&mut sm, 1, ID_A, 180.0);
        sm.handle(SmInput::CmdPlay {
            gen: 2,
            path: format!("apple:{ID_B}"),
            persistent_id: ID_B.into(),
            start_at: 0.0,
            duration: 150.0,
            now_ms: 2000,
        });
        assert_eq!(sm.previous_plinth_pid(), Some(ID_A));

        // Owner switches to ID_C in Music -> previous_plinth_pid cleared.
        let mut sm2 = AppleStateMachine::new();
        start_confirmed(&mut sm2, 1, ID_A, 180.0);
        sm2.handle(SmInput::Notification(PlayerInfoNotification {
            state: MusicPlayerState::Playing,
            persistent_id: Some(ID_C.into()),
            total_time_secs: Some(200.0),
            now_ms: 3000,
        }));
        assert_eq!(sm2.previous_plinth_pid(), None);
    }

    #[test]
    fn start_seek_mute_arms_updates_and_always_restores_volume() {
        let mut m = StartSeekMute::default();
        assert!(!m.arm(1, 0.0, 0.8, 0.94));
        assert!(!m.is_muted());

        assert!(m.arm(2, 42.5, 0.8, 0.94));
        assert!(m.is_muted());
        // Volume change while muted updates the restore target without unmuting early.
        assert!(m.update_volume(0.6));
        assert_eq!(m.take_ready(1), None);
        assert_eq!(m.take_ready(2), Some((42.5, 0.6)));
        assert!(!m.is_muted());

        // Cancel (shutdown / failure / timeout / pause / stop) restores pre-mute volume.
        assert!(m.arm(3, 10.0, 0.25, 0.94));
        assert_eq!(m.cancel(), Some(0.94));
        assert_eq!(m.cancel(), None);

        // If Music quits during mute, saved volume is deferred until Music runs again.
        assert!(m.arm(4, 20.0, 0.25, 0.94));
        m.on_music_terminated();
        assert!(!m.is_muted());
        assert!(m.has_deferred_restore());
        assert_eq!(m.take_deferred_restore(), Some(0.94));
        assert!(!m.has_deferred_restore());

        // Shutdown command is classified as transport so it preempts bulk reads.
        let (tx, _) = mpsc::channel();
        assert!(Cmd::Shutdown(tx).is_transport());
    }

    #[test]
    fn priority_queue_runs_transport_commands_before_bulk_reads() {
        let mut q: PriorityQueue<&str> = PriorityQueue::default();
        q.push("library", false);
        q.push("playlists", false);
        q.push("cover", false);
        q.push("stop", true);
        q.push("play", true);
        q.push("favorites", false);

        // Transport commands come out first in FIFO order, then bulk commands in FIFO order.
        let mut order = Vec::new();
        while let Some(item) = q.pop_next() {
            order.push(item);
        }
        assert_eq!(order, vec!["stop", "play", "library", "playlists", "cover", "favorites"]);

        // Verify Cmd::is_transport classification.
        let (st_tx, _) = mpsc::channel();
        assert!(!Cmd::Status(st_tx).is_transport());
        assert!(Cmd::Pause { gen: 1 }.is_transport());
        assert!(Cmd::Resume { gen: 1, volume: 1.0 }.is_transport());
        assert!(Cmd::Stop { gen: 1, ack: None }.is_transport());
        assert!(Cmd::Seek { gen: 1, secs: 5.0 }.is_transport());
        assert!(Cmd::Volume { vol: 0.5 }.is_transport());
        assert!(Cmd::Play {
            gen: 1,
            path: format!("apple:{ID_A}"),
            start_at: 0.0,
            volume: 1.0,
        }
        .is_transport());

        // supersedes_play detects newer Play, current/newer Stop (including wrap-around), and
        // Shutdown without treating older gens or Pause/Volume as Play cancellation.
        assert!(supersedes_play(
            &Cmd::Play {
                gen: 6,
                path: format!("apple:{ID_B}"),
                start_at: 0.0,
                volume: 1.0,
            },
            5
        ));
        assert!(!supersedes_play(
            &Cmd::Play {
                gen: 5,
                path: format!("apple:{ID_B}"),
                start_at: 0.0,
                volume: 1.0,
            },
            5
        ));
        assert!(!supersedes_play(
            &Cmd::Play {
                gen: 4,
                path: format!("apple:{ID_B}"),
                start_at: 0.0,
                volume: 1.0,
            },
            5
        ));
        assert!(supersedes_play(&Cmd::Stop { gen: 5, ack: None }, 5));
        assert!(supersedes_play(&Cmd::Stop { gen: 6, ack: None }, 5));
        assert!(!supersedes_play(&Cmd::Stop { gen: 4, ack: None }, 5));
        // Wrap-around: gen 0 supersedes gen u64::MAX, while u64::MAX does not supersede 0.
        assert!(supersedes_play(&Cmd::Stop { gen: 0, ack: None }, u64::MAX));
        assert!(!supersedes_play(&Cmd::Stop { gen: u64::MAX, ack: None }, 0));
        let (sh_tx, _) = mpsc::channel();
        assert!(supersedes_play(&Cmd::Shutdown(sh_tx), 5));
        assert!(!supersedes_play(&Cmd::Volume { vol: 0.5 }, 5));

        let mut pq: PriorityQueue<Cmd> = PriorityQueue::default();
        pq.push(Cmd::Volume { vol: 0.5 }, true);
        assert!(!pq.any_transport(|c| supersedes_play(c, 5)));
        pq.push(Cmd::Stop { gen: 6, ack: None }, true);
        assert!(pq.any_transport(|c| supersedes_play(c, 5)));
    }

    #[test]
    fn compute_next_wait_is_long_when_idle_preserves_poll_rate_and_never_returns_zero() {
        // Idle: long sleep (60 s >= 1 s).
        let idle = compute_next_wait(None, None, None);
        assert_eq!(idle, IDLE_WAIT);
        assert!(idle >= Duration::from_secs(1));

        // Playing: preserves 250 ms poll rate, never returns 0 even if overshot.
        assert_eq!(compute_next_wait(Some(Duration::ZERO), None, None), POLL_INTERVAL);
        assert_eq!(
            compute_next_wait(Some(Duration::from_millis(100)), None, None),
            Duration::from_millis(150)
        );
        assert_eq!(
            compute_next_wait(Some(Duration::from_millis(300)), None, None),
            MIN_WAIT
        );

        // Pending throttled volume write: respects 200 ms cooldown and takes shortest deadline.
        assert_eq!(
            compute_next_wait(None, Some(Some(Duration::from_millis(50))), None),
            Duration::from_millis(150)
        );
        assert_eq!(
            compute_next_wait(None, Some(None), None),
            MIN_WAIT
        );
        assert_eq!(
            compute_next_wait(
                Some(Duration::from_millis(20)),
                Some(Some(Duration::from_millis(50))),
                None
            ),
            Duration::from_millis(150)
        );

        // Startup timeout: respects 8 s deadline and floors at MIN_WAIT.
        assert_eq!(
            compute_next_wait(None, None, Some(Duration::from_millis(7950))),
            Duration::from_millis(50)
        );
        assert_eq!(
            compute_next_wait(None, None, Some(Duration::from_secs(9))),
            MIN_WAIT
        );
    }

    #[test]
    fn maps_apple_playlists_filters_system_and_folders_keeps_duplicates_and_maps_local_files() {
        let mut index = LibraryIndex::default();
        index.apple_song_ids.insert(ID_A.into());
        index.apple_song_ids.insert(ID_B.into());
        index
            .local_by_pid
            .insert(ID_C.into(), "/Users/me/Music/Plinth/local.m4a".into());

        // Plain user playlist: preserves order, keeps duplicates, maps local file inside Plinth
        // folder back to its local path, and skips/counts unmatched songs.
        let (pl, unmatched) = map_apple_playlist(
            RawApplePlaylist {
                persistent_id: "aaaabbbbccccdddd".into(),
                name: Some("  Road Mix  ".into()),
                smart: false,
                special_kind: SPECIAL_KIND_NONE,
                visible: true,
                track_ids: vec![
                    ID_A.to_lowercase(),
                    ID_C.into(),
                    ID_A.into(),
                    "FFFFFFFFFFFFFFFF".into(),
                    ID_B.into(),
                ],
            },
            &index,
        );
        let pl = pl.expect("expected mapped user playlist");
        assert_eq!(pl.id, "apple-pl:AAAABBBBCCCCDDDD");
        assert_eq!(pl.name, "Road Mix");
        assert!(!pl.smart);
        assert_eq!(
            pl.tracks,
            vec![
                format!("apple:{ID_A}"),
                "/Users/me/Music/Plinth/local.m4a".to_string(),
                format!("apple:{ID_A}"),
                format!("apple:{ID_B}"),
            ]
        );
        assert_eq!(unmatched, 1);

        // Smart playlist is kept with smart = true.
        let (smart_pl, u_smart) = map_apple_playlist(
            RawApplePlaylist {
                persistent_id: "1234123412341234".into(),
                name: Some("Smart List".into()),
                smart: true,
                special_kind: SPECIAL_KIND_NONE,
                visible: true,
                track_ids: vec![ID_B.into()],
            },
            &index,
        );
        assert_eq!(u_smart, 0);
        assert!(smart_pl.unwrap().smart);

        // Library, system playlists, folders, hidden playlists, and empty showable playlists are left out.
        for (sk, vis, tids) in [
            (u32::from_be_bytes(*b"kSpL"), true, vec![ID_A.into()]), // Library
            (u32::from_be_bytes(*b"kSpZ"), true, vec![ID_A.into()]), // Music system playlist
            (u32::from_be_bytes(*b"kSpF"), true, vec![ID_A.into()]), // Folder
            (u32::from_be_bytes(*b"kSpG"), true, vec![ID_A.into()]), // Genius
            (u32::from_be_bytes(*b"kSpM"), true, vec![ID_A.into()]), // Purchased
            (SPECIAL_KIND_NONE, false, vec![ID_A.into()]),           // Hidden
            (SPECIAL_KIND_NONE, true, vec!["FFFFFFFFFFFFFFFF".into()]), // Zero showable songs
        ] {
            let (out, _) = map_apple_playlist(
                RawApplePlaylist {
                    persistent_id: "0000111122223333".into(),
                    name: Some("Ignored".into()),
                    smart: false,
                    special_kind: sk,
                    visible: vis,
                    track_ids: tids,
                },
                &index,
            );
            assert!(out.is_none());
        }
    }

    #[test]
    fn validates_apple_favorite_paths_and_playlist_ids() {
        assert!(is_apple_playlist_id("apple-pl:0123456789ABCDEF"));
        assert!(!is_apple_playlist_id("favorites"));
        assert_eq!(
            format_apple_playlist_id(" 0123456789abcdef "),
            Some("apple-pl:0123456789ABCDEF".into())
        );
        assert_eq!(format_apple_playlist_id("short"), None);

        assert_eq!(
            validate_favorite_path("apple:0123456789abcdef"),
            Ok("0123456789ABCDEF".into())
        );
        assert!(validate_favorite_path("/music/song.flac").is_err());
        assert!(validate_favorite_path("apple:bad").is_err());
    }

    #[test]
    fn extra_playlist_song_sets_extra_flag_and_omits_false_in_json() {
        let row = RawAppleRow {
            persistent_id: ID_A.into(),
            title: Some("Catalogue Song".into()),
            artist: Some("Artist".into()),
            album_artist: None,
            album: Some("Album".into()),
            track_no: Some(1),
            disc: None,
            year: Some(2025),
            genre: Some("Pop".into()),
            secs: 185.0,
            added: None,
            media_kind: MEDIA_KIND_SONG,
            location: None,
        };
        let lib_track = map_apple_row(row.clone(), &[]).unwrap();
        assert!(!lib_track.extra);
        let lib_json = serde_json::to_string(&lib_track).unwrap();
        assert!(!lib_json.contains("\"extra\""));

        let sub = u32::from_be_bytes(*b"kSub");
        let extra_track = map_extra_playlist_song(row.clone(), sub).unwrap();
        assert!(extra_track.extra);
        let extra_json = serde_json::to_string(&extra_track).unwrap();
        assert!(extra_json.contains("\"extra\":true"));

        // Unplayable cloud statuses (e.g. NoLongerAvailable 'kRev') are excluded.
        assert!(map_extra_playlist_song(row.clone(), CLOUD_STATUS_NO_LONGER_AVAILABLE).is_none());
        assert!(map_extra_playlist_song(row.clone(), CLOUD_STATUS_REMOVED).is_none());
        assert!(map_extra_playlist_song(row, CLOUD_STATUS_INELIGIBLE).is_none());
    }

    /// Live Music.app smoke test (never prints track/artist names, restores volume).
    /// Run manually with: `cargo test -j2 -- --ignored live_apple_engine --nocapture`
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "controls live macOS Music.app"]
    fn live_apple_engine() {
        use std::sync::{Arc, Mutex};
        use std::time::{Duration, Instant};

        let events: Arc<Mutex<Vec<(u128, SmEvent)>>> = Arc::new(Mutex::new(Vec::new()));
        let t0 = Instant::now();
        let ev_clone = Arc::clone(&events);
        let handle = macos::spawn_with_emitter(move |ev| {
            let ms = t0.elapsed().as_millis();
            println!("[+{ms}ms] event: {:?}", ev);
            ev_clone.lock().unwrap().push((ms, ev));
        });

        let (st_tx, st_rx) = mpsc::channel();
        handle.send(Cmd::Status(st_tx));
        let st = st_rx.recv_timeout(Duration::from_secs(5)).unwrap();
        println!("status: {:?}", st);
        assert_eq!(st.state, AppleStatusState::Ready);

        let t_lib = Instant::now();
        let (lib_tx, lib_rx) = mpsc::channel();
        handle.send(Cmd::Library {
            local_folders: Vec::new(),
            reply: lib_tx,
        });
        let tracks = lib_rx.recv_timeout(Duration::from_secs(30)).unwrap().unwrap();
        let lib_ms = t_lib.elapsed().as_millis();
        println!("library: {} songs in {} ms", tracks.len(), lib_ms);
        assert!(!tracks.is_empty(), "expected at least one song in Music library");

        let t_fav = Instant::now();
        let (fav_tx, fav_rx) = mpsc::channel();
        handle.send(Cmd::Favorites {
            local_folders: Vec::new(),
            reply: fav_tx,
        });
        let favs = fav_rx.recv_timeout(Duration::from_secs(30)).unwrap().unwrap();
        println!("favorites: {} songs in {} ms", favs.len(), t_fav.elapsed().as_millis());

        // Pick a song with duration >= 20s for playback test (never log title or artist).
        let sample = tracks
            .iter()
            .find(|t| t.secs >= 20.0)
            .unwrap_or(&tracks[0]);
        let path = sample.path.clone();
        let dur = sample.secs;
        println!(
            "selected track: {} dur={:.2}s added={} has_artist={} has_album={}",
            path,
            dur,
            sample.added,
            sample.artist.is_some(),
            sample.album.is_some()
        );

        // Cover art test.
        let t_cov = Instant::now();
        let (cov_tx, cov_rx) = mpsc::channel();
        handle.send(Cmd::CoverArt {
            path: path.clone(),
            reply: cov_tx,
        });
        let cov = cov_rx.recv_timeout(Duration::from_secs(10)).unwrap();
        println!(
            "cover_art: {} bytes in {} ms",
            cov.as_ref().map_or(0, Vec::len),
            t_cov.elapsed().as_millis()
        );
        if let Some(b) = &cov {
            assert!(
                b.starts_with(&[0xFF, 0xD8]) || b.starts_with(&[0x89, b'P', b'N', b'G']),
                "cover art should be JPEG or PNG"
            );
        }

        // Play at low volume (0.2), then pause, resume, seek near end, wait for natural TrackEnded.
        let t_play = Instant::now();
        handle.send(Cmd::Play {
            gen: 1,
            path: path.clone(),
            start_at: 0.0,
            volume: 0.2,
        });
        std::thread::sleep(Duration::from_secs(2));
        println!("after play (2s): elapsed={}ms", t_play.elapsed().as_millis());

        // Pause
        handle.send(Cmd::Pause { gen: 1 });
        std::thread::sleep(Duration::from_millis(800));

        // Resume
        handle.send(Cmd::Resume { gen: 1, volume: 0.2 });
        std::thread::sleep(Duration::from_millis(800));

        // Seek near end (3 seconds before end) and wait for natural end.
        let seek_target = (dur - 3.0).max(0.0);
        println!("seeking to {:.2}s of {:.2}s", seek_target, dur);
        handle.send(Cmd::Seek {
            gen: 1,
            secs: seek_target,
        });
        std::thread::sleep(Duration::from_secs(6));

        // Restore original volume (1.0 = 100) and stop cleanly.
        handle.send(Cmd::Volume { vol: 1.0 });
        std::thread::sleep(Duration::from_millis(300));
        handle.send(Cmd::Stop { gen: 2, ack: None });
        std::thread::sleep(Duration::from_millis(300));

        let evs = events.lock().unwrap();
        let ended_count = evs
            .iter()
            .filter(|(_, e)| matches!(e, SmEvent::TrackEnded(_)))
            .count();
        let pos_count = evs
            .iter()
            .filter(|(_, e)| matches!(e, SmEvent::Position(_, _)))
            .count();
        println!("summary: total_events={} pos_events={} track_ended={}", evs.len(), pos_count, ended_count);
        assert!(pos_count >= 2, "expected position polls while playing");
        assert_eq!(ended_count, 1, "expected exactly one TrackEnded");
    }

    /// End-to-end mixed queue test: local synthetic WAV -> Apple #1 -> pause/resume/seek/volume ->
    /// next (Apple #2) -> natural end -> local synthetic WAV. Never logs song or artist names.
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "controls live macOS Music.app"]
    fn live_mixed_queue_router() {
        use std::sync::{Arc, Mutex};
        use std::time::{Duration, Instant};

        // 1. Create synthetic local WAV folder in temp dir and scan it with Plinth's scanner.
        let local_dir = std::env::temp_dir().join("plinth-test-local");
        let _ = std::fs::create_dir_all(&local_dir);
        let write_wav = |name: &str, hz: f64, secs: f64| {
            let rate = 44_100u32;
            let count = (f64::from(rate) * secs) as usize;
            let data: Vec<u8> = (0..count)
                .flat_map(|i| {
                    let s = ((i as f64 / f64::from(rate) * hz * std::f64::consts::TAU).sin() * 6_000.0) as i16;
                    s.to_le_bytes()
                })
                .collect();
            let mut out = Vec::with_capacity(44 + data.len());
            out.extend(b"RIFF");
            out.extend((36 + data.len() as u32).to_le_bytes());
            out.extend(b"WAVEfmt ");
            out.extend(16u32.to_le_bytes());
            out.extend(1u16.to_le_bytes());
            out.extend(1u16.to_le_bytes());
            out.extend(rate.to_le_bytes());
            out.extend((rate * 2).to_le_bytes());
            out.extend(2u16.to_le_bytes());
            out.extend(16u16.to_le_bytes());
            out.extend(b"data");
            out.extend((data.len() as u32).to_le_bytes());
            out.extend(data);
            std::fs::write(local_dir.join(name), out).unwrap();
        };
        write_wav("01 - Tone A.wav", 440.0, 2.0);
        write_wav("02 - Tone B.wav", 660.0, 2.0);

        let local_tracks = crate::scan(std::slice::from_ref(&local_dir), None);
        assert_eq!(local_tracks.len(), 2);
        println!("local_tracks: {}", local_tracks.len());

        // 2. Start Apple engine and load library with local_folder exclusion.
        let events: Arc<Mutex<Vec<(u128, SmEvent)>>> = Arc::new(Mutex::new(Vec::new()));
        let t0 = Instant::now();
        let ev_clone = Arc::clone(&events);
        let apple = macos::spawn_with_emitter(move |ev| {
            let ms = t0.elapsed().as_millis();
            ev_clone.lock().unwrap().push((ms, ev));
        });

        let (lib_tx, lib_rx) = mpsc::channel();
        let t_lib = Instant::now();
        apple.send(Cmd::Library {
            local_folders: vec![local_dir.clone()],
            reply: lib_tx,
        });
        let apple_tracks = lib_rx.recv_timeout(Duration::from_secs(30)).unwrap().unwrap();
        println!(
            "apple_tracks: {} in {} ms (merged total={})",
            apple_tracks.len(),
            t_lib.elapsed().as_millis(),
            local_tracks.len() + apple_tracks.len()
        );
        assert!(apple_tracks.len() >= 2, "need at least 2 Apple tracks for next-track test");

        let candidates: Vec<&Track> = apple_tracks.iter().filter(|t| t.secs >= 25.0).take(2).collect();
        assert_eq!(candidates.len(), 2);
        let (a1, a2) = (candidates[0], candidates[1]);

        // 3. Play Local Track #1 through rodio, then stop it before switching to Apple #1.
        let mut sink = rodio::DeviceSinkBuilder::open_default_sink().expect("audio output");
        sink.log_on_drop(false);
        let local_player = rodio::Player::connect_new(sink.mixer());
        local_player.set_volume(0.15);
        let src1 = rodio::Decoder::try_from(std::fs::File::open(&local_tracks[0].path).unwrap()).unwrap();
        local_player.append(src1);
        local_player.play();
        std::thread::sleep(Duration::from_millis(600));
        assert!(!local_player.empty(), "local track 1 should be playing");
        // Router stops local before starting Apple so two songs never sound together.
        local_player.clear();
        assert!(local_player.empty(), "local player must be stopped before Apple starts");
        println!("step 1 (local -> stop): ok");

        // 4. Play Apple Track #1 (gen 1).
        let t_start = Instant::now();
        apple.send(Cmd::Play {
            gen: 1,
            path: a1.path.clone(),
            start_at: 0.0,
            volume: 0.2,
        });
        std::thread::sleep(Duration::from_millis(2200));
        let first_pos_ms = events
            .lock()
            .unwrap()
            .iter()
            .find(|(_, e)| matches!(e, SmEvent::Position(_, _)))
            .map(|(ms, _)| *ms);
        println!(
            "step 2 (Apple #1 start): first_pos_event={:?}ms elapsed={}ms",
            first_pos_ms,
            t_start.elapsed().as_millis()
        );
        assert!(first_pos_ms.is_some(), "expected position events for Apple #1");

        // 5. Pause and confirm zero polls during pause.
        apple.send(Cmd::Pause { gen: 1 });
        std::thread::sleep(Duration::from_millis(150));
        let pos_before_pause = events
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, e)| matches!(e, SmEvent::Position(_, _)))
            .count();
        std::thread::sleep(Duration::from_millis(900));
        let pos_after_pause = events
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, e)| matches!(e, SmEvent::Position(_, _)))
            .count();
        assert_eq!(pos_before_pause, pos_after_pause, "no position polling while paused");
        println!("step 3 (pause, 0 polls while paused): ok");

        // 6. Resume, seek to 15.0s, and rapid volume burst (last one wins).
        apple.send(Cmd::Resume { gen: 1, volume: 0.2 });
        std::thread::sleep(Duration::from_millis(600));
        apple.send(Cmd::Seek { gen: 1, secs: 15.0 });
        std::thread::sleep(Duration::from_millis(600));
        let seek_pos = events
            .lock()
            .unwrap()
            .iter()
            .rev()
            .find_map(|(_, e)| match e {
                SmEvent::Position(p, _) => Some(*p),
                _ => None,
            })
            .unwrap_or(0.0);
        println!("step 4 (resume + seek to 15.0s): observed_pos={:.2}s", seek_pos);
        assert!((seek_pos - 15.0).abs() < 2.0, "seek position {seek_pos} too far from 15.0s");

        // Rapid volume burst: 4 writes in 15ms -> throttled, last one (0.25) wins.
        for v in [0.10_f32, 0.30, 0.40, 0.25] {
            apple.send(Cmd::Volume { vol: v });
            std::thread::sleep(Duration::from_millis(5));
        }
        std::thread::sleep(Duration::from_millis(300));
        println!("step 5 (throttled volume burst): ok");

        // 7. Next: Plinth switches to Apple Track #2 (gen 2) -> must emit ZERO TrackEnded for #1.
        let ended_before_next = events
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, e)| matches!(e, SmEvent::TrackEnded(_)))
            .count();
        assert_eq!(ended_before_next, 0);

        apple.send(Cmd::Play {
            gen: 2,
            path: a2.path.clone(),
            start_at: 0.0,
            volume: 0.2,
        });
        std::thread::sleep(Duration::from_millis(2000));
        let ended_after_next = events
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, e)| matches!(e, SmEvent::TrackEnded(_)))
            .count();
        assert_eq!(ended_after_next, 0, "song change by Plinth must never emit TrackEnded");
        println!("step 6 (next -> Apple #2, 0 spurious TrackEnded): ok");

        // 8. Seek Apple #2 near its end -> natural end fires EXACTLY ONE TrackEnded -> play Local #2.
        let near_end = (a2.secs - 3.0).max(0.0);
        apple.send(Cmd::Seek {
            gen: 2,
            secs: near_end,
        });
        let end_deadline = Instant::now() + Duration::from_secs(7);
        while Instant::now() < end_deadline {
            let ended = events
                .lock()
                .unwrap()
                .iter()
                .filter(|(_, e)| matches!(e, SmEvent::TrackEnded(_)))
                .count();
            if ended > 0 {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        // Wait an extra 500ms to confirm any second notification ~90ms later produces NO duplicate.
        std::thread::sleep(Duration::from_millis(500));
        let total_ended = events
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, e)| matches!(e, SmEvent::TrackEnded(_)))
            .count();
        assert_eq!(total_ended, 1, "expected exactly 1 TrackEnded on natural end");
        println!("step 7 (natural end -> exactly 1 TrackEnded): ok");

        // 9. Advance queue to Local Track #2 (Apple already ended; ensure Apple stopped cleanly).
        apple.send(Cmd::Stop { gen: 3, ack: None });
        let src2 = rodio::Decoder::try_from(std::fs::File::open(&local_tracks[1].path).unwrap()).unwrap();
        local_player.append(src2);
        local_player.play();
        std::thread::sleep(Duration::from_millis(600));
        assert!(!local_player.empty(), "local track 2 should play after Apple ended");
        local_player.clear();
        println!("step 8 (Apple ended -> local track 2 plays): ok");

        // 10. Restore Music volume to 100 (1.0) and leave stopped.
        apple.send(Cmd::Volume { vol: 1.0 });
        std::thread::sleep(Duration::from_millis(300));
        apple.send(Cmd::Stop { gen: 4, ack: None });
        std::thread::sleep(Duration::from_millis(200));
        println!("step 9 (volume restored to 100, stopped): ok");
    }

    /// Conductor live check: measures 1st and 2nd library loads, then plays
    /// Apple #1 -> local synthetic WAV -> Apple #2 with play, pause, resume, seek,
    /// volume check, and natural end advancing to the next item. Never logs names.
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "controls live macOS Music.app"]
    fn live_apple_local_apple_queue() {
        use std::sync::{Arc, Mutex};
        use std::time::{Duration, Instant};

        let local_dir = std::env::temp_dir().join("plinth-test-local-2");
        let _ = std::fs::create_dir_all(&local_dir);
        let wav_path = local_dir.join("01 - Synth.wav");
        {
            let rate = 44_100u32;
            let count = (f64::from(rate) * 1.5) as usize;
            let data: Vec<u8> = (0..count)
                .flat_map(|i| {
                    let s = ((i as f64 / f64::from(rate) * 440.0 * std::f64::consts::TAU).sin() * 5_000.0) as i16;
                    s.to_le_bytes()
                })
                .collect();
            let mut out = Vec::with_capacity(44 + data.len());
            out.extend(b"RIFF");
            out.extend((36 + data.len() as u32).to_le_bytes());
            out.extend(b"WAVEfmt ");
            out.extend(16u32.to_le_bytes());
            out.extend(1u16.to_le_bytes());
            out.extend(1u16.to_le_bytes());
            out.extend(rate.to_le_bytes());
            out.extend((rate * 2).to_le_bytes());
            out.extend(2u16.to_le_bytes());
            out.extend(16u16.to_le_bytes());
            out.extend(b"data");
            out.extend((data.len() as u32).to_le_bytes());
            out.extend(data);
            std::fs::write(&wav_path, out).unwrap();
        }
        let local_tracks = crate::scan(std::slice::from_ref(&local_dir), None);
        assert_eq!(local_tracks.len(), 1);

        let events: Arc<Mutex<Vec<(u128, SmEvent)>>> = Arc::new(Mutex::new(Vec::new()));
        let t0 = Instant::now();
        let ev_clone = Arc::clone(&events);
        let apple = macos::spawn_with_emitter(move |ev| {
            let ms = t0.elapsed().as_millis();
            ev_clone.lock().unwrap().push((ms, ev));
        });

        // 1st library load
        let t1 = Instant::now();
        let (tx1, rx1) = mpsc::channel();
        apple.send(Cmd::Library {
            local_folders: vec![local_dir.clone()],
            reply: tx1,
        });
        let lib1 = rx1.recv_timeout(Duration::from_secs(30)).unwrap().unwrap();
        let load1_ms = t1.elapsed().as_millis();

        // 2nd library load
        let t2 = Instant::now();
        let (tx2, rx2) = mpsc::channel();
        apple.send(Cmd::Library {
            local_folders: vec![local_dir.clone()],
            reply: tx2,
        });
        let lib2 = rx2.recv_timeout(Duration::from_secs(30)).unwrap().unwrap();
        let load2_ms = t2.elapsed().as_millis();

        let (ftx, frx) = mpsc::channel();
        apple.send(Cmd::Favorites {
            local_folders: vec![local_dir.clone()],
            reply: ftx,
        });
        let favs = frx.recv_timeout(Duration::from_secs(30)).unwrap().unwrap();

        println!(
            "loads: first={}ms ({} songs), second={}ms ({} songs), favorites={} (playlists=0, songs-only API)",
            load1_ms,
            lib1.len(),
            load2_ms,
            lib2.len(),
            favs.len()
        );
        assert_eq!(lib1.len(), lib2.len());
        let candidates: Vec<&Track> = lib1.iter().filter(|t| t.secs >= 25.0).take(2).collect();
        assert_eq!(candidates.len(), 2);
        let (a1, a2) = (candidates[0], candidates[1]);

        // Queue item 1: Apple #1 (play -> pause -> resume -> seek -> volume -> natural end)
        apple.send(Cmd::Play {
            gen: 1,
            path: a1.path.clone(),
            start_at: 0.0,
            volume: 0.25,
        });
        std::thread::sleep(Duration::from_millis(2000));
        assert!(events
            .lock()
            .unwrap()
            .iter()
            .any(|(_, e)| matches!(e, SmEvent::Position(_, _))));

        apple.send(Cmd::Pause { gen: 1 });
        std::thread::sleep(Duration::from_millis(600));
        apple.send(Cmd::Resume { gen: 1, volume: 0.25 });
        std::thread::sleep(Duration::from_millis(500));

        apple.send(Cmd::Seek { gen: 1, secs: 12.0 });
        std::thread::sleep(Duration::from_millis(600));
        let seek_pos = events
            .lock()
            .unwrap()
            .iter()
            .rev()
            .find_map(|(_, e)| match e {
                SmEvent::Position(p, _) => Some(*p),
                _ => None,
            })
            .unwrap_or(0.0);
        assert!((seek_pos - 12.0).abs() < 2.0, "seek landed at {seek_pos}");
        println!("apple #1: play/pause/resume/seek(12.0s -> {:.2}s) ok", seek_pos);

        // Volume change to 0.35
        apple.send(Cmd::Volume { vol: 0.35 });
        std::thread::sleep(Duration::from_millis(300));

        // Seek near end of Apple #1 -> natural TrackEnded advances to local file
        apple.send(Cmd::Seek {
            gen: 1,
            secs: (a1.secs - 3.0).max(0.0),
        });
        let end_deadline = Instant::now() + Duration::from_secs(7);
        while Instant::now() < end_deadline {
            if events
                .lock()
                .unwrap()
                .iter()
                .any(|(_, e)| matches!(e, SmEvent::TrackEnded(_)))
            {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        std::thread::sleep(Duration::from_millis(400));
        let ended_1 = events
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, e)| matches!(e, SmEvent::TrackEnded(_)))
            .count();
        assert_eq!(ended_1, 1, "expected exactly 1 TrackEnded at end of Apple #1");
        println!("apple #1 -> natural end (TrackEnded={}): ok", ended_1);

        // Queue item 2: Local synthetic WAV plays to natural end
        apple.send(Cmd::Stop { gen: 2, ack: None });
        let mut sink = rodio::DeviceSinkBuilder::open_default_sink().expect("audio output");
        sink.log_on_drop(false);
        let local_player = rodio::Player::connect_new(sink.mixer());
        local_player.set_volume(0.15);
        let src = rodio::Decoder::try_from(std::fs::File::open(&local_tracks[0].path).unwrap()).unwrap();
        local_player.append(src);
        local_player.play();
        let local_deadline = Instant::now() + Duration::from_secs(4);
        while !local_player.empty() && Instant::now() < local_deadline {
            std::thread::sleep(Duration::from_millis(100));
        }
        assert!(local_player.empty(), "local synthetic WAV should finish naturally");
        println!("local file -> natural end: ok");

        // Queue item 3: Apple #2 plays after local finishes
        let pos_before_a2 = events
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, e)| matches!(e, SmEvent::Position(_, _)))
            .count();
        apple.send(Cmd::Play {
            gen: 3,
            path: a2.path.clone(),
            start_at: 0.0,
            volume: 0.25,
        });
        std::thread::sleep(Duration::from_millis(2200));
        let pos_after_a2 = events
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, e)| matches!(e, SmEvent::Position(_, _)))
            .count();
        assert!(pos_after_a2 > pos_before_a2, "expected position polls for Apple #2");
        println!("apple #2 started and polled ({} new ticks): ok", pos_after_a2 - pos_before_a2);

        // Pause Apple #2 cleanly and remove temp folder (caller restores volume/shuffle/repeat/paused).
        apple.send(Cmd::Pause { gen: 3 });
        std::thread::sleep(Duration::from_millis(250));
        let _ = std::fs::remove_dir_all(&local_dir);
    }

    /// Read-only live test for Apple Music playlists: logs ONLY numbers (no playlist or song names)
    /// and never modifies the Music library or favorites.
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "controls live macOS Music.app (read-only)"]
    fn live_apple_playlists() {
        use std::time::{Duration, Instant};

        let apple = macos::spawn_with_emitter(|_| {});

        let t_lib = Instant::now();
        let (ltx, lrx) = mpsc::channel();
        apple.send(Cmd::Library {
            local_folders: Vec::new(),
            reply: ltx,
        });
        let lib = lrx.recv_timeout(Duration::from_secs(30)).unwrap().unwrap();
        let lib_ms = t_lib.elapsed().as_millis();

        let t_pl = Instant::now();
        let (ptx, prx) = mpsc::channel();
        apple.send(Cmd::Playlists {
            local_folders: Vec::new(),
            reply: ptx,
        });
        let (res, unmatched) = prx.recv_timeout(Duration::from_secs(30)).unwrap().unwrap();
        let pl_ms = t_pl.elapsed().as_millis();

        let smart_count = res.playlists.iter().filter(|p| p.smart).count();
        let shown_entries: usize = res.playlists.iter().map(|p| p.tracks.len()).sum();
        println!(
            "live_apple_playlists: library={} songs ({}ms), playlists={} (smart={}), shown_entries={}, extra_songs={}, unplayable_unmatched={}, playlists_time={}ms",
            lib.len(),
            lib_ms,
            res.playlists.len(),
            smart_count,
            shown_entries,
            res.songs.len(),
            unmatched,
            pl_ms
        );
        assert!(res.playlists.iter().all(|p| is_apple_playlist_id(&p.id) && !p.tracks.is_empty()));
        assert!(res.songs.iter().all(|t| t.extra && is_apple_path(&t.path)));
    }

    /// Live test for extra playlist song playback (5s play, seek, pause) AND cold-start lookup
    /// after restart (without building the playlist index first), plus Apple->local stop-handoff
    /// timing while a library reload runs. Never logs song/artist/playlist names.
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "controls live macOS Music.app"]
    fn live_extra_song_and_reload_handoff() {
        use std::sync::{Arc, Mutex};
        use std::time::{Duration, Instant};

        let events: Arc<Mutex<Vec<(u128, SmEvent)>>> = Arc::new(Mutex::new(Vec::new()));
        let t0 = Instant::now();
        let ev_clone = Arc::clone(&events);
        let apple = macos::spawn_with_emitter(move |ev| {
            ev_clone.lock().unwrap().push((t0.elapsed().as_millis(), ev));
        });

        let (ltx, lrx) = mpsc::channel();
        apple.send(Cmd::Library {
            local_folders: Vec::new(),
            reply: ltx,
        });
        let _lib = lrx.recv_timeout(Duration::from_secs(30)).unwrap().unwrap();

        let t_pl = Instant::now();
        let (ptx, prx) = mpsc::channel();
        apple.send(Cmd::Playlists {
            local_folders: Vec::new(),
            reply: ptx,
        });
        let (res, unmatched) = prx.recv_timeout(Duration::from_secs(30)).unwrap().unwrap();
        let pl_ms = t_pl.elapsed().as_millis();
        let shown_entries: usize = res.playlists.iter().map(|p| p.tracks.len()).sum();
        println!(
            "playlists_load: {}ms, playlists={}, shown_entries={}, extra_songs={}, unplayable={}",
            pl_ms,
            res.playlists.len(),
            shown_entries,
            res.songs.len(),
            unmatched
        );

        // Pick one playlist-only song (>= 30s) not in the library.
        let extra = res
            .songs
            .iter()
            .find(|t| t.secs >= 30.0)
            .expect("expected at least one playlist-only song >= 30s");
        let extra_path = extra.path.clone();

        // Verify cover_art finds this playlist-only song.
        let (ctx, crx) = mpsc::channel();
        apple.send(Cmd::CoverArt {
            path: extra_path.clone(),
            reply: ctx,
        });
        let cov = crx.recv_timeout(Duration::from_secs(10)).unwrap();
        println!(
            "extra_song_cover_bytes={}",
            cov.as_ref().map_or(0, Vec::len)
        );

        // Test cold-start playback on a fresh worker (simulating Plinth restart with empty index!)
        // AND muted start_at seek (start_at = 15.0s -> restores volume to 0.25).
        let cold_events: Arc<Mutex<Vec<SmEvent>>> = Arc::new(Mutex::new(Vec::new()));
        let cold_clone = Arc::clone(&cold_events);
        let cold_apple = macos::spawn_with_emitter(move |ev| {
            cold_clone.lock().unwrap().push(ev);
        });
        cold_apple.send(Cmd::Play {
            gen: 1,
            path: extra_path.clone(),
            start_at: 15.0,
            volume: 0.25,
        });
        std::thread::sleep(Duration::from_secs(5));
        let pos_after_start = cold_events
            .lock()
            .unwrap()
            .iter()
            .rev()
            .find_map(|e| match e {
                SmEvent::Position(p, _) => Some(*p),
                _ => None,
            })
            .unwrap_or(0.0);
        println!("cold_start_extra_song (5s, start_at=15.0s): pos={:.2}s", pos_after_start);
        assert!(pos_after_start >= 14.0, "expected start_at seek near 15s, got {pos_after_start}");

        // Seek to 25.0s, verify, then pause.
        cold_apple.send(Cmd::Seek { gen: 1, secs: 25.0 });
        std::thread::sleep(Duration::from_millis(700));
        let pos_after_seek = cold_events
            .lock()
            .unwrap()
            .iter()
            .rev()
            .find_map(|e| match e {
                SmEvent::Position(p, _) => Some(*p),
                _ => None,
            })
            .unwrap_or(0.0);
        println!("extra_song_seek (25.0s): pos={:.2}s", pos_after_seek);
        assert!((pos_after_seek - 25.0).abs() < 3.0);

        cold_apple.send(Cmd::Pause { gen: 1 });
        std::thread::sleep(Duration::from_millis(400));

        // Review Fix 1 live test: while an Apple song plays, fire a library reload, then
        // immediately request Apple -> local stop_and_wait and measure the handoff delay!
        apple.send(Cmd::Play {
            gen: 10,
            path: extra_path,
            start_at: 0.0,
            volume: 0.20,
        });
        std::thread::sleep(Duration::from_millis(2000));

        // Start a library reload on the same worker, then immediately switch to a local file.
        let (rl_tx, rl_rx) = mpsc::channel();
        apple.send(Cmd::Library {
            local_folders: Vec::new(),
            reply: rl_tx,
        });
        std::thread::sleep(Duration::from_millis(30));

        let t_handoff = Instant::now();
        let confirmed = apple.stop_and_wait(11, Duration::from_secs(2));
        let stop_ms = t_handoff.elapsed().as_millis();
        // Start synthetic local tone right after stop confirmation.
        let mut sink = rodio::DeviceSinkBuilder::open_default_sink().expect("audio output");
        sink.log_on_drop(false);
        let local_player = rodio::Player::connect_new(sink.mixer());
        local_player.set_volume(0.15);
        let samples: Vec<f32> = (0..22_050)
            .map(|i| (i as f32 / 44_100.0 * 440.0 * std::f32::consts::TAU).sin() * 0.15)
            .collect();
        local_player.append(rodio::buffer::SamplesBuffer::new(
            rodio::math::nz!(1),
            rodio::math::nz!(44_100),
            samples,
        ));
        local_player.play();
        let local_start_ms = t_handoff.elapsed().as_millis();
        println!(
            "reload_handoff: stop_confirmed={}, stop_confirm_ms={}, local_start_ms={}",
            confirmed, stop_ms, local_start_ms
        );
        assert!(confirmed, "Apple stop should confirm before timeout even during library reload");
        assert!(stop_ms < 1500, "transport preemption should stop Music quickly, took {stop_ms}ms");

        std::thread::sleep(Duration::from_millis(300));
        local_player.clear();
        // Wait for the library reload to finish cleanly too.
        let _ = rl_rx.recv_timeout(Duration::from_secs(15));
    }
}
