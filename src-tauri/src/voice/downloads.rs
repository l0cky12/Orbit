//! Downloads the speech models of the Voice page, and the sherpa-onnx program that runs them.

use std::{
    collections::BTreeMap,
    env::consts::ARCH,
    fs,
    io::{self, BufRead, BufReader},
    os::unix::fs::symlink,
    path::{Path, PathBuf},
    sync::{Mutex, PoisonError},
    time::Duration,
};

use bzip2::read::BzDecoder;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tar::Archive;
use tokio::{fs::File, io::AsyncWriteExt, sync::oneshot, task::spawn_blocking};

use super::{
    Answer, full_path, is_program, plain,
    programs::{Kind, SHERPA, check_whisper_model},
};

const CONNECTS_WITHIN: Duration = Duration::from_secs(15);
const NEXT_BYTES_WITHIN: Duration = Duration::from_secs(60);

#[derive(Deserialize)]
pub struct Catalog {
    host: String,
    runtimes: BTreeMap<String, Source>,
    models: BTreeMap<String, Model>,
}

#[derive(Clone, Deserialize)]
struct Source {
    url: String,
    #[serde(flatten)]
    content: Content,
}

#[derive(Clone, Deserialize)]
struct Content {
    bytes: u64,
    sha256: String,
}

#[derive(Clone, Deserialize)]
pub struct Model {
    pub kind: Kind,
    folder: String,
    repo: String,
    commit: String,
    files: BTreeMap<String, Content>,
}

impl Catalog {
    /// The page shows the same list, so both read one file.
    pub fn of_the_page() -> Self {
        serde_json::from_str(include_str!("../../../app/src/core/voice/downloads.json")).expect("the download list is valid")
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct Progress {
    pub done: u64,
    pub total: u64,
}

/// What the page can use from a path that somebody pasted.
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Adopted {
    Model(String),
    /// A whisper.cpp model, which stays where it is.
    File(PathBuf),
}

/// Holds at most one download. Dropping its sender ends it, and the files that are complete stay for the next try.
pub struct Downloads {
    models: PathBuf,
    catalog: Catalog,
    http: reqwest::Client,
    running: Mutex<Option<oneshot::Sender<()>>>,
}

struct Missing {
    source: Source,
    place: PathBuf,
}

impl Downloads {
    pub fn new(models: PathBuf, catalog: Catalog) -> Self {
        let http = reqwest::Client::builder().connect_timeout(CONNECTS_WITHIN).read_timeout(NEXT_BYTES_WITHIN).build();
        Self { models, catalog, http: http.expect("the HTTP client has a fixed, valid setup"), running: Mutex::default() }
    }

    pub fn installed(&self) -> Vec<String> {
        self.catalog.models.iter().filter(|(_, model)| self.is_complete(model)).map(|(id, _)| id.clone()).collect()
    }

    /// The kind of a downloaded model and its folder.
    pub fn model(&self, id: &str) -> Answer<(Kind, PathBuf)> {
        let model = self.known(id)?;
        if !self.is_complete(model) {
            return Err("This model is not downloaded yet. Choose Use next to it in Voice settings.".into());
        }
        Ok((model.kind, self.models.join(&model.folder)))
    }

    /// Does nothing when all of it is here already.
    pub async fn install(&self, id: &str, needs_program: bool, progress: impl FnMut(Progress)) -> Answer {
        let model = self.known(id)?;
        let (cancel, cancelled) = oneshot::channel();
        {
            let mut running = self.running.lock().unwrap_or_else(PoisonError::into_inner);
            if running.as_ref().is_some_and(|other| !other.is_closed()) {
                return Err("Another model is still downloading".into());
            }
            *running = Some(cancel);
        }
        tokio::select! {
            done = self.fetch_all(model, needs_program, progress) => done,
            _ = cancelled => Err("The download was cancelled".into()),
        }
    }

    pub fn cancel(&self) {
        *self.running.lock().unwrap_or_else(PoisonError::into_inner) = None;
    }

    /// Links the files instead of copying them, so a model that another app downloaded takes no more space.
    pub async fn adopt(&self, path: &str) -> Answer<Adopted> {
        let path = full_path(path.trim())?;
        let found = fs::metadata(&path).map_err(|error| format!("{} cannot be read: {error}", path.display()))?;
        if found.is_file() && check_whisper_model(&path).is_ok() {
            return Ok(Adopted::File(path));
        }
        let folder = if found.is_dir() { path } else { path.parent().unwrap_or(&path).to_owned() };
        for (id, model) in &self.catalog.models {
            if is_complete(&folder, model) && matches(folder.clone(), model.clone()).await? {
                self.link(&folder, model).map_err(plain)?;
                return Ok(Adopted::Model(id.clone()));
            }
        }
        Err(format!(
            "{} holds no model that Orbit can use. Choose the folder of a model in the list, or a whisper.cpp file.",
            folder.display()
        ))
    }

    fn known(&self, id: &str) -> Answer<&Model> {
        self.catalog.models.get(id).ok_or_else(|| "Choose a speech model in Voice settings first.".into())
    }

    fn is_complete(&self, model: &Model) -> bool {
        is_complete(&self.models.join(&model.folder), model)
    }

    fn link(&self, from: &Path, model: &Model) -> io::Result<()> {
        let folder = self.models.join(&model.folder);
        fs::create_dir_all(&folder)?;
        if fs::canonicalize(from)? == fs::canonicalize(&folder)? {
            return Ok(());
        }
        for name in model.files.keys() {
            let link = part_of(&folder.join(name));
            let _ = fs::remove_file(&link);
            symlink(from.join(name), &link)?;
            fs::rename(link, folder.join(name))?;
        }
        Ok(())
    }

    async fn fetch_all(&self, model: &Model, needs_program: bool, mut progress: impl FnMut(Progress)) -> Answer {
        let folder = self.models.join(&model.folder);
        fs::create_dir_all(&folder).map_err(plain)?;
        let program = if needs_program { Some(self.program()?) } else { None };
        let absent = model.files.iter().filter(|(name, content)| !has_size(&folder.join(name), content.bytes));
        let files: Vec<_> = absent
            .map(|(name, content)| Missing {
                source: Source {
                    url: format!("{}/{}/resolve/{}/{name}", self.catalog.host, model.repo, model.commit),
                    content: content.clone(),
                },
                place: folder.join(name),
            })
            .collect();
        let total = program.iter().chain(&files).map(|file| file.source.content.bytes).sum();
        let mut done = 0;
        let mut shown = None;
        let mut arrived = |bytes| {
            done += bytes;
            let percent = done * 100 / total;
            if shown.replace(percent) != Some(percent) {
                progress(Progress { done, total });
            }
        };
        if let Some(archive) = &program {
            self.fetch(archive, &mut arrived).await?;
            let (archive, models) = (archive.place.clone(), self.models.clone());
            spawn_blocking(move || unpack(&archive, &models)).await.map_err(plain)?.map_err(plain)?;
        }
        for file in &files {
            self.fetch(file, &mut arrived).await?;
        }
        Ok(())
    }

    fn program(&self) -> Answer<Missing> {
        let source = self.catalog.runtimes.get(ARCH).ok_or_else(|| format!("sherpa-onnx has no download for {ARCH} computers"))?;
        Ok(Missing { source: source.clone(), place: self.models.join("sherpa-onnx.tar.bz2") })
    }

    /// The file gets its name only after its content is checked.
    async fn fetch(&self, Missing { source, place }: &Missing, arrived: &mut impl FnMut(u64)) -> Answer {
        let Source { url, content } = source;
        let name = place.file_name().unwrap_or_default().display();
        let failed = |error: reqwest::Error| format!("{name} could not be downloaded: {}", error.without_url());
        let mut answer = self.http.get(url).send().await.and_then(reqwest::Response::error_for_status).map_err(failed)?;
        let part = part_of(place);
        let mut file = File::create(&part).await.map_err(plain)?;
        let mut sum = Sha256::new();
        let mut size = 0;
        while let Some(bytes) = answer.chunk().await.map_err(failed)? {
            size += bytes.len() as u64;
            if size > content.bytes {
                break;
            }
            sum.update(&bytes);
            file.write_all(&bytes).await.map_err(plain)?;
            arrived(bytes.len() as u64);
        }
        file.sync_all().await.map_err(plain)?;
        if size != content.bytes || hex(sum) != content.sha256 {
            let _ = fs::remove_file(&part);
            return Err(format!("{name} arrived damaged. Try again."));
        }
        fs::rename(part, place).map_err(plain)
    }
}

fn is_complete(folder: &Path, model: &Model) -> bool {
    model.files.iter().all(|(name, content)| has_size(&folder.join(name), content.bytes))
}

fn has_size(file: &Path, bytes: u64) -> bool {
    fs::metadata(file).is_ok_and(|file| file.is_file() && file.len() == bytes)
}

async fn matches(folder: PathBuf, model: Model) -> Answer<bool> {
    let check = move || {
        for (name, content) in &model.files {
            let mut file = BufReader::with_capacity(1 << 20, fs::File::open(folder.join(name))?);
            let mut sum = Sha256::new();
            while let bytes = file.fill_buf()?
                && !bytes.is_empty()
            {
                sum.update(bytes);
                let read = bytes.len();
                file.consume(read);
            }
            if hex(sum) != content.sha256 {
                return Ok(false);
            }
        }
        Ok(true)
    };
    spawn_blocking(check).await.map_err(plain)?.map_err(|error: io::Error| plain(error))
}

fn hex(sum: Sha256) -> String {
    sum.finalize().iter().map(|byte| format!("{byte:02x}")).collect()
}

fn part_of(place: &Path) -> PathBuf {
    let mut name = place.as_os_str().to_owned();
    name.push(".part");
    name.into()
}

/// Takes the program and its libraries. The program gets its name last, so it is there only when everything is.
fn unpack(archive: &Path, models: &Path) -> io::Result<()> {
    let place = models.join(SHERPA.place);
    let (bin, libraries) = (models.join("sherpa-onnx/bin"), models.join("sherpa-onnx/lib"));
    fs::create_dir_all(&bin)?;
    fs::create_dir_all(&libraries)?;
    let part = part_of(&place);
    let mut found = Archive::new(BzDecoder::new(fs::File::open(archive)?));
    for entry in found.entries()? {
        let mut entry = entry?;
        let path = entry.path()?.into_owned();
        let Some(name) = path.file_name() else { continue };
        let inside = path.parent().and_then(Path::file_name).unwrap_or_default();
        if inside == "bin" && name == SHERPA.name {
            entry.unpack(&part)?;
        } else if inside == "lib" && !entry.header().entry_type().is_dir() {
            entry.unpack(libraries.join(name))?;
        }
    }
    if !is_program(&part) {
        return Err(io::Error::other("The sherpa-onnx download holds no program"));
    }
    fs::rename(part, place)?;
    fs::remove_file(archive)
}
