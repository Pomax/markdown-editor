//! The mermaid bundle the page loads from `PATH`: the app embeds it
//! brotli-compressed, unpacks it on a thread of its own as it starts, and
//! answers that path with the unpacked bytes.

use std::borrow::Cow;
use std::io::Read;
use std::sync::{Mutex, OnceLock};
use std::thread::JoinHandle;

use tauri::utils::assets::{AssetKey, AssetsIter, CspHash};
use tauri::{Assets, Runtime};

/// The path the page loads the bundle from.
pub const PATH: &str = "/lib/mermaid/mermaid.min.js";

/// The bundle, brotli-compressed by the frontend's staging.
#[cfg(not(dev))]
const COMPRESSED: &[u8] = include_bytes!("../../build/mermaid.min.js.br");

/// The bytes brotli-compressed data unpacks to, or None when it does not
/// unpack.
pub fn unpack(compressed: &[u8]) -> Option<Vec<u8>> {
    let mut bytes = Vec::new();
    brotli_decompressor::Decompressor::new(compressed, 4096)
        .read_to_end(&mut bytes)
        .ok()?;
    Some(bytes)
}

/// Bytes made on a thread of their own, waited for only when they are
/// asked for before that thread is done.
pub struct Unpacking {
    thread: Mutex<Option<JoinHandle<Option<Vec<u8>>>>>,
    bytes: OnceLock<Option<Vec<u8>>>,
}

impl Unpacking {
    /// Starts making the bytes with `work` on a new thread.
    pub fn start(work: impl FnOnce() -> Option<Vec<u8>> + Send + 'static) -> Self {
        Self {
            thread: Mutex::new(Some(std::thread::spawn(work))),
            bytes: OnceLock::new(),
        }
    }

    /// The bytes the thread made, or None when it made none.
    pub fn bytes(&self) -> Option<&[u8]> {
        self.bytes
            .get_or_init(|| {
                let thread = self.thread.lock().expect("unpacking lock").take();
                thread.and_then(|thread| thread.join().ok()).flatten()
            })
            .as_deref()
    }
}

/// Assets that answer `PATH` with the unpacked bundle, and every other path
/// from the assets they wrap.
pub struct WithMermaid<R: Runtime> {
    assets: Box<dyn Assets<R>>,
    bundle: Unpacking,
}

impl<R: Runtime> WithMermaid<R> {
    /// `assets`, with `PATH` answered from `bundle`.
    pub fn new(assets: Box<dyn Assets<R>>, bundle: Unpacking) -> Self {
        Self { assets, bundle }
    }
}

impl<R: Runtime> Assets<R> for WithMermaid<R> {
    fn setup(&self, app: &tauri::App<R>) {
        self.assets.setup(app);
    }

    fn get(&self, key: &AssetKey) -> Option<Cow<'_, [u8]>> {
        if key.as_ref() == PATH {
            return self.bundle.bytes().map(Cow::Borrowed);
        }
        self.assets.get(key)
    }

    fn iter(&self) -> Box<AssetsIter<'_>> {
        self.assets.iter()
    }

    fn csp_hashes(&self, html_path: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
        self.assets.csp_hashes(html_path)
    }
}

/// Assets with nothing in them, which the context holds only while its own
/// are being wrapped.
#[cfg(not(dev))]
struct NoAssets;

#[cfg(not(dev))]
impl<R: Runtime> Assets<R> for NoAssets {
    fn get(&self, _key: &AssetKey) -> Option<Cow<'_, [u8]>> {
        None
    }

    fn iter(&self) -> Box<AssetsIter<'_>> {
        Box::new(std::iter::empty())
    }

    fn csp_hashes(&self, _html_path: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
        Box::new(std::iter::empty())
    }
}

/// Starts unpacking the bundle on a thread of its own, and has the
/// context's assets answer `PATH` with it.
#[cfg(not(dev))]
pub fn serve<R: Runtime>(context: &mut tauri::Context<R>) {
    let bundle = Unpacking::start(|| unpack(COMPRESSED));
    let assets = context.set_assets(Box::new(NoAssets));
    context.set_assets(Box::new(WithMermaid::new(assets, bundle)));
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `graph TD; A-->B`, brotli-compressed by Node.
    const GRAPH: &[u8] = &[
        11, 7, 128, 103, 114, 97, 112, 104, 32, 84, 68, 59, 32, 65, 45, 45, 62, 66, 3,
    ];

    /// Assets holding the page, and something else at `PATH`.
    struct Page;

    impl<R: Runtime> Assets<R> for Page {
        fn get(&self, key: &AssetKey) -> Option<Cow<'_, [u8]>> {
            match key.as_ref() {
                "/web/index.html" => Some(Cow::Borrowed(b"<html>")),
                PATH => Some(Cow::Borrowed(b"wrapped")),
                _ => None,
            }
        }

        fn iter(&self) -> Box<AssetsIter<'_>> {
            Box::new(std::iter::empty())
        }

        fn csp_hashes(&self, _html_path: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
            Box::new(std::iter::empty())
        }
    }

    /// The page's assets, with `PATH` answered from `GRAPH` unpacked.
    fn assets() -> WithMermaid<tauri::Wry> {
        WithMermaid::new(Box::new(Page), Unpacking::start(|| unpack(GRAPH)))
    }

    /// What the assets answer a path with.
    fn get(assets: &WithMermaid<tauri::Wry>, path: &str) -> Option<Vec<u8>> {
        Assets::get(assets, &AssetKey::from(path)).map(Cow::into_owned)
    }

    #[test]
    fn the_bundle_path_is_answered_with_the_unpacked_bytes() {
        let assets = assets();
        assert_eq!(
            get(&assets, "lib/mermaid/mermaid.min.js"),
            Some(b"graph TD; A-->B".to_vec())
        );
    }

    #[test]
    fn every_other_path_is_answered_by_the_wrapped_assets() {
        let assets = assets();
        assert_eq!(get(&assets, "web/index.html"), Some(b"<html>".to_vec()));
        assert_eq!(get(&assets, "web/missing.js"), None);
    }

    #[test]
    fn unpacking_runs_on_a_thread_other_than_the_callers() {
        let thread_id = || format!("{:?}", std::thread::current().id()).into_bytes();
        let unpacking = Unpacking::start(move || Some(thread_id()));
        let unpacked_on = unpacking.bytes().expect("the unpacking thread's id");
        assert_ne!(unpacked_on, thread_id().as_slice());
    }
}
