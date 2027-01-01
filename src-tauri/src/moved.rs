//! Plinth began as a course project with its own bundle identifier. The first start under the
//! present identifier copies that version's data, so playlists, history, favorites and settings
//! come along. The old folders stay as they are, and the old app keeps using them.

use std::{fs, io, path::Path};

const OLD_ID: &str = "com.cmeraz.plinth";

/// Copies the old data folders to `id`'s. Call it before Tauri starts: the web view must not be open yet.
pub fn bring_old_data(id: &str) {
    // the web view keeps the settings in local data; on macOS they are in WebKit's own folder
    let mut bases = vec![dirs::data_dir(), dirs::data_local_dir()];
    if cfg!(target_os = "macos") {
        bases.push(dirs::home_dir().map(|h| h.join("Library/WebKit")));
    }
    for base in bases.into_iter().flatten() {
        if let Err(e) = copy_once(&base.join(OLD_ID), &base.join(id)) {
            eprintln!("could not copy the data of the older Plinth: {e}");
        }
    }
}

/// Copies `from` to `to` unless `to` exists. A copy that fails half-way leaves no `to` behind.
fn copy_once(from: &Path, to: &Path) -> io::Result<()> {
    if to.exists() || !from.is_dir() {
        return Ok(());
    }
    let part = to.with_extension("part");
    if part.exists() {
        fs::remove_dir_all(&part)?;
    }
    let done = copy_dir(from, &part).and_then(|()| fs::rename(&part, to));
    if done.is_err() {
        let _ = fs::remove_dir_all(&part);
    }
    done
}

fn copy_dir(from: &Path, to: &Path) -> io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        let target = to.join(entry.file_name());
        if kind.is_dir() {
            copy_dir(&entry.path(), &target)?;
        } else if kind.is_file() {
            fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copies_once_and_leaves_the_old_folder() {
        let dir = std::env::temp_dir().join(format!("plinth_moved_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let (old, new) = (dir.join("com.old.app"), dir.join("io.new.app"));

        copy_once(&old, &new).unwrap();
        assert!(!new.exists(), "nothing to copy, nothing made");

        fs::create_dir_all(old.join("covers")).unwrap();
        fs::write(old.join("playlists.json"), "one").unwrap();
        fs::write(old.join("covers/a.jpg"), "pic").unwrap();
        // what a copy that was cut off leaves behind
        fs::create_dir_all(new.with_extension("part")).unwrap();
        fs::write(new.with_extension("part").join("stale"), "x").unwrap();
        copy_once(&old, &new).unwrap();
        assert_eq!(fs::read_to_string(new.join("playlists.json")).unwrap(), "one");
        assert_eq!(fs::read_to_string(new.join("covers/a.jpg")).unwrap(), "pic");
        assert!(!new.join("stale").exists());

        fs::write(new.join("playlists.json"), "two").unwrap();
        copy_once(&old, &new).unwrap();
        assert_eq!(fs::read_to_string(new.join("playlists.json")).unwrap(), "two");
        assert_eq!(fs::read_to_string(old.join("playlists.json")).unwrap(), "one");
        let _ = fs::remove_dir_all(&dir);
    }
}
