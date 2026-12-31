//! Which browser has the call, and whether the call goes on.

use std::{
    collections::{BTreeMap, BTreeSet},
    env, fs,
    path::{Path, PathBuf},
    time::Duration,
};

use serde_json::Value;
use tokio::time::Instant;

use super::super::{
    Answer,
    microphones::{items, output_of, text},
    on_path,
};

/// The name to show, and what its programs and its desktop entries are called. An app that only contains Chromium calls
/// itself "Chromium" too, so the program decides and not the name.
const KNOWN: [(&str, &[&str]); 12] = [
    ("Firefox", &["firefox", "firefox-developer-edition"]),
    ("Google Chrome", &["chrome", "google-chrome"]),
    ("Chromium", &["chromium"]),
    ("Helium", &["helium"]),
    ("Brave", &["brave", "brave-origin"]),
    ("Microsoft Edge", &["msedge", "microsoft-edge"]),
    ("Vivaldi", &["vivaldi"]),
    ("Opera", &["opera"]),
    ("Zen", &["zen"]),
    ("LibreWolf", &["librewolf"]),
    ("Floorp", &["floorp"]),
    ("Waterfox", &["waterfox"]),
];

/// The port of mDNS, on which a browser looks for devices all the time.
const MDNS: &str = "14E9";

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Browser {
    pub(super) name: String,
    programs: Vec<String>,
}

/// The name of a program without what its packages add, such as `google-chrome-stable` or `helium-browser`.
fn plain(name: &str) -> String {
    let mut name = name.trim().to_lowercase();
    while let Some(shorter) =
        ["-stable", "-beta", "-unstable", "-nightly", "-esr", "-bin", "-browser"].iter().find_map(|end| name.strip_suffix(end))
    {
        name = shorter.to_owned();
    }
    name
}

impl Browser {
    fn known() -> impl Iterator<Item = Self> {
        KNOWN.iter().map(|(name, programs)| Self { name: (*name).into(), programs: programs.iter().map(ToString::to_string).collect() })
    }

    fn of_entry(id: &str, entry: &str) -> Self {
        let id = id.trim().trim_end_matches(".desktop");
        let main = entry.split("\n[").next().unwrap_or_default();
        let value = |key: &str| main.lines().find_map(|line| line.trim().strip_prefix(key)?.trim_start().strip_prefix('=')).map(str::trim);
        let mut names = vec![plain(id.rsplit(['.', '_']).next().unwrap_or(id)), plain(id)];
        names.extend(value("Exec").and_then(program_of).map(plain));
        names.dedup();
        let known = Self::known().find(|browser| names.iter().any(|name| browser.programs.contains(name)));
        known.unwrap_or_else(|| Self { name: value("Name").unwrap_or(id).into(), programs: names })
    }

    pub(super) async fn of_the_user(search: &[PathBuf]) -> Option<Self> {
        let id = output_of(&on_path(search, "xdg-settings")?, &["get", "default-web-browser"]).await.ok()?;
        let id = id.trim();
        if id.is_empty() || id.contains('/') {
            return None;
        }
        let entry = applications().iter().find_map(|folder| fs::read_to_string(folder.join(id)).ok());
        Some(Self::of_entry(id, &entry.unwrap_or_default()))
    }

    fn has(&self, program: &str) -> bool {
        self.programs.iter().any(|name| name == program)
    }
}

/// The program that an entry starts, also through `env` or Flatpak.
fn program_of(command: &str) -> Option<&str> {
    let mut words = command.split_whitespace().map(|word| word.trim_matches('"'));
    let file = |word: &'_ str| word.rsplit('/').next().map(str::len).unwrap_or_default();
    let program = words.find(|word| !word.contains('=') && &word[word.len() - file(word)..] != "env")?;
    let program = &program[program.len() - file(program)..];
    if program == "flatpak" { words.find_map(|word| word.strip_prefix("--command=")) } else { Some(program) }
}

fn applications() -> Vec<PathBuf> {
    let own = env::var_os("XDG_DATA_HOME").map(PathBuf::from).or_else(|| Some(PathBuf::from(env::var_os("HOME")?).join(".local/share")));
    let shared = env::var_os("XDG_DATA_DIRS").filter(|folders| !folders.is_empty()).unwrap_or_else(|| "/usr/local/share:/usr/share".into());
    own.into_iter().chain(env::split_paths(&shared)).map(|folder| folder.join("applications")).collect()
}

/// A stream of a program, as pactl lists it.
struct Stream {
    index: u64,
    program: String,
    is_running: bool,
}

/// What the browsers of this computer do now.
#[derive(Default)]
pub(super) struct Sight {
    playing: Vec<Stream>,
    listening: Vec<Stream>,
    /// The programs with an open connection to a call.
    connected: BTreeSet<String>,
}

impl Sight {
    pub(super) async fn look(search: &[PathBuf], processes: &Path) -> Answer<Self> {
        let pactl = on_path(search, "pactl").ok_or("pactl was not found")?;
        let list = async |kind| {
            let streams = items(&output_of(&pactl, &["--format=json", "list", kind]).await?)?;
            Ok::<_, String>(streams.iter().filter_map(stream).collect())
        };
        let processes = processes.to_owned();
        let connected = tokio::task::spawn_blocking(move || connected(&processes));
        let (playing, listening) = tokio::try_join!(list("sink-inputs"), list("source-outputs"))?;
        Ok(Self { playing, listening, connected: connected.await.unwrap_or_default() })
    }

    fn plays(&self, browser: &Browser) -> bool {
        self.playing.iter().any(|stream| stream.is_running && browser.has(&stream.program))
    }

    fn is_connected(&self, browser: &Browser) -> bool {
        browser.programs.iter().any(|program| self.connected.contains(program))
    }

    fn is_in_call(&self, browser: &Browser) -> bool {
        self.is_connected(browser) || self.listening.iter().any(|stream| stream.is_running && browser.has(&stream.program))
    }

    /// Also the streams that pause, because they go on without a new one.
    pub(super) fn streams_of(&self, browser: &Browser) -> BTreeSet<u64> {
        self.playing.iter().filter(|stream| browser.has(&stream.program)).map(|stream| stream.index).collect()
    }
}

fn stream(stream: &Value) -> Option<Stream> {
    let properties = stream.get("properties")?;
    let program = text(properties, "/application.process.binary").or_else(|| text(properties, "/application.name"))?;
    Some(Stream {
        index: stream.get("index")?.as_u64()?,
        program: plain(program),
        is_running: stream.get("corked") != Some(&Value::Bool(true)),
    })
}

/// The programs with a call open. A browser holds a UDP socket without a fixed peer for as long as a page has a WebRTC
/// connection, muted or not. HTTP/3 looks different: Chromium connects those sockets to the server, and Firefox binds
/// them in its main process to no address of its own.
fn connected(processes: &Path) -> BTreeSet<String> {
    let mut sockets = BTreeMap::new();
    for table in ["net/udp", "net/udp6"] {
        for line in fs::read_to_string(processes.join(table)).unwrap_or_default().lines().skip(1) {
            let columns: Vec<_> = line.split_whitespace().collect();
            if let [_, local, _, "07", _, _, _, _, _, inode, ..] = columns[..]
                && let Some((address, port)) = local.split_once(':')
                && port != MDNS
            {
                sockets.insert(format!("socket:[{inode}]"), address.bytes().any(|digit| digit != b'0'));
            }
        }
    }
    let mut found = BTreeSet::new();
    if sockets.is_empty() {
        return found;
    }
    for process in fs::read_dir(processes).into_iter().flatten().flatten().map(|entry| entry.path()) {
        let Ok(program) = fs::read_link(process.join("exe")) else { continue };
        // An update replaces the file of a running browser.
        let program = program.file_name().and_then(|name| name.to_str()).map(|name| plain(name.trim_end_matches(" (deleted)")));
        let Some(program) = program.filter(|program| !found.contains(program)) else { continue };
        let command = fs::read(process.join("cmdline")).unwrap_or_default();
        let is_child = command.split(|byte| *byte == 0).any(|word| word.starts_with(b"--type=") || word == b"-contentproc");
        let files = fs::read_dir(process.join("fd")).into_iter().flatten().flatten();
        let mut held = files.filter_map(|file| sockets.get(fs::read_link(file.path()).ok()?.to_str()?));
        if held.any(|has_address| is_child || *has_address) {
            found.insert(program);
        }
    }
    found
}

/// The browser that is recorded, and what is known about its call.
pub(super) struct Followed {
    default: Option<Browser>,
    current: Option<Browser>,
    /// The browser was in a call at least once.
    joined: bool,
    /// Its call showed a connection, so without one it only plays something else.
    connects: bool,
    away_since: Option<Instant>,
}

impl Followed {
    pub(super) fn new(default: Option<Browser>) -> Self {
        Self { current: default.clone(), default, joined: false, connects: false, away_since: None }
    }

    pub(super) fn browser(&self) -> Option<&Browser> {
        self.current.as_ref()
    }

    pub(super) fn see(&mut self, sight: &Sight, now: Instant) {
        let next = self.choose(sight);
        if next != self.current {
            *self = Self { current: next, ..Self::new(self.default.take()) };
        }
        let Some(browser) = &self.current else { return };
        self.connects |= sight.is_connected(browser);
        self.joined |= sight.is_in_call(browser);
        let goes_on = sight.is_in_call(browser) || !self.connects && sight.plays(browser);
        self.away_since = if goes_on || !self.joined { None } else { self.away_since.or(Some(now)) };
    }

    /// The default browser, unless only another one is in a call. A call that was seen keeps its browser until the default
    /// one is in a call too.
    fn choose(&self, sight: &Sight) -> Option<Browser> {
        if let Some(default) = &self.default
            && sight.is_in_call(default)
        {
            return Some(default.clone());
        }
        if self.joined {
            return self.current.clone();
        }
        let calling = Browser::known().find(|browser| sight.is_in_call(browser));
        calling.or_else(|| self.default.clone()).or_else(|| Browser::known().find(|browser| sight.plays(browser)))
    }

    pub(super) fn away_since(&self) -> Option<Instant> {
        self.away_since
    }

    pub(super) fn has_left(&self, now: Instant, grace: Duration) -> bool {
        self.away_since.is_some_and(|since| now.duration_since(since) >= grace)
    }
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::symlink;

    use serde_json::json;

    use super::*;

    const GRACE: Duration = Duration::from_secs(30);

    fn entry(exec: &str, name: &str) -> String {
        format!("[Desktop Entry]\nName={name}\nExec={exec}\n\n[Desktop Action new]\nName=New Window\nExec=other --new\n")
    }

    #[test]
    fn the_default_browser_is_found_from_its_entry() {
        for (id, exec, name, expected, program) in [
            ("helium.desktop\n", "helium-browser %U", "Helium", "Helium", "helium"),
            ("google-chrome.desktop", "/usr/bin/google-chrome-stable %U", "Google Chrome", "Google Chrome", "chrome"),
            ("firefox.desktop", "/usr/lib/firefox/firefox %u", "Firefox Web Browser", "Firefox", "firefox"),
            ("firefox_firefox.desktop", "env BAMF_DESKTOP_FILE_HINT=x /snap/bin/firefox %u", "Firefox", "Firefox", "firefox"),
            (
                "org.mozilla.firefox.desktop",
                "/usr/bin/flatpak run --command=firefox org.mozilla.firefox @@u %u @@",
                "Firefox",
                "Firefox",
                "firefox",
            ),
            ("com.brave.Browser.desktop", "/usr/bin/flatpak run --command=brave com.brave.Browser %U", "Brave", "Brave", "brave"),
            ("vivaldi-stable.desktop", "/usr/bin/vivaldi-stable %U", "Vivaldi", "Vivaldi", "vivaldi-bin"),
            ("chromium.desktop", "", "", "Chromium", "chromium"),
            ("ladybird.desktop", "\"/opt/lady bird/Ladybird\" %U", "Ladybird", "Ladybird", "Ladybird"),
        ] {
            let browser = Browser::of_entry(id, &entry(exec, name));
            assert_eq!(browser.name, expected);
            assert!(browser.has(&plain(program)), "{id}: {browser:?}");
            assert!(!browser.has("other"));
        }
    }

    #[test]
    fn a_program_decides_about_a_stream_and_not_its_name() {
        let seen = |properties: Value| stream(&json!({ "index": 4, "corked": true, "properties": properties })).unwrap();
        let app = seen(json!({ "application.name": "Chromium", "application.process.binary": "ChatGPT" }));
        assert_eq!((app.program.as_str(), app.is_running), ("chatgpt", false));
        assert_eq!(seen(json!({ "application.name": "Firefox" })).program, "firefox");
        assert!(stream(&json!({ "index": 4, "properties": {} })).is_none());
    }

    #[test]
    fn a_connected_call_shows_in_the_sockets_of_a_browser() {
        let folder = tempfile::tempdir().unwrap();
        let place = folder.path();
        let row = |inode: u32, local: &str, state: &str| format!("   1: {local} 00000000:0000 {state} 0:0 00:0 0 1000 0 {inode} 2 0 0\n");
        fs::create_dir_all(place.join("net")).unwrap();
        let sockets =
            [row(1, "00000000:C8F0", "07"), row(2, "040011AC:8E82", "01"), row(3, "00000000:14E9", "07"), row(4, "080011AC:A1F5", "07")];
        fs::write(place.join("net/udp"), format!("  sl  local_address\n{}", sockets.concat())).unwrap();
        let mut processes = 0..;
        let mut run = |program: &str, arguments: &str, held: &[u32]| {
            let process = place.join(processes.next().unwrap().to_string());
            fs::create_dir_all(process.join("fd")).unwrap();
            symlink(program, process.join("exe")).unwrap();
            fs::write(process.join("cmdline"), format!("{program}\0{arguments}\0")).unwrap();
            for inode in held {
                symlink(format!("socket:[{inode}]"), process.join("fd").join(inode.to_string())).unwrap();
            }
        };
        run("/opt/google/chrome/chrome", "--type=utility", &[2, 3]);
        run("/usr/lib/chromium/chromium", "--type=utility", &[2, 1]);
        run("/opt/helium-browser-bin/helium (deleted)", "--type=utility", &[1]);
        run("/usr/lib/librewolf/librewolf", "", &[1, 3]);
        run("/usr/lib/firefox/firefox", "", &[4]);
        assert_eq!(connected(place).into_iter().collect::<Vec<_>>(), ["chromium", "firefox", "helium"]);
        assert!(connected(&place.join("none")).is_empty());
    }

    fn sight(playing: &[&str], listening: &[&str], connected: &[&str]) -> Sight {
        let streams =
            |programs: &[&str]| programs.iter().map(|program| Stream { index: 1, program: plain(program), is_running: true }).collect();
        Sight { playing: streams(playing), listening: streams(listening), connected: connected.iter().map(ToString::to_string).collect() }
    }

    fn helium() -> Followed {
        Followed::new(Some(Browser::of_entry("helium.desktop", "")))
    }

    /// What the browser does each second, and the second in which the call ends.
    fn ends(followed: &mut Followed, seconds: impl IntoIterator<Item = Sight>) -> Option<usize> {
        let began = Instant::now();
        seconds.into_iter().enumerate().find_map(|(second, sight)| {
            let now = began + Duration::from_secs(second as u64);
            followed.see(&sight, now);
            followed.has_left(now, GRACE).then_some(second)
        })
    }

    #[test]
    fn a_call_ends_when_microphone_and_connection_are_gone_for_long_enough() {
        let talk = || sight(&["helium"], &["helium"], &["helium"]);
        // Without a microphone, or with one that the browser let go.
        let listen = || sight(&["helium"], &[], &["helium"]);
        let lobby = || sight(&[], &["helium"], &[]);
        let gone = || sight(&[], &[], &[]);
        let music = || sight(&["helium", "spotify"], &["zoom"], &[]);
        let times = |make: &dyn Fn() -> Sight, count: usize| (0..count).map(|_| make()).collect::<Vec<_>>();
        for (seconds, expected) in [
            (vec![times(&talk, 5), times(&gone, 60)], Some(35)),
            (vec![times(&talk, 5), times(&music, 60)], Some(35)),
            (vec![times(&listen, 200)], None),
            (vec![times(&lobby, 200), times(&listen, 100), times(&gone, 40)], Some(330)),
            (vec![times(&talk, 5), times(&gone, 29), times(&talk, 5), times(&gone, 40)], Some(69)),
            // The call was never joined.
            (vec![times(&gone, 200), times(&music, 200)], None),
        ] {
            assert_eq!(ends(&mut helium(), seconds.into_iter().flatten()), expected);
        }
    }

    #[test]
    fn sound_keeps_a_call_whose_connection_cannot_be_seen() {
        let muted = (0..100).map(|second| sight(&["helium"], if second == 0 { &["helium"] } else { &[] }, &[]));
        assert_eq!(ends(&mut helium(), muted), None);
    }

    #[test]
    fn the_browser_with_the_call_is_followed() {
        let now = Instant::now();
        let name = |followed: &Followed| followed.browser().map(|browser| browser.name.clone());
        let mut followed = helium();
        followed.see(&sight(&["firefox"], &["discord"], &[]), now);
        assert_eq!(name(&followed).unwrap(), "Helium");
        followed.see(&sight(&["helium"], &[], &["firefox"]), now);
        assert_eq!(name(&followed).unwrap(), "Firefox");
        followed.see(&sight(&["helium"], &[], &[]), now);
        assert_eq!(name(&followed).unwrap(), "Firefox");
        followed.see(&sight(&[], &["helium", "firefox"], &[]), now);
        assert_eq!(name(&followed).unwrap(), "Helium");
        followed.see(&sight(&[], &["firefox"], &[]), now);
        assert_eq!(name(&followed).unwrap(), "Helium");

        let mut unknown = Followed::new(None);
        unknown.see(&sight(&["spotify", "chatgpt"], &["zoom"], &[]), now);
        assert_eq!(name(&unknown), None);
        unknown.see(&sight(&["spotify", "chrome"], &[], &[]), now);
        assert_eq!(name(&unknown).unwrap(), "Google Chrome");
    }
}
