use std::{
    collections::{BTreeMap, BTreeSet},
    fs, io,
    io::Write,
    mem,
    path::{Path, PathBuf},
    sync::Mutex,
};

use serde::{Deserialize, Serialize, de::DeserializeOwned};
use tokio::sync::watch;

/// Replaces a file in one step, so a crash leaves either the old text or the new text.
fn replace_file(path: &Path, text: &str) -> io::Result<()> {
    let folder = path.parent().ok_or_else(|| io::Error::other("the file has no folder"))?;
    let mut file = tempfile::NamedTempFile::new_in(folder)?;
    file.write_all(text.as_bytes())?;
    file.as_file().sync_all()?;
    file.persist(path)?;
    fs::File::open(folder)?.sync_all()
}

pub struct Documents {
    folder: PathBuf,
}

impl Documents {
    pub fn open(folder: PathBuf) -> io::Result<Self> {
        fs::create_dir_all(&folder)?;
        Ok(Self { folder })
    }

    fn path(&self, key: &str) -> io::Result<PathBuf> {
        let allowed = |c: char| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_');
        if key.is_empty() || key.len() > 64 || key.starts_with('.') || !key.chars().all(allowed) {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "the document key is not valid"));
        }
        Ok(self.folder.join(format!("{key}.json")))
    }

    pub fn load(&self) -> io::Result<BTreeMap<String, String>> {
        let mut documents = BTreeMap::new();
        for entry in fs::read_dir(&self.folder)? {
            let path = entry?.path();
            let key = path.file_name().and_then(|name| name.to_str()?.strip_suffix(".json"));
            if let Some(key) = key.filter(|key| self.path(key).is_ok()) {
                let text = String::from_utf8_lossy(&fs::read(&path)?).into_owned();
                documents.insert(key.to_owned(), text);
            }
        }
        Ok(documents)
    }

    pub fn save(&self, key: &str, text: &str) -> io::Result<()> {
        replace_file(&self.path(key)?, text)
    }

    pub fn remove(&self, key: &str) -> io::Result<()> {
        match fs::remove_file(self.path(key)?) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        }
    }
}

/// A value that is kept in a JSON file.
struct Kept<T> {
    path: PathBuf,
    held: Mutex<T>,
    changed: watch::Sender<()>,
}

impl<T: Clone + Default + Serialize + DeserializeOwned> Kept<T> {
    fn open(path: PathBuf) -> io::Result<Self> {
        let held = match fs::read_to_string(&path) {
            Ok(text) => serde_json::from_str(&text).or_else(|error| {
                let kept = path.with_extension("unreadable.json");
                eprintln!("orbit: cannot read {}: {error}; keeping it as {}", path.display(), kept.display());
                fs::rename(&path, kept).map(|()| T::default())
            })?,
            Err(error) if error.kind() == io::ErrorKind::NotFound => T::default(),
            Err(error) => return Err(error),
        };
        Ok(Self { path, held: Mutex::new(held), changed: watch::Sender::new(()) })
    }

    fn read<R>(&self, read: impl FnOnce(&T) -> R) -> R {
        read(&self.held.lock().unwrap())
    }

    fn update(&self, change: impl FnOnce(&mut T)) -> io::Result<()> {
        let mut held = self.held.lock().unwrap();
        let mut next = held.clone();
        change(&mut next);
        replace_file(&self.path, &serde_json::to_string_pretty(&next)?)?;
        *held = next;
        self.changed.send_replace(());
        Ok(())
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HeldSessions {
    by_bot: BTreeMap<String, String>,
    forgotten: BTreeSet<String>,
}

pub struct Sessions(Kept<HeldSessions>);

impl Sessions {
    pub fn open(path: PathBuf) -> io::Result<Self> {
        Kept::open(path).map(Self)
    }

    pub fn get(&self, bot: &str) -> Option<String> {
        self.0.read(|held| held.by_bot.get(bot).cloned())
    }

    pub fn forgotten(&self) -> BTreeSet<String> {
        self.0.read(|held| held.forgotten.clone())
    }

    pub fn watch(&self) -> watch::Receiver<()> {
        self.0.changed.subscribe()
    }

    pub fn set(&self, bot: &str, session: &str) -> io::Result<()> {
        self.0.update(|held| {
            held.by_bot.insert(bot.to_owned(), session.to_owned());
        })
    }

    pub fn forget(&self, bot: &str) -> io::Result<()> {
        self.0.update(|held| held.forgotten.extend(held.by_bot.remove(bot)))
    }

    pub fn forget_all(&self) -> io::Result<()> {
        self.0.update(|held| held.forgotten.extend(mem::take(&mut held.by_bot).into_values()))
    }

    pub fn stopped(&self, session: &str) -> io::Result<()> {
        self.0.update(|held| {
            held.forgotten.remove(session);
        })
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HeldOwners {
    by_routine: BTreeMap<String, String>,
    forgotten: BTreeSet<String>,
}

/// The Bot that each routine belongs to, because agentd does not know Bots.
pub struct Owners(Kept<HeldOwners>);

impl Owners {
    pub fn open(path: PathBuf) -> io::Result<Self> {
        Kept::open(path).map(Self)
    }

    pub fn of(&self, routine: &str) -> Option<String> {
        self.0.read(|held| held.by_routine.get(routine).cloned())
    }

    /// The routines of deleted Bots that agentd still has.
    pub fn forgotten(&self) -> BTreeSet<String> {
        self.0.read(|held| held.forgotten.clone())
    }

    pub fn watch(&self) -> watch::Receiver<()> {
        self.0.changed.subscribe()
    }

    pub fn set(&self, routine: &str, bot: &str) -> io::Result<()> {
        self.0.update(|held| {
            held.by_routine.insert(routine.to_owned(), bot.to_owned());
        })
    }

    pub fn forget(&self, bot: &str) -> io::Result<()> {
        self.0.update(|held| held.forgotten.extend(held.by_routine.extract_if(.., |_, owner| owner == bot).map(|(routine, _)| routine)))
    }

    pub fn forget_all(&self) -> io::Result<()> {
        self.0.update(|held| held.forgotten.extend(mem::take(&mut held.by_routine).into_keys()))
    }

    pub fn deleted(&self, routine: &str) -> io::Result<()> {
        self.0.update(|held| {
            held.by_routine.remove(routine);
            held.forgotten.remove(routine);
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
        documents.save("orbit", "one").unwrap();
        documents.save("orbit", "two").unwrap();
        documents.save("orbit.unreadable", "old").unwrap();
        documents.remove("orbit.unreadable").unwrap();
        documents.remove("orbit.unreadable").unwrap();

        let loaded = Documents::open(folder).unwrap().load().unwrap();
        assert_eq!(loaded, BTreeMap::from([("orbit".to_owned(), "two".to_owned())]));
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
        let path = home.path().join("routines.json");
        let owners = Owners::open(path.clone()).unwrap();
        for (routine, bot) in [("r1", "pip"), ("r2", "marlow"), ("r3", "pip"), ("r4", "marlow")] {
            owners.set(routine, bot).unwrap();
        }
        owners.forget("pip").unwrap();
        owners.deleted("r3").unwrap();
        owners.deleted("r4").unwrap();

        let owners = Owners::open(path).unwrap();
        assert_eq!(["r1", "r2", "r3", "r4"].map(|routine| owners.of(routine)), [None, Some("marlow".to_owned()), None, None]);
        assert_eq!(owners.forgotten(), BTreeSet::from(["r1".to_owned()]));
        owners.forget_all().unwrap();
        assert_eq!(owners.of("r2"), None);
        assert_eq!(owners.forgotten(), BTreeSet::from(["r1".to_owned(), "r2".to_owned()]));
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
}
