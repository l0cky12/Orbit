//! The microphones of this computer, and the programs that record them.

use std::{
    io,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};

use serde::Serialize;
use serde_json::Value;
use tokio::{io::AsyncReadExt, process::Child, task::JoinHandle, time::timeout};

use super::{Answer, child, complaint, no_recorder, on_path, plain, programs::Group, sound::BYTES_PER_SECOND};

const LONGEST_RECORDING: u64 = 6 * 60 * BYTES_PER_SECOND as u64;
const FIRST_SOUND_WITHIN: Duration = Duration::from_secs(5);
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
    read: fn(&str) -> Vec<Microphone>,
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

    /// The system's own choice comes first. A computer that cannot list its microphones still records with that choice.
    pub async fn microphones(&self, search: &[PathBuf]) -> Vec<Microphone> {
        let Some(lister) = on_path(search, self.lister) else { return vec![] };
        let mut found = (self.read)(&output_of(&lister, self.list).await);
        if self.lister == "pactl" {
            let chosen = output_of(&lister, &["get-default-source"]).await;
            found.sort_by_key(|microphone| microphone.id != chosen.trim());
        }
        found
    }
}

async fn output_of(program: &Path, arguments: &[&str]) -> String {
    let mut command = child(program);
    let output = timeout(LISTS_WITHIN, command.args(arguments).stdin(Stdio::null()).output()).await;
    output.ok().and_then(Result::ok).map(|output| String::from_utf8_lossy(&output.stdout).into_owned()).unwrap_or_default()
}

fn items(json: &str) -> Vec<Value> {
    serde_json::from_str(json).unwrap_or_default()
}

fn text<'a>(value: &'a Value, path: &str) -> Option<&'a str> {
    value.pointer(path)?.as_str().filter(|text| !text.is_empty())
}

/// A monitor records what the computer plays, so it is not a microphone.
fn pulse(json: &str) -> Vec<Microphone> {
    let microphone = |source: &Value| {
        let id = text(source, "/name").filter(|id| !id.ends_with(".monitor"))?;
        Some(Microphone { id: id.into(), name: text(source, "/description").unwrap_or(id).into() })
    };
    items(json).iter().filter_map(microphone).collect()
}

fn pipewire(json: &str) -> Vec<Microphone> {
    let objects = items(json);
    let chosen = objects.iter().find_map(|object| {
        let settings = object.pointer("/metadata")?.as_array()?;
        settings
            .iter()
            .find(|setting| text(setting, "/key") == Some("default.audio.source"))
            .and_then(|setting| text(setting, "/value/name"))
    });
    let microphone = |object: &Value| {
        let property = |name: &str| object.pointer("/info/props")?.get(name)?.as_str();
        let id = property("node.name").filter(|_| property("media.class") == Some("Audio/Source"))?;
        Some(Microphone { id: id.into(), name: property("node.description").unwrap_or(id).into() })
    };
    let mut found: Vec<_> = objects.iter().filter_map(microphone).collect();
    found.sort_by_key(|microphone| Some(microphone.id.as_str()) != chosen);
    found
}

/// arecord writes the name of a device at the start of a line, and what it is on the indented lines below.
fn alsa(listing: &str) -> Vec<Microphone> {
    let mut lines = listing.lines().peekable();
    let mut found = vec![];
    while let Some(id) = lines.next() {
        let name = lines.next_if(|line| line.starts_with(' ')).map(str::trim);
        if id == "default" || id.starts_with("plughw:") {
            found.push(Microphone { id: id.into(), name: name.unwrap_or(id).into() });
        }
    }
    found
}

pub fn recorders(search: &[PathBuf]) -> impl Iterator<Item = (Recorder, PathBuf)> {
    RECORDERS.into_iter().filter_map(|recorder| Some((recorder, on_path(search, recorder.name)?)))
}

/// Tries the connected ones of the wanted microphones in their order, and then the system's own choice.
pub async fn open_microphone(search: &[PathBuf], wanted: &[String]) -> Answer<Recording> {
    let mut trouble = None;
    for (recorder, program) in recorders(search) {
        let connected = if wanted.is_empty() { vec![] } else { recorder.microphones(search).await };
        let wanted = wanted.iter().filter(|id| connected.iter().any(|microphone| microphone.id == **id));
        for microphone in wanted.map(|id| Some(id.as_str())).chain([None]) {
            match Recording::open(&program, &recorder.arguments_for(microphone)).await {
                Ok(recording) => return Ok(recording),
                Err(reason) => trouble.get_or_insert(format!("The microphone could not be opened. {}: {reason}", recorder.name)),
            };
        }
    }
    Err(trouble.unwrap_or_else(no_recorder))
}

pub struct Recording {
    recorder: Child,
    group: Group,
    sound: JoinHandle<io::Result<Vec<u8>>>,
}

impl Recording {
    async fn open(program: &Path, arguments: &[String]) -> Answer<Self> {
        let mut command = child(program);
        command.args(arguments).process_group(0).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut recorder = command.spawn().map_err(plain)?;
        let group = Group::of(&recorder);
        let mut stdout = recorder.stdout.take().expect("stdout is piped");
        let mut sound = Vec::new();
        let opening = async {
            if stdout.read_buf(&mut sound).await.map_err(plain)? > 0 {
                return Ok(recorder);
            }
            Err(complaint(&recorder.wait_with_output().await.map_err(plain)?))
        };
        let recorder = timeout(FIRST_SOUND_WITHIN, opening).await.map_err(|_| "no sound arrived")??;
        let sound = tokio::spawn(async move {
            stdout.take(LONGEST_RECORDING).read_to_end(&mut sound).await?;
            Ok(sound)
        });
        Ok(Self { recorder, group, sound })
    }

    pub async fn stop(self) -> Answer<Vec<u8>> {
        let Self { recorder, group, sound } = self;
        let ended_early = sound.is_finished();
        drop(group);
        let closing = async { Ok((recorder.wait_with_output().await.map_err(plain)?, sound.await.map_err(plain)?.map_err(plain)?)) };
        let closed: Answer<_> = timeout(RECORDER_CLOSES_WITHIN, closing).await.map_err(|_| "The microphone did not close")?;
        let (output, mut sound) = closed?;
        if ended_early && (sound.len() as u64) < LONGEST_RECORDING {
            return Err(format!("The microphone stopped during the dictation. {}", complaint(&output)));
        }
        sound.truncate(sound.len() / 2 * 2);
        Ok(sound)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ids(found: &[Microphone]) -> Vec<(&str, &str)> {
        found.iter().map(|microphone| (microphone.id.as_str(), microphone.name.as_str())).collect()
    }

    #[test]
    fn pulse_lists_microphones_without_monitors() {
        let json = r#"[{"name":"out.monitor","description":"Monitor of Speakers"},{"name":"usb","description":"Yeti"},{"name":"bare","description":""}]"#;
        assert_eq!(ids(&pulse(json)), [("usb", "Yeti"), ("bare", "bare")]);
        assert_eq!(pulse("Failure: no such option"), []);
    }

    #[test]
    fn pipewire_puts_the_chosen_microphone_first() {
        let json = r#"[
            {"info":{"props":{"media.class":"Audio/Source","node.name":"built-in","node.description":"Built-in"}}},
            {"info":{"props":{"media.class":"Audio/Sink","node.name":"speakers"}}},
            {"info":{"props":{"media.class":"Audio/Source","node.name":"usb"}}},
            {"metadata":[{"key":"default.audio.source","value":{"name":"usb"}}]}]"#;
        assert_eq!(ids(&pipewire(json)), [("usb", "usb"), ("built-in", "Built-in")]);
    }

    #[test]
    fn alsa_lists_the_default_and_the_plug_devices() {
        let listing = "null\n    Discard all samples\ndefault\nhw:CARD=PCH,DEV=0\n    HDA Intel\nplughw:CARD=PCH,DEV=0\n    HDA Intel PCH\n    Hardware device";
        assert_eq!(ids(&alsa(listing)), [("default", "default"), ("plughw:CARD=PCH,DEV=0", "HDA Intel PCH")]);
    }

    #[test]
    fn the_file_name_of_pw_record_stays_last() {
        assert_eq!(
            RECORDERS[1].arguments_for(Some("usb")),
            ["--target", "usb", "--raw", "--format=s16", "--rate=16000", "--channels=1", "-"]
        );
    }
}
