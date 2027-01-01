//! The log lines of the desktop app: the shell itself, and what the window tells it.
//!
//! agentd keeps its own files in the same folder (src/journal.ts), and its report reads both. The rules for what a line
//! can hold are the same as in src/log-fields.ts, and test/fixtures/log-cleaning.json holds both to the same answers.

use std::{
    collections::{HashMap, HashSet},
    fs::{self, File, OpenOptions},
    io::{self, Write as _},
    panic,
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex, OnceLock, RwLock, TryLockError},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use serde::Deserialize;
use serde_json::{Map, Value, json};

const MB: u64 = 1_048_576;
/// With the share of agentd, 25 MB of ordinary lines and 25 MB of debug lines. Another megabyte is for agentd.log.
const NORMAL_BYTES: u64 = 4 * MB;
const DEBUG_BYTES: u64 = 5 * MB;
const SEGMENT_BYTES: u64 = MB;
const DAY: Duration = Duration::from_secs(86_400);
const KEEP: Duration = Duration::from_secs(30 * 86_400);
const RETRY_AFTER: Duration = Duration::from_secs(30);
const DEBUG_SWITCH: &str = "debug-on";
const TEXT_LENGTH: usize = 1_000;
const HIDDEN: &str = "…";
/// The same failure can come back every second.
const REPEATS_KEPT: u32 = 5;
const REPEATS_WITHIN: Duration = Duration::from_secs(60);

#[derive(Deserialize)]
struct Words {
    technical: HashSet<String>,
    everyday: HashSet<String>,
    codes: HashSet<String>,
    models: HashSet<String>,
}

static WORDS: LazyLock<Words> =
    LazyLock::new(|| serde_json::from_str(include_str!("../../src/log-words.json")).expect("the word list is part of the program"));

fn is_technical(word: &str) -> bool {
    WORDS.codes.contains(word)
        || is_errno(word)
        || is_code(word)
        || word.to_lowercase().split('_').all(|part| WORDS.technical.contains(part))
}

/// Node.js names these, and the errors of the shell seldom do.
fn is_errno(word: &str) -> bool {
    matches!(
        word,
        "EACCES"
            | "EADDRINUSE"
            | "ECONNABORTED"
            | "ECONNREFUSED"
            | "ECONNRESET"
            | "EEXIST"
            | "EHOSTUNREACH"
            | "EINVAL"
            | "EIO"
            | "EMFILE"
            | "ENETUNREACH"
            | "ENOENT"
            | "ENOSPC"
            | "ENOTDIR"
            | "EPERM"
            | "EPIPE"
            | "EROFS"
            | "ETIMEDOUT"
    )
}

fn is_code(word: &str) -> bool {
    word.split_once('_').is_some_and(|(family, rest)| {
        matches!(family, "ERR" | "SQLITE" | "RTM" | "CERT" | "DEPTH")
            && (1..=48).contains(&rest.len())
            && rest.bytes().all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit() || byte == b'_')
    })
}

fn is_short_number(word: &str) -> bool {
    (1..=3).contains(&word.len()) && word.bytes().all(|byte| byte.is_ascii_digit())
}

/// Hides an email address, a link and the path of a file. Their parts can be words that Skydocked knows.
fn without_addresses(text: &str) -> String {
    let is_address = |part: &str| {
        let is_slash = |letter: char| matches!(letter, '/' | '\\');
        part.contains('@')
            || part.contains("://")
            || part.chars().filter(|letter| is_slash(*letter)).count() > 1
            || (part.chars().count() > 1
                && part.trim_start_matches(['"', '\'', '(']).starts_with(|letter| letter == '~' || is_slash(letter)))
    };
    let parts: Vec<&str> = text.split(char::is_whitespace).map(|part| if is_address(part) { HIDDEN } else { part }).collect();
    parts.join(" ")
}

fn words_in(text: &str) -> Vec<&str> {
    let mut words = Vec::new();
    let mut start = None;
    for (at, letter) in text.char_indices() {
        if letter.is_alphanumeric() || letter == '_' {
            start.get_or_insert(at);
            continue;
        }
        if let Some(from) = start.take() {
            words.push(&text[from..at]);
        }
        if letter == '…' {
            words.push(HIDDEN);
        }
    }
    if let Some(from) = start {
        words.push(&text[from..]);
    }
    words
}

/// Keeps only technical words, and everyday words beside them. Any other word can be a name or a part of a message.
pub fn clean_text(text: &str) -> String {
    let text: String = text.chars().take(TEXT_LENGTH).collect();
    let text = without_addresses(&text);
    let words = words_in(&text);
    let is_everyday = |word: &str| WORDS.everyday.contains(&word.to_lowercase());
    let is_beside =
        |mut near: Box<dyn Iterator<Item = &&str> + '_>| near.find(|word| !is_everyday(word)).is_some_and(|word| is_technical(word));
    let mut kept: Vec<&str> = Vec::new();
    for (index, word) in words.iter().enumerate() {
        let is_number = (1..=6).contains(&word.len()) && word.bytes().all(|byte| byte.is_ascii_digit());
        let is_unit = |unit: &&str| matches!(unit.to_lowercase().as_str(), "ms" | "seconds" | "minutes" | "bytes" | "mb");
        let is_kept = if is_number {
            words.get(index + 1).is_some_and(is_unit)
                || is_short_number(word)
                    && index > 0
                    && matches!(
                        words[index - 1].to_lowercase().as_str(),
                        "http" | "status" | "code" | "exit" | "errno" | "signal" | "answered"
                    )
        } else {
            is_technical(word)
                || (is_everyday(word)
                    && (is_beside(Box::new(words[..index].iter().rev().take(3))) || is_beside(Box::new(words[index + 1..].iter().take(3)))))
        };
        if is_kept {
            kept.push(word);
        } else if kept.last() != Some(&HIDDEN) {
            kept.push(HIDDEN);
        }
    }
    kept.join(" ")
}

/// For a name such as `chat_follow_ups`. A part that Skydocked does not know is hidden.
pub fn clean_code(code: &str) -> String {
    let is_number = |text: &str| (1..=5).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_digit());
    if is_number(code.strip_prefix('-').unwrap_or(code)) || WORDS.codes.contains(code) || is_errno(code) || is_code(code) {
        return code.to_owned();
    }
    let numbers: Vec<&str> = code.split('.').take(4).collect();
    let starts_with_digit = |part: &&str| part.starts_with(|letter: char| letter.is_ascii_digit());
    if numbers.len() == 4 && numbers.iter().all(starts_with_digit) {
        return HIDDEN.to_owned();
    }
    let mut clean = String::new();
    let mut part = String::new();
    for letter in without_ids(code).chars().map(Some).chain([None]) {
        match letter {
            Some(letter) if letter.is_alphanumeric() => part.push(letter),
            _ => {
                if !part.is_empty() {
                    let is_known = is_technical(&part)
                        || WORDS.everyday.contains(&part.to_lowercase())
                        || WORDS.models.contains(&part.to_lowercase())
                        || is_short_name(&part);
                    clean.push_str(if is_known { &part } else { HIDDEN });
                    part.clear();
                }
                clean.extend(letter);
            }
        }
    }
    clean
}

/// A route has the ids of chats and calls in it.
fn without_ids(code: &str) -> String {
    const GROUPS: [usize; 5] = [8, 4, 4, 4, 12];
    let letters: Vec<char> = code.chars().take(160).collect();
    let is_id = |window: &[char]| {
        let mut parts = window.split(|letter| *letter == '-');
        let is_hex = |part: &[char]| part.iter().all(|letter| letter.is_ascii_digit() || ('a'..='f').contains(letter));
        GROUPS.iter().all(|length| parts.next().is_some_and(|part| part.len() == *length && is_hex(part))) && parts.next().is_none()
    };
    let mut clean = String::new();
    let mut at = 0;
    while at < letters.len() {
        if letters.get(at..at + 36).is_some_and(is_id) {
            clean.push_str(HIDDEN);
            at += 36;
        } else {
            clean.push(letters[at]);
            at += 1;
        }
    }
    clean
}

/// `5`, `v1` or `70b`.
fn is_short_name(part: &str) -> bool {
    let middle = part.strip_prefix(|letter: char| letter.is_ascii_lowercase()).unwrap_or(part);
    is_short_number(middle.strip_suffix(|letter: char| letter.is_ascii_lowercase()).unwrap_or(middle))
}

/// A place in the page or in the shell, such as `assets/index-Bx1.js:7:81`.
fn is_place(place: &str) -> bool {
    let mut parts = place.split(':');
    let file = parts.next().unwrap_or_default();
    let numbers: Vec<&str> = parts.collect();
    (1..=80).contains(&file.len())
        && file.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"_./-".contains(&byte))
        && (1..=2).contains(&numbers.len())
        && numbers.iter().all(|number| (1..=7).contains(&number.len()) && number.bytes().all(|byte| byte.is_ascii_digit()))
}

/// The name of a class, which is fixed in the code.
fn is_kind_of_error(name: &str) -> bool {
    (2..=41).contains(&name.len())
        && name.starts_with(|letter: char| letter.is_ascii_alphabetic())
        && name.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

/// Every field that a line of the desktop app can have. `None` leaves the value out.
fn clean_field(name: &str, value: &Value) -> Option<Value> {
    match name {
        "error" | "reason" => value.as_str().map(|text| clean_text(text).into()),
        "step" | "outcome" | "code" | "kind" | "method" | "engine" | "mode" | "version" | "signal" | "service" => {
            value.as_str().map(|code| clean_code(code).into())
        }
        "type" => value.as_str().filter(|name| is_kind_of_error(name)).map(Into::into),
        "at" => {
            let places: Vec<&str> = value.as_array()?.iter().filter_map(Value::as_str).filter(|place| is_place(place)).take(4).collect();
            (!places.is_empty()).then(|| places.into())
        }
        "attempt" => value.as_str().filter(|id| id.len() == 8 && id.bytes().all(|byte| byte.is_ascii_hexdigit())).map(Into::into),
        "ms" | "tries" | "count" | "status" | "bytes" => value.is_number().then(|| value.clone()),
        "enabled" | "configured" | "online" | "debug" => value.is_boolean().then(|| value.clone()),
        _ => None,
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    Info,
    Error,
    Debug,
}

struct Segment {
    path: PathBuf,
    started: u64,
    bytes: u64,
}

struct Open {
    file: File,
    started: u64,
    bytes: u64,
}

struct Lines {
    level: &'static str,
    most: u64,
    open: Option<Open>,
    lost: u64,
    retry: Option<Instant>,
}

impl Lines {
    fn new(level: &'static str, most: u64) -> Self {
        Self { level, most, open: None, lost: 0, retry: None }
    }

    fn segments(&self, folder: &Path) -> Vec<Segment> {
        let prefix = format!("app-{}-", self.level);
        let mut found: Vec<Segment> = fs::read_dir(folder)
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|entry| {
                let name = entry.file_name().into_string().ok()?;
                let started = name.strip_prefix(&prefix)?.strip_suffix(".jsonl")?;
                (started.len() == 13).then_some(())?;
                Some(Segment { path: entry.path(), started: started.parse().ok()?, bytes: entry.metadata().ok()?.len() })
            })
            .collect();
        found.sort_by_key(|segment| segment.started);
        found
    }

    /// Whole files go, so a file covers at most a day.
    fn prune(&self, folder: &Path, now: u64, room: u64) -> Vec<Segment> {
        let mut segments = self.segments(folder);
        let mut total = room + segments.iter().map(|segment| segment.bytes).sum::<u64>();
        while let Some(oldest) = segments.first()
            && (total > self.most || now.saturating_sub(oldest.started) > KEEP.as_millis() as u64)
        {
            let _ = fs::remove_file(&oldest.path);
            total -= oldest.bytes;
            segments.remove(0);
        }
        segments
    }

    /// A line that the disk refuses is lost, and the next one that fits says so. Nothing else in the app notices.
    fn write(&mut self, folder: &Path, line: &str, now: u64) {
        if self.retry.is_some_and(|retry| Instant::now() < retry) {
            self.lost += 1;
            return;
        }
        let text = if self.lost > 0 { format!("{}{line}", lost_line(self.lost, now)) } else { line.to_owned() };
        match self.append(folder, &text, now) {
            Ok(()) => (self.lost, self.retry) = (0, None),
            Err(_) => (self.lost, self.retry, self.open) = (self.lost + 1, Some(Instant::now() + RETRY_AFTER), None),
        }
    }

    fn append(&mut self, folder: &Path, text: &str, now: u64) -> io::Result<()> {
        let coming = text.len() as u64;
        // A clock that was set back leaves a file from the future, which goes on.
        let fits = |started: u64, bytes: u64| now.saturating_sub(started) < DAY.as_millis() as u64 && bytes + coming <= SEGMENT_BYTES;
        if !self.open.as_ref().is_some_and(|open| fits(open.started, open.bytes)) {
            self.open = None;
            create_folder(folder)?;
            let segments = self.prune(folder, now, SEGMENT_BYTES);
            let last = segments.last();
            let started = match last {
                Some(last) if fits(last.started, last.bytes) => last.started,
                Some(last) => now.max(last.started + 1),
                None => now,
            };
            let file = private_file(&folder.join(format!("app-{}-{started:013}.jsonl", self.level)))?;
            let bytes = file.metadata()?.len();
            self.open = Some(Open { file, started, bytes });
        }
        let open = self.open.as_mut().expect("the file was opened above");
        open.file.write_all(text.as_bytes())?;
        open.bytes += coming;
        Ok(())
    }
}

fn create_folder(folder: &Path) -> io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(folder)
}

fn private_file(path: &Path) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.append(true).create(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(path)
}

/// The time comes first, so that lines sort by it.
fn with_time(now: u64, line: Map<String, Value>) -> String {
    let rest = Value::Object(line).to_string();
    format!("{{\"time\":\"{}\",{}\n", iso(now), &rest[1..])
}

fn lost_line(lost: u64, now: u64) -> String {
    let mut line = Map::new();
    line.insert("level".into(), "error".into());
    line.insert("source".into(), "shell".into());
    line.insert("message".into(), "log lines were lost, because the disk refused them".into());
    line.insert("lost".into(), lost.into());
    with_time(now, line)
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |now| now.as_millis() as u64)
}

/// The form of `Date.toISOString`, so that the lines of both writers sort as text.
fn iso(ms: u64) -> String {
    let (days, rest) = ((ms / 86_400_000) as i64, ms % 86_400_000);
    // Days since the first of March of the year 0. A year that starts there has its leap day at the end.
    let shifted = days + 719_468;
    let era = shifted.div_euclid(146_097);
    let day_of_era = shifted.rem_euclid(146_097);
    let year_of_era = (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month + 2) / 5 + 1;
    let month = if month < 10 { month + 3 } else { month - 9 };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    let (hour, minute, second, ms) = (rest / 3_600_000, rest / 60_000 % 60, rest / 1_000 % 60, rest % 1_000);
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{ms:03}Z")
}

pub struct Journal {
    folder: RwLock<PathBuf>,
    lines: Mutex<(Lines, Lines)>,
    repeats: Mutex<HashMap<String, (Instant, u32)>>,
}

fn no_lines() -> (Lines, Lines) {
    (Lines::new("normal", NORMAL_BYTES), Lines::new("debug", DEBUG_BYTES))
}

impl Journal {
    pub fn new(folder: PathBuf) -> Self {
        let lines = Mutex::new(no_lines());
        Self { folder: RwLock::new(folder), lines, repeats: Mutex::default() }
    }

    fn folder(&self) -> PathBuf {
        self.folder.read().unwrap_or_else(|broken| broken.into_inner()).clone()
    }

    pub fn follow(&self, folder: PathBuf) {
        let mut lines = self.lines.lock().unwrap_or_else(|broken| broken.into_inner());
        *lines = no_lines();
        *self.folder.write().unwrap_or_else(|broken| broken.into_inner()) = folder;
    }

    /// The file is the switch. agentd looks at it too, and it works while agentd is stopped.
    pub fn is_debug(&self) -> bool {
        self.folder().join(DEBUG_SWITCH).exists()
    }

    pub fn set_debug(&self, on: bool) -> io::Result<()> {
        let switch = self.folder().join(DEBUG_SWITCH);
        if on {
            create_folder(&self.folder())?;
            return private_file(&switch).map(drop);
        }
        fs::remove_file(switch).or_else(|error| if error.kind() == io::ErrorKind::NotFound { Ok(()) } else { Err(error) })
    }

    /// How many lines like this one were left out before it, or `None` to leave it out too.
    fn skipped(&self, key: String) -> Option<u32> {
        let mut repeats = self.repeats.lock().unwrap_or_else(|broken| broken.into_inner());
        if repeats.len() > 500 {
            repeats.retain(|_, (since, _)| since.elapsed() < REPEATS_WITHIN);
        }
        let (since, count) = repeats.entry(key).or_insert_with(|| (Instant::now(), 0));
        if since.elapsed() >= REPEATS_WITHIN {
            let left_out = count.saturating_sub(REPEATS_KEPT);
            (*since, *count) = (Instant::now(), 1);
            return Some(left_out);
        }
        *count += 1;
        (*count <= REPEATS_KEPT).then_some(0)
    }

    pub fn write(&self, source: &'static str, level: Level, message: &str, fields: &Map<String, Value>) {
        let is_debug = level == Level::Debug;
        if is_debug && !self.is_debug() {
            return;
        }
        let clean: Map<String, Value> = fields
            .iter()
            .filter(|(_, value)| !value.is_null())
            .filter_map(|(name, value)| Some((name.clone(), clean_field(name, value)?)))
            .collect();
        let repeated = if is_debug {
            0
        } else {
            let of = |name: &str| clean.get(name).map(Value::to_string).unwrap_or_default();
            match self.skipped([message, &of("attempt"), &of("step"), &of("method"), &of("error"), &of("at")].join("\n")) {
                Some(repeated) => repeated,
                None => return,
            }
        };
        let now = now_ms();
        let level_name = match level {
            Level::Info => "info",
            Level::Error => "error",
            Level::Debug => "debug",
        };
        let mut line = Map::new();
        for (name, value) in [("level", level_name.into()), ("source", source.into()), ("message", message.to_owned())] {
            line.insert(name.to_owned(), value.into());
        }
        line.extend(clean);
        if repeated > 0 {
            line.insert("repeated".to_owned(), repeated.into());
        }
        let text = with_time(now, line);
        let mut lines = match self.lines.try_lock() {
            Ok(lines) => lines,
            Err(TryLockError::Poisoned(broken)) => broken.into_inner(),
            // This thread can hold the lock itself when its panic comes here.
            Err(TryLockError::WouldBlock) if std::thread::panicking() => return,
            Err(TryLockError::WouldBlock) => self.lines.lock().unwrap_or_else(|broken| broken.into_inner()),
        };
        if is_debug { &mut lines.1 } else { &mut lines.0 }.write(&self.folder(), &text, now);
    }
}

static JOURNAL: OnceLock<Journal> = OnceLock::new();

/// Starts the log of this process, and keeps a panic that nobody would see in a window without a terminal.
pub fn open(folder: PathBuf, version: &str) {
    if JOURNAL.set(Journal::new(folder)).is_err() {
        return;
    }
    let before = panic::take_hook();
    panic::set_hook(Box::new(move |info| {
        let said = info.payload().downcast_ref::<&str>().copied().or_else(|| info.payload().downcast_ref::<String>().map(String::as_str));
        let at = info.location().map(|place| place_of(place.file(), place.line()));
        write(Level::Error, "the desktop app panicked", json!({ "error": said, "at": at.map(|at| [at]) }));
        before(info);
    }));
    write(Level::Info, "desktop app started", json!({ "version": version }));
}

/// The name of the file is enough, and the path of the build folder is not for a log.
fn place_of(file: &str, line: u32) -> String {
    format!("{}:{line}", file.rsplit(['/', '\\']).next().unwrap_or(file))
}

/// Continues the log in the folder of another account.
pub fn follow(folder: PathBuf) {
    if let Some(journal) = get() {
        journal.follow(folder);
    }
}

pub fn get() -> Option<&'static Journal> {
    JOURNAL.get()
}

/// `message` is fixed text, because no rule cleans it.
pub fn write(level: Level, message: &'static str, fields: Value) {
    if let (Some(journal), Value::Object(fields)) = (get(), fields) {
        journal.write("shell", level, message, &fields);
    }
}

#[track_caller]
pub fn error(message: &'static str, error: &dyn std::fmt::Display) {
    let place = panic::Location::caller();
    eprintln!("skydocked: {message}: {error}");
    write(Level::Error, message, json!({ "error": error.to_string(), "at": [place_of(place.file(), place.line())] }));
}

/// What the window may say. A message that is not on the list is not kept, because its text could be anything.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WindowEvent {
    level: Level,
    message: String,
    #[serde(default)]
    fields: Map<String, Value>,
}

const WINDOW_MESSAGES: [&str; 4] = ["window error", "a request of the window failed", "a request of the window ended", "voice call step"];

pub fn write_window(event: &WindowEvent) {
    if let (Some(journal), Some(message)) = (get(), WINDOW_MESSAGES.iter().find(|message| **message == event.message)) {
        journal.write("window", event.level, message, &event.fields);
    }
}

/// For a report while agentd cannot run. These lines are already clean.
pub fn recent(folder: &Path, most: usize) -> String {
    let mut files: Vec<PathBuf> = fs::read_dir(folder)
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|extension| extension == "jsonl"))
        .collect();
    files.sort_by_key(|path| fs::metadata(path).and_then(|data| data.modified()).ok());
    let mut lines: Vec<String> = Vec::new();
    let mut room = most;
    for path in files.iter().rev() {
        let text = fs::read(path).map(|bytes| String::from_utf8_lossy(&bytes).into_owned()).unwrap_or_default();
        for line in text.lines().rev().filter(|line| line.starts_with("{\"time\":\"") && line.ends_with('}')) {
            if line.len() >= room {
                room = 0;
                break;
            }
            room -= line.len();
            lines.push(line.to_owned());
        }
        if room == 0 {
            break;
        }
    }
    // Every line starts with its time.
    lines.sort();
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn journal() -> (tempfile::TempDir, Journal) {
        let folder = tempfile::tempdir().unwrap();
        let journal = Journal::new(folder.path().join("logs"));
        (folder, journal)
    }

    fn fields(value: Value) -> Map<String, Value> {
        value.as_object().unwrap().clone()
    }

    fn lines(journal: &Journal) -> Vec<Value> {
        recent(&journal.folder(), usize::MAX).lines().map(|line| serde_json::from_str(line).unwrap()).collect()
    }

    #[test]
    fn cleans_like_agentd() {
        let cases: Value = serde_json::from_str(include_str!("../../test/fixtures/log-cleaning.json")).unwrap();
        for (kind, clean) in [("text", clean_text as fn(&str) -> String), ("code", clean_code)] {
            for case in cases[kind].as_array().unwrap() {
                let (given, expected) = (case[0].as_str().unwrap(), case[1].as_str().unwrap());
                assert_eq!(clean(given), expected, "{kind}: {given}");
                assert_eq!(clean(expected), expected, "{kind} twice: {given}");
            }
        }
    }

    #[test]
    fn leaves_out_fields_that_are_not_on_the_list() {
        let (_folder, journal) = journal();
        journal.write(
            "window",
            Level::Error,
            "window error",
            &fields(json!({ "error": "Zoe wrote marzipan", "title": "Zoe", "at": ["a b", "x.js:1:2"], "ms": 3 })),
        );
        let [line] = &lines(&journal)[..] else { panic!("one line") };
        assert_eq!((&line["error"], &line["at"], &line["ms"], line.get("title")), (&json!("…"), &json!(["x.js:1:2"]), &json!(3), None));
    }

    #[test]
    fn keeps_debug_lines_only_while_the_switch_is_on() {
        let (_folder, journal) = journal();
        let say = |code: &str| journal.write("shell", Level::Debug, "test", &fields(json!({ "code": code })));
        say("1");
        journal.set_debug(true).unwrap();
        say("2");
        journal.set_debug(false).unwrap();
        journal.set_debug(false).unwrap();
        say("3");
        assert_eq!(lines(&journal).iter().map(|line| line["code"].as_str().unwrap()).collect::<Vec<_>>(), ["2"]);
    }

    #[test]
    fn stays_within_its_size_and_age_and_removes_the_oldest_first() {
        let folder = tempfile::tempdir().unwrap();
        let mut lines = Lines::new("normal", 3 * SEGMENT_BYTES);
        let line = format!("{}\n", "x".repeat(200_000));
        let start = 1_900_000_000_000;
        for step in 0..40 {
            lines.write(folder.path(), &line, start + step);
            assert!(lines.segments(folder.path()).iter().map(|segment| segment.bytes).sum::<u64>() <= 3 * SEGMENT_BYTES);
        }
        assert!(lines.segments(folder.path())[0].started > start);
        lines.write(folder.path(), "new\n", start + 31 * DAY.as_millis() as u64);
        assert_eq!(lines.segments(folder.path()).len(), 1);
    }

    #[test]
    fn counts_the_lines_that_the_disk_refused() {
        let folder = tempfile::tempdir().unwrap();
        let blocked = folder.path().join("logs");
        fs::write(&blocked, "a file where the folder should be").unwrap();
        let mut lines = Lines::new("normal", NORMAL_BYTES);
        lines.write(&blocked, "{\"one\":1}\n", 1_900_000_000_000);
        lines.write(&blocked, "{\"two\":2}\n", 1_900_000_000_001);
        fs::remove_file(&blocked).unwrap();
        lines.retry = None;
        lines.write(&blocked, "{\"three\":3}\n", 1_900_000_000_002);
        let text = fs::read_to_string(&lines.segments(&blocked)[0].path).unwrap();
        assert!(text.contains("\"lost\":2") && text.ends_with("{\"three\":3}\n"), "{text}");
    }

    #[test]
    fn keeps_a_few_lines_of_a_failure_that_repeats() {
        let (_folder, journal) = journal();
        for _ in 0..50 {
            journal.write("shell", Level::Error, "test", &fields(json!({ "error": "connection refused" })));
        }
        assert_eq!(lines(&journal).len(), REPEATS_KEPT as usize);
    }

    #[test]
    fn writes_times_like_javascript() {
        for (ms, text) in [
            (0, "1970-01-01T00:00:00.000Z"),
            (951_782_399_999, "2000-02-28T23:59:59.999Z"),
            (951_782_400_000, "2000-02-29T00:00:00.000Z"),
            (1_798_675_200_123, "2026-12-31T00:00:00.123Z"),
        ] {
            assert_eq!(iso(ms), text);
        }
    }
}
