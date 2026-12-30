//! The speech programs that Skydocked runs, and the models that they read.

use std::{
    ffi::OsString,
    fs::{self, File},
    io::{self, Read},
    path::Path,
};

use super::Answer;
use serde::Deserialize;

const WHISPER_MARK: &[u8; 4] = b"lmgg";

/// A program that Skydocked runs, and its place in the models folder.
pub struct Tool {
    pub name: &'static str,
    pub place: &'static str,
}

pub const WHISPER: Tool = Tool { name: "whisper-cli", place: "whisper.cpp/build/bin/whisper-cli" };
#[cfg(windows)]
pub const SHERPA: Tool = Tool { name: "sherpa-onnx-c-api.dll", place: "sherpa-onnx/lib/sherpa-onnx-c-api.dll" };
#[cfg(unix)]
pub const SHERPA: Tool = Tool { name: "sherpa-onnx-offline", place: "sherpa-onnx/bin/sherpa-onnx-offline" };

/// The families that sherpa-onnx reads, each with files and options of its own.
#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Kind {
    Moonshine,
    Transducer,
    Canary,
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
            Self::Whisper => {
                &[("whisper-encoder", "encoder.int8.onnx"), ("whisper-decoder", "decoder.int8.onnx"), ("tokens", "tokens.txt")]
            }
        }
    }

    fn options(self, language: &str) -> Vec<String> {
        match self {
            Self::Transducer => vec!["--model-type=nemo_transducer".into()],
            Self::Canary => vec![format!("--canary-src-lang={language}"), format!("--canary-tgt-lang={language}")],
            Self::Moonshine | Self::Whisper => vec![],
        }
    }

    /// The options that name every file of the model. Some models put their own name before each file name.
    pub fn arguments<'a>(self, folder: &Path, names: impl Iterator<Item = &'a String> + Clone, language: &str) -> Answer<Vec<OsString>> {
        let mut arguments: Vec<OsString> = self.options(language).into_iter().map(Into::into).collect();
        for (option, file) in self.files() {
            let found = names.clone().find(|name| name.strip_suffix(file).is_some_and(|before| before.is_empty() || before.ends_with('-')));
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

#[cfg(windows)]
pub async fn run_whisper(_: &Path, _: &Path, _: &[u8]) -> Answer<String> {
    Err("Custom whisper-cli programs are unavailable on Windows. Choose a downloaded model.".into())
}

#[cfg(windows)]
pub async fn run_sherpa(program: &Path, options: Vec<OsString>, sound: &[u8]) -> Answer<String> {
    let worker = super::Resident::load(program, &options).await?;
    let mut text = Vec::new();
    for piece in super::sound::pieces(sound) {
        text.push(worker.hear(piece).await?);
    }
    Ok(text.join(" "))
}

#[cfg(unix)]
pub use unix::{Group, run_sherpa, run_whisper};

#[cfg(unix)]
mod unix;
