use std::{
    ffi::OsString,
    io,
    os::fd::AsRawFd,
    path::Path,
    process::{self, Output, Stdio},
    thread,
};

use rustix::process::{Pid, Signal, kill_process_group};
use serde_json::Value;
use tokio::process::{Child, Command};

use crate::voice::{
    Answer, child, complaint, plain,
    sound::{pieces, wav_file},
};

const MOST_THREADS: usize = 4;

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
