use std::{
    collections::BTreeMap,
    fs, io,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};

/// Replaces a file in one step, so a crash leaves either the old text or the new text.
fn replace_file(path: &Path, text: &str) -> io::Result<()> {
    let folder = path.parent().ok_or_else(|| io::Error::other("the file has no folder"))?;
    let mut file = tempfile::NamedTempFile::new_in(folder)?;
    file.write_all(text.as_bytes())?;
    file.as_file().sync_all()?;
    file.persist(path)?;
    fs::File::open(folder)?.sync_all()
}

/// The page's saved documents, one file for each key.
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

type ByBot = BTreeMap<String, String>;

/// Which agentd session holds each Bot's conversation.
/// Only the shell writes it, so two windows cannot overwrite each other.
pub struct Sessions {
    path: PathBuf,
    by_bot: Mutex<ByBot>,
    changed: tokio::sync::watch::Sender<()>,
}

impl Sessions {
    pub fn open(path: PathBuf) -> io::Result<Self> {
        let by_bot = match fs::read_to_string(&path) {
            Ok(text) => serde_json::from_str(&text).or_else(|error| {
                let kept = path.with_extension("unreadable.json");
                eprintln!("orbit: cannot read {}: {error}; keeping it as {}", path.display(), kept.display());
                fs::rename(&path, kept).map(|()| ByBot::new())
            })?,
            Err(error) if error.kind() == io::ErrorKind::NotFound => ByBot::new(),
            Err(error) => return Err(error),
        };
        Ok(Self { path, by_bot: Mutex::new(by_bot), changed: tokio::sync::watch::Sender::new(()) })
    }

    pub fn get(&self, bot: &str) -> Option<String> {
        self.by_bot.lock().unwrap().get(bot).cloned()
    }

    pub fn all(&self) -> Vec<String> {
        self.by_bot.lock().unwrap().values().cloned().collect()
    }

    pub fn watch(&self) -> tokio::sync::watch::Receiver<()> {
        self.changed.subscribe()
    }

    fn update(&self, change: impl FnOnce(&mut ByBot)) -> io::Result<()> {
        let mut by_bot = self.by_bot.lock().unwrap();
        let mut next = by_bot.clone();
        change(&mut next);
        replace_file(&self.path, &serde_json::to_string_pretty(&next)?)?;
        *by_bot = next;
        self.changed.send_replace(());
        Ok(())
    }

    pub fn set(&self, bot: &str, session: &str) -> io::Result<()> {
        self.update(|by_bot| {
            by_bot.insert(bot.to_owned(), session.to_owned());
        })
    }

    pub fn forget(&self, bot: &str) -> io::Result<()> {
        self.update(|by_bot| {
            by_bot.remove(bot);
        })
    }

    pub fn clear(&self) -> io::Result<()> {
        self.update(ByBot::clear)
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
