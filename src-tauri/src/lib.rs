//! The Rust side of Plinth, an offline desktop audio player built on Tauri.
//!
//! The Svelte frontend owns the UI, the play queue and the settings; this crate does everything
//! that needs the OS. Each `#[tauri::command]` function here is called from the frontend with
//! `invoke`, and the backend reports back with Tauri events. In brief:
//!
//! - **Library**: [`scan_folders`] walks the chosen folders for audio files and reads their tags with
//!   `lofty`, keeping a tag cache (`tags-v4.json` in app data) so unchanged files are not read
//!   again. [`cached_tracks`] answers from that cache alone so the list shows at once on launch.
//!   A file watcher then rescans on changes and emits `library_changed`.
//! - **Playback**: [`play`], [`pause`], [`seek`], [`set_eq`], [`set_replaygain`],
//!   [`audio_devices`] and [`set_audio_device`] forward to [`player`], [`eq`] and [`replaygain`],
//!   which emit the playback and device events.
//! - **Tags**: [`write_tags`] edits a file's tags; [`save_online_tags`] embeds fetched art and
//!   lyrics.
//! - **Online look-ups**: [`fetch_lyrics`] and [`fetch_cover`] call free web services through
//!   [`online`], which caches the answers in app data.
//! - **Downloads**: [`download_audio`] runs yt-dlp to save a URL's audio into the library,
//!   emitting `download_progress`.
//! - **Playlists**: [`load_playlists`] and [`save_playlists`] keep `playlists.json` in app data.
//! - **Windows and the OS**: [`open_popout`] opens the always-on-top mini player, and
//!   [`set_now_playing`] feeds the OS media controls, whose keys arrive as `media_key` events.
//!
//! Commands that touch the disk run their work through `spawn_blocking`, so the UI never waits on
//! file I/O. Errors go back to the frontend as plain `String` messages.
//!
//! Almost everything in this crate is private, so build these docs with
//! `cargo doc --document-private-items --open`.
#![allow(rustdoc::private_intra_doc_links)]
use std::{path::{Path, PathBuf}, sync::{mpsc::Sender, Arc, Mutex}, time::Duration};
use notify_debouncer_mini::{
    new_debouncer,
    notify::{RecommendedWatcher, RecursiveMode},
    DebounceEventResult, DebouncedEventBatch, Debouncer,
};
use souvlaki::{MediaControlEvent, MediaControls, MediaMetadata, MediaPlayback, PlatformConfig};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tokio::{io::{AsyncBufReadExt, AsyncReadExt, BufReader}, process::Command};

mod apple;
mod artist;
mod catalog;
mod eq;
mod listenbrainz;
mod m3u;
mod moved;
mod online;
mod player;
mod replaygain;
mod spectrum;
mod thumbs;

fn is_false(b: &bool) -> bool {
    !*b
}

/// One audio file in the library, as the frontend sees it. Also the value stored in the tag cache.
///
/// Every file found is listed, even one whose tags cannot be read: it then has its filename as
/// the title and no other metadata (see [`read_track_with`]).
#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, PartialEq)]
struct Track {
    /// Full path to the file; it is also the track's identity everywhere.
    path: String,
    /// The tagged title, or the filename without its extension (and without a leading track
    /// number) when the file has none.
    title: String,
    /// The track artist tag.
    artist: Option<String>,
    /// The album artist tag, preferred over `artist` for grouping and look-ups.
    album_artist: Option<String>,
    /// The album tag.
    album: Option<String>,
    /// Track number from the tags, else from a filename like `01 - Song.mp3`.
    track_no: Option<u32>,
    /// Disc number.
    disc: Option<u32>,
    /// Release year.
    year: Option<u32>,
    /// International Standard Recording Code, used to match tracks across libraries.
    #[serde(default)]
    isrc: Option<String>,
    /// The genre tag.
    #[serde(default)]
    genre: Option<String>,
    /// Length in seconds; `0.0` when the audio could not be parsed.
    secs: f64,
    /// When the file was added: its creation time in unix seconds (see [`added_at`]).
    ///
    /// `#[serde(default)]` lets a cache file written before this field existed still load; its
    /// entries get a real value on the next scan.
    #[serde(default)]
    added: u64,
    /// `true` for Apple Music songs that appear only in playlists and not in the user's library.
    #[serde(default, skip_serializing_if = "is_false")]
    extra: bool,
}

/// A file's creation time in unix seconds, its mtime where the OS keeps no birth time, else 0.
fn added_at(m: Option<&std::fs::Metadata>) -> u64 {
    m.and_then(|m| m.created().or_else(|_| m.modified()).ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_secs())
}

/// Reads a [`Track`] from the file at `path`. Never fails; see [`read_track_with`].
fn read_track(path: &Path) -> Track {
    let meta = std::fs::metadata(path).ok();
    read_track_with(path, meta.as_ref())
}

/// Reads a [`Track`] from the file at `path`, as completely as the file allows.
///
/// `meta` is the file's metadata when the caller already read it, so the added date costs no
/// second `stat`.
///
/// This never fails. A file whose audio is damaged is read again for its tags alone (its length
/// is then `0.0`), and a file with no readable tags at all keeps its filename as the title. When
/// the tags have no track number it is taken from the filename (see [`filename_number`]), and
/// for an untagged title that number is also stripped from the front of the name.
fn read_track_with(path: &Path, meta: Option<&std::fs::Metadata>) -> Track {
    use lofty::{prelude::*, tag::ItemKey};
    let stem = path.file_stem().map_or(String::new(), |s| s.to_string_lossy().into_owned());
    let mut t = Track {
        path: path.to_string_lossy().into_owned(),
        title: stem,
        artist: None,
        album_artist: None,
        album: None,
        track_no: None,
        disc: None,
        year: None,
        isrc: None,
        genre: None,
        secs: 0.0,
        added: added_at(meta),
        extra: false,
    };
    // Truncated/mislabeled audio fails the strict read but its tags are often intact: retry without
    // parsing audio properties (duration stays 0). Still unreadable: keep it listed by filename.
    let file = lofty::read_from_path(path).or_else(|_| -> Result<_, Box<dyn std::error::Error>> {
        Ok(lofty::probe::Probe::open(path)?
            .options(lofty::config::ParseOptions::new().read_properties(false))
            .read()?)
    });
    let mut tagged_title = false;
    if let Ok(f) = &file {
        t.secs = f.properties().duration().as_secs_f64();
    }
    if let Some(tag) = file.as_ref().ok().and_then(|f| f.primary_tag().or_else(|| f.first_tag())) {
        let own = |s: Option<std::borrow::Cow<str>>| s.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty());
        if let Some(title) = own(tag.title()) {
            t.title = title;
            tagged_title = true;
        }
        t.artist = own(tag.artist());
        t.album = own(tag.album());
        t.album_artist = own(tag.get_string(ItemKey::AlbumArtist).map(Into::into));
        t.track_no = tag.track();
        t.disc = tag.disk();
        t.year = tag.date().map(|d| d.year as u32);
        t.isrc = own(tag.get_string(ItemKey::Isrc).map(Into::into));
        t.genre = own(tag.genre());
    }
    // mixtapes often carry the order only in filenames: "01 - Song.mp3"
    if t.track_no.is_none() {
        t.track_no = filename_number(path);
    }
    // an untagged title is the filename; drop its "08 - " prefix once that became the track number
    if !tagged_title && t.track_no.is_some() {
        let rest = t.title.trim_start_matches(|c: char| c.is_ascii_digit());
        t.title = rest.trim_start_matches(|c: char| matches!(c, '-' | '.' | '_' | ' ')).to_string();
    }
    t
}

/// The track number at the start of a filename, as in `01 - Song.mp3` or `7. Song.mp3`.
///
/// Only one to three digits followed by a separator (`-`, `.`, `_` or a space) and more text
/// count, so `1999.mp3` and `2024 Mix.mp3` are not read as track numbers.
fn filename_number(path: &Path) -> Option<u32> {
    let stem = path.file_stem()?.to_str()?;
    let digits: String = stem.chars().take_while(|c| c.is_ascii_digit()).collect();
    let rest = &stem[digits.len()..];
    // require a separator so "2 Chainz.mp3" or "1999.mp3" aren't read as track numbers
    let sep = rest.starts_with(|c: char| matches!(c, '-' | '.' | '_' | ' ') ) && rest.len() > 1;
    (!digits.is_empty() && digits.len() <= 3 && sep).then(|| digits.parse().ok()).flatten()
}

/// The editable tags for [`write_tags_at`]. Each field replaces the file's tag; `None` removes it.
struct Tags {
    /// Title.
    title: Option<String>,
    /// Track artist.
    artist: Option<String>,
    /// Album.
    album: Option<String>,
    /// Album artist.
    album_artist: Option<String>,
    /// Release year; must fit in a `u16`.
    year: Option<u32>,
    /// Track number.
    track_no: Option<u32>,
    /// Disc number.
    disc: Option<u32>,
}

/// Writes `t` into the primary tag of the audio file at `path` and returns the file re-read as a
/// [`Track`].
///
/// A file with no tag yet gets one of its format's usual kind (ID3v2 for MP3, Vorbis comments for
/// FLAC, and so on). Other tags in the file are left alone.
///
/// # Errors
///
/// When the path is not a file, is not an audio file by extension, cannot be parsed, cannot
/// hold tags, or cannot be saved, or when the year does not fit in a `u16`.
fn write_tags_at(path: &Path, t: Tags) -> Result<Track, String> {
    if path.to_str().is_some_and(apple::is_apple_path) {
        return Err("Tags cannot be edited for Apple Music tracks.".into());
    }
    use lofty::{config::WriteOptions, file::AudioFile, prelude::*, tag::{items::Timestamp, Tag}};
    if !path.is_file() {
        return Err(format!("No such file: {}", path.display()));
    }
    if !is_audio(path) {
        return Err(format!("Not an audio file: {}", path.display()));
    }
    let mut file = lofty::read_from_path(path).map_err(|e| format!("Could not read {}: {e}", path.display()))?;
    // a file with no tag yet gets one of its own format's; a stray secondary tag is left as it is
    if file.primary_tag().is_none() {
        let tag_type = file.primary_tag_type();
        file.insert_tag(Tag::new(tag_type));
    }
    let tag = file.primary_tag_mut().ok_or_else(|| format!("{} cannot hold tags", path.display()))?;
    match t.title {
        Some(v) => tag.set_title(v),
        None => tag.remove_title(),
    }
    match t.artist {
        Some(v) => tag.set_artist(v),
        None => tag.remove_artist(),
    }
    match t.album {
        Some(v) => tag.set_album(v),
        None => tag.remove_album(),
    }
    // album artist has no accessor, only the item key
    match t.album_artist {
        Some(v) => {
            tag.insert_text(ItemKey::AlbumArtist, v);
        }
        None => tag.remove_key(ItemKey::AlbumArtist),
    }
    match t.year {
        Some(y) => tag.set_date(Timestamp {
            year: u16::try_from(y).map_err(|_| format!("Year {y} is out of range"))?,
            ..Default::default()
        }),
        None => tag.remove_date(),
    }
    match t.track_no {
        Some(n) => tag.set_track(n),
        None => tag.remove_track(),
    }
    match t.disc {
        Some(n) => tag.set_disk(n),
        None => tag.remove_disk(),
    }
    file.save_to_path(path, WriteOptions::default())
        .map_err(|e| format!("Could not save {}: {e}", path.display()))?;
    Ok(read_track(path))
}

/// Embeds fetched art and lyrics into the audio file at `path`, leaving every other tag as it is.
///
/// - `art` replaces the file's front cover. Any other pictures (a back cover, say) are kept.
/// - `lyrics` stores the plain text if there is any, else the synced LRC text. ID3v2 files get it
///   in the unsynchronised-lyrics frame, other formats in their lyrics field.
///
/// Passing `None` for both still re-saves the file but changes nothing.
///
/// # Errors
///
/// When the path is not a file, is not an audio file, or cannot be read or saved.
fn write_online_at(path: &Path, art: Option<Vec<u8>>, lyrics: Option<online::Lyrics>) -> Result<(), String> {
    if path.to_str().is_some_and(apple::is_apple_path) {
        return Err("Cannot save art or lyrics into an Apple Music track.".into());
    }
    use lofty::{
        config::WriteOptions,
        file::AudioFile,
        picture::{Picture, PictureType},
        prelude::*,
        tag::{ItemKey, Tag},
    };
    if !path.is_file() {
        return Err(format!("No such file: {}", path.display()));
    }
    if !is_audio(path) {
        return Err(format!("Not an audio file: {}", path.display()));
    }
    let mut file = lofty::read_from_path(path).map_err(|e| format!("Could not read {}: {e}", path.display()))?;
    if file.primary_tag().is_none() {
        let tag_type = file.primary_tag_type();
        file.insert_tag(Tag::new(tag_type));
    }
    let tag = file.primary_tag_mut().ok_or_else(|| format!("{} cannot hold tags", path.display()))?;
    if let Some(bytes) = art {
        // the frame must say what the bytes are: without a MIME most readers skip the picture
        let mime = online::image_mime(&bytes);
        let pic = Picture::unchecked(bytes).pic_type(PictureType::CoverFront).mime_type(mime).build();
        // a second front cover confuses every reader, so the old one goes; other pictures stay as they are
        tag.remove_picture_type(PictureType::CoverFront);
        tag.push_picture(pic);
    }
    if let Some(l) = lyrics {
        if let Some(text) = l.plain.or(l.synced) {
            // ID3v2 has no field for a synced sheet, only for plain text; UnsyncLyrics is that one
            let key = if tag.tag_type() == lofty::tag::TagType::Id3v2 { ItemKey::UnsyncLyrics } else { ItemKey::Lyrics };
            tag.insert_text(key, text);
        }
    }
    file.save_to_path(path, WriteOptions::default())
        .map_err(|e| format!("Could not save {}: {e}", path.display()))
}

/// **Command.** Writes the tag editor's fields into a file and returns the updated [`Track`].
///
/// Strings are trimmed, and a blank one removes that tag, so the editor can send its text boxes
/// as they are. Numbers set to `None` are removed too. See [`write_tags_at`] for the errors.
#[tauri::command]
async fn write_tags(
    path: String,
    title: Option<String>,
    artist: Option<String>,
    album: Option<String>,
    album_artist: Option<String>,
    year: Option<u32>,
    track_no: Option<u32>,
    disc: Option<u32>,
) -> Result<Track, String> {
    if apple::is_apple_path(&path) {
        return Err("Tags cannot be edited for Apple Music tracks.".into());
    }
    // blank fields read as "remove", so the UI can send its text boxes untouched
    let own = |s: Option<String>| s.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty());
    let tags = Tags {
        title: own(title),
        artist: own(artist),
        album: own(album),
        album_artist: own(album_artist),
        year,
        track_no,
        disc,
    };
    let path = PathBuf::from(path);
    // writing is disk I/O: keep it off the main thread, like scan_folders
    tauri::async_runtime::spawn_blocking(move || write_tags_at(&path, tags))
        .await
        .map_err(|e| e.to_string())?
}

/// Makes sure yt-dlp and ffmpeg are installed under `<app data>/libs`, downloading them on first
/// use, and returns the path to the yt-dlp executable.
async fn ensure_binaries(app: &AppHandle) -> Result<PathBuf, String> {
    let base = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let libs_dir = base.join("libs");
    let downloads_dir = base.join("downloads");

    // Download binaries using yt-dlp crate helper if not already present
    yt_dlp::Downloader::with_new_binaries(&libs_dir, &downloads_dir)
        .await
        .map_err(|e| format!("Installing yt-dlp/ffmpeg failed: {e}"))?;

    #[cfg(target_os = "windows")]
    let binary = libs_dir.join("yt-dlp.exe");
    #[cfg(not(target_os = "windows"))]
    let binary = libs_dir.join("yt-dlp");

    Ok(binary)
}

/// Marks yt-dlp's progress lines on stdout, so they can be told apart from the final file path.
const PROGRESS_TAG: &str = "PLINTH_PROGRESS";

/// Parses a progress line, `PLINTH_PROGRESS <downloaded> <total> <estimate>`, into a fraction in
/// `0.0..=1.0`.
///
/// yt-dlp writes `NA` for a value it does not know. The exact total is used when known, else the
/// estimate. Returns `None` for any other line, or when neither total is known.
fn progress_frac(line: &str) -> Option<f64> {
    let mut it = line.strip_prefix(PROGRESS_TAG)?.split_whitespace().map(|v| v.parse::<f64>().ok());
    let (done, total, est) = (it.next()??, it.next().flatten(), it.next().flatten());
    let total = total.or(est).filter(|t| *t > 0.0)?;
    Some((done / total).clamp(0.0, 1.0))
}

/// **Command.** Downloads the audio of a web page (anything yt-dlp supports) as an M4A file and
/// returns it as a [`Track`].
///
/// The file is saved in `dir` (the user's library folder) or, without one, in
/// `<app data>/downloads`, named after the video's title, with its metadata and thumbnail
/// embedded. yt-dlp and ffmpeg are fetched on first use (see [`ensure_binaries`]). While it runs,
/// `download_progress` events carry the progress as a fraction from `0.0` to `1.0`.
///
/// # Errors
///
/// When the URL is not `http(s)`, the tools cannot be installed, yt-dlp fails (its stderr is
/// included), or it finishes without naming the file it wrote.
#[tauri::command]
async fn download_audio(
    app: AppHandle,
    url: String,
    dir: Option<String>,
) -> Result<Track, String> {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err("Not a valid URL".into());
    }

    let binary = ensure_binaries(&app).await?;
    let base = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let libs_dir = base.join("libs");
    // save into the user's chosen library folder, else the app-data fallback
    let downloads_dir = dir.map(PathBuf::from).unwrap_or_else(|| base.join("downloads"));

    std::fs::create_dir_all(&downloads_dir).map_err(|e| e.to_string())?;

    let output_template = downloads_dir.join("%(title)s.%(ext)s");

    // TODO: Figure out how to use yt_dlp without timeout issues instead of using a system call
    // to access yt_dlp directly.
    let mut child = Command::new(&binary)
        .arg("-x")
        .arg("--audio-format")
        .arg("m4a")
        .arg("--audio-quality")
        .arg("0")
        .arg("--embed-metadata")
        .arg("--embed-thumbnail")
        .arg("--convert-thumbnails")
        .arg("jpg")
        .arg("--ffmpeg-location")
        .arg(&libs_dir)
        .arg("-o")
        .arg(&output_template)
        .arg("--no-playlist")
        .arg("--force-ipv4")
        // --print implies quiet, so progress needs asking for explicitly
        .arg("--newline")
        .arg("--progress")
        .arg("--progress-template")
        .arg(format!("download:{PROGRESS_TAG} %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s"))
        .arg("--print")
        .arg("after_move:filepath")
        .arg(&url)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to execute process: {e}"))?;

    // drain stderr concurrently so a full pipe can't stall yt-dlp
    let mut stderr = child.stderr.take().unwrap();
    let err_task = tauri::async_runtime::spawn(async move {
        let mut buf = String::new();
        let _ = stderr.read_to_string(&mut buf).await;
        buf
    });

    // progress lines carry the tag; the last other non-empty line is the final file path
    let mut final_path = String::new();
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        if let Some(f) = progress_frac(&line) {
            let _ = app.emit("download_progress", f);
        } else if !line.trim().is_empty() {
            final_path = line.trim().to_string();
        }
    }

    let status = child.wait().await.map_err(|e| e.to_string())?;
    if !status.success() {
        let err_msg = err_task.await.unwrap_or_default();
        return Err(format!("yt-dlp failed: {err_msg}"));
    }

    if final_path.is_empty() {
        return Err("Download completed but no file path was returned.".into());
    }

    Ok(read_track(Path::new(&final_path)))
}

/// Which playback engine currently owns transport controls.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ActiveEngine {
    None,
    Local,
    Apple,
}

/// Shared router state coordinating the local rodio engine and the macOS Apple Music engine.
struct Router {
    active: ActiveEngine,
    gen: u64,
    volume: f32,
    local_folders: Vec<PathBuf>,
    /// Commands for the local engine, kept back while Music.app stops: a file's start and what the
    /// user did since (pause, seek). `None` when nothing waits.
    waiting: Option<Vec<player::Cmd>>,
}

impl Router {
    /// Sends `cmd` to the local engine, or keeps it in order behind a start that still waits.
    fn local(&mut self, tx: &Mutex<Sender<player::Cmd>>, cmd: player::Cmd) {
        match &mut self.waiting {
            Some(w) => w.push(cmd),
            None => {
                let _ = tx.lock().unwrap().send(cmd);
            }
        }
    }
}

/// Tauri-managed state: channels to both playback engines, router state, Apple library metadata
/// cache, and the shared live DSP settings.
struct Audio {
    tx: Arc<Mutex<Sender<player::Cmd>>>,
    apple: apple::AppleHandle,
    router: Arc<Mutex<Router>>,
    apple_tracks: Mutex<std::collections::HashMap<String, Track>>,
    eq: Arc<eq::EqState>,
    rg: Arc<replaygain::ReplayGainState>,
}

/// How long an Apple -> local switch waits for Music.app to confirm stopping before starting the
/// local file anyway.
const APPLE_STOP_WAIT_TIMEOUT: Duration = Duration::from_secs(2);

/// Completes an Apple -> local handoff off the main thread without holding `router` while waiting
/// for Music.app to confirm stop. Does nothing if a newer `play` superseded `expected_gen`.
fn finish_apple_to_local(
    expected_gen: u64,
    router: &Mutex<Router>,
    local_tx: &Mutex<Sender<player::Cmd>>,
    wait_stop: impl FnOnce(u64, Duration) -> bool,
) {
    let _confirmed = wait_stop(expected_gen, APPLE_STOP_WAIT_TIMEOUT);
    // held over the sends, so a newer command always comes after these
    let mut r = router.lock().unwrap();
    if r.gen != expected_gen {
        return;
    }
    for cmd in r.waiting.take().unwrap_or_default() {
        let _ = local_tx.lock().unwrap().send(cmd);
    }
}

/// Sends a command to the audio thread. If the thread is gone it is dropped.
fn send(a: &State<Audio>, c: player::Cmd) {
    let _ = a.tx.lock().unwrap().send(c);
}

/// Builds a [`Track`] for online lyrics/cover look-ups: from the cached Apple library row (or
/// supplied metadata) for `"apple:"` paths, or from disk for local files.
fn track_for_lookup(
    apple_tracks: &std::collections::HashMap<String, Track>,
    path: &str,
    artist: Option<&str>,
    title: Option<&str>,
    album: Option<&str>,
    secs: Option<f64>,
) -> Track {
    if apple::is_apple_path(path) {
        if let Some(mut t) = apple_tracks.get(path).cloned() {
            if t.album.is_none() {
                t.album = album.map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned);
            }
            if t.secs <= 0.0 {
                if let Some(s) = secs.filter(|s| s.is_finite() && *s > 0.0) {
                    t.secs = s;
                }
            }
            return t;
        }
        let clean = |s: Option<&str>| s.map(str::trim).filter(|v| !v.is_empty()).map(str::to_owned);
        return Track {
            path: path.to_owned(),
            title: clean(title).unwrap_or_default(),
            artist: clean(artist),
            album_artist: None,
            album: clean(album),
            track_no: None,
            disc: None,
            year: None,
            isrc: None,
            genre: None,
            secs: secs.filter(|s| s.is_finite() && *s > 0.0).unwrap_or(0.0),
            added: 0,
            extra: false,
        };
    }
    read_track(Path::new(path))
}

/// File extensions treated as audio, compared case-insensitively.
const AUDIO_EXT: &[&str] = &["mp3", "flac", "wav", "ogg", "aac", "m4a", "aif", "aiff"];

/// Recursively collects every audio file under `dir` into `out`. Folders that cannot be read are
/// skipped. So is what a link reaches inside `others`, the other chosen folders (canonical):
/// their own walk lists it. `linked` says a link led to `dir`.
fn walk(dir: &Path, others: &[PathBuf], linked: bool, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let link = entry.file_type().is_ok_and(|t| t.is_symlink());
        let is_dir = path.is_dir();
        if (link || (linked && is_dir))
            && !others.is_empty()
            && std::fs::canonicalize(&path).is_ok_and(|real| others.iter().any(|o| real.starts_with(o)))
        {
            continue;
        }
        if is_dir {
            walk(&path, others, linked || link, out);
        } else if is_audio(&path) {
            out.push(path);
        }
    }
}

/// Whether `path` has one of the [`AUDIO_EXT`] extensions. Only the name is checked, not the
/// contents.
fn is_audio(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| AUDIO_EXT.contains(&e.to_ascii_lowercase().as_str()))
}

/// Tauri-managed state: the watcher on the library folders, if one is running.
///
/// There is only ever one; [`watch`] replaces it when the library folders change, and dropping
/// the old one stops it.
struct Watch(Mutex<Option<Debouncer<RecommendedWatcher>>>);

/// How long the folder must stay quiet before a rescan, so a file copy or a download triggers one
/// rescan rather than one per chunk written.
const WATCH_DEBOUNCE: Duration = Duration::from_secs(1);

/// A scan's result, and the watcher's event. The frontend compares `roots` with its present folders:
/// a scan of an older set can finish last.
#[derive(serde::Serialize, Clone)]
struct Scanned {
    /// The folders that were asked for.
    roots: Vec<String>,
    /// Those of `roots` that are not there now (disk removed, folder deleted).
    missing: Vec<String>,
    /// Every track, sorted as [`sort_tracks`] does.
    tracks: Vec<Track>,
}

fn scan_library(roots: Vec<String>, cache: &Path) -> Scanned {
    let missing = roots.iter().filter(|r| !Path::new(r).is_dir()).cloned().collect();
    let paths: Vec<PathBuf> = roots.iter().map(PathBuf::from).collect();
    let tracks = scan(&paths, Some(cache));
    Scanned { roots, missing, tracks }
}

/// Starts watching `roots` recursively, replacing any earlier watcher (see [`Watch`]). A folder
/// that cannot be watched is left out.
///
/// When audio files or folders change, it waits for [`WATCH_DEBOUNCE`] of quiet, rescans all
/// folders through the tag cache at `cache`, and emits `library_changed` with a [`Scanned`].
fn watch(app: &AppHandle, roots: Vec<String>, cache: PathBuf) -> Result<(), String> {
    let (emit_app, scan_roots) = (app.clone(), roots.clone());
    let mut debouncer = new_debouncer(WATCH_DEBOUNCE, move |res: DebounceEventResult| {
        // Rescan is the backend saying it dropped events: take it as "something changed"
        let changed = match &res {
            Ok(DebouncedEventBatch::Rescan) => true,
            // a folder event (no extension) means audio moved with it
            Ok(DebouncedEventBatch::Events(events)) => {
                events.iter().any(|e| is_audio(&e.path) || e.path.extension().is_none())
            }
            _ => false,
        };
        if !changed {
            return;
        }
        let (app, roots, cache) = (emit_app.clone(), scan_roots.clone(), cache.clone());
        tauri::async_runtime::spawn_blocking(move || {
            let _ = app.emit("library_changed", scan_library(roots, &cache));
        });
    })
    .map_err(|e| e.to_string())?;
    for root in &roots {
        let _ = debouncer.watcher().watch(Path::new(root), RecursiveMode::Recursive);
    }
    // dropping the old one stops it
    *app.state::<Watch>().0.lock().unwrap() = Some(debouncer);
    Ok(())
}

/// Whether two paths name one folder. On Unix this compares device and inode, so links and another
/// letter case on a case-blind file system count as the same.
fn same_dir(a: &Path, b: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let id = |p: &Path| std::fs::metadata(p).ok().map(|m| (m.dev(), m.ino()));
        a == b || id(a).is_some_and(|i| id(b) == Some(i))
    }
    #[cfg(not(unix))]
    {
        let real = |p: &Path| std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
        real(a) == real(b)
    }
}

/// Whether `child` is somewhere below `parent`, by its written path or where its links lead.
fn is_below(child: &Path, parent: &Path) -> bool {
    let real = std::fs::canonicalize(child).unwrap_or_else(|_| child.to_path_buf());
    [child, &real].iter().any(|c| c.ancestors().skip(1).any(|a| same_dir(a, parent)))
}

/// **Command.** Refuses a folder that would list songs of `folders` a second time.
#[tauri::command]
fn check_folder(path: String, folders: Vec<String>) -> Result<(), String> {
    let new = Path::new(&path);
    for f in &folders {
        let old = Path::new(f);
        if same_dir(new, old) {
            return Err(format!("This folder is already in your library as {f}."));
        }
        if is_below(new, old) {
            return Err(format!("This folder is inside {f}, which is already in your library."));
        }
        if is_below(old, new) {
            return Err(format!("This folder holds {f}. Remove that folder first, then add this one."));
        }
    }
    Ok(())
}

/// **Command.** Scans the library folders and returns all their tracks.
///
/// Uses and refreshes the tag cache, so only new or changed files are read. A folder that is not
/// there is reported in `missing` and keeps its cached tracks. Afterwards it starts a watcher on
/// the folders (see [`watch`]); if that fails the scan result is still returned.
#[tauri::command]
async fn scan_folders(app: AppHandle, paths: Vec<String>, a: State<'_, Audio>) -> Result<Scanned, String> {
    let cache = app.path().app_data_dir().map_err(|e| e.to_string())?.join("tags-v4.json");
    let roots: Vec<PathBuf> = paths.iter().map(PathBuf::from).collect();
    a.router.lock().unwrap().local_folders = roots.clone();
    let (scan_roots, scan_cache) = (paths.clone(), cache.clone());
    // sync commands run on the main thread; tag reads would freeze the UI
    let scanned = tauri::async_runtime::spawn_blocking(move || scan_library(scan_roots, &scan_cache))
        .await
        .map_err(|e| e.to_string())?;
    // a slower scan of an older set must not take the watcher back
    if a.router.lock().unwrap().local_folders == roots {
        // no watcher only means no live updates; the scan itself still worked
        let _ = watch(&app, paths, cache);
    }
    Ok(scanned)
}

/// **Command.** The tracks the tag cache holds for the folders, without reading any audio file.
///
/// The frontend calls this on launch to show the library at once, then calls [`scan_folders`] to
/// catch up with whatever changed.
#[tauri::command]
async fn cached_tracks(app: AppHandle, paths: Vec<String>) -> Result<Vec<Track>, String> {
    let cache = app.path().app_data_dir().map_err(|e| e.to_string())?.join("tags-v4.json");
    let roots: Vec<PathBuf> = paths.iter().map(PathBuf::from).collect();
    tauri::async_runtime::spawn_blocking(move || cached(&cache, &roots))
        .await
        .map_err(|e| e.to_string())
}

/// The tag cache, as stored in `tags-v4.json`: file path to `((mtime, size), track)`.
///
/// An entry is reused while the file's mtime and size still match its stamp (see [`stamp`]).
type Cache = std::collections::HashMap<String, ((u64, u64), Track)>;

/// Reads a file's metadata and its cache stamp, `(mtime in unix seconds, size in bytes)`, with a
/// single `stat`. Values that cannot be read are `0`.
fn stamp(p: &Path) -> (Option<std::fs::Metadata>, (u64, u64)) {
    let m = std::fs::metadata(p).ok();
    let mtime = m
        .as_ref()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_secs());
    let size = m.as_ref().map_or(0, |m| m.len());
    (m, (mtime, size))
}

/// Writes a cache file through a temp beside it, then renames over it: two scans writing at once, or
/// one that dies midway, leave the previous file whole rather than half of two.
fn write_atomic(file: &Path, bytes: &[u8]) -> std::io::Result<()> {
    static N: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp = file.with_extension(format!("{n}.tmp"));
    std::fs::write(&tmp, bytes)?;
    std::fs::rename(&tmp, file)
}

/// Finds every audio file under `roots` and returns them as sorted [`Track`]s.
///
/// With a `cache_file`, a file whose stamp matches its cache entry is taken from the cache and
/// only the rest are read. The cache is then rewritten with just the files seen, so deleted files
/// drop out. A root that is not there (disk removed) keeps its cache entries and lists them, so one
/// missing folder never empties it. Without a cache every file is read.
fn scan(roots: &[PathBuf], cache_file: Option<&Path>) -> Vec<Track> {
    let mut files = Vec::new();
    let mut gone = Vec::new();
    for r in roots {
        if r.is_dir() {
            let others: Vec<PathBuf> =
                roots.iter().filter(|o| *o != r).filter_map(|o| std::fs::canonicalize(o).ok()).collect();
            walk(r, &others, false, &mut files);
        } else {
            gone.push(r);
        }
    }
    files.sort();
    // roots may overlap (library folder inside app data)
    files.dedup();

    let old: Cache = cache_file
        .and_then(|f| std::fs::read(f).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    let mut fresh = Cache::new();
    let mut out = Vec::with_capacity(files.len());
    for p in &files {
        let key = p.to_string_lossy().into_owned();
        let (meta, st) = stamp(p);
        let mut t = match old.get(&key) {
            Some((s, t)) if *s == st => t.clone(),
            _ => read_track_with(p, meta.as_ref()),
        };
        // set on every scan, cache hit or not: entries written before this field existed get a real
        // value here, and a file moved into the folder keeps its own creation time
        t.added = added_at(meta.as_ref());
        // only seen files survive: deleted ones are pruned
        fresh.insert(key, (st, t.clone()));
        out.push(t);
    }
    for (key, (st, t)) in &old {
        if gone.iter().any(|r| Path::new(key).starts_with(r)) && !fresh.contains_key(key) {
            fresh.insert(key.clone(), (*st, t.clone()));
            out.push(t.clone());
        }
    }
    if let (Some(f), Ok(b)) = (cache_file, serde_json::to_vec(&fresh)) {
        // a second scan may be writing too: never half a file
        let _ = write_atomic(f, &b);
    }

    sort_tracks(&mut out);
    out
}

/// Sorts tracks into library order: by album artist (else artist), album, disc, track number,
/// then path, ignoring case. Tracks missing a field sort before those that have it.
///
/// Both [`scan`] and [`cached`] use it, so the list does not reorder when the scan replaces the
/// cached view.
fn sort_tracks(tracks: &mut [Track]) {
    tracks.sort_by_cached_key(|t| {
        (
            t.album_artist.as_ref().or(t.artist.as_ref()).map(|s| s.to_lowercase()),
            t.album.as_ref().map(|s| s.to_lowercase()),
            t.disc,
            t.track_no,
            t.path.to_lowercase(),
        )
    });
}

/// The cache entries for files under `roots`, sorted, without touching the files themselves.
/// A missing or unreadable cache gives an empty list.
fn cached(cache_file: &Path, roots: &[PathBuf]) -> Vec<Track> {
    let cache: Cache = std::fs::read(cache_file)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    let mut out: Vec<Track> = cache
        .into_values()
        .map(|(_, t)| t)
        .filter(|t| roots.iter().any(|r| Path::new(&t.path).starts_with(r)))
        .collect();
    sort_tracks(&mut out);
    out
}

/// The key of an Apple Music song's small cover: one for the whole album, so that a playlist asks the
/// Music app once per album and not once per song.
fn apple_cover_key(t: &Track) -> String {
    match t.album.as_deref().map(str::trim).filter(|a| !a.is_empty()) {
        Some(album) => format!("apple-album:{}\0{album}", t.album_artist.as_deref().or(t.artist.as_deref()).unwrap_or_default()),
        None => t.path.clone(),
    }
}

/// **Command.** The songs of `paths` that have no small cover of size `px` on disk yet. Looks at file
/// dates only, so that getting covers ready costs next to nothing once it is done.
#[tauri::command]
async fn covers_missing(app: AppHandle, paths: Vec<String>, px: u32) -> Vec<String> {
    let Ok(dir) = app.path().app_cache_dir() else {
        return Vec::new();
    };
    let songs: Vec<(String, Option<String>)> = {
        let audio = app.state::<Audio>();
        let map = audio.apple_tracks.lock().unwrap();
        paths
            .into_iter()
            .map(|p| {
                let key = apple::is_apple_path(&p).then(|| apple_cover_key(&track_for_lookup(&map, &p, None, None, None, None)));
                (p, key)
            })
            .collect()
    };
    tauri::async_runtime::spawn_blocking(move || {
        let thumbs = thumbs::Thumbs::new(&dir, px);
        let missing = |(path, key): (String, Option<String>)| {
            let kept = match &key {
                Some(key) => thumbs.has(key, None),
                None => thumbs.has(&path, Some(Path::new(&path))),
            };
            (!kept).then_some(path)
        };
        songs.into_iter().filter_map(missing).collect()
    })
    .await
    .unwrap_or_default()
}

/// **Command.** A track's cover art as a `data:` URL, from local sources only; never the network.
///
/// It tries, in order: the picture embedded in the file, an image beside the file (see
/// [`find_cover`]), and art fetched earlier by [`fetch_cover`]. `artist` and `title` are the cleaned
/// names that look-up used, so art fetched for a download with no album tag is found again. `None`
/// when there is no art anywhere.
///
/// `px` asks for a small copy, kept on disk by [`thumbs`]; without it the picture comes as it is.
#[tauri::command]
async fn cover_art(
    app: AppHandle,
    path: String,
    artist: Option<String>,
    title: Option<String>,
    px: Option<u32>,
) -> Option<String> {
    let base = app.path().app_data_dir().ok();
    let thumbs = app.path().app_cache_dir().ok().zip(px).map(|(dir, px)| thumbs::Thumbs::new(&dir, px));
    let track = if apple::is_apple_path(&path) {
        let a = app.state::<Audio>();
        let track = {
            let map = a.apple_tracks.lock().unwrap();
            track_for_lookup(&map, &path, artist.as_deref(), title.as_deref(), None, None)
        };
        let key = apple_cover_key(&track);
        let kept = || {
            let (thumbs, key) = (thumbs.clone(), key.clone());
            async { tauri::async_runtime::spawn_blocking(move || thumbs?.get(&key, None)).await.ok().flatten() }
        };
        if let Some(bytes) = kept().await {
            return Some(online::data_url(&bytes));
        }
        // the Music app answers one at a time anyway, and the song before may be from the same album
        static ASK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
        let _turn = ASK.lock().await;
        if let Some(bytes) = kept().await {
            return Some(online::data_url(&bytes));
        }
        if let Some(bytes) = a.apple.cover_art(path.clone()).await {
            return tauri::async_runtime::spawn_blocking(move || {
                online::data_url(&thumbs::shrink(thumbs.as_ref(), &key, bytes))
            })
            .await
            .ok();
        }
        Some(track)
    } else {
        None
    };
    tauri::async_runtime::spawn_blocking(move || {
        let file = Path::new(&path);
        let found = if track.is_some() {
            None
        } else {
            if let Some(bytes) = thumbs.as_ref().and_then(|t| t.get(&path, Some(file))) {
                return Some(online::data_url(&bytes));
            }
            find_cover(file)
        };
        let image = match found {
            Some(Art::Embedded(bytes)) => return Some(online::data_url(&thumbs::shrink(thumbs.as_ref(), &path, bytes))),
            Some(Art::File(image)) => image,
            None => {
                let track = track.unwrap_or_else(|| read_track(file));
                online::cached_cover(&base?, &track, artist.as_deref(), title.as_deref())?
            }
        };
        // one copy for all songs that share the image
        let key = image.to_string_lossy();
        if let Some(bytes) = thumbs.as_ref().and_then(|t| t.get(&key, Some(&image))) {
            return Some(online::data_url(&bytes));
        }
        let bytes = std::fs::read(&image).ok()?;
        Some(online::data_url(&thumbs::shrink(thumbs.as_ref(), &key, bytes)))
    })
    .await
    .ok()
    // offline is the normal case: no art is not an error
    .flatten()
}

/// Lyrics the user already has for a track: a `.ttml` or `.lrc` file beside it, or the file's own
/// lyrics tag. Word-timed sheets only come this way.
///
/// A TTML sheet is handed over as is in `synced`; the frontend tells it from LRC by its `<`.
fn own_lyrics(path: &Path) -> Option<online::Lyrics> {
    if path.to_str().is_some_and(apple::is_apple_path) {
        return None;
    }
    use lofty::{file::TaggedFileExt, tag::ItemKey};
    // a real sheet is a few KB; anything larger is not lyrics
    const MAX: u64 = 2 << 20;
    let sidecar = ["ttml", "lrc"].iter().find_map(|ext| {
        let p = path.with_extension(ext);
        (std::fs::metadata(&p).ok()?.len() <= MAX).then(|| std::fs::read(&p).ok()).flatten()
    });
    let text = match sidecar {
        Some(b) => String::from_utf8_lossy(&b).into_owned(),
        None => {
            let f = lofty::read_from_path(path).ok()?;
            let tags = || f.primary_tag().into_iter().chain(f.tags());
            tags()
                .find_map(|t| t.get_string(ItemKey::Lyrics).or_else(|| t.get_string(ItemKey::UnsyncLyrics)))?
                .to_owned()
        }
    };
    let text = text.trim_start_matches('\u{feff}').trim();
    if text.is_empty() {
        return None;
    }
    let ttml = text.starts_with("<?xml") || text.starts_with("<tt");
    // markup without one timed line is no use as either kind of sheet
    if ttml && !text.contains("begin=") {
        return None;
    }
    let timed = ttml
        || text.lines().any(|l| {
            // "[01:" starts a timed line; "[Chorus: x]" and "[2 times]" do not
            l.trim_start().strip_prefix('[').and_then(|r| r.split_once(':')).is_some_and(|(min, _)| {
                !min.is_empty() && min.bytes().all(|b| b.is_ascii_digit())
            })
        });
    let text = Some(text.to_owned());
    Some(if timed { online::Lyrics { synced: text, plain: None, ..Default::default() } } else { online::Lyrics { synced: None, plain: text, ..Default::default() } })
}

/// **Command.** Asks where to save an exported theme and writes it there. `Ok(None)` means the user
/// cancelled. The dialog runs here, so the web view never names a path to write to.
///
/// # Errors
///
/// When the chosen file cannot be written.
#[tauri::command]
async fn save_theme_file(app: AppHandle, name: String, json: String) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let Some(file) =
        app.dialog().file().set_file_name(name).add_filter("Plinth theme", &["json"]).blocking_save_file()
    else {
        return Ok(None);
    };
    let path = file.into_path().map_err(|e| e.to_string())?;
    std::fs::write(&path, json).map_err(|e| format!("Failed to write {}: {e}", path.display()))?;
    Ok(Some(path.display().to_string()))
}

/// Whether a `.ttml` or `.lrc` sidecar file sits beside `path`.
fn has_own_sidecar(path: &Path) -> bool {
    if path.to_str().is_some_and(apple::is_apple_path) {
        return false;
    }
    ["ttml", "lrc"].iter().any(|ext| path.with_extension(ext).is_file())
}

/// Lyrics sent to the frontend, tagged with their origin so the sheet can credit LRCLIB only when
/// appropriate and note when a local `.lrc`/`.ttml` sidecar will win on the next start.
#[derive(serde::Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
struct LyricsPayload {
    #[serde(flatten)]
    lyrics: online::Lyrics,
    source: &'static str,
    has_own_file: bool,
}

/// The sheet to show out of the user's own and the looked-up one. The user's own wins, except that
/// a timed sheet beats a plain one: "Save into file" can only store the plain text in an MP3.
#[cfg(test)]
fn best_lyrics(
    own: Option<online::Lyrics>,
    looked_up: Result<Option<online::Lyrics>, String>,
) -> Result<Option<online::Lyrics>, String> {
    match (own, looked_up) {
        (Some(_), Ok(Some(l))) if l.synced.is_some() => Ok(Some(l)),
        (Some(own), _) => Ok(Some(own)),
        (None, l) => l,
    }
}

fn best_lyrics_payload(
    own: Option<online::Lyrics>,
    looked_up: Result<Option<online::Lyrics>, String>,
    has_own_file: bool,
    picked: bool,
) -> Result<Option<LyricsPayload>, String> {
    match (own, looked_up) {
        // timed words beat plain ones, and so does a sheet the user picked by hand
        (Some(_), Ok(Some(l))) if l.synced.is_some() || picked => Ok(Some(LyricsPayload {
            lyrics: l,
            source: "lrclib",
            has_own_file,
        })),
        (Some(own), _) => Ok(Some(LyricsPayload {
            lyrics: own,
            source: "own",
            has_own_file,
        })),
        (None, Ok(Some(l))) => Ok(Some(LyricsPayload {
            lyrics: l,
            source: "lrclib",
            has_own_file,
        })),
        (None, Ok(None)) => Ok(None),
        (None, Err(e)) => Err(e),
    }
}

/// **Command.** Lyrics for a track: the user's own (see [`own_lyrics`]), else from the cache or from
/// LRCLIB. See [`online::fetch_lyrics`].
///
/// `artist` and `title` are the frontend's cleaned-up names, sent when the tags are only a video
/// title; the tags are used otherwise. `Ok(None)` means no lyrics were found.
///
/// # Errors
///
/// When the request fails (offline, for instance) or the answer cannot be cached. The frontend
/// treats that as "no lyrics".
#[tauri::command]
async fn fetch_lyrics(
    app: AppHandle,
    path: String,
    artist: Option<String>,
    title: Option<String>,
    album: Option<String>,
    secs: Option<f64>,
    a: State<'_, Audio>,
) -> Result<Option<LyricsPayload>, String> {
    let base = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let p = Path::new(&path);
    let has_own_file = has_own_sidecar(p);
    let own = if apple::is_apple_path(&path) {
        None
    } else {
        own_lyrics(p)
    };
    if own.as_ref().is_some_and(|l| l.synced.is_some()) {
        return Ok(own.map(|lyrics| LyricsPayload {
            lyrics,
            source: "own",
            has_own_file,
        }));
    }
    let t = {
        let map = a.apple_tracks.lock().unwrap();
        track_for_lookup(
            &map,
            &path,
            artist.as_deref(),
            title.as_deref(),
            album.as_deref(),
            secs,
        )
    };
    best_lyrics_payload(
        own,
        online::fetch_lyrics(&base, &t, artist.as_deref(), title.as_deref()).await,
        has_own_file,
        online::picked_lyrics(&base, &t),
    )
}

/// **Command.** The user's own lyrics or those already cached for a track, with no request made. The lyrics panel uses
/// this when online look-ups are switched off.
#[tauri::command]
async fn cached_lyrics(
    app: AppHandle,
    path: String,
    artist: Option<String>,
    title: Option<String>,
    album: Option<String>,
    secs: Option<f64>,
    a: State<'_, Audio>,
) -> Result<Option<LyricsPayload>, String> {
    let base = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let is_apple = apple::is_apple_path(&path);
    let apple_track = if is_apple {
        let map = a.apple_tracks.lock().unwrap();
        Some(track_for_lookup(
            &map,
            &path,
            artist.as_deref(),
            title.as_deref(),
            album.as_deref(),
            secs,
        ))
    } else {
        None
    };
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(t) = apple_track {
            return Ok(online::cached_lyrics(&base, &t).map(|lyrics| LyricsPayload {
                lyrics,
                source: "lrclib",
                has_own_file: false,
            }));
        }
        let p = Path::new(&path);
        let has_own_file = has_own_sidecar(p);
        let own = own_lyrics(p);
        if own.as_ref().is_some_and(|l| l.synced.is_some()) {
            return Ok(own.map(|lyrics| LyricsPayload {
                lyrics,
                source: "own",
                has_own_file,
            }));
        }
        let t = read_track(p);
        best_lyrics_payload(own, Ok(online::cached_lyrics(&base, &t)), has_own_file, online::picked_lyrics(&base, &t))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// **Command.** Searches LRCLIB for selectable lyrics hits using only the query text.
#[tauri::command]
async fn search_lyrics(query: String) -> Result<Vec<online::LyricsCandidate>, String> {
    online::search_lyrics(&query).await
}

/// **Command.** Saves a chosen LRCLIB lyric sheet into the cache for `path`.
#[tauri::command]
async fn save_lyrics_choice(
    app: AppHandle,
    path: String,
    artist: Option<String>,
    title: Option<String>,
    album: Option<String>,
    secs: Option<f64>,
    synced: Option<String>,
    plain: Option<String>,
    a: State<'_, Audio>,
) -> Result<LyricsPayload, String> {
    let base = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let has_own_file = has_own_sidecar(Path::new(&path));
    let t = {
        let map = a.apple_tracks.lock().unwrap();
        track_for_lookup(
            &map,
            &path,
            artist.as_deref(),
            title.as_deref(),
            album.as_deref(),
            secs,
        )
    };
    let saved = online::save_lyrics_choice(&base, &t, online::Lyrics { synced, plain, ..Default::default() })?;
    Ok(LyricsPayload {
        lyrics: saved,
        source: "lrclib",
        has_own_file,
    })
}

/// **Command.** Album art from MusicBrainz and the Cover Art Archive, as a `data:` URL. See
/// [`online::fetch_cover`].
///
/// A track with no album tag is searched for by song instead, using `artist` and `title` (the
/// same cleaned names as [`fetch_lyrics`]). `Ok(None)` means no art was found.
#[tauri::command]
async fn fetch_cover(
    app: AppHandle,
    path: String,
    artist: Option<String>,
    title: Option<String>,
    album: Option<String>,
    secs: Option<f64>,
    a: State<'_, Audio>,
) -> Result<Option<String>, String> {
    let base = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let t = {
        let map = a.apple_tracks.lock().unwrap();
        track_for_lookup(
            &map,
            &path,
            artist.as_deref(),
            title.as_deref(),
            album.as_deref(),
            secs,
        )
    };
    online::fetch_cover(&base, &t, artist.as_deref(), title.as_deref()).await
}

/// The answer of [`cached_online`]: which fetched items are cached for a track.
#[derive(serde::Serialize)]
struct Cached {
    /// Fetched cover art is cached.
    art: bool,
    /// Fetched lyrics are cached.
    lyrics: bool,
}

/// **Command.** Which fetched items the online cache holds for a track, so the tag editor only
/// offers "Save into file" when there is something to save. Never touches the network.
#[tauri::command]
async fn cached_online(app: AppHandle, path: String) -> Result<Cached, String> {
    if apple::is_apple_path(&path) {
        return Ok(Cached { art: false, lyrics: false });
    }
    let base = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let path = PathBuf::from(path);
    tauri::async_runtime::spawn_blocking(move || {
        let (art, lyrics) = online::cached(&base, &read_track(&path));
        Cached { art: art.is_some(), lyrics: lyrics.is_some() }
    })
    .await
    .map_err(|e| e.to_string())
}

/// **Command.** Embeds the cached art and lyrics into the file itself (see [`write_online_at`])
/// and returns the re-read [`Track`].
///
/// Only called on an explicit click in the tag editor; fetching alone never writes to a file.
///
/// # Errors
///
/// When nothing has been fetched for the track yet, or the file cannot be written.
#[tauri::command]
async fn save_online_tags(app: AppHandle, path: String) -> Result<Track, String> {
    if apple::is_apple_path(&path) {
        return Err("Cannot save art or lyrics into an Apple Music track.".into());
    }
    let base = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let path = PathBuf::from(path);
    tauri::async_runtime::spawn_blocking(move || {
        let t = read_track(&path);
        let (art, lyrics) = online::cached(&base, &t);
        if art.is_none() && lyrics.is_none() {
            return Err("Nothing fetched for this track yet".into());
        }
        write_online_at(&path, art, lyrics)?;
        Ok(read_track(&path))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Where [`find_cover`] found a song's art.
enum Art {
    /// The picture in the song's own tags.
    Embedded(Vec<u8>),
    /// An image file beside the song.
    File(PathBuf),
}

/// Cover art stored with the file at `path`.
///
/// It tries the front cover embedded in the file's tags (or, failing that, its first picture),
/// then a JPEG or PNG in the same folder whose name starts with `cover`, `folder` or `front`.
fn find_cover(path: &Path) -> Option<Art> {
    use lofty::{picture::PictureType, prelude::*};

    if let Ok(f) = lofty::read_from_path(path) {
        if let Some(tag) = f.primary_tag().or_else(|| f.first_tag()) {
            let pics = tag.pictures();
            let pic = pics.iter().find(|p| p.pic_type() == PictureType::CoverFront).or(pics.first());
            if let Some(p) = pic {
                return Some(Art::Embedded(p.data().to_vec()));
            }
        }
    }
    std::fs::read_dir(path.parent()?).ok()?.flatten().find_map(|entry| {
        let name = entry.file_name().to_string_lossy().to_lowercase();
        let image = [".jpg", ".jpeg", ".png"].iter().any(|ext| name.ends_with(ext));
        (image && ["cover", "folder", "front"].iter().any(|k| name.starts_with(k))).then(|| Art::File(entry.path()))
    })
}

/// A user playlist, as stored in `playlists.json`.
#[derive(serde::Serialize, serde::Deserialize, Debug, PartialEq)]
struct Playlist {
    /// A unique ID chosen by the frontend.
    id: String,
    /// The name shown to the user.
    name: String,
    /// Track paths in playlist order. The same path may appear more than once.
    tracks: Vec<String>,
    /// A smart playlist's rules, or `None` for a plain playlist.
    ///
    /// Kept as raw JSON because the frontend owns their shape. Playlists saved before rules
    /// existed load without them, and a plain playlist is saved without the key at all.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    rules: Option<serde_json::Value>,
}

/// Reads the playlists file at `path`. A missing file is the first run and gives no playlists.
///
/// # Errors
///
/// When the file exists but cannot be read or parsed. This is an error rather than an empty list
/// so the next save cannot overwrite the user's playlists.
fn read_playlists(path: &Path) -> Result<Vec<Playlist>, String> {
    match std::fs::read(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(format!("Failed to read playlists.json: {e}")),
        Ok(b) => serde_json::from_slice(&b).map_err(|e| format!("Failed to parse playlists.json: {e}")),
    }
}

/// Saves `playlists` to `path`, creating its folder if needed.
///
/// It writes `playlists.json.tmp` and then renames it over the real file, so a crash mid-write
/// cannot leave a half-written file behind.
fn write_playlists(path: &Path, playlists: &[Playlist]) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("json.tmp");
    let bytes = serde_json::to_vec(playlists).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, bytes).map_err(|e| format!("Failed to write playlists.json.tmp: {e}"))?;
    std::fs::rename(tmp, path).map_err(|e| format!("Failed to rename playlists.json.tmp to playlists.json: {e}"))
}

/// The path of `playlists.json` in the app data folder.
fn playlists_file(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("playlists.json"))
}

/// **Command.** Loads the user's playlists. See [`read_playlists`].
#[tauri::command]
fn load_playlists(app: AppHandle) -> Result<Vec<Playlist>, String> {
    read_playlists(&playlists_file(&app)?)
}

/// **Command.** Saves the user's playlists, replacing all of them. Refuses read-only Apple Music
/// playlists (`apple-pl:...`) so `playlists.json` can never contain them. See [`write_playlists`].
#[tauri::command]
fn save_playlists(app: AppHandle, playlists: Vec<Playlist>) -> Result<(), String> {
    if playlists.iter().any(|p| apple::is_apple_playlist_id(&p.id)) {
        return Err("Apple Music playlists are read-only and cannot be saved to playlists.json.".into());
    }
    write_playlists(&playlists_file(&app)?, &playlists)
}

/// One play of a track, a line in `plays.jsonl`. The list is the source for play counts, recently
/// played, Home and the recap.
#[derive(serde::Serialize, serde::Deserialize, Debug, PartialEq)]
struct Play {
    /// The track's path.
    path: String,
    /// When it counted as played, in unix seconds.
    at: u64,
}

/// The path of `plays.jsonl` in the app data folder.
fn plays_file(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("plays.jsonl"))
}

/// Adds one play to the end of the log, creating it if needed.
///
/// The line break goes first: after a crash mid-write only the torn line is lost, not the next one.
fn append_play(path: &Path, play: &Play) -> Result<(), String> {
    use std::io::Write;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let line = format!("\n{}", serde_json::to_string(play).map_err(|e| e.to_string())?);
    std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .and_then(|mut f| f.write_all(line.as_bytes()))
        .map_err(|e| format!("Failed to write plays.jsonl: {e}"))
}

/// Reads the play log, oldest first. A missing file is no plays, and a damaged line is skipped.
fn read_plays(path: &Path) -> Result<Vec<Play>, String> {
    match std::fs::read(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(format!("Failed to read plays.jsonl: {e}")),
        Ok(b) => Ok(b.split(|&c| c == b'\n').filter_map(|l| serde_json::from_slice(l).ok()).collect()),
    }
}

/// **Command.** Adds a play to the log. The frontend decides when a track counts as played.
#[tauri::command]
fn log_play(
    app: AppHandle,
    path: String,
    at: u64,
    title: Option<String>,
    artist: Option<String>,
    album: Option<String>,
    secs: Option<f64>,
    a: State<'_, Audio>,
    lb: State<'_, listenbrainz::ListenBrainz>,
) -> Result<(), String> {
    append_play(&plays_file(&app)?, &Play { path: path.clone(), at })?;
    if title.is_some() || artist.is_some() {
        if let Some(meta) = listenbrainz::ListenMeta::from_fields(
            title.as_deref(),
            artist.as_deref(),
            album.as_deref(),
            secs,
        ) {
            lb.submit_play(at, meta);
        }
    } else if apple::is_apple_path(&path) {
        let meta = a
            .apple_tracks
            .lock()
            .unwrap()
            .get(&path)
            .and_then(listenbrainz::ListenMeta::from_track);
        if let Some(meta) = meta {
            lb.submit_play(at, meta);
        }
    } else {
        // Fallback when metadata was omitted: read tags off the main thread.
        let lb = lb.inner().clone();
        let path_buf = PathBuf::from(path);
        tauri::async_runtime::spawn_blocking(move || {
            if let Some(meta) = listenbrainz::ListenMeta::from_track(&read_track(&path_buf)) {
                lb.submit_play(at, meta);
            }
        });
    }
    Ok(())
}

/// **Command.** Loads every play, oldest first. See [`read_plays`].
#[tauri::command]
async fn load_plays(app: AppHandle) -> Result<Vec<Play>, String> {
    let file = plays_file(&app)?;
    tauri::async_runtime::spawn_blocking(move || read_plays(&file)).await.map_err(|e| e.to_string())?
}

/// **Command.** Deletes the play log, when the user clears the history.
#[tauri::command]
fn clear_plays(app: AppHandle) -> Result<(), String> {
    match std::fs::remove_file(plays_file(&app)?) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(format!("Failed to delete plays.jsonl: {e}")),
        _ => Ok(()),
    }
}

/// **Command.** Checks Apple Music availability and permission without launching the Music app.
#[tauri::command]
async fn apple_status(a: State<'_, Audio>) -> Result<apple::AppleStatus, String> {
    Ok(a.apple.status().await)
}

/// The frontend's folder list as paths. An empty string would hold every file.
fn music_paths(folders: Vec<String>) -> Vec<PathBuf> {
    folders.into_iter().filter(|s| !s.is_empty()).map(PathBuf::from).collect()
}

/// **Command.** Reads songs from the macOS Music app library (excluding local files already inside
/// Plinth's music folders when their location is known).
#[tauri::command]
async fn apple_library(folders: Vec<String>, a: State<'_, Audio>) -> Result<Vec<Track>, String> {
    let mut tracks = a.apple.library(music_paths(folders)).await?;
    sort_tracks(&mut tracks);
    {
        let mut cache = a.apple_tracks.lock().unwrap();
        // songs that are only in playlists stay known until the playlists are read again
        cache.retain(|_, t| t.extra);
        for t in &tracks {
            cache.insert(t.path.clone(), t.clone());
        }
    }
    Ok(tracks)
}

/// **Command.** Returns `"apple:<persistent ID>"` paths of favorited songs in Apple Music.
#[tauri::command]
async fn apple_favorites(folders: Vec<String>, a: State<'_, Audio>) -> Result<Vec<String>, String> {
    a.apple.favorites(music_paths(folders)).await
}

/// **Command.** Returns user and smart playlists from Apple Music (`apple-pl:<persistent ID>`),
/// together with deduplicated `extra: true` [`Track`] rows for playlist songs not in the library.
#[tauri::command]
async fn apple_playlists(
    folders: Vec<String>,
    a: State<'_, Audio>,
) -> Result<apple::ApplePlaylistsResult, String> {
    let res = a.apple.playlists(music_paths(folders)).await?;
    {
        let mut cache = a.apple_tracks.lock().unwrap();
        cache.retain(|_, t| !t.extra);
        for t in &res.songs {
            cache.entry(t.path.clone()).or_insert_with(|| t.clone());
        }
    }
    Ok(res)
}

/// **Command.** Sets `favorited` on one Apple Music track in Music.app.
#[tauri::command]
async fn apple_set_favorite(
    path: String,
    on: bool,
    a: State<'_, Audio>,
) -> Result<(), String> {
    a.apple.set_favorite(path, on).await
}

/// **Command.** Plays a local file or `"apple:"` track now, from `start_at` seconds in (from the
/// start if absent). Always stops the other engine first so two songs never sound together.
#[tauri::command]
fn play(path: String, start_at: Option<f64>, a: State<Audio>) {
    let start = start_at.unwrap_or(0.0);
    let is_apple = apple::is_apple_path(&path);
    let mut r = a.router.lock().unwrap();
    // Music may still be stopping for an earlier file, so a second file waits for it too
    let music_on = r.active == ActiveEngine::Apple || r.waiting.is_some();
    r.gen = r.gen.wrapping_add(1);
    let gen = r.gen;
    r.waiting = None;
    if is_apple {
        r.active = ActiveEngine::Apple;
        send(&a, player::Cmd::Stop);
        a.apple.send(apple::Cmd::Play {
            gen,
            path,
            start_at: start,
            volume: r.volume,
        });
        return;
    }
    r.active = ActiveEngine::Local;
    if !music_on {
        send(&a, player::Cmd::Play(path, start));
        return;
    }
    r.waiting = Some(vec![player::Cmd::Play(path, start)]);
    drop(r);
    let apple = a.apple.clone();
    let router = Arc::clone(&a.router);
    let local_tx = Arc::clone(&a.tx);
    tauri::async_runtime::spawn_blocking(move || {
        finish_apple_to_local(gen, &router, &local_tx, |g, timeout| apple.stop_and_wait(g, timeout));
    });
}

/// **Command.** Stages the next local track behind a playing local track for gapless or crossfade
/// playback (`fade_secs <= 0` means gapless); `None` cancels the staged track. Preloading an
/// `"apple:"` id or from an Apple song cancels any staged local track and does nothing on Apple.
#[tauri::command]
fn preload(path: Option<String>, fade_secs: Option<f64>, a: State<Audio>) {
    let mut r = a.router.lock().unwrap();
    let path = path.filter(|p| r.active != ActiveEngine::Apple && !apple::is_apple_path(p));
    let fade = match (&path, fade_secs) {
        (Some(_), Some(s)) if s.is_finite() && s > 0.0 => s.min(player::MAX_CROSSFADE_SECS),
        _ => 0.0,
    };
    r.local(&a.tx, player::Cmd::Preload(path, fade));
}

/// **Command.** Pauses playback on the active engine.
#[tauri::command]
fn pause(a: State<Audio>) {
    let mut r = a.router.lock().unwrap();
    if r.active == ActiveEngine::Apple {
        a.apple.send(apple::Cmd::Pause { gen: r.gen });
    } else {
        r.local(&a.tx, player::Cmd::Pause);
    }
}

/// **Command.** Resumes paused playback on the active engine.
#[tauri::command]
fn resume(a: State<Audio>) {
    let mut r = a.router.lock().unwrap();
    if r.active == ActiveEngine::Apple {
        a.apple.send(apple::Cmd::Resume { gen: r.gen, volume: r.volume });
    } else {
        r.local(&a.tx, player::Cmd::Resume);
    }
}

/// **Command.** Jumps to `secs` seconds into the current track on the active engine.
#[tauri::command]
fn seek(secs: f64, a: State<Audio>) {
    let mut r = a.router.lock().unwrap();
    if r.active == ActiveEngine::Apple {
        a.apple.send(apple::Cmd::Seek { gen: r.gen, secs });
    } else {
        r.local(&a.tx, player::Cmd::Seek(secs));
    }
}

/// **Command.** Sets the volume, from `0.0` (silent) to `1.0` (full).
#[tauri::command]
fn set_volume(vol: f32, a: State<Audio>) {
    let v = vol.clamp(0.0, 1.0);
    let active = {
        let mut r = a.router.lock().unwrap();
        r.volume = v;
        r.active
    };
    send(&a, player::Cmd::Volume(v));
    if active == ActiveEngine::Apple {
        a.apple.send(apple::Cmd::Volume { vol: v });
    }
}

/// **Command.** Lists available audio output devices, default first.
#[tauri::command]
async fn audio_devices() -> Result<Vec<player::AudioDevice>, String> {
    tauri::async_runtime::spawn_blocking(player::list_devices)
        .await
        .map_err(|e| e.to_string())
}

/// **Command.** Switches playback to the output device with `id`, or `None` to follow the system
/// default. Keeps the current track, position and play/pause state.
#[tauri::command]
fn set_audio_device(id: Option<String>, a: State<Audio>) {
    send(&a, player::Cmd::SetDevice(id))
}

/// **Command.** Updates the 10-band equalizer settings live.
///
/// # Errors
///
/// When `gains` does not have 10 entries or `preamp` or any band gain is not finite.
#[tauri::command]
fn set_eq(enabled: bool, preamp: f32, gains: Vec<f32>, a: State<Audio>) -> Result<(), String> {
    let params = eq::EqParams::from_input(enabled, preamp, &gains)?;
    a.eq.update(params);
    Ok(())
}

/// **Command.** Updates the ReplayGain mode and preamp live.
///
/// # Errors
///
/// When `preamp` is not finite.
#[tauri::command]
fn set_replaygain(mode: replaygain::ReplayGainMode, preamp: f32, a: State<Audio>) -> Result<(), String> {
    let params = replaygain::ReplayGainParams::from_input(mode, preamp)?;
    a.rg.update(params);
    Ok(())
}

/// Where the mini player's last position and size are kept: `popout-frame.txt` in app data.
fn popout_frame_file(app: &AppHandle) -> Option<std::path::PathBuf> {
    Some(app.path().app_data_dir().ok()?.join("popout-frame.txt"))
}

/// The mini player's saved frame as logical `(x, y, width, height)`, if one was saved and reads
/// as four numbers.
fn load_popout_frame(app: &AppHandle) -> Option<(f64, f64, f64, f64)> {
    let text = std::fs::read_to_string(popout_frame_file(app)?).ok()?;
    let n: Vec<f64> = text.split_whitespace().filter_map(|v| v.parse().ok()).collect();
    (n.len() == 4).then(|| (n[0], n[1], n[2], n[3]))
}

/// Saves the mini player's position and size (in logical pixels) so it reopens where it was.
///
/// Best effort: if this fails, the popout only opens in its default spot next time.
fn save_popout_frame(window: &tauri::Window) {
    let (Ok(pos), Ok(size), Ok(scale)) = (window.outer_position(), window.inner_size(), window.scale_factor()) else {
        return;
    };
    let Some(file) = popout_frame_file(window.app_handle()) else { return };
    let (pos, size) = (pos.to_logical::<f64>(scale), size.to_logical::<f64>(scale));
    if let Some(dir) = file.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let _ = std::fs::write(file, format!("{} {} {} {}", pos.x, pos.y, size.width, size.height));
}

/// The mini player's default width, in logical pixels.
const POPOUT_W: f64 = 360.0;
/// The mini player's default height, in logical pixels.
const POPOUT_H: f64 = 104.0;
/// The gap between the mini player and the screen edges when it opens in its default spot.
const POPOUT_MARGIN: f64 = 12.0;

/// **Command.** Opens the mini player ("popout") and hides the main window. If the popout is
/// already open it is brought to the front instead.
///
/// The popout is borderless, stays on top and shows on every workspace. It reopens at its saved
/// position and size, unless the screen it was on is gone. Otherwise it opens at
/// [`POPOUT_W`] × [`POPOUT_H`] in the top-right corner of the screen the main window is on.
/// Closing it shows the main window again (see [`run`]).
///
/// It is `async` because building a window in a sync command deadlocks on Windows.
#[tauri::command]
async fn open_popout(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("popout") {
        w.unminimize().map_err(|e| e.to_string())?;
        w.show().map_err(|e| e.to_string())?;
        return w.set_focus().map_err(|e| e.to_string());
    }
    let main = app.get_webview_window("main");
    // resizes both ways within these limits; it opens as a strip, and only a drag makes it tall
    let mut popout = WebviewWindowBuilder::new(&app, "popout", WebviewUrl::App("popout".into()))
        .title("Plinth Mini")
        .min_inner_size(240.0, 56.0)
        .max_inner_size(640.0, 480.0)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .decorations(false)
        .maximizable(false);
    let screens = app.available_monitors().unwrap_or_default();
    // the last spot, unless the screen it was on has gone
    let saved = load_popout_frame(&app).filter(|&(x, y, _, _)| {
        screens.iter().any(|m| {
            let (s, p, z) = (m.scale_factor(), m.position(), m.size());
            let (left, top) = (p.x as f64 / s, p.y as f64 / s);
            x >= left && y >= top && x < left + z.width as f64 / s && y < top + z.height as f64 / s
        })
    });
    if let Some((x, y, w, h)) = saved {
        popout = popout.position(x, y).inner_size(w, h);
    } else {
        popout = popout.inner_size(POPOUT_W, POPOUT_H);
        // first run: top right of the screen main is on, inside the menu bar and dock
        if let Some(screen) = main.as_ref().and_then(|w| w.current_monitor().ok().flatten()) {
            let (scale, area) = (screen.scale_factor(), screen.work_area());
            let right = (area.position.x as f64 + area.size.width as f64) / scale;
            popout = popout.position(right - POPOUT_W - POPOUT_MARGIN, area.position.y as f64 / scale + POPOUT_MARGIN);
        }
    }
    popout.build().map_err(|e| e.to_string())?;
    if let Some(main) = main {
        main.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Tauri-managed state: the OS media controls (MPRIS on Linux, the Now Playing widget on macOS,
/// SMTC on Windows). Media keys come in through it and now-playing info goes out.
///
/// `None` when the platform integration could not start; the app then simply has no media keys.
struct NowPlaying(Mutex<Option<MediaControls>>);

/// The main window's HWND, which the Windows media controls must be attached to.
#[cfg(target_os = "windows")]
fn window_handle(app: &AppHandle) -> Option<*mut std::ffi::c_void> {
    app.get_webview_window("main").and_then(|w| w.hwnd().ok()).map(|h| h.0 as *mut std::ffi::c_void)
}

/// Only Windows needs a window handle for the media controls, so this is always `None`.
#[cfg(not(target_os = "windows"))]
fn window_handle(_app: &AppHandle) -> Option<*mut std::ffi::c_void> {
    None
}

/// Starts the OS media controls and forwards their keys to the frontend as `media_key` events,
/// with one of `"play"`, `"pause"`, `"toggle"`, `"next"` or `"prev"`. Other controls (seek,
/// volume, shuffle) are ignored.
///
/// Returns `None`, after logging why, when the platform integration is not available.
///
/// Must run on the main thread, since macOS only accepts the registration there; Tauri's `setup`
/// hook does.
fn init_now_playing(app: &AppHandle) -> Option<MediaControls> {
    let hwnd = window_handle(app);
    // souvlaki panics without an HWND, so a missing window must skip the whole thing
    #[cfg(target_os = "windows")]
    if hwnd.is_none() {
        eprintln!("OS media controls unavailable: no window handle");
        return None;
    }
    let config = PlatformConfig { display_name: "Plinth", dbus_name: "plinth", hwnd };
    let mut controls = match MediaControls::new(config) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("OS media controls unavailable: {e}");
            return None;
        }
    };
    let handle = app.clone();
    // the queue lives in the frontend, so the keys only name the action
    if let Err(e) = controls.attach(move |event| {
        let key = match event {
            MediaControlEvent::Play => "play",
            MediaControlEvent::Pause => "pause",
            MediaControlEvent::Toggle => "toggle",
            MediaControlEvent::Next => "next",
            MediaControlEvent::Previous => "prev",
            // seek, volume, shuffle: not wired up
            _ => return,
        };
        let _ = handle.emit("media_key", key);
    }) {
        eprintln!("OS media keys unavailable: {e}");
        return None;
    }
    Some(controls)
}

/// **Command.** Updates what the OS media controls show: the title, artist, album and whether it
/// is playing. A `None` or blank title means nothing is loaded, and marks playback as stopped.
///
/// The update runs on the main thread, the only place macOS accepts now-playing info. Does
/// nothing when the media controls are unavailable.
#[tauri::command]
fn set_now_playing(
    app: AppHandle,
    title: Option<String>,
    artist: Option<String>,
    album: Option<String>,
    playing: bool,
) {
    // commands run on a worker thread; the controls belong to the main one
    let main = app.clone();
    let _ = app.run_on_main_thread(move || {
        let np = main.state::<NowPlaying>();
        let Ok(mut guard) = np.0.lock() else { return };
        let Some(controls) = guard.as_mut() else { return };
        let non_empty = |s: Option<String>| s.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty());
        let (title, artist, album) = (non_empty(title), non_empty(artist), non_empty(album));
        let _ = controls.set_metadata(MediaMetadata {
            title: title.as_deref(),
            artist: artist.as_deref(),
            album: album.as_deref(),
            // cover art needs a file URL on MPRIS and a data URL elsewhere; skipped
            cover_url: None,
            duration: None,
        });
        let playback = match (title.is_some(), playing) {
            (false, _) => MediaPlayback::Stopped,
            (true, true) => MediaPlayback::Playing { progress: None },
            (true, false) => MediaPlayback::Paused { progress: None },
        };
        let _ = controls.set_playback(playback);
    });
}

/// Builds and runs the Tauri app; called from `main`.
///
/// It registers the plugins and every command, starts the audio thread, the (empty) folder watcher
/// slot and the OS media controls as managed state, and handles the mini player's window events:
/// saving its frame when it closes and showing the main window again once it is gone.
///
/// # Panics
///
/// When Tauri fails to start.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let context = tauri::generate_context!();
    moved::bring_old_data(&context.config().identifier);
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let eq = Arc::new(eq::EqState::new());
            let rg = Arc::new(replaygain::ReplayGainState::new());
            let tx = player::spawn(app.handle().clone(), Arc::clone(&eq), Arc::clone(&rg));
            let apple = apple::spawn(app.handle().clone());
            app.manage(Audio {
                tx: Arc::new(Mutex::new(tx)),
                apple,
                router: Arc::new(Mutex::new(Router {
                    active: ActiveEngine::None,
                    gen: 0,
                    volume: 1.0,
                    local_folders: Vec::new(),
                    waiting: None,
                })),
                apple_tracks: Mutex::new(std::collections::HashMap::new()),
                eq,
                rg,
            });
            spectrum::init(app.handle());
            app.manage(Watch(Mutex::new(None)));
            app.manage(NowPlaying(Mutex::new(init_now_playing(app.handle()))));
            let lb_dir = app.path().app_data_dir()?;
            app.manage(listenbrainz::ListenBrainz::spawn(app.handle().clone(), lb_dir));
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "popout" && matches!(event, WindowEvent::CloseRequested { .. }) {
                save_popout_frame(window);
            }
            // the popout hid main when it opened, so closing it must bring main back
            if window.label() == "popout" && matches!(event, WindowEvent::Destroyed) {
                if let Some(main) = window.app_handle().get_webview_window("main") {
                    let _ = main.show();
                    let _ = main.set_focus();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            check_folder,
            scan_folders,
            cached_tracks,
            apple_status,
            apple_library,
            apple_favorites,
            apple_playlists,
            apple_set_favorite,
            cover_art,
            covers_missing,
            fetch_lyrics,
            cached_lyrics,
            search_lyrics,
            save_lyrics_choice,
            save_theme_file,
            m3u::save_m3u,
            fetch_cover,
            cached_online,
            save_online_tags,
            write_tags,
            play,
            preload,
            pause,
            resume,
            seek,
            set_volume,
            audio_devices,
            set_audio_device,
            set_eq,
            set_replaygain,
            download_audio,
            load_playlists,
            save_playlists,
            log_play,
            load_plays,
            clear_plays,
            listenbrainz::listenbrainz_status,
            listenbrainz::listenbrainz_connect,
            listenbrainz::listenbrainz_disconnect,
            listenbrainz::listenbrainz_set_online,
            listenbrainz::listenbrainz_playing_now,
            open_popout,
            set_now_playing,
            spectrum::set_visualizer,
            catalog::catalog_charts,
            catalog::catalog_search,
            catalog::catalog_album,
            catalog::catalog_artist_albums,
            artist::artist_photo,
            artist::set_artist_photo,
            artist::remove_artist_photo
        ])
        .build(context)
        .expect("error while building tauri application")
        .run(|app, event| {
            if matches!(
                event,
                tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit
            ) {
                spectrum::shutdown();
                app.state::<Audio>()
                    .apple
                    .shutdown(Duration::from_millis(500));
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_audio_recursively() {
        let dir = std::env::temp_dir().join("plinth_scan_test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        std::fs::write(dir.join("a.MP3"), b"").unwrap();
        std::fs::write(dir.join("sub/b.flac"), b"").unwrap();
        std::fs::write(dir.join("c.txt"), b"").unwrap();
        let got = scan(&[dir.clone()], None);
        assert_eq!(got.len(), 2);
        // unreadable files stay listed: filename title, no tags, zero duration
        assert_eq!(got[0].title, "a");
        assert!(got[0].artist.is_none() && got[0].secs == 0.0);
        assert!(Path::new(&got[1].path).ends_with("sub/b.flac"));
    }

    #[test]
    fn reads_tags() {
        use lofty::{config::WriteOptions, prelude::*, tag::{Tag, TagType}};
        // minimal valid 44-byte-header WAV (0.1s mono 8-bit silence) with an ID3v2 tag
        let mut wav = Vec::new();
        let data = vec![128u8; 800];
        wav.extend(b"RIFF");
        wav.extend((36 + data.len() as u32).to_le_bytes());
        wav.extend(b"WAVEfmt ");
        wav.extend(16u32.to_le_bytes());
        wav.extend([1, 0, 1, 0]);
        wav.extend(8000u32.to_le_bytes());
        wav.extend(8000u32.to_le_bytes());
        wav.extend([1, 0, 8, 0]);
        wav.extend(b"data");
        wav.extend((data.len() as u32).to_le_bytes());
        wav.extend(data);
        let p = std::env::temp_dir().join("plinth_tag_test.wav");
        std::fs::write(&p, wav).unwrap();
        let mut tag = Tag::new(TagType::Id3v2);
        tag.set_title("Song".into());
        tag.set_artist("Band".into());
        tag.set_album("Record".into());
        tag.set_track(3);
        tag.save_to_path(&p, WriteOptions::default()).unwrap();
        let t = read_track(&p);
        assert_eq!((t.title.as_str(), t.artist.as_deref(), t.album.as_deref(), t.track_no),
                   ("Song", Some("Band"), Some("Record"), Some(3)));
        assert!((t.secs - 0.1).abs() < 0.01);
    }

    #[test]
    fn reads_isrc_and_genre_and_allows_missing_json_fields() {
        use lofty::{config::WriteOptions, prelude::*, tag::{ItemKey, Tag, TagType}};
        let dir = std::env::temp_dir().join("plinth_isrc_genre_test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("track.aiff");
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures/tone.aiff");
        std::fs::copy(fixture, &p).unwrap();

        let mut tag = Tag::new(TagType::Id3v2);
        tag.set_title("Song".into());
        tag.set_genre("Ambient".into());
        tag.insert_text(ItemKey::Isrc, "USRC17607839".into());
        tag.save_to_path(&p, WriteOptions::default()).unwrap();

        let t = read_track(&p);
        assert_eq!(t.isrc.as_deref(), Some("USRC17607839"));
        assert_eq!(t.genre.as_deref(), Some("Ambient"));

        // old cache entries written without isrc, genre or added must still load
        let old_json = r#"{"path":"/a.mp3","title":"A","artist":null,"album_artist":null,"album":null,"track_no":null,"disc":null,"year":null,"secs":12.0}"#;
        let parsed: Track = serde_json::from_str(old_json).unwrap();
        assert_eq!((parsed.isrc, parsed.genre, parsed.added), (None, None, 0));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn writes_tags_round_trip() {
        use lofty::{config::WriteOptions, prelude::*, tag::{Tag, TagType}};
        // a copy of reads_tags' minimal WAV, so the write starts from a file that already has tags to replace
        let mut wav = Vec::new();
        let data = vec![128u8; 800];
        wav.extend(b"RIFF");
        wav.extend((36 + data.len() as u32).to_le_bytes());
        wav.extend(b"WAVEfmt ");
        wav.extend(16u32.to_le_bytes());
        wav.extend([1, 0, 1, 0]);
        wav.extend(8000u32.to_le_bytes());
        wav.extend(8000u32.to_le_bytes());
        wav.extend([1, 0, 8, 0]);
        wav.extend(b"data");
        wav.extend((data.len() as u32).to_le_bytes());
        wav.extend(data);
        let p = std::env::temp_dir().join("plinth_write_tags_test.wav");
        std::fs::write(&p, wav).unwrap();
        let mut tag = Tag::new(TagType::Id3v2);
        tag.set_title("Old".into());
        tag.set_artist("Old Band".into());
        tag.save_to_path(&p, WriteOptions::default()).unwrap();

        let tags = |artist: Option<&str>| Tags {
            title: Some("New Song".into()),
            artist: artist.map(Into::into),
            album: Some("New Record".into()),
            album_artist: Some("Various".into()),
            year: Some(2024),
            track_no: Some(7),
            disc: Some(2),
        };
        let t = write_tags_at(&p, tags(Some("New Band"))).unwrap();
        assert_eq!(
            (t.title.as_str(), t.artist.as_deref(), t.album.as_deref(), t.album_artist.as_deref()),
            ("New Song", Some("New Band"), Some("New Record"), Some("Various"))
        );
        assert_eq!((t.year, t.track_no, t.disc), (Some(2024), Some(7), Some(2)));
        // it landed in the file, not just the return value
        assert_eq!(read_track(&p).title, "New Song");

        // None removes: the field reads back empty, the rest stay
        let t = write_tags_at(&p, tags(None)).unwrap();
        assert_eq!((t.title.as_str(), t.artist, t.album.as_deref()), ("New Song", None, Some("New Record")));

        // not audio, and not there at all: an error, never a panic
        let bad = std::env::temp_dir().join("plinth_write_tags_test.txt");
        std::fs::write(&bad, b"not audio").unwrap();
        assert!(write_tags_at(&bad, tags(None)).is_err());
        assert!(write_tags_at(&std::env::temp_dir().join("plinth_write_tags_missing.wav"), tags(None)).is_err());
    }

    #[test]
    fn cache_reuses_unchanged_and_prunes_deleted() {
        let dir = std::env::temp_dir().join("plinth_cache_test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let (a, b) = (dir.join("a.mp3"), dir.join("b.mp3"));
        std::fs::write(&a, b"x").unwrap();
        std::fs::write(&b, b"y").unwrap();
        let cf = dir.join("tags.json");
        // seed a poisoned entry for a.mp3: if the cache is used, the fake title survives
        let mut seeded = scan(&[dir.clone()], Some(&cf));
        assert_eq!(seeded.len(), 2);
        // a real file's added date is its creation time, so it is never 0
        assert!(seeded.iter().all(|t| t.added > 0));
        let mut c: Cache = serde_json::from_slice(&std::fs::read(&cf).unwrap()).unwrap();
        let key = a.to_string_lossy().into_owned();
        c.get_mut(&key).unwrap().1.title = "cached".into();
        // an old cache file has no `added` key, so its entries load as 0; the scan fills them anyway
        c.get_mut(&key).unwrap().1.added = 0;
        std::fs::write(&cf, serde_json::to_vec(&c).unwrap()).unwrap();
        seeded = scan(&[dir.clone()], Some(&cf));
        assert!(seeded.iter().any(|t| t.title == "cached"));
        assert!(seeded.iter().all(|t| t.added > 0));
        // changing the file invalidates its entry
        std::fs::write(&a, b"longer content").unwrap();
        assert!(scan(&[dir.clone()], Some(&cf)).iter().all(|t| t.title != "cached"));
        // deleting a file prunes it from the cache
        std::fs::remove_file(&b).unwrap();
        scan(&[dir.clone()], Some(&cf));
        let c: Cache = serde_json::from_slice(&std::fs::read(&cf).unwrap()).unwrap();
        assert!(!c.contains_key(&b.to_string_lossy().into_owned()));
    }

    #[test]
    fn cache_writes_land_whole() {
        let dir = std::env::temp_dir().join("plinth_atomic_cache_test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("tags.json");
        write_atomic(&f, b"one").unwrap();
        write_atomic(&f, b"two").unwrap();
        assert_eq!(std::fs::read(&f).unwrap(), b"two");
        // the temp alongside it is renamed away, not left behind
        let leftovers: Vec<_> = std::fs::read_dir(&dir).unwrap().flatten().map(|e| e.file_name()).collect();
        assert_eq!(leftovers, vec![std::ffi::OsString::from("tags.json")]);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_into_another_chosen_folder_does_not_list_songs_twice() {
        use std::os::unix::fs::symlink;
        let dir = library_fixture("plinth_link_test", &["a", "mid/b", "elsewhere"]);
        let (a, b) = (dir.join("a"), dir.join("mid/b"));
        // a link to the other folder's file, to the folder itself, and to the folder above it
        symlink(b.join("song.mp3"), a.join("file_link.mp3")).unwrap();
        symlink(&b, a.join("dir_link")).unwrap();
        symlink(dir.join("mid"), a.join("above_link")).unwrap();
        // a folder that was not chosen is still followed
        symlink(dir.join("elsewhere"), a.join("else_link")).unwrap();
        assert_eq!(scan(&[a.clone(), b], None).len(), 3);
        // `a` alone follows every link, as before
        assert_eq!(scan(std::slice::from_ref(&a), None).len(), 5);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    // an empty temp folder with one song in each of the named subfolders
    fn library_fixture(name: &str, subs: &[&str]) -> PathBuf {
        let dir = std::env::temp_dir().join(name);
        let _ = std::fs::remove_dir_all(&dir);
        for sub in subs {
            std::fs::create_dir_all(dir.join(sub)).unwrap();
            std::fs::write(dir.join(sub).join("song.mp3"), b"x").unwrap();
        }
        dir
    }

    #[test]
    fn refuses_nested_and_double_folders() {
        let dir = library_fixture("plinth_nested_test", &["music/inner", "musical"]);
        let s = |p: &str| dir.join(p).to_string_lossy().into_owned();
        let check = |new: &str, old: &str| check_folder(s(new), vec![s(old)]);
        assert!(check("music", "music").unwrap_err().contains("already"));
        assert!(check("music/inner", "music").unwrap_err().contains("inside"));
        assert!(check("music", "music/inner").unwrap_err().contains("holds"));
        // a name that only starts the same is another folder
        assert!(check("musical", "music").is_ok());
        // a folder that is gone still counts by its path
        assert!(check("music", "music/gone").is_err());
        assert!(check("musical", "gone").is_ok());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(dir.join("music"), dir.join("link")).unwrap();
            assert!(check("link", "music").is_err());
            assert!(check("link/inner", "music").is_err());
            assert!(check("music", "link").is_err());
        }
        // only where the file system ignores case
        if dir.join("MUSIC").is_dir() {
            assert!(check("MUSIC", "music").is_err());
            assert!(check("MUSIC/inner", "music").is_err());
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn missing_folder_keeps_its_songs_and_a_removed_one_drops_them() {
        let dir = library_fixture("plinth_missing_test", &["a", "b"]);
        let cf = dir.join("tags.json");
        let (a, b) = (dir.join("a"), dir.join("b"));
        assert_eq!(scan(&[a.clone(), b.clone()], Some(&cf)).len(), 2);
        // disk removed: the other folder is still scanned and nothing is lost
        std::fs::rename(&b, dir.join("away")).unwrap();
        std::fs::write(a.join("new.mp3"), b"y").unwrap();
        let roots = vec![a.to_string_lossy().into_owned(), b.to_string_lossy().into_owned()];
        let got = scan_library(roots.clone(), &cf);
        assert_eq!(got.missing, roots[1..]);
        assert_eq!(got.tracks.len(), 3);
        assert_eq!(cached(&cf, std::slice::from_ref(&b)).len(), 1);
        // removed in Plinth: its songs go, no file is touched
        assert_eq!(scan(std::slice::from_ref(&a), Some(&cf)).len(), 2);
        assert!(cached(&cf, std::slice::from_ref(&b)).is_empty());
        assert!(dir.join("away/song.mp3").is_file());
        assert!(scan(&[], Some(&cf)).is_empty());
        assert!(a.join("song.mp3").is_file());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn cached_reads_only_the_given_folder() {
        let dir = std::env::temp_dir().join("plinth_cached_test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("lib")).unwrap();
        std::fs::write(dir.join("lib/a.mp3"), b"x").unwrap();
        std::fs::write(dir.join("b.mp3"), b"y").unwrap();
        let cf = dir.join("tags.json");
        assert_eq!(scan(&[dir.clone()], Some(&cf)).len(), 2);
        // no file reads at all: the cache alone, filtered to the folder, in scan order
        let got = cached(&cf, &[dir.join("lib")]);
        assert_eq!(got.len(), 1);
        assert!(Path::new(&got[0].path).ends_with("lib/a.mp3"));
        assert!(got[0].title == "a");
        // the files can go: the entries still come back
        std::fs::remove_dir_all(dir.join("lib")).unwrap();
        assert_eq!(cached(&cf, &[dir.join("lib")]).len(), 1);
    }

    #[test]
    fn parses_progress() {
        assert_eq!(progress_frac("PLINTH_PROGRESS 50 200 NA"), Some(0.25));
        // falls back to estimate
        assert_eq!(progress_frac("PLINTH_PROGRESS 50 NA 100"), Some(0.5));
        // total unknown
        assert_eq!(progress_frac("PLINTH_PROGRESS 5 NA NA"), None);
        // clamped
        assert_eq!(progress_frac("PLINTH_PROGRESS 300 200 NA"), Some(1.0));
        // a path is not progress
        assert_eq!(progress_frac("/music/PLINTH_PROGRESS.m4a"), None);
    }

    #[test]
    fn filename_numbers() {
        let n = |s: &str| filename_number(Path::new(s));
        assert_eq!(n("01 - Monster.mp3"), Some(1));
        assert_eq!(n("12 - 3Hunna (Remix).mp3"), Some(12));
        assert_eq!(n("7. Song.mp3"), Some(7));
        assert_eq!(n("03_Song.mp3"), Some(3));
        // ponytail: ambiguous with a title, accepted
        assert_eq!(n("2 Chainz.mp3"), Some(2));
        assert_eq!(n("1999.mp3"), None);
        assert_eq!(n("Song.mp3"), None);
        // 4 digits = a year, not a track
        assert_eq!(n("2024 Mix.mp3"), None);
    }

    #[test]
    fn songs_of_one_apple_album_share_a_cover() {
        let song = |path: &str, artist: &str, album: Option<&str>, album_artist: Option<&str>| {
            let mut t = track_for_lookup(&Default::default(), path, Some(artist), Some("T"), album, None);
            t.album_artist = album_artist.map(str::to_owned);
            apple_cover_key(&t)
        };
        let (a, b) = ("apple:00000000000000aa", "apple:00000000000000bb");
        assert_eq!(song(a, "X feat. Y", Some("Hits"), Some("X")), song(b, "X", Some("Hits "), Some("X")));
        assert_ne!(song(a, "X", Some("Hits"), None), song(b, "Z", Some("Hits"), None));
        assert_ne!(song(a, "X", None, None), song(b, "X", None, None));
    }

    #[test]
    fn finds_folder_cover() {
        let dir = std::env::temp_dir().join("plinth_cover_test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("a.mp3"), b"").unwrap();
        assert!(find_cover(&dir.join("a.mp3")).is_none());
        std::fs::write(dir.join("Folder.JPG"), b"img").unwrap();
        assert!(matches!(find_cover(&dir.join("a.mp3")), Some(Art::File(f)) if f.ends_with("Folder.JPG")));
    }

    #[test]
    fn unreadable_file_keeps_order_and_clean_title() {
        let dir = std::env::temp_dir().join("plinth_broken_test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("08 - Broke Boi.mp3");
        std::fs::write(&p, b"not audio").unwrap();
        let t = read_track(&p);
        assert_eq!((t.title.as_str(), t.track_no, t.secs), ("Broke Boi", Some(8), 0.0));
    }

    #[test]
    fn writes_online_art_and_lyrics_without_touching_the_rest() {
        use lofty::{config::WriteOptions, prelude::*, tag::{Tag, TagType}};
        // the same minimal WAV the tag tests use, already titled
        let mut wav = Vec::new();
        let data = vec![128u8; 800];
        wav.extend(b"RIFF");
        wav.extend((36 + data.len() as u32).to_le_bytes());
        wav.extend(b"WAVEfmt ");
        wav.extend(16u32.to_le_bytes());
        wav.extend([1, 0, 1, 0]);
        wav.extend(8000u32.to_le_bytes());
        wav.extend(8000u32.to_le_bytes());
        wav.extend([1, 0, 8, 0]);
        wav.extend(b"data");
        wav.extend((data.len() as u32).to_le_bytes());
        wav.extend(data);
        let p = std::env::temp_dir().join("plinth_write_online_test.wav");
        std::fs::write(&p, wav).unwrap();
        let mut tag = Tag::new(TagType::Id3v2);
        tag.set_title("Song".into());
        tag.set_artist("Band".into());
        // a back cover the user had: it must stay, once
        let back = vec![0xFF, 0xD8, 0xFF, 0xE0, 0, 0x10, b'B', b'A', b'C', b'K'];
        tag.push_picture(
            lofty::picture::Picture::unchecked(back.clone())
                .pic_type(lofty::picture::PictureType::CoverBack)
                .mime_type(lofty::picture::MimeType::Jpeg)
                .build(),
        );
        tag.save_to_path(&p, WriteOptions::default()).unwrap();

        let lyrics = online::Lyrics { synced: Some("[00:01.00]hi".into()), plain: Some("hi\nthere".into()), ..Default::default() };
        // 1x1 JPEG header is enough: the writer only copies the bytes
        let art = vec![0xFF, 0xD8, 0xFF, 0xE0, 0, 0x10, b'J', b'F', b'I', b'F'];
        write_online_at(&p, Some(art.clone()), Some(lyrics)).unwrap();

        let t = read_track(&p);
        // tags it had survive
        assert_eq!((t.title.as_str(), t.artist.as_deref()), ("Song", Some("Band")));
        let f = lofty::read_from_path(&p).unwrap();
        let tag = f.primary_tag().unwrap();
        let front: Vec<_> = tag.pictures().iter().filter(|p| p.pic_type() == lofty::picture::PictureType::CoverFront).collect();
        // the new front cover and the old back one
        assert_eq!((tag.pictures().len(), front.len()), (2, 1));
        assert_eq!(front[0].data(), art.as_slice());
        // plain wins over the LRC lines, and it reads back
        assert_eq!(tag.get_string(ItemKey::UnsyncLyrics), Some("hi\nthere"));

        // a second save replaces the cover rather than stacking another front one, or another back one
        write_online_at(&p, Some(art.clone()), Some(online::Lyrics { synced: Some("[00:02.00]x".into()), plain: None, ..Default::default() }))
            .unwrap();
        let f = lofty::read_from_path(&p).unwrap();
        let pics = f.primary_tag().unwrap().pictures();
        assert_eq!(pics.len(), 2);
        assert!(pics.iter().any(|p| p.pic_type() == lofty::picture::PictureType::CoverBack && p.data() == back.as_slice()));
        // synced-only still lands, as the LRC text
        assert_eq!(f.primary_tag().unwrap().get_string(ItemKey::UnsyncLyrics), Some("[00:02.00]x"));

        // nothing cached, and not audio: errors, never a panic
        assert!(write_online_at(&p, None, None).is_ok());
        let bad = std::env::temp_dir().join("plinth_write_online_test.txt");
        std::fs::write(&bad, b"not audio").unwrap();
        assert!(write_online_at(&bad, Some(art), None).is_err());
    }

    #[test]
    fn playlists_round_trip() {
        let dir = std::env::temp_dir().join("plinth_playlists_round_trip");
        let _ = std::fs::remove_dir_all(&dir);
        // dir doesn't exist yet: write must create it
        let p = dir.join("playlists.json");
        // missing file = empty
        assert_eq!(read_playlists(&p).unwrap(), vec![]);
        let want = vec![Playlist {
            id: "1".into(),
            name: "Late Night Study".into(),
            // duplicates are allowed
            tracks: vec!["a.mp3".into(), "a.mp3".into()],
            rules: None,
        }];
        write_playlists(&p, &want).unwrap();
        assert_eq!(read_playlists(&p).unwrap(), want);
        std::fs::write(&p, b"not json").unwrap();
        // damaged file must not read as empty
        assert!(read_playlists(&p).is_err());
    }

    #[test]
    fn plays_append_and_survive_a_torn_line() {
        let dir = std::env::temp_dir().join("plinth_plays");
        let _ = std::fs::remove_dir_all(&dir);
        let p = dir.join("plays.jsonl");
        assert_eq!(read_plays(&p).unwrap(), vec![]);
        let play = |path: &str, at| Play { path: path.into(), at };
        append_play(&p, &play("a.mp3", 1)).unwrap();
        // a crash in the middle of a write
        let mut torn = std::fs::read(&p).unwrap();
        torn.extend_from_slice(b"\n{\"path\":\"b.m");
        std::fs::write(&p, torn).unwrap();
        append_play(&p, &play("c\nd.mp3", 3)).unwrap();
        assert_eq!(read_plays(&p).unwrap(), vec![play("a.mp3", 1), play("c\nd.mp3", 3)]);
    }

    #[test]
    fn own_lyrics_prefer_the_sheet_beside_the_file() {
        let dir = std::env::temp_dir().join("plinth_own_lyrics");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let song = dir.join("tone.m4a");
        std::fs::copy(Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures/tone.m4a"), &song).unwrap();
        assert!(own_lyrics(&song).is_none());
        // the file's own tag
        let plain = online::Lyrics { synced: None, plain: Some("[Chorus]\nhi".into()), ..Default::default() };
        write_online_at(&song, None, Some(plain.clone())).unwrap();
        assert_eq!(own_lyrics(&song), Some(plain));
        // then the sheets beside it, word-timed first
        std::fs::write(dir.join("tone.lrc"), "\u{feff}[ar:x]\n[00:01.00]hi").unwrap();
        assert_eq!(own_lyrics(&song).unwrap().synced.as_deref(), Some("[ar:x]\n[00:01.00]hi"));
        let sheet = r#"<tt><p begin="1">hi</p></tt>"#;
        std::fs::write(dir.join("tone.ttml"), sheet).unwrap();
        assert_eq!(own_lyrics(&song).unwrap().synced.as_deref(), Some(sheet));
        // markup with no times must not hide the looked-up lyrics
        std::fs::write(dir.join("tone.ttml"), "<tt></tt>").unwrap();
        assert!(own_lyrics(&song).is_none());

        // a fetched timed sheet beats the user's plain one, and being offline does not hide it
        let plain = || Some(online::Lyrics { synced: None, plain: Some("mine".into()), ..Default::default() });
        let timed = Some(online::Lyrics { synced: Some("[00:01.00]x".into()), plain: None, ..Default::default() });
        assert_eq!(best_lyrics(plain(), Ok(timed.clone())).unwrap(), timed);
        assert_eq!(best_lyrics(plain(), Ok(Some(online::Lyrics { synced: None, plain: Some("x".into()), ..Default::default() }))).unwrap(), plain());
        assert_eq!(best_lyrics(plain(), Err("offline".into())).unwrap(), plain());
    }

    #[test]
    fn playlist_rules_round_trip_and_plain_ones_keep_their_file() {
        let dir = std::env::temp_dir().join("plinth_playlist_rules");
        let _ = std::fs::remove_dir_all(&dir);
        let p = dir.join("playlists.json");
        // a file written before rules existed: no key, and it must still load
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(&p, br#"[{"id":"1","name":"Gig","tracks":["a.mp3"]}]"#).unwrap();
        let old = read_playlists(&p).unwrap();
        assert_eq!(old[0].rules, None);
        // and saving it back leaves the same shape, without a "rules": null
        write_playlists(&p, &old).unwrap();
        assert_eq!(std::fs::read_to_string(&p).unwrap(), r#"[{"id":"1","name":"Gig","tracks":["a.mp3"]}]"#);

        // a smart playlist's rules survive a save and load untouched
        let smart = vec![Playlist {
            id: "2".into(),
            name: "Smart".into(),
            tracks: vec![],
            rules: Some(serde_json::json!({ "match": "all", "rules": [] })),
        }];
        write_playlists(&p, &smart).unwrap();
        assert_eq!(read_playlists(&p).unwrap(), smart);
    }

    #[test]
    fn writes_tags_on_alac_and_aiff() {
        let dir = std::env::temp_dir().join("plinth_alac_aiff_tags");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures");

        for name in ["tone.m4a", "tone.aiff"] {
            let dst = dir.join(name);
            std::fs::copy(fixtures.join(name), &dst).unwrap();
            assert!(is_audio(&dst), "{name} should be treated as audio");
            let t = write_tags_at(
                &dst,
                Tags {
                    title: Some("Tone".into()),
                    artist: Some("Synth".into()),
                    album: Some("Tests".into()),
                    album_artist: Some("Various".into()),
                    year: Some(2026),
                    track_no: Some(1),
                    disc: Some(1),
                },
            )
            .unwrap();
            assert_eq!(
                (t.title.as_str(), t.artist.as_deref(), t.album.as_deref()),
                ("Tone", Some("Synth"), Some("Tests"))
            );
            assert!(t.secs > 0.03, "{name} duration was {}", t.secs);
            assert_eq!(read_track(&dst).title, "Tone");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn apple_paths_refuse_file_writes_and_own_lyrics_and_lookup_uses_library_row() {
        let apple_path = Path::new("apple:0123456789ABCDEF");
        assert!(own_lyrics(apple_path).is_none());
        let empty_tags = Tags {
            title: Some("X".into()),
            artist: None,
            album: None,
            album_artist: None,
            year: None,
            track_no: None,
            disc: None,
        };
        assert!(write_tags_at(apple_path, empty_tags).is_err());
        assert!(write_online_at(apple_path, None, None).is_err());

        // Cached Apple library row supplies artist, title, album, and length for online lyrics.
        let mut cache = std::collections::HashMap::new();
        cache.insert(
            "apple:0123456789ABCDEF".into(),
            Track {
                path: "apple:0123456789ABCDEF".into(),
                title: "Cached Title".into(),
                artist: Some("Cached Artist".into()),
                album_artist: Some("Cached Album Artist".into()),
                album: Some("Cached Album".into()),
                track_no: Some(1),
                disc: None,
                year: Some(2025),
                isrc: None,
                genre: None,
                secs: 210.0,
                added: 1_700_000_000,
                extra: false,
            },
        );
        let t = track_for_lookup(&cache, "apple:0123456789ABCDEF", None, None, None, None);
        assert_eq!(t.title, "Cached Title");
        assert_eq!(t.album_artist.as_deref(), Some("Cached Album Artist"));
        assert_eq!(t.album.as_deref(), Some("Cached Album"));
        assert_eq!(t.secs, 210.0);

        // Fallback when not yet in cache uses the supplied row fields, never reading a file.
        let fallback = track_for_lookup(
            &cache,
            "apple:FEDCBA9876543210",
            Some("Row Artist"),
            Some("Row Title"),
            Some("Row Album"),
            Some(195.5),
        );
        assert_eq!(fallback.title, "Row Title");
        assert_eq!(fallback.artist.as_deref(), Some("Row Artist"));
        assert_eq!(fallback.album.as_deref(), Some("Row Album"));
        assert_eq!(fallback.secs, 195.5);
    }

    #[test]
    fn apple_to_local_handoff_keeps_commands_in_order_and_respects_newer_play_and_timeout() {
        use player::Cmd;
        let router = Mutex::new(Router {
            active: ActiveEngine::Local,
            gen: 5,
            volume: 1.0,
            local_folders: Vec::new(),
            waiting: Some(vec![Cmd::Play("/a.wav".into(), 1.5)]),
        });
        let (tx, rx) = std::sync::mpsc::channel();
        let tx = Mutex::new(tx);

        // pause and seek while Music stops: kept back, then sent behind the start
        finish_apple_to_local(5, &router, &tx, |g, timeout| {
            assert_eq!((g, timeout), (5, APPLE_STOP_WAIT_TIMEOUT));
            // the lock must be free during the wait, or every control would hang
            let mut r = router.try_lock().unwrap();
            r.local(&tx, Cmd::Pause);
            r.local(&tx, Cmd::Seek(9.0));
            assert!(rx.try_recv().is_err());
            true
        });
        assert!(matches!(rx.try_recv(), Ok(Cmd::Play(p, s)) if p == "/a.wav" && s == 1.5));
        assert!(matches!(rx.try_recv(), Ok(Cmd::Pause)));
        assert!(matches!(rx.try_recv(), Ok(Cmd::Seek(s)) if s == 9.0));
        // nothing waits now: commands go straight through
        router.lock().unwrap().local(&tx, Cmd::Resume);
        assert!(matches!(rx.try_recv(), Ok(Cmd::Resume)));

        // a second file replaces the first one, and only its own wait starts it, also after a timeout
        router.lock().unwrap().waiting = Some(vec![Cmd::Play("/old.wav".into(), 0.0)]);
        finish_apple_to_local(5, &router, &tx, |_, _| {
            let mut r = router.lock().unwrap();
            r.gen = 6;
            r.waiting = Some(vec![Cmd::Play("/new.wav".into(), 0.0)]);
            true
        });
        assert!(rx.try_recv().is_err());
        finish_apple_to_local(6, &router, &tx, |_, _| false);
        assert!(matches!(rx.try_recv(), Ok(Cmd::Play(p, _)) if p == "/new.wav"));
        assert!(rx.try_recv().is_err());
    }

    /// Runs the 4 final live macOS Music.app verification scenarios (numbers only, no names):
    /// 1) Apple -> file -> another Apple within 100 ms (second Apple plays >= 5 s, late Stop ignored)
    /// 2) Apple -> file A -> file B within 20 ms during a library read (B starts, A never starts)
    /// 3) start_at play then shutdown during the mute (Music volume matches before)
    /// 4) favorites load then Pause immediately (ms until Music pauses)
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "controls live macOS Music.app"]
    fn live_engine_final_scenarios() {
        use std::sync::mpsc;
        use std::time::Instant;

        fn music_vol() -> i32 {
            let out = std::process::Command::new("osascript")
                .args(["-e", "tell application \"Music\" to get sound volume"])
                .output()
                .expect("osascript volume");
            String::from_utf8_lossy(&out.stdout)
                .trim()
                .parse()
                .expect("parse volume")
        }

        fn music_state() -> String {
            let out = std::process::Command::new("osascript")
                .args(["-e", "tell application \"Music\" to get player state as text"])
                .output()
                .expect("osascript state");
            String::from_utf8_lossy(&out.stdout).trim().to_string()
        }

        let events: Arc<Mutex<Vec<(u128, apple::SmEvent)>>> = Arc::new(Mutex::new(Vec::new()));
        let t0 = Instant::now();
        let ev_clone = Arc::clone(&events);
        let handle = apple::spawn_test(move |ev| {
            ev_clone.lock().unwrap().push((t0.elapsed().as_millis(), ev));
        });

        let (ltx, lrx) = mpsc::channel();
        handle.send(apple::Cmd::Library {
            local_folders: Vec::new(),
            reply: ltx,
        });
        let tracks = lrx.recv_timeout(Duration::from_secs(30)).unwrap().unwrap();
        let cands: Vec<&Track> = tracks.iter().filter(|t| t.secs >= 30.0).take(2).collect();
        assert_eq!(cands.len(), 2, "need 2 Apple songs >= 30s");
        let (a1, a2) = (cands[0].path.clone(), cands[1].path.clone());

        // --- Scenario 1: Apple #1 -> file (gen 2) -> Apple #2 (gen 3) within 100 ms ---
        handle.send(apple::Cmd::Play {
            gen: 1,
            path: a1.clone(),
            start_at: 0.0,
            volume: 0.25,
        });
        std::thread::sleep(Duration::from_millis(1800));

        // Simulate Apple -> file (gen 2, Stop sent from spawned thread ~40 ms later) -> Apple #2 (gen 3) within 100 ms!
        let h_stop = handle.clone();
        let stop_thread = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(60));
            h_stop.stop_and_wait(2, Duration::from_secs(2))
        });
        std::thread::sleep(Duration::from_millis(20));
        handle.send(apple::Cmd::Play {
            gen: 3,
            path: a2.clone(),
            start_at: 0.0,
            volume: 0.25,
        });
        let late_stop_acked = stop_thread.join().unwrap();
        assert!(late_stop_acked, "late Stop(gen 2) must still ack its waiter");

        // Confirm Apple #2 plays for >= 5 s uninterrupted!
        std::thread::sleep(Duration::from_secs(6));
        let a2_pos_end = events
            .lock()
            .unwrap()
            .iter()
            .rev()
            .find_map(|(_, e)| match e {
                apple::SmEvent::Position(p, _) => Some(*p),
                _ => None,
            })
            .unwrap_or(0.0);
        let st_after_s1 = music_state();
        println!(
            "scenario1 (Apple->file->Apple <100ms): late_stop_acked={}, music_state={}, a2_pos={:.2}s",
            late_stop_acked, st_after_s1, a2_pos_end
        );
        assert_eq!(st_after_s1, "playing");
        assert!(a2_pos_end >= 5.0, "expected Apple #2 to play >= 5s, got {a2_pos_end:.2}s");

        // --- Scenario 2: Apple -> file A (gen 4) -> file B (gen 5) within 20 ms during a library read ---
        let (rl_tx, rl_rx) = mpsc::channel();
        handle.send(apple::Cmd::Library {
            local_folders: Vec::new(),
            reply: rl_tx,
        });
        std::thread::sleep(Duration::from_millis(20));

        let router = Arc::new(Mutex::new(Router {
            active: ActiveEngine::Local,
            gen: 4,
            volume: 0.25,
            local_folders: Vec::new(),
            waiting: Some(vec![player::Cmd::Play("/file-A.wav".into(), 0.0)]),
        }));
        let (local_tx_raw, local_rx) = mpsc::channel::<player::Cmd>();
        let local_tx = Arc::new(Mutex::new(local_tx_raw));

        let t_s2 = Instant::now();
        let stop_done_at: Arc<Mutex<Option<u128>>> = Arc::new(Mutex::new(None));

        let (h_a, r_a, tx_a) = (handle.clone(), Arc::clone(&router), Arc::clone(&local_tx));
        let th_a = std::thread::spawn(move || {
            finish_apple_to_local(4, &r_a, &tx_a, |g, timeout| h_a.stop_and_wait(g, timeout));
        });

        // 15 ms later (within 20 ms), user picks file B (gen 5)!
        std::thread::sleep(Duration::from_millis(15));
        {
            let mut r = router.lock().unwrap();
            r.gen = 5;
            r.waiting = Some(vec![player::Cmd::Play("/file-B.wav".into(), 0.0)]);
        }
        let (h_b, r_b, tx_b, stop_at_b) = (
            handle.clone(),
            Arc::clone(&router),
            Arc::clone(&local_tx),
            Arc::clone(&stop_done_at),
        );
        let th_b = std::thread::spawn(move || {
            finish_apple_to_local(5, &r_b, &tx_b, |g, timeout| {
                let ok = h_b.stop_and_wait(g, timeout);
                *stop_at_b.lock().unwrap() = Some(t_s2.elapsed().as_millis());
                ok
            });
        });

        let first_local = local_rx.recv_timeout(Duration::from_secs(5)).unwrap();
        let b_started_ms = t_s2.elapsed().as_millis();
        th_a.join().unwrap();
        th_b.join().unwrap();
        let stop_ms = stop_done_at.lock().unwrap().unwrap_or(0);
        let gap_ms = b_started_ms.saturating_sub(stop_ms);
        assert!(local_rx.try_recv().is_err(), "no extra local Play should fire");
        let started_path = match first_local {
            player::Cmd::Play(p, _) => p,
            _ => panic!("expected Play"),
        };
        println!(
            "scenario2 (Apple->A->B <20ms during library read): started={}, stop_at={}ms, b_start={}ms, stop_to_b={}ms",
            started_path, stop_ms, b_started_ms, gap_ms
        );
        assert_eq!(started_path, "/file-B.wav", "file A must never start");
        let _ = rl_rx.recv_timeout(Duration::from_secs(15));

        // --- Scenario 3: start_at play, then shutdown during the mute -> volume restored ---
        let vol_before = 72;
        let _ = std::process::Command::new("osascript")
            .args(["-e", &format!("tell application \"Music\" to set sound volume to {vol_before}")])
            .status();
        std::thread::sleep(Duration::from_millis(100));
        assert_eq!(music_vol(), vol_before);

        handle.send(apple::Cmd::Play {
            gen: 6,
            path: a1.clone(),
            start_at: 20.0,
            volume: 0.25,
        });
        // Wait briefly for handle_play to arm the mute and call playOnce:YES, then shutdown during mute.
        std::thread::sleep(Duration::from_millis(120));
        let t_shut = Instant::now();
        handle.shutdown(Duration::from_millis(500));
        let shut_ms = t_shut.elapsed().as_millis();
        let vol_after_shut = music_vol();
        println!(
            "scenario3 (start_at + shutdown during mute): vol_before={}, vol_after={}, shutdown_ms={}",
            vol_before, vol_after_shut, shut_ms
        );
        assert_eq!(vol_after_shut, vol_before, "Music volume must return to pre-mute value on shutdown");
        // Stop the track cleanly before Scenario 4.
        let _ = handle.stop_and_wait(7, Duration::from_secs(2));
        std::thread::sleep(Duration::from_millis(200));

        // --- Scenario 4: favorites load then Pause immediately -> measure ms until Music pauses ---
        handle.send(apple::Cmd::Play {
            gen: 8,
            path: a1,
            start_at: 0.0,
            volume: 0.25,
        });
        std::thread::sleep(Duration::from_millis(2000));
        assert_eq!(music_state(), "playing");

        let (ftx, frx) = mpsc::channel();
        handle.send(apple::Cmd::Favorites {
            local_folders: Vec::new(),
            reply: ftx,
        });
        std::thread::sleep(Duration::from_millis(10));
        let t_pause = Instant::now();
        handle.send(apple::Cmd::Pause { gen: 8 });
        let mut paused_ms = None;
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            if music_state() == "paused" {
                paused_ms = Some(t_pause.elapsed().as_millis());
                break;
            }
            std::thread::sleep(Duration::from_millis(15));
        }
        let favs = frx.recv_timeout(Duration::from_secs(15)).unwrap().unwrap();
        println!(
            "scenario4 (favorites + immediate Pause): paused_ms={:?}, favorites_count={}",
            paused_ms,
            favs.len()
        );
        assert!(paused_ms.is_some(), "Music must pause promptly during favorites read");
    }
}
