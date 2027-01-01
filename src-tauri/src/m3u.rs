//! Writes a playlist as `.m3u8`. Reading is in `src/lib/import.ts`.

use std::path::Path;
use tauri::AppHandle;

/// One song file of an exported playlist.
#[derive(serde::Deserialize)]
pub struct Song {
    path: String,
    /// Length in seconds; 0 = unknown.
    secs: f64,
    /// "artist - title".
    label: String,
}

/// `path` as seen from the folder `dir`, with `/` between the parts. A path on another drive, or one
/// that is not absolute, stays as it is.
fn relative(path: &str, dir: &Path) -> String {
    let file = Path::new(path);
    if !file.is_absolute() || file.components().next() != dir.components().next() {
        return path.to_owned();
    }
    let (a, b): (Vec<_>, Vec<_>) = (file.components().collect(), dir.components().collect());
    let same = a.iter().zip(&b).take_while(|(x, y)| x == y).count();
    let up = std::iter::repeat_n("..".into(), b.len() - same);
    let parts: Vec<String> = up.chain(a[same..].iter().map(|c| c.as_os_str().to_string_lossy().into_owned())).collect();
    let out = parts.join("/");
    // a line starting with # is a comment
    if out.starts_with('#') { format!("./{out}") } else { out }
}

/// The text of a playlist file that will sit in `dir`.
fn m3u8(songs: &[Song], dir: &Path) -> String {
    let mut out = String::from("#EXTM3U\n");
    // a line break in a file name cannot be written in this format
    for song in songs.iter().filter(|s| !s.path.contains(['\r', '\n'])) {
        let secs = if song.secs > 0.0 { song.secs.round() } else { -1.0 };
        let label = song.label.replace(['\r', '\n'], " ");
        out.push_str(&format!("#EXTINF:{secs},{label}\n{}\n", relative(&song.path, dir)));
    }
    out
}

/// **Command.** Asks where to save a playlist and writes it there. `Ok(None)` means the user
/// cancelled. The dialog runs here, so the web view never names a path to write to.
///
/// # Errors
///
/// When the chosen file cannot be written.
#[tauri::command]
pub async fn save_m3u(app: AppHandle, name: String, songs: Vec<Song>) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let Some(file) =
        app.dialog().file().set_file_name(name).add_filter("M3U playlist", &["m3u8"]).blocking_save_file()
    else {
        return Ok(None);
    };
    let path = file.into_path().map_err(|e| e.to_string())?;
    let dir = path.parent().unwrap_or(Path::new(""));
    std::fs::write(&path, m3u8(&songs, dir)).map_err(|e| format!("Failed to write {}: {e}", path.display()))?;
    Ok(Some(path.display().to_string()))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    // the same file is read back by import.test.ts
    #[test]
    fn writes_paths_relative_to_the_playlist() {
        let song = |path: &str, secs, label: &str| Song { path: path.into(), secs, label: label.into() };
        let songs = [
            song("/music/A/1.flac", 200.6, "Ann - One"),
            song("/music/Playlists/#2.mp3", 0.0, "Two"),
            song("/music/Playlists/sub/3.mp3", 65.0, "Bo - Drei\né"),
            song("/music/bad\nname.mp3", 1.0, "left out"),
        ];
        assert_eq!(m3u8(&songs, Path::new("/music/Playlists")), include_str!("../../src/lib/fixtures/import/export.m3u8"));
    }
}
