//! The microphones of this computer, and the programs that record them.

use std::{
    io::{self, Cursor},
    path::{Path, PathBuf},
    process::{Output, Stdio},
    time::Duration,
};

use serde::Serialize;
use serde_json::Value;
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWriteExt},
    process::{Child, ChildStdin, ChildStdout},
    task::JoinHandle,
    time::{sleep, timeout},
};

use super::{
    Answer, child, complaint, no_recorder, on_path, plain,
    sound::{BYTES_PER_SECOND, rms},
};

#[cfg(unix)]
use super::programs::Group;

const LONGEST_RECORDING: u64 = 6 * 60 * BYTES_PER_SECOND as u64;
const LEVEL_BYTES: usize = BYTES_PER_SECOND as usize / 20;
const FIRST_SOUND_WITHIN: Duration = Duration::from_secs(5);
#[cfg(unix)]
const PATIENCE: Duration = Duration::from_secs(24 * 60 * 60);
const RECORDER_CLOSES_WITHIN: Duration = Duration::from_secs(5);
const LISTS_WITHIN: Duration = Duration::from_secs(3);

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Microphone {
    pub id: String,
    pub name: String,
}

#[derive(Clone, Copy)]
pub struct Recorder {
    name: &'static str,
    arguments: &'static [&'static str],
    device: fn(&str) -> Vec<String>,
    lister: &'static str,
    list: &'static [&'static str],
    read: fn(&str) -> Answer<Vec<Microphone>>,
}

const RECORDERS: [Recorder; 3] = [
    Recorder {
        name: "parec",
        arguments: &["--raw", "--format=s16le", "--rate=16000", "--channels=1", "--latency-msec=50"],
        device: |id| vec![format!("--device={id}")],
        lister: "pactl",
        list: &["--format=json", "list", "sources"],
        read: pulse,
    },
    Recorder {
        name: "pw-record",
        arguments: &["--raw", "--format=s16", "--rate=16000", "--channels=1", "-"],
        device: |id| vec!["--target".into(), id.into()],
        lister: "pw-dump",
        list: &[],
        read: pipewire,
    },
    Recorder {
        name: "arecord",
        arguments: &["-q", "-t", "raw", "-f", "S16_LE", "-r", "16000", "-c", "1"],
        device: |id| vec!["-D".into(), id.into()],
        lister: "arecord",
        list: &["-L"],
        read: alsa,
    },
];

impl Recorder {
    /// The device comes first, because pw-record takes its file name last.
    fn arguments_for(&self, microphone: Option<&str>) -> Vec<String> {
        let device = microphone.map(self.device).unwrap_or_default();
        device.into_iter().chain(self.arguments.iter().map(ToString::to_string)).collect()
    }

    /// The system's own choice comes first.
    pub async fn microphones(&self, search: &[PathBuf]) -> Answer<Vec<Microphone>> {
        let unlisted = |reason: String| format!("The microphones could not be listed. {}: {reason}", self.lister);
        let lister = on_path(search, self.lister).ok_or_else(|| unlisted("it was not found".into()))?;
        let listing = output_of(&lister, self.list).await.map_err(unlisted)?;
        let mut found = (self.read)(&listing).map_err(unlisted)?;
        if self.lister == "pactl"
            && let Ok(chosen) = output_of(&lister, &["get-default-source"]).await
        {
            found.sort_by_key(|microphone| microphone.id != chosen.trim());
        }
        Ok(found)
    }
}

pub(super) async fn output_of(program: &Path, arguments: &[&str]) -> Answer<String> {
    let mut command = child(program);
    let output = timeout(LISTS_WITHIN, command.args(arguments).stdin(Stdio::null()).output()).await;
    let output = output.map_err(|_| "it did not answer")?.map_err(plain)?;
    if output.status.success() { Ok(String::from_utf8_lossy(&output.stdout).into_owned()) } else { Err(complaint(&output)) }
}

pub(super) fn items(json: &str) -> Answer<Vec<Value>> {
    serde_json::from_str(json).map_err(|error| format!("its answer cannot be read: {error}"))
}

pub(super) fn text<'a>(value: &'a Value, path: &str) -> Option<&'a str> {
    value.pointer(path)?.as_str().filter(|text| !text.is_empty())
}

/// A monitor records what the computer plays, so it is not a microphone.
fn pulse(json: &str) -> Answer<Vec<Microphone>> {
    let microphone = |source: &Value| {
        let id = text(source, "/name").filter(|id| !id.ends_with(".monitor"))?;
        Some(Microphone { id: id.into(), name: text(source, "/description").unwrap_or(id).into() })
    };
    Ok(items(json)?.iter().filter_map(microphone).collect())
}

fn pipewire(json: &str) -> Answer<Vec<Microphone>> {
    let objects = items(json)?;
    let chosen = objects.iter().find_map(|object| {
        let settings = object.pointer("/metadata")?.as_array()?;
        settings
            .iter()
            .find(|setting| text(setting, "/key") == Some("default.audio.source"))
            .and_then(|setting| text(setting, "/value/name"))
    });
    let microphone = |object: &Value| {
        let property = |name: &str| object.pointer("/info/props")?.get(name)?.as_str();
        let id = property("node.name").filter(|_| matches!(property("media.class"), Some("Audio/Source" | "Audio/Source/Virtual")))?;
        Some(Microphone { id: id.into(), name: property("node.description").unwrap_or(id).into() })
    };
    let mut found: Vec<_> = objects.iter().filter_map(microphone).collect();
    found.sort_by_key(|microphone| Some(microphone.id.as_str()) != chosen);
    Ok(found)
}

/// arecord writes the name of a device at the start of a line, and what it is on the indented lines below.
fn alsa(listing: &str) -> Answer<Vec<Microphone>> {
    let mut lines = listing.lines().peekable();
    let mut found = vec![];
    while let Some(id) = lines.next() {
        let name = lines.next_if(|line| line.starts_with(' ')).map(str::trim);
        if id == "default" || id.starts_with("plughw:") {
            found.push(Microphone { id: id.into(), name: name.unwrap_or(id).into() });
        }
    }
    Ok(found)
}

pub fn recorders(search: &[PathBuf]) -> impl Iterator<Item = (Recorder, PathBuf)> {
    RECORDERS.into_iter().filter_map(|recorder| Some((recorder, on_path(search, recorder.name)?)))
}

pub(super) async fn list(search: &[PathBuf]) -> Answer<Vec<Microphone>> {
    let recorder = recorders(search).next().ok_or_else(no_recorder)?.0;
    recorder.microphones(search).await
}

pub type Levels = Box<dyn FnMut(f32) + Send>;

/// Tries the connected ones of the wanted microphones in their order, and then the other ones.
/// The system's own choice can be what the computer plays, so it records only when the microphones cannot be listed.
pub async fn open_microphone(search: &[PathBuf], wanted: &[String], levels: Option<Levels>) -> Answer<Recording> {
    let Input {
        #[cfg(unix)]
        group,
        recorder,
        first,
        stdout,
        ..
    } = open_input(search, wanted, false).await?;
    let sound = tokio::spawn(collect_sound(stdout.take(LONGEST_RECORDING), first.into_inner(), levels));
    Ok(Recording {
        recorder,
        #[cfg(unix)]
        group,
        sound,
    })
}

/// A recorder listens from its start, so none can wait for a call.
pub(super) async fn prepare_input(_: &[PathBuf], _: &[String]) -> Option<Input> {
    None
}

pub(super) async fn open_input(search: &[PathBuf], wanted: &[String], echo_cancel: bool) -> Answer<Input> {
    let mut trouble = None;
    for (recorder, program) in recorders(search) {
        let choices = match recorder.microphones(search).await {
            Ok(connected) if connected.is_empty() => {
                trouble.get_or_insert("No microphone is connected".into());
                continue;
            }
            Ok(mut connected) => {
                connected.sort_by_key(|microphone| wanted.iter().position(|id| *id == microphone.id).unwrap_or(wanted.len()));
                connected.into_iter().map(|microphone| Some(microphone.id)).collect()
            }
            Err(_) => vec![None],
        };
        for microphone in choices {
            if echo_cancel
                && recorder.name != "arecord"
                && let Some(microphone) = microphone.as_deref()
                && let Some(echo) = Echo::open(search, recorder, microphone).await
                && let Ok(mut input) = Input::open(&program, &recorder.arguments_for(Some(&echo.source)), ECHO_STARTS_WITHIN).await
            {
                input.echo = Some(echo);
                return Ok(input);
            }
            match Input::open(&program, &recorder.arguments_for(microphone.as_deref()), FIRST_SOUND_WITHIN).await {
                Ok(input) => return Ok(input),
                Err(reason) => trouble.get_or_insert(format!("The microphone could not be opened. {}: {reason}", recorder.name)),
            };
        }
    }
    Err(trouble.unwrap_or_else(no_recorder))
}

const DIAGNOSTIC_BYTES: usize = 4096;

async fn diagnostic_tail(mut stderr: impl AsyncRead + Unpin) -> io::Result<Vec<u8>> {
    let mut tail = Vec::with_capacity(DIAGNOSTIC_BYTES);
    let mut bytes = [0; DIAGNOSTIC_BYTES];
    loop {
        let count = stderr.read(&mut bytes).await?;
        if count == 0 {
            return Ok(tail);
        }
        tail.drain(..(tail.len() + count).saturating_sub(DIAGNOSTIC_BYTES));
        tail.extend_from_slice(&bytes[..count]);
    }
}

struct RecorderProcess {
    child: Child,
    diagnostics: JoinHandle<io::Result<Vec<u8>>>,
}

impl RecorderProcess {
    async fn finish(&mut self) -> Answer<Output> {
        let status = self.child.wait().await.map_err(plain)?;
        let stderr = (&mut self.diagnostics).await.map_err(plain)?.map_err(plain)?;
        Ok(Output { status, stderr, stdout: vec![] })
    }
}

impl Drop for RecorderProcess {
    fn drop(&mut self) {
        // A cancelled call or a timeout must not leave a detached pipe reader.
        self.diagnostics.abort();
    }
}

pub(super) struct Input {
    #[cfg(unix)]
    group: Group,
    recorder: RecorderProcess,
    first: Cursor<Vec<u8>>,
    stdout: ChildStdout,
    echo: Option<Echo>,
}

impl Input {
    async fn open(program: &Path, arguments: &[String], limit: Duration) -> Answer<Self> {
        let mut command = child(program);
        #[cfg(unix)]
        command.process_group(0);
        command.args(arguments).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut recorder = command.spawn().map_err(plain)?;
        #[cfg(unix)]
        let group = Group::of(&recorder);
        let mut stdout = recorder.stdout.take().expect("stdout is piped");
        let stderr = recorder.stderr.take().expect("stderr is piped");
        let mut recorder = RecorderProcess { child: recorder, diagnostics: tokio::spawn(diagnostic_tail(stderr)) };
        let mut sound = Vec::with_capacity(4096);
        let opening = async {
            if stdout.read_buf(&mut sound).await.map_err(plain)? > 0 {
                return Ok(recorder);
            }
            Err(complaint(&recorder.finish().await?))
        };
        let recorder = timeout(limit, opening).await.map_err(|_| "no sound arrived")??;
        Ok(Self {
            #[cfg(unix)]
            group,
            recorder,
            first: Cursor::new(sound),
            stdout,
            echo: None,
        })
    }

    pub(super) fn wake(&mut self) -> Answer {
        Ok(())
    }

    /// Ends the recorder.
    pub(super) fn rest(self) -> Option<Self> {
        None
    }

    pub(super) async fn is_current(&mut self, _: &[String]) -> bool {
        true
    }

    pub(super) async fn hears_within(&mut self, _: Duration) -> bool {
        true
    }

    pub(super) fn echo_cancelled(&self) -> bool {
        self.echo.is_some()
    }

    /// Sound of a program or of the speakers. Nothing arrives while they are idle, so this waits for as long as it takes.
    #[cfg(unix)]
    pub(super) async fn follow(program: &Path, target: &str) -> Answer<Self> {
        Self::open(program, &RECORDERS[0].arguments.iter().copied().chain([target]).map(str::to_owned).collect::<Vec<_>>(), PATIENCE).await
    }

    #[cfg(unix)]
    pub(super) async fn read_when_playing(&mut self, bytes: &mut [u8]) -> Option<usize> {
        (&mut self.first).chain(&mut self.stdout).read(bytes).await.ok().filter(|count| *count > 0)
    }

    pub(super) async fn read(&mut self, bytes: &mut [u8]) -> Answer<usize> {
        let read = timeout(FIRST_SOUND_WITHIN, (&mut self.first).chain(&mut self.stdout).read(bytes)).await;
        match read {
            Ok(Ok(0)) => {
                let reason = "The microphone stopped during the call";
                match timeout(Duration::from_millis(250), self.recorder.finish()).await {
                    Ok(Ok(output)) => Err(format!("{reason}. {}", complaint(&output))),
                    _ => Err(reason.into()),
                }
            }
            Ok(Ok(count)) => Ok(count),
            Ok(Err(error)) => Err(format!("The microphone stopped during the call. {error}")),
            Err(_) => Err("No audio is arriving from the microphone".into()),
        }
    }
}

const ECHO_STARTS_WITHIN: Duration = Duration::from_secs(2);

struct Echo {
    source: String,
    #[cfg(unix)]
    _group: Group,
    _program: Child,
    _input: ChildStdin,
}

impl Echo {
    async fn open(search: &[PathBuf], recorder: Recorder, microphone: &str) -> Option<Self> {
        let program = on_path(search, "pw-cli")?;
        use std::sync::atomic::{AtomicU64, Ordering};
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let source = format!("skydocked-call-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed));
        let microphone = serde_json::to_string(microphone).ok()?;
        // The monitor is the playback reference. The module lives inside pw-cli and disappears with it.
        let module = format!(
            "load-module libpipewire-module-echo-cancel {{ monitor.mode = true \
             library.name = aec/libspa-aec-webrtc \
             capture.props = {{ target.object = {microphone} node.dont-reconnect = true }} \
             source.props = {{ node.name = {source} priority.session = 1 }} }}\n"
        );
        let mut command = child(&program);
        #[cfg(unix)]
        command.process_group(0);
        let mut process = command.stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().ok()?;
        #[cfg(unix)]
        let group = Group::of(&process);
        let mut input = process.stdin.take()?;
        timeout(ECHO_STARTS_WITHIN, async {
            input.write_all(module.as_bytes()).await.ok()?;
            loop {
                if process.try_wait().ok()?.is_some() {
                    return None;
                }
                let microphones = recorder.microphones(search).await.ok()?;
                if microphones.iter().any(|microphone| microphone.id == source) {
                    return Some(());
                }
                sleep(Duration::from_millis(30)).await;
            }
        })
        .await
        .ok()??;
        Some(Self {
            source,
            #[cfg(unix)]
            _group: group,
            _program: process,
            _input: input,
        })
    }
}

pub struct Recording {
    recorder: RecorderProcess,
    #[cfg(unix)]
    group: Group,
    sound: JoinHandle<io::Result<Vec<u8>>>,
}

impl Recording {
    pub async fn stop(self) -> Answer<Vec<u8>> {
        let Self {
            mut recorder,
            #[cfg(unix)]
            group,
            sound,
        } = self;
        let ended_early = sound.is_finished();
        #[cfg(unix)]
        drop(group);
        let closing = async { Ok((recorder.finish().await?, sound.await.map_err(plain)?.map_err(plain)?)) };
        let closed: Answer<_> = timeout(RECORDER_CLOSES_WITHIN, closing).await.map_err(|_| "The microphone did not close")?;
        let (output, mut sound) = closed?;
        if ended_early && (sound.len() as u64) < LONGEST_RECORDING {
            return Err(format!("The microphone stopped during the dictation. {}", complaint(&output)));
        }
        sound.truncate(sound.len() / 2 * 2);
        Ok(sound)
    }
}

async fn collect_sound(mut stdout: impl AsyncRead + Unpin, mut sound: Vec<u8>, levels: Option<Levels>) -> io::Result<Vec<u8>> {
    if let Some(mut levels) = levels {
        let mut measured = 0;
        loop {
            for frame in sound[measured..].chunks_exact(LEVEL_BYTES) {
                levels(rms(frame));
                measured += LEVEL_BYTES;
            }
            if stdout.read_buf(&mut sound).await? == 0 {
                break;
            }
        }
    } else {
        stdout.read_to_end(&mut sound).await?;
    }
    Ok(sound)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn diagnostics_keep_only_the_last_bytes() {
        let mut messages = vec![0; 1024 * 1024];
        messages.extend_from_slice(b"final message");
        assert_eq!(diagnostic_tail(&messages[..]).await.unwrap(), messages[messages.len() - DIAGNOSTIC_BYTES..]);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn recorder_diagnostics_do_not_block_later_frames() {
        let script = "printf ab; head -c 1048576 /dev/zero >&2; printf cd; echo >&2; echo 'Device lost' >&2; exit 1";
        let mut input = Input::open(Path::new("/bin/sh"), &["-c".into(), script.into()], FIRST_SOUND_WITHIN).await.unwrap();
        let mut frames = [0; 4];
        let mut read = 0;
        while read < frames.len() {
            read += input.read(&mut frames[read..]).await.unwrap();
        }
        assert_eq!(&frames, b"abcd");
        assert!(input.read(&mut frames).await.unwrap_err().ends_with("Device lost"));
    }

    #[tokio::test]
    async fn levels_include_opening_bytes_and_keep_audio_intact() {
        let mut pcm = i16::MIN.to_le_bytes().repeat(800);
        pcm.extend([0, 0, 0, 64].repeat(400));
        pcm.extend([0; 1600]);
        pcm.push(7);
        let (send, receive) = std::sync::mpsc::channel();
        let levels: Levels = Box::new(move |level| send.send(level).unwrap());

        let sound = collect_sound(&pcm[1599..], pcm[..1599].to_vec(), Some(levels)).await.unwrap();
        let levels: Vec<_> = receive.into_iter().collect();

        assert_eq!(sound, pcm);
        assert_eq!(levels, [1.0, 0.5 / 2.0_f32.sqrt(), 0.0]);
    }

    fn ids(found: &[Microphone]) -> Vec<(&str, &str)> {
        found.iter().map(|microphone| (microphone.id.as_str(), microphone.name.as_str())).collect()
    }

    #[test]
    fn pulse_lists_microphones_without_monitors() {
        let json = r#"[{"name":"out.monitor","description":"Monitor of Speakers"},{"name":"usb","description":"Yeti"},{"name":"bare","description":""}]"#;
        assert_eq!(ids(&pulse(json).unwrap()), [("usb", "Yeti"), ("bare", "bare")]);
        assert!(pulse("Failure: no such option").is_err());
    }

    #[test]
    fn pipewire_puts_the_chosen_microphone_first() {
        let json = r#"[
            {"info":{"props":{"media.class":"Audio/Source","node.name":"built-in","node.description":"Built-in"}}},
            {"info":{"props":{"media.class":"Audio/Sink","node.name":"speakers"}}},
            {"info":{"props":{"media.class":"Audio/Source","node.name":"usb"}}},
            {"info":{"props":{"media.class":"Audio/Source/Virtual","node.name":"quiet"}}},
            {"metadata":[{"key":"default.audio.source","value":{"name":"usb"}}]}]"#;
        assert_eq!(ids(&pipewire(json).unwrap()), [("usb", "usb"), ("built-in", "Built-in"), ("quiet", "quiet")]);
    }

    #[test]
    fn alsa_lists_the_default_and_the_plug_devices() {
        let listing = "null\n    Discard all samples\ndefault\nhw:CARD=PCH,DEV=0\n    HDA Intel\nplughw:CARD=PCH,DEV=0\n    HDA Intel PCH\n    Hardware device";
        assert_eq!(ids(&alsa(listing).unwrap()), [("default", "default"), ("plughw:CARD=PCH,DEV=0", "HDA Intel PCH")]);
    }

    #[test]
    fn the_file_name_of_pw_record_stays_last() {
        assert_eq!(
            RECORDERS[1].arguments_for(Some("usb")),
            ["--target", "usb", "--raw", "--format=s16", "--rate=16000", "--channels=1", "-"]
        );
    }
}
