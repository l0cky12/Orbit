use std::{
    cell::RefCell,
    fs::File,
    io::{self, Read, Write},
    os::fd::AsRawFd,
    path::{Path, PathBuf},
    sync::{Condvar, Mutex},
    time::Duration,
};

use rustix::fs::{AtFlags, CWD, Mode, OFlags, ResolveFlags, ioctl_ficlone, linkat, mkdirat, openat, openat2, unlinkat};
use tauri::WebviewWindow;
use uuid::Uuid;
use webkit2gtk::glib::prelude::ObjectExt;
use webkit2gtk::{FileChooserRequest, FileChooserRequestExt, WebViewExt, glib};

use super::{Batch, MAX_FILES, MAX_SIZE};
use crate::{
    agentd::{ApiError, LocalFiles},
    library::workspace_root,
};

// WebKit owns the dialog. Its request stays on the GTK thread and only that request supplies paths.
thread_local! {
    static PICKER: RefCell<Option<FileChooserRequest>> = const { RefCell::new(None) };
}

pub(crate) fn observe(window: &WebviewWindow) {
    let _ = window.with_webview(|view| {
        view.inner().connect_run_file_chooser(|_, request| {
            PICKER.set(request.selects_multiple().then(|| request.clone()));
            if request.selects_multiple() {
                let current = request.downgrade();
                glib::timeout_add_local_once(Duration::from_secs(120), move || {
                    PICKER.with_borrow_mut(|picker| {
                        if *picker == current.upgrade() {
                            *picker = None;
                        }
                    });
                });
            }
            false
        });
    });
}

pub(crate) async fn selected(window: &WebviewWindow, index: usize) -> Option<PathBuf> {
    if index >= MAX_FILES {
        return None;
    }
    let (sender, receiver) = tokio::sync::oneshot::channel();
    window
        .run_on_main_thread(move || {
            let path = PICKER.with_borrow(|picker| {
                let files = picker.as_ref()?.selected_files();
                Some(PathBuf::from(files.get(index)?.as_str()))
            });
            let _ = sender.send(path);
        })
        .ok()?;
    receiver.await.ok()?
}

fn unnamed(root: &File) -> Option<File> {
    let flags = OFlags::TMPFILE | OFlags::RDWR | OFlags::CLOEXEC;
    Some(File::from(openat(root, ".", flags, Mode::from_raw_mode(0o644)).ok()?))
}

fn verified_clone(root: &File, path: &Path, name: &str, expected: &[u8]) -> Option<File> {
    if !path.is_absolute() || path.file_name()?.to_str()? != name {
        return None;
    }
    let flags = OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NONBLOCK | OFlags::NOCTTY;
    let source = File::from(openat2(CWD, path, flags, Mode::empty(), ResolveFlags::NO_SYMLINKS).ok()?);
    let stat = source.metadata().ok()?;
    if !stat.is_file() || stat.len() != expected.len() as u64 {
        return None;
    }
    let mut copy = unnamed(root)?;
    ioctl_ficlone(&copy, source).ok()?;
    // Compare the snapshot, since the selection can change before the upload reaches us.
    let mut bytes = Vec::with_capacity(expected.len() + 1);
    (&mut copy).take(expected.len() as u64 + 1).read_to_end(&mut bytes).ok()?;
    (bytes == expected).then_some(copy)
}

fn group(batch: &Batch) -> Option<(Uuid, usize)> {
    // The composer starts at most three uploads at a time.
    if !(2..=3).contains(&batch.count) {
        return None;
    }
    Some((Uuid::parse_str(&batch.id).ok()?, batch.count))
}

// Drain dirty pages before the group syncs its metadata. Every file still needs sync_all.
fn writeback(file: &File) -> io::Result<bool> {
    use libc::{SYNC_FILE_RANGE_WAIT_AFTER, SYNC_FILE_RANGE_WAIT_BEFORE, SYNC_FILE_RANGE_WRITE};
    let drain = SYNC_FILE_RANGE_WAIT_BEFORE | SYNC_FILE_RANGE_WRITE | SYNC_FILE_RANGE_WAIT_AFTER;
    for flags in [SYNC_FILE_RANGE_WRITE, drain] {
        // SAFETY: file owns the descriptor throughout the call. A zero length means through EOF.
        if unsafe { libc::sync_file_range(file.as_raw_fd(), 0, 0, flags) } != 0 {
            let error = io::Error::last_os_error();
            return match error.raw_os_error() {
                Some(libc::ENOSYS | libc::EOPNOTSUPP | libc::EINVAL | libc::EPERM | libc::EINTR) => Ok(false),
                _ => Err(error),
            };
        }
    }
    Ok(true)
}

// Only the latest group waits. A skipped file, a clone or a canceled selection can leave a group short.
struct SyncGroup {
    remaining: Mutex<Option<(Uuid, usize)>>,
    release: Condvar,
}

impl SyncGroup {
    const fn new() -> Self {
        Self { remaining: Mutex::new(None), release: Condvar::new() }
    }

    fn wait(&self, id: Uuid, count: usize, limit: Duration) {
        let mut current = self.remaining.lock().unwrap();
        if !matches!(*current, Some((key, _)) if key == id) {
            *current = Some((id, count));
            self.release.notify_all();
        }
        let (_, left) = current.as_mut().unwrap();
        *left = left.saturating_sub(1);
        if *left == 0 {
            self.release.notify_all();
            return;
        }
        let (mut current, result) =
            self.release.wait_timeout_while(current, limit, |state| matches!(*state, Some((key, left)) if key == id && left > 0)).unwrap();
        if result.timed_out() && matches!(*current, Some((key, _)) if key == id) {
            *current = Some((id, 0));
            self.release.notify_all();
        }
    }
}

static SYNCS: SyncGroup = SyncGroup::new();

// Only names that the daemon would leave unchanged qualify. Everything else goes through its usual writer.
pub(crate) fn save(
    workspace: &LocalFiles,
    path: Option<&Path>,
    name: &str,
    expected: &[u8],
    batch: Option<&Batch>,
) -> Option<Result<String, ApiError>> {
    if name.is_empty()
        || name.starts_with(['.', ' '])
        || name.chars().count() > 60
        || !name.chars().all(|c| c.is_alphanumeric() || " ._-()".contains(c))
    {
        return None;
    }

    if expected.is_empty() || expected.len() > MAX_SIZE as usize {
        return None;
    }
    let root = workspace_root(workspace)?;
    let (copy, sync) = match path.and_then(|path| verified_clone(&root, path, name, expected)) {
        Some(copy) => (copy, None),
        None => {
            let mut file = unnamed(&root)?;
            if let Err(error) = file.write_all(expected) {
                return Some(Err(error.into()));
            }
            let sync = match batch.and_then(group) {
                Some(group) => match writeback(&file) {
                    Ok(true) => Some(group),
                    Ok(false) => None,
                    Err(error) => return Some(Err(error.into())),
                },
                None => None,
            };
            (file, sync)
        }
    };
    let directory = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC | OFlags::NOFOLLOW;
    let mode = Mode::from_raw_mode(0o755);
    if let Err(error) = mkdirat(&root, "attachments", mode)
        && error != rustix::io::Errno::EXIST
    {
        return None;
    }
    let attachments = openat(&root, "attachments", directory, Mode::empty()).ok()?;
    let id = format!("{:08x}", uuid::Uuid::new_v4().as_fields().0);
    mkdirat(&attachments, id.as_str(), mode).ok()?;
    let folder = File::from(openat(&attachments, id.as_str(), directory, Mode::empty()).ok()?);
    if linkat(&copy, "", &folder, name, AtFlags::EMPTY_PATH).is_err() {
        let _ = unlinkat(&attachments, id.as_str(), AtFlags::REMOVEDIR);
        return None;
    }
    if let Some((id, count)) = sync {
        SYNCS.wait(id, count, Duration::from_millis(75));
    }
    // Linking the completed file first lets XFS commit both metadata changes in one flush.
    if let Err(error) = copy.sync_all().and_then(|_| folder.sync_all()) {
        let _ = unlinkat(&folder, name, AtFlags::empty());
        let _ = unlinkat(&attachments, id.as_str(), AtFlags::REMOVEDIR);
        return Some(Err(error.into()));
    }
    Some(Ok(format!("attachments/{id}/{name}")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        os::unix::fs::{MetadataExt, symlink},
    };

    fn workspace(path: &Path) -> LocalFiles {
        let stat = path.metadata().unwrap();
        LocalFiles { root: path.to_owned(), identity: format!("{}:{}", stat.dev(), stat.ino()) }
    }

    #[test]
    fn only_parallel_picker_groups_can_wait() {
        for count in [0, 1, 4, usize::MAX] {
            assert!(group(&Batch { id: Uuid::new_v4().to_string(), count }).is_none());
        }
        assert!(group(&Batch { id: "bad id".into(), count: 2 }).is_none());
    }

    #[test]
    fn a_missing_member_expires_the_group_including_late_arrivals() {
        let syncs = SyncGroup::new();
        let id = Uuid::new_v4();
        syncs.wait(id, 3, Duration::ZERO);
        assert_eq!(*syncs.remaining.lock().unwrap(), Some((id, 0)));
        syncs.wait(id, 3, Duration::ZERO);
        assert_eq!(*syncs.remaining.lock().unwrap(), Some((id, 0)));
    }

    #[test]
    fn a_new_selection_releases_the_previous_group() {
        let syncs = SyncGroup::new();
        let first = Uuid::new_v4();
        let next = Uuid::new_v4();
        std::thread::scope(|scope| {
            let wait = || syncs.wait(first, 3, Duration::from_secs(4));
            let worker = scope.spawn(wait);
            let current = syncs.remaining.lock().unwrap();
            let (current, _) = syncs.release.wait_timeout_while(current, Duration::from_secs(2), |state| state.is_none()).unwrap();
            assert_eq!(*current, Some((first, 2)));
            drop(current);
            syncs.wait(next, 2, Duration::ZERO);
            worker.join().unwrap();
            assert_eq!(*syncs.remaining.lock().unwrap(), Some((next, 0)));
        });
    }

    #[test]
    fn three_ordinary_saves_publish_three_independent_files() {
        let home = tempfile::tempdir().unwrap();
        let root = workspace(home.path());
        let Some(probe) = workspace_root(&root).and_then(|dir| unnamed(&dir)) else { return };
        if linkat(&probe, "", CWD, home.path().join("probe"), AtFlags::EMPTY_PATH).is_err() {
            return;
        }
        let batch = Batch { id: Uuid::new_v4().to_string(), count: 3 };
        std::thread::scope(|scope| {
            let jobs = [1_u8, 2, 3].map(|byte| {
                let batch = &batch;
                let root = &root;
                scope.spawn(move || {
                    let encoded = [byte; 8192];
                    save(root, None, "photo.jpg", &encoded, Some(batch)).unwrap().unwrap()
                })
            });
            for (index, job) in jobs.into_iter().enumerate() {
                let saved = job.join().unwrap();
                assert_eq!(fs::read(root.root.join(saved)).unwrap(), vec![index as u8 + 1; 8192]);
            }
        });
    }

    #[test]
    fn invalid_inputs_and_links_in_the_workspace_use_the_daemon() {
        let home = tempfile::tempdir().unwrap();
        let root = workspace(home.path());
        let expected = b"first";
        for name in ["", "../photo.jpg", ".hidden", "two/name", " leading"] {
            assert!(save(&root, None, name, expected, None).is_none());
        }
        assert!(save(&root, None, "photo.jpg", b"", None).is_none());
        let stale = LocalFiles { root: root.root.clone(), identity: "0:0".into() };
        assert!(save(&stale, None, "photo.jpg", expected, None).is_none());
        assert!(!root.root.join("attachments").exists());
        let other = tempfile::tempdir().unwrap();
        symlink(other.path(), root.root.join("attachments")).unwrap();
        assert!(save(&root, None, "photo.jpg", expected, None).is_none());
        assert_eq!(fs::read_dir(other.path()).unwrap().count(), 0);
    }

    #[test]
    fn picker_saves_the_checked_bytes_with_or_without_a_clone() {
        let home = tempfile::tempdir().unwrap();
        let root = workspace(home.path());
        let src = home.path().join("report.pdf");
        let expected = b"first";
        // Some test volumes lack unnamed files or the ability to link them.
        let Some(probe) = workspace_root(&root).and_then(|dir| unnamed(&dir)) else { return };
        if linkat(&probe, "", CWD, home.path().join("probe"), AtFlags::EMPTY_PATH).is_err() {
            return;
        }
        let copy = |path: Option<&Path>| save(&root, path, "report.pdf", expected, None).unwrap().unwrap();
        let mut saved = vec![copy(None), copy(Some(&src))];
        for contents in ["first", "second", "other"] {
            fs::write(&src, contents).unwrap();
            saved.push(copy(Some(&src)));
        }
        fs::remove_file(&src).unwrap();
        symlink(home.path().join("probe"), &src).unwrap();
        saved.push(copy(Some(&src)));
        assert_eq!(fs::read_dir(root.root.join("attachments")).unwrap().count(), saved.len());
        for path in saved {
            assert!(path.starts_with("attachments/") && path.ends_with("/report.pdf"));
            let target = root.root.join(path);
            assert_eq!(fs::read(&target).unwrap(), b"first");
            fs::remove_file(target).unwrap();
        }
    }
}
