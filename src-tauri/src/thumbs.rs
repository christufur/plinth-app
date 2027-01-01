//! Small copies of cover pictures, kept in the app's cache folder.
//!
//! A cover in a file is often 1500 to 3000 px and several MB, while a song row shows 40 px. Reading,
//! sending and decoding the whole picture for each row is what made long lists slow. Songs in the
//! Music app gain the most: it answers one cover at a time.

use image::{codecs::jpeg::JpegEncoder, DynamicImage, ImageDecoder, ImageReader};
use std::{
    io::Cursor,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU32, Ordering},
    time::{Duration, SystemTime},
};

/// The two sizes that are kept: for a row, and for a tile or a page header.
const ROW: u32 = 96;
const TILE: u32 = 512;
/// The Music app does not say when a cover changed, so its copies are made again after this time.
const KEEP: Duration = Duration::from_secs(30 * 24 * 60 * 60);

/// The most memory one decoded picture may take, about 9000 x 9000 px. A small file can claim any size.
const MAX_DECODED: u64 = 256 << 20;

/// The store of small copies, for one size.
#[derive(Clone)]
pub struct Thumbs {
    dir: PathBuf,
    px: u32,
}

impl Thumbs {
    /// `px` is rounded up to a size that is kept.
    pub fn new(cache: &Path, px: u32) -> Self {
        Self { dir: cache.join("thumbs"), px: if px <= ROW { ROW } else { TILE } }
    }

    fn file(&self, key: &str, px: u32) -> PathBuf {
        self.dir.join(format!("{:016x}-{px}.jpg", crate::online::hash(key)))
    }

    /// The file of a copy that is still good: newer than `source`, or without one not older than [`KEEP`].
    fn kept(&self, key: &str, px: u32, source: Option<&Path>) -> Option<PathBuf> {
        let changed = match source {
            Some(s) => std::fs::metadata(s).ok()?.modified().ok()?,
            None => SystemTime::now() - KEEP,
        };
        let file = self.file(key, px);
        (std::fs::metadata(&file).ok()?.modified().ok()? > changed).then_some(file)
    }

    /// `true` when [`Thumbs::get`] would find a copy of this size. Reads no picture.
    pub fn has(&self, key: &str, source: Option<&Path>) -> bool {
        self.kept(key, self.px, source).is_some()
    }

    /// The copy for `key`, if it is still good. A missing small copy is made from the large one.
    pub fn get(&self, key: &str, source: Option<&Path>) -> Option<Vec<u8>> {
        let read = |px| std::fs::read(self.kept(key, px, source)?).ok();
        read(self.px).or_else(|| (self.px < TILE).then(|| read(TILE)).flatten().map(|b| self.store(key, b)))
    }

    /// Makes `bytes` small, keeps the copy for `key` and returns it. A picture that cannot be read
    /// is kept and returned as it is: the webview may still know it.
    fn store(&self, key: &str, bytes: Vec<u8>) -> Vec<u8> {
        static TMP: AtomicU32 = AtomicU32::new(0);
        let small = resize(&bytes, self.px).unwrap_or(bytes);
        // renamed into place, so a crash or a second reader never meets half a file. A full disk only
        // means that it is made again next time
        let tmp = self.dir.join(format!("{}-{}.tmp", std::process::id(), TMP.fetch_add(1, Ordering::Relaxed)));
        let _ = std::fs::create_dir_all(&self.dir);
        if std::fs::write(&tmp, &small).and_then(|()| std::fs::rename(&tmp, self.file(key, self.px))).is_err() {
            let _ = std::fs::remove_file(&tmp);
        }
        small
    }
}

/// [`Thumbs::store`], or `bytes` untouched when the full picture was asked for.
pub fn shrink(thumbs: Option<&Thumbs>, key: &str, bytes: Vec<u8>) -> Vec<u8> {
    match thumbs {
        Some(t) => t.store(key, bytes),
        None => bytes,
    }
}

fn resize(bytes: &[u8], px: u32) -> Option<Vec<u8>> {
    let mut decoder = ImageReader::new(Cursor::new(bytes)).with_guessed_format().ok()?.into_decoder().ok()?;
    if decoder.total_bytes() > MAX_DECODED {
        return None;
    }
    // without its profile, a wide-gamut cover would change colour between the list and Now Playing
    let profile = decoder.icc_profile().ok().flatten().filter(|p| p.get(16..20) == Some(b"RGB "));
    let image = DynamicImage::from_decoder(decoder).ok()?;
    let image = if image.width().max(image.height()) > px { image.thumbnail(px, px) } else { image };
    let mut out = Vec::new();
    let mut encoder = JpegEncoder::new_with_quality(&mut out, 85);
    if let Some(p) = profile {
        let _ = image::ImageEncoder::set_icc_profile(&mut encoder, p);
    }
    image.to_rgb8().write_with_encoder(encoder).ok()?;
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn picture(px: u32, red: u8) -> Vec<u8> {
        let mut out = Vec::new();
        image::RgbImage::from_pixel(px, px, image::Rgb([red, 0, 0]))
            .write_with_encoder(image::codecs::png::PngEncoder::new(&mut out))
            .unwrap();
        out
    }
    fn size(bytes: &[u8]) -> u32 {
        image::load_from_memory(bytes).unwrap().width()
    }

    #[test]
    fn a_copy_is_small_kept_and_made_again_when_the_source_changes() {
        let dir = std::env::temp_dir().join("plinth_thumbs_test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let song = dir.join("a.flac");
        std::fs::write(&song, b"").unwrap();
        let at = |secs| std::fs::File::options().append(true).open(&song).unwrap().set_modified(SystemTime::now() + Duration::from_secs(secs) - KEEP);
        at(0).unwrap();

        let (row, tile) = (Thumbs::new(&dir, 80), Thumbs::new(&dir, 400));
        assert!(tile.get("a", Some(&song)).is_none() && !tile.has("a", Some(&song)));
        assert_eq!(size(&shrink(Some(&tile), "a", picture(900, 200))), TILE);
        assert_eq!(size(&tile.get("a", Some(&song)).unwrap()), TILE);
        assert!(tile.has("a", Some(&song)) && !row.has("a", Some(&song)));
        // the small one comes from the large one, with no new look at the song
        assert_eq!(size(&row.get("a", Some(&song)).unwrap()), ROW);
        assert!(row.get("b", None).is_none());
        assert!(row.get("a", None).is_some());

        at(KEEP.as_secs() + 60).unwrap();
        assert!(!tile.has("a", Some(&song)));
        assert!(tile.get("a", Some(&song)).is_none(), "the song is newer than its copy");

        // never larger than the source, and an unknown format comes back as it was
        assert_eq!(size(&shrink(Some(&tile), "c", picture(50, 9))), 50);
        assert_eq!(shrink(Some(&tile), "d", b"not a picture".to_vec()), b"not a picture");
        assert_eq!(shrink(None, "e", vec![1, 2]), [1, 2]);
        // a small file that claims 60000 x 60000 px is not decoded: size and checksum of the PNG header
        let mut bomb = picture(1, 9);
        bomb[16..24].copy_from_slice(&[0, 0, 0xEA, 0x60, 0, 0, 0xEA, 0x60]);
        let crc = bomb[12..29].iter().fold(!0u32, |c, b| (0..8).fold(c ^ u32::from(*b), |c, _| (c >> 1) ^ (0xEDB8_8320 & (c & 1).wrapping_neg())));
        bomb[29..33].copy_from_slice(&(!crc).to_be_bytes());
        let claimed = ImageReader::new(Cursor::new(&bomb)).with_guessed_format().unwrap().into_dimensions().unwrap();
        assert_eq!(claimed, (60_000, 60_000));
        assert!(resize(&bomb, ROW).is_none());
        assert!(std::fs::read_dir(dir.join("thumbs")).unwrap().flatten().all(|f| !f.path().ends_with(".tmp")));
    }
}
