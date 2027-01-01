use std::{
    collections::{BTreeMap, BTreeSet},
    fs, io,
    io::Write,
    mem,
    path::{Path, PathBuf},
    sync::Mutex,
    time::SystemTime,
};

use serde::{Deserialize, Serialize};

/// Replaces a file in one step, so a crash leaves either the old text or the new text.
pub(crate) fn replace_file(path: &Path, text: &str) -> io::Result<()> {
    sync_folder(install_file(path, text)?)
}

/// Success means readers already see the new file, even if syncing the directory later fails.
fn install_file<'a>(path: &'a Path, text: &str) -> io::Result<&'a Path> {
    let folder = path.parent().ok_or_else(|| io::Error::other("the file has no folder"))?;
    let mut file = tempfile::NamedTempFile::new_in(folder)?;
    file.write_all(text.as_bytes())?;
    file.as_file().sync_all()?;
    file.persist(path)?;
    Ok(folder)
}

fn sync_folder(folder: &Path) -> io::Result<()> {
    #[cfg(unix)]
    fs::File::open(folder)?.sync_all()?;
    #[cfg(not(unix))]
    let _ = folder;
    Ok(())
}

/// Documents that had another name when the app was called Orbit.
/// The old name stays as a second link to the same file, so an older version still finds its data.
const RENAMED: [(&str, &str); 2] = [("orbit", "skydocked"), ("orbit-imports", "skydocked-imports")];

/// Puts `from` in the place of `to` in one step. A file system without hard links gets a copy.
fn link_over(from: &Path, to: &Path) -> io::Result<()> {
    let folder = to.parent().ok_or_else(|| io::Error::other("the file has no folder"))?;
    let spare = tempfile::Builder::new().make_in(folder, |spare| {
        fs::hard_link(from, spare).or_else(|error| match error.kind() {
            io::ErrorKind::AlreadyExists => Err(error),
            _ => fs::copy(from, spare).map(drop),
        })
    })?;
    spare.persist(to)?;
    sync_folder(folder)
}

fn saved_at(path: &Path) -> io::Result<Option<SystemTime>> {
    match fs::metadata(path) {
        Ok(file) => file.modified().map(Some),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

pub struct Documents {
    folder: PathBuf,
    unreadable: Mutex<BTreeSet<String>>,
}

#[derive(Default, Serialize)]
pub(crate) struct LoadedDocuments {
    #[serde(flatten)]
    texts: BTreeMap<String, String>,
    #[serde(flatten)]
    errors: BTreeMap<String, ReadError>,
}

#[derive(Serialize)]
struct ReadError {
    error: String,
}

impl Documents {
    pub fn open(folder: PathBuf) -> io::Result<Self> {
        fs::create_dir_all(&folder)?;
        Ok(Self { folder, unreadable: Mutex::default() })
    }

    fn path(&self, key: &str) -> io::Result<PathBuf> {
        let allowed = |c: char| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_');
        if key.is_empty() || key.len() > 64 || key.starts_with('.') || !key.chars().all(allowed) {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "the document key is not valid"));
        }
        Ok(self.folder.join(format!("{key}.json")))
    }

    pub fn load(&self) -> io::Result<BTreeMap<String, String>> {
        Ok(self.load_for_window()?.texts)
    }

    pub(crate) fn load_for_window(&self) -> io::Result<LoadedDocuments> {
        let mut unreadable = self.unreadable.lock().unwrap();
        let mut documents = LoadedDocuments::default();
        for (old, new) in RENAMED {
            let (from, to) = (self.path(old)?, self.path(new)?);
            // The old name is newer only when an older version of the app saved it.
            let is_newer = |from, to| Ok::<_, io::Error>(saved_at(from)? > saved_at(to)?);
            let moved = is_newer(&from, &to).and_then(|newer| if newer { link_over(&from, &to) } else { Ok(()) });
            if let Err(error) = moved {
                documents.errors.insert(new.to_owned(), ReadError { error: error.to_string() });
            }
        }
        for entry in fs::read_dir(&self.folder)? {
            let path = entry?.path();
            let key = path.file_name().and_then(|name| name.to_str()?.strip_suffix(".json"));
            if let Some(key) = key.filter(|key| self.path(key).is_ok() && RENAMED.iter().all(|(old, _)| old != key)) {
                if documents.errors.contains_key(key) {
                    continue;
                }
                match fs::read_to_string(&path) {
                    Ok(text) => {
                        documents.texts.insert(key.to_owned(), text);
                    }
                    Err(error) => {
                        documents.errors.insert(key.to_owned(), ReadError { error: error.to_string() });
                    }
                }
            }
        }
        *unreadable = documents.errors.keys().cloned().collect();
        Ok(documents)
    }

    // Hold the same lock as load until the write finishes. Only a successful reload after
    // repair or removal of a damaged file can make its key writable again.
    fn write(&self, key: &str, change: impl FnOnce(&Path) -> io::Result<()>) -> io::Result<()> {
        let unreadable = self.unreadable.lock().unwrap();
        if unreadable.contains(key) {
            return Err(io::Error::other(format!("Cannot change unreadable document {key}")));
        }
        change(&self.path(key)?)
    }

    pub fn save(&self, key: &str, text: &str) -> io::Result<()> {
        self.write(key, |path| {
            replace_file(path, text)?;
            if let Some(old) = self.old_path(key)? {
                // Without the link only an older version misses this change.
                let _ = link_over(path, &old);
            }
            Ok(())
        })
    }

    pub fn remove(&self, key: &str) -> io::Result<()> {
        let remove = |path: &Path| match fs::remove_file(path) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        };
        self.write(key, |path| {
            // The old name goes first. If it stayed alone, the next load would bring the document back.
            if let Some(old) = self.old_path(key)? {
                remove(&old)?;
            }
            remove(path)
        })
    }

    /// The file under the old name of this document, when an older version left one.
    fn old_path(&self, key: &str) -> io::Result<Option<PathBuf>> {
        let Some((old, _)) = RENAMED.iter().find(|(_, new)| *new == key) else { return Ok(None) };
        let path = self.path(old)?;
        Ok(path.try_exists()?.then_some(path))
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Held {
    by_bot: BTreeMap<String, String>,
    forgotten: BTreeSet<String>,
    #[serde(default)]
    bot_by_routine: BTreeMap<String, String>,
    #[serde(default)]
    forgotten_routines: BTreeSet<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pending_retirement: Option<String>,
    // Old windows can still request these Bots until the desktop restarts.
    #[serde(skip)]
    removed_bots: BTreeSet<String>,
    #[serde(skip)]
    home_revision: Option<u64>,
}

/// What agentd keeps for each Bot, because agentd does not know Bots.
pub struct Sessions {
    path: Option<PathBuf>,
    held: Mutex<Held>,
    changed: tokio::sync::watch::Sender<()>,
}

fn set_aside(path: &Path) -> io::Result<PathBuf> {
    let mut kept = path.with_extension("unreadable.json");
    for n in 2.. {
        match fs::File::create_new(&kept) {
            Ok(_) => break,
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => kept = path.with_extension(format!("unreadable-{n}.json")),
            Err(error) => return Err(error),
        }
    }
    if let Err(error) = fs::rename(path, &kept) {
        let _ = fs::remove_file(&kept);
        return Err(error);
    }
    Ok(kept)
}

impl Sessions {
    pub fn open(path: PathBuf) -> io::Result<Self> {
        let held = match fs::read(&path) {
            Ok(bytes) => match serde_json::from_slice(&bytes) {
                Ok(held) => held,
                Err(error) => {
                    let kept = set_aside(&path)?;
                    crate::journal::error("saved sessions could not be read and were set aside", &error);
                    eprintln!("skydocked: the unreadable file is {}", kept.display());
                    Held::default()
                }
            },
            Err(error) if error.kind() == io::ErrorKind::NotFound => Held::default(),
            Err(error) => return Err(error),
        };
        Ok(Self { path: Some(path), held: Mutex::new(held), changed: tokio::sync::watch::Sender::new(()) })
    }

    /// A Home session is usable only after this process has read the account's profile.
    pub(crate) fn home() -> Self {
        Self { path: None, held: Mutex::default(), changed: tokio::sync::watch::Sender::new(()) }
    }

    pub(crate) fn is_home(&self) -> bool {
        self.path.is_none()
    }

    pub(crate) fn move_snapshot(&self) -> serde_json::Value {
        let mut snapshot = self.held.lock().unwrap().clone();
        snapshot.pending_retirement = None;
        serde_json::json!(snapshot)
    }

    pub(crate) fn revision(&self) -> Option<u64> {
        self.held.lock().unwrap().home_revision
    }

    pub(crate) fn install(&self, revision: u64, by_bot: BTreeMap<String, String>, bot_by_routine: BTreeMap<String, String>) {
        let mut held = self.held.lock().unwrap();
        held.by_bot = by_bot;
        held.bot_by_routine = bot_by_routine;
        held.home_revision = Some(revision);
        self.changed.send_replace(());
    }

    pub fn get(&self, bot: &str) -> Option<String> {
        self.held.lock().unwrap().by_bot.get(bot).cloned()
    }

    pub(crate) fn by_bot(&self) -> BTreeMap<String, String> {
        self.held.lock().unwrap().by_bot.clone()
    }

    pub(crate) fn was_removed(&self, bot: &str) -> bool {
        self.held.lock().unwrap().removed_bots.contains(bot)
    }

    pub(crate) fn pending_retirement(&self) -> Option<String> {
        self.held.lock().unwrap().pending_retirement.clone()
    }

    pub(crate) fn set_pending_retirement(&self, id: Option<String>) -> io::Result<()> {
        self.update(|held| held.pending_retirement = id)
    }

    pub fn forgotten(&self) -> BTreeSet<String> {
        self.held.lock().unwrap().forgotten.clone()
    }

    pub fn watch(&self) -> tokio::sync::watch::Receiver<()> {
        self.changed.subscribe()
    }

    fn update(&self, change: impl FnOnce(&mut Held)) -> io::Result<()> {
        self.update_with_sync(change, sync_folder)
    }

    fn update_with_sync(&self, change: impl FnOnce(&mut Held), sync: impl FnOnce(&Path) -> io::Result<()>) -> io::Result<()> {
        let mut held = self.held.lock().unwrap();
        let mut next = held.clone();
        change(&mut next);
        let folder = self.path.as_ref().map(|path| install_file(path, &serde_json::to_string_pretty(&next)?)).transpose()?;
        *held = next;
        self.changed.send_replace(());
        if let Some(folder) = folder {
            sync(folder)
                .map_err(|error| io::Error::new(error.kind(), format!("Sessions changed, but may not survive a crash: {error}")))?;
        }
        Ok(())
    }

    pub fn set(&self, bot: &str, session: &str) -> io::Result<()> {
        self.update(|held| {
            held.by_bot.insert(bot.to_owned(), session.to_owned());
        })
    }

    pub fn forget(&self, bot: &str) -> io::Result<()> {
        self.update(|held| {
            held.pending_retirement = None;
            held.removed_bots.insert(bot.to_owned());
            held.forgotten.extend(held.by_bot.remove(bot));
            let routines = held.bot_by_routine.extract_if(.., |_, owner| owner == bot);
            held.forgotten_routines.extend(routines.map(|(routine, _)| routine));
        })
    }

    pub fn forget_all(&self, bot_ids: Vec<String>) -> io::Result<()> {
        self.update(|held| {
            held.pending_retirement = None;
            // Quick Chat may already show a Bot that has yet to open its first session.
            held.removed_bots.extend(bot_ids);
            held.removed_bots.extend(held.by_bot.keys().cloned());
            // Start over reuses only the ID of the first Bot in freshWorld().
            held.removed_bots.remove("chief-of-staff");
            held.forgotten.extend(mem::take(&mut held.by_bot).into_values());
            held.forgotten_routines.extend(mem::take(&mut held.bot_by_routine).into_keys());
        })
    }

    pub fn stopped(&self, session: &str) -> io::Result<()> {
        self.update(|held| {
            held.forgotten.remove(session);
        })
    }

    pub fn bot_of(&self, routine: &str) -> Option<String> {
        self.held.lock().unwrap().bot_by_routine.get(routine).cloned()
    }

    pub fn forgotten_routines(&self) -> BTreeSet<String> {
        self.held.lock().unwrap().forgotten_routines.clone()
    }

    pub fn set_routine(&self, routine: &str, bot: &str) -> io::Result<()> {
        self.update(|held| {
            held.bot_by_routine.insert(routine.to_owned(), bot.to_owned());
        })
    }

    pub fn routine_deleted(&self, routine: &str) -> io::Result<()> {
        self.update(|held| {
            held.bot_by_routine.remove(routine);
            held.forgotten_routines.remove(routine);
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn documents_survive_a_reopen() {
        let home = tempfile::tempdir().unwrap();
        let folder = home.path().join("documents");
        let documents = Documents::open(folder.clone()).unwrap();
        documents.save("skydocked", "one").unwrap();
        documents.save("skydocked", "two").unwrap();
        documents.save("skydocked.unreadable", "old").unwrap();
        documents.remove("skydocked.unreadable").unwrap();
        documents.remove("skydocked.unreadable").unwrap();

        let loaded = Documents::open(folder).unwrap().load().unwrap();
        assert_eq!(loaded, BTreeMap::from([("skydocked".to_owned(), "two".to_owned())]));
    }

    #[test]
    fn a_document_from_orbit_keeps_its_text_under_the_new_name() {
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join("orbit.json"), "bots").unwrap();
        fs::write(root.path().join("orbit-imports.json"), "copies").unwrap();
        let documents = Documents::open(root.path().into()).unwrap();
        let expected = BTreeMap::from([("skydocked".to_owned(), "bots".to_owned()), ("skydocked-imports".to_owned(), "copies".to_owned())]);
        assert_eq!(documents.load().unwrap(), expected);
        assert_eq!(documents.load().unwrap(), expected);
    }

    #[test]
    fn an_older_version_and_this_one_see_each_others_changes() {
        let root = tempfile::tempdir().unwrap();
        let old = root.path().join("orbit.json");
        fs::write(&old, "before the update").unwrap();
        let documents = Documents::open(root.path().into()).unwrap();
        documents.load().unwrap();

        documents.save("skydocked", "after the update").unwrap();
        assert_eq!(fs::read_to_string(&old).unwrap(), "after the update");

        std::thread::sleep(std::time::Duration::from_millis(20));
        replace_file(&old, "after going back").unwrap();
        assert_eq!(documents.load().unwrap()["skydocked"], "after going back");

        documents.save("skydocked", "updated again").unwrap();
        assert_eq!(documents.load().unwrap()["skydocked"], "updated again");
    }

    #[test]
    fn a_stop_before_the_old_name_is_linked_keeps_the_new_text() {
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join("orbit.json"), "old").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        fs::write(root.path().join("skydocked.json"), "new").unwrap();
        let documents = Documents::open(root.path().into()).unwrap();
        assert_eq!(documents.load().unwrap(), BTreeMap::from([("skydocked".to_owned(), "new".to_owned())]));
    }

    #[test]
    fn a_removed_document_does_not_come_back_from_its_old_name() {
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join("orbit.json"), "damaged").unwrap();
        let documents = Documents::open(root.path().into()).unwrap();
        documents.load().unwrap();
        documents.remove("skydocked").unwrap();
        assert!(documents.load().unwrap().is_empty());
    }

    #[test]
    fn an_old_document_that_cannot_move_blocks_only_itself() {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join("orbit.json")).unwrap();
        fs::write(root.path().join("other.json"), "text").unwrap();
        let documents = Documents::open(root.path().into()).unwrap();
        assert_eq!(documents.load().unwrap(), BTreeMap::from([("other".to_owned(), "text".to_owned())]));
        assert!(documents.save("skydocked", "default").is_err());
    }

    #[test]
    fn a_new_install_has_no_old_name() {
        let root = tempfile::tempdir().unwrap();
        let documents = Documents::open(root.path().into()).unwrap();
        documents.save("skydocked", "text").unwrap();
        assert!(!root.path().join("orbit.json").exists());
    }

    #[test]
    fn a_key_cannot_leave_the_folder() {
        let home = tempfile::tempdir().unwrap();
        let documents = Documents::open(home.path().join("documents")).unwrap();
        for key in ["", "../escape", "a/b", ".hidden", "nul\0", &"x".repeat(65)] {
            assert!(documents.save(key, "text").is_err(), "{key:?} was accepted");
        }
        assert_eq!(fs::read_dir(home.path()).unwrap().count(), 1);
    }

    #[test]
    fn sessions_survive_a_reopen() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("sessions.json");
        let sessions = Sessions::open(path.clone()).unwrap();
        sessions.set("pip", "s1").unwrap();
        sessions.set("marlow", "s2").unwrap();
        sessions.forget("pip").unwrap();

        let sessions = Sessions::open(path).unwrap();
        assert_eq!(sessions.get("pip"), None);
        assert_eq!(sessions.get("marlow").as_deref(), Some("s2"));
        assert_eq!(sessions.forgotten(), BTreeSet::from(["s1".to_owned()]));
    }

    #[test]
    fn the_bot_of_a_routine_survives_a_reopen() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("sessions.json");
        let sessions = Sessions::open(path.clone()).unwrap();
        for (routine, bot) in [("r1", "pip"), ("r2", "marlow"), ("r3", "pip"), ("r4", "marlow")] {
            sessions.set_routine(routine, bot).unwrap();
        }
        sessions.forget("pip").unwrap();
        sessions.routine_deleted("r3").unwrap();
        sessions.routine_deleted("r4").unwrap();

        let sessions = Sessions::open(path).unwrap();
        assert_eq!(["r1", "r2", "r3", "r4"].map(|routine| sessions.bot_of(routine)), [None, Some("marlow".to_owned()), None, None]);
        assert_eq!(sessions.forgotten_routines(), BTreeSet::from(["r1".to_owned()]));
        sessions.forget_all(vec![]).unwrap();
        assert_eq!(sessions.bot_of("r2"), None);
        assert_eq!(sessions.forgotten_routines(), BTreeSet::from(["r1".to_owned(), "r2".to_owned()]));
    }

    #[test]
    fn sessions_from_before_routines_still_open() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("sessions.json");
        fs::write(&path, r#"{ "byBot": { "pip": "s1" }, "forgotten": ["s0"] }"#).unwrap();
        let sessions = Sessions::open(path).unwrap();
        assert_eq!(sessions.get("pip").as_deref(), Some("s1"));
        assert_eq!(sessions.forgotten_routines(), BTreeSet::new());
    }

    #[test]
    fn damaged_sessions_are_set_aside() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("sessions.json");
        fs::write(&path, "{").unwrap();
        let sessions = Sessions::open(path).unwrap();
        assert_eq!(sessions.get("pip"), None);
        assert_eq!(fs::read_to_string(home.path().join("sessions.unreadable.json")).unwrap(), "{");
    }

    #[test]
    fn a_failed_document_does_not_block_the_others() {
        let home = tempfile::tempdir().unwrap();
        let documents = Documents::open(home.path().into()).unwrap();
        documents.save("one", "first").unwrap();
        documents.save("two", "second").unwrap();
        let damaged = home.path().join("bad.json");
        fs::write(&damaged, [0xc3]).unwrap();
        fs::create_dir(home.path().join("folder.json")).unwrap();
        let response = serde_json::to_value(documents.load_for_window().unwrap()).unwrap();
        assert!(response["bad"]["error"].is_string() && response["folder"]["error"].is_string());
        assert_eq!(response["one"], "first");
        let loaded = documents.load().unwrap();
        assert_eq!(loaded, BTreeMap::from([("one".into(), "first".into()), ("two".into(), "second".into())]));
        assert!(documents.save("bad", "default").is_err());
        assert!(documents.remove("bad").is_err());
        assert_eq!(fs::read(&damaged).unwrap(), [0xc3]);
        documents.save("one", "new").unwrap();
        fs::write(&damaged, "restored").unwrap();
        assert_eq!(documents.load().unwrap()["bad"], "restored");
        documents.save("bad", "updated").unwrap();
    }

    #[test]
    fn each_damaged_snapshot_keeps_its_own_copy() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("sessions.json");
        for text in ["{", "second"] {
            fs::write(&path, text).unwrap();
            Sessions::open(path.clone()).unwrap();
            assert!(!path.exists());
        }
        assert_eq!(fs::read_to_string(home.path().join("sessions.unreadable.json")).unwrap(), "{");
        assert_eq!(fs::read_to_string(home.path().join("sessions.unreadable-2.json")).unwrap(), "second");
    }

    #[test]
    fn a_truncated_utf8_snapshot_is_kept_byte_for_byte_but_io_errors_propagate() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("sessions.json");
        let damaged = b"{\"byBot\":{\"pip\":\"\xe2\x82";
        fs::write(&path, damaged).unwrap();
        let sessions = Sessions::open(path.clone()).unwrap();
        assert!(sessions.by_bot().is_empty());
        assert_eq!(fs::read(home.path().join("sessions.unreadable.json")).unwrap(), damaged);
        fs::create_dir(&path).unwrap();
        assert!(Sessions::open(path.clone()).is_err());
        assert!(path.is_dir());
    }

    #[cfg(unix)]
    #[test]
    fn a_permission_failure_does_not_set_aside_the_session_file() {
        use std::os::unix::fs::PermissionsExt;
        if rustix::process::geteuid().is_root() {
            return;
        }
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("sessions.json");
        fs::write(&path, "{}").unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0)).unwrap();
        assert!(matches!(Sessions::open(path.clone()), Err(error) if error.kind() == io::ErrorKind::PermissionDenied));
        assert!(path.exists());
        assert!(!home.path().join("sessions.unreadable.json").exists());
    }

    #[test]
    fn failed_directory_sync_keeps_the_installed_sessions_and_notifies_watchers() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("sessions.json");
        let sessions = Sessions::open(path.clone()).unwrap();
        let changed = sessions.watch();
        let error = sessions
            .update_with_sync(
                |held| {
                    held.by_bot.insert("pip".into(), "s1".into());
                },
                |_| Err(io::Error::other("directory sync failed")),
            )
            .unwrap_err();
        assert!(error.to_string().contains("may not survive a crash"));
        assert!(changed.has_changed().unwrap());
        assert_eq!(sessions.get("pip").as_deref(), Some("s1"));
        assert_eq!(Sessions::open(path.clone()).unwrap().by_bot(), sessions.by_bot());
        sessions.set("marlow", "s2").unwrap();
        assert_eq!(Sessions::open(path).unwrap().by_bot(), BTreeMap::from([("pip".into(), "s1".into()), ("marlow".into(), "s2".into())]));
    }

    #[test]
    fn a_failed_install_does_not_publish_unwritten_sessions() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("sessions.json");
        let sessions = Sessions::open(path.clone()).unwrap();
        let changed = sessions.watch();
        fs::create_dir(&path).unwrap();
        assert!(sessions.set("pip", "s1").is_err());
        assert!(!changed.has_changed().unwrap());
        assert!(sessions.by_bot().is_empty());
    }
}
