//! The speech programs that Orbit runs, and the models that they read.

use std::{
    ffi::OsString,
    fs::{self, File},
    io::{self, Read},
    os::fd::AsRawFd,
    path::Path,
    process::{self, Output, Stdio},
    thread,
};

use rustix::process::{Pid, Signal, kill_process_group};
use serde::Deserialize;
use serde_json::Value;
use tokio::process::{Child, Command};

use super::{
    Answer, child, complaint, plain,
    sound::{pieces, wav_file},
};

const WHISPER_MARK: &[u8; 4] = b"lmgg";
const MOST_THREADS: usize = 4;

/// A program that Orbit runs, and where the setup guide on the Voice page puts it.
pub struct Tool {
    pub name: &'static str,
    pub project: &'static str,
    pub place: &'static str,
}

pub const WHISPER: Tool = Tool { name: "whisper-cli", project: "whisper.cpp", place: "whisper.cpp/build/bin/whisper-cli" };
pub const SHERPA: Tool = Tool { name: "sherpa-onnx-offline", project: "sherpa-onnx", place: "sherpa-onnx/bin/sherpa-onnx-offline" };

/// The families that sherpa-onnx reads, each with files and options of its own.
#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Kind {
    Moonshine,
    Transducer,
    Canary,
    SenseVoice,
    NemoCtc,
    Whisper,
}

impl Kind {
    fn files(self) -> &'static [(&'static str, &'static str)] {
        match self {
            Self::Moonshine => &[
                ("moonshine-encoder", "encoder_model.ort"),
                ("moonshine-merged-decoder", "decoder_model_merged.ort"),
                ("tokens", "tokens.txt"),
            ],
            Self::Transducer => &[
                ("encoder", "encoder.int8.onnx"),
                ("decoder", "decoder.int8.onnx"),
                ("joiner", "joiner.int8.onnx"),
                ("tokens", "tokens.txt"),
            ],
            Self::Canary => &[("canary-encoder", "encoder.int8.onnx"), ("canary-decoder", "decoder.int8.onnx"), ("tokens", "tokens.txt")],
            Self::SenseVoice => &[("sense-voice-model", "model.int8.onnx"), ("tokens", "tokens.txt")],
            Self::NemoCtc => &[("nemo-ctc-model", "model.int8.onnx"), ("tokens", "tokens.txt")],
            Self::Whisper => {
                &[("whisper-encoder", "encoder.int8.onnx"), ("whisper-decoder", "decoder.int8.onnx"), ("tokens", "tokens.txt")]
            }
        }
    }

    fn options(self, language: &str) -> Vec<String> {
        match self {
            Self::Transducer => vec!["--model-type=nemo_transducer".into()],
            Self::Canary => vec![format!("--canary-src-lang={language}"), format!("--canary-tgt-lang={language}")],
            Self::SenseVoice => vec!["--sense-voice-use-itn=true".into()],
            Self::Moonshine | Self::NemoCtc | Self::Whisper => vec![],
        }
    }

    /// The options that name every file of the model. Some models put their own name before each file name.
    pub fn arguments(self, folder: &Path, language: &str) -> Answer<Vec<OsString>> {
        let names: Vec<_> = fs::read_dir(folder)
            .map_err(|error| unread(folder, &error))?
            .filter_map(|file| file.ok()?.file_name().into_string().ok())
            .collect();
        let mut arguments: Vec<OsString> = self.options(language).into_iter().map(Into::into).collect();
        for (option, file) in self.files() {
            let found = names.iter().find(|name| name.strip_suffix(file).is_some_and(|before| before.is_empty() || before.ends_with('-')));
            let path = folder.join(found.ok_or_else(|| format!("{} has no {file}", folder.display()))?);
            let mut argument = OsString::from(format!("--{option}="));
            argument.push(path);
            arguments.push(argument);
        }
        Ok(arguments)
    }
}

pub fn check_whisper_model(path: &Path) -> Answer {
    match is_whisper_model(path) {
        Ok(true) => Ok(()),
        Ok(false) => Err(format!("{} is not a whisper.cpp model", path.display())),
        Err(error) => Err(unread(path, &error)),
    }
}

/// Opening a named pipe would wait for a writer, so only a regular file is opened.
fn is_whisper_model(path: &Path) -> io::Result<bool> {
    if !fs::metadata(path)?.is_file() {
        return Ok(false);
    }
    let mut mark = Vec::new();
    File::open(path)?.take(WHISPER_MARK.len() as u64).read_to_end(&mut mark)?;
    Ok(mark == WHISPER_MARK)
}

fn unread(path: &Path, error: &io::Error) -> String {
    match error.kind() {
        io::ErrorKind::NotFound => format!("No model at {}", path.display()),
        _ => format!("{} cannot be read: {error}", path.display()),
    }
}

/// whisper-cli prints no text for `-f -`, and it cannot read a pipe through `/dev/stdin`, so stdin is a file.
pub async fn run_whisper(program: &Path, model: &Path, sound: &[u8]) -> Answer<String> {
    let mut command = child(program);
    command.arg("-m").arg(model).args(["-f", "/dev/stdin", "-np", "-l", "auto"]).stdin(wav_file(sound).map_err(plain)?);
    run(command).await
}

/// sherpa-onnx takes only file names, so it opens the unnamed files of this process.
pub async fn run_sherpa(program: &Path, model: Vec<OsString>, sound: &[u8]) -> Answer<String> {
    let clips = pieces(sound).into_iter().map(wav_file).collect::<io::Result<Vec<_>>>().map_err(plain)?;
    let threads = thread::available_parallelism().map_or(1, usize::from).min(MOST_THREADS);
    let mut command = child(program);
    command
        .args(["--print-args=false".into(), format!("--num-threads={threads}")])
        .args(model)
        .args(clips.iter().map(|clip| format!("/proc/{}/fd/{}", process::id(), clip.as_raw_fd())))
        .stdin(Stdio::null());
    let answers = run(command).await?;
    let texts: Vec<_> = answers.lines().filter_map(text_of).collect();
    if texts.len() == clips.len() { Ok(texts.join("\n")) } else { Err("The transcription gave no text for a part of the recording".into()) }
}

fn text_of(answer: &str) -> Option<String> {
    Some(serde_json::from_str::<Value>(answer).ok()?.get("text")?.as_str()?.to_owned())
}

/// A program can be a script that starts the real one, so its whole process group ends with it.
pub struct Group(Option<Pid>);

impl Group {
    /// The program must have been started with `process_group(0)`.
    pub fn of(program: &Child) -> Self {
        Self(program.id().and_then(|id| Pid::from_raw(id.cast_signed())))
    }
}

impl Drop for Group {
    fn drop(&mut self) {
        if let Some(group) = self.0 {
            let _ = kill_process_group(group, Signal::KILL);
        }
    }
}

async fn run(mut command: Command) -> Answer<String> {
    let running = command.process_group(0).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn();
    let running = running.map_err(|error| format!("{} could not start: {error}", command.as_std().get_program().display()))?;
    let mut group = Group::of(&running);
    let output: Output = running.wait_with_output().await.map_err(plain)?;
    group.0 = None;
    if !output.status.success() {
        return Err(format!("The transcription failed. {}", complaint(&output)));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}
