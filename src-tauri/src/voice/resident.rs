//! A recognizer that stays loaded during a call or dictation. A new process for each sentence spends most of its time on loading the model.

use std::{
    env,
    ffi::OsString,
    io::{self, BufReader, BufWriter, Read, Write},
    path::{Path, PathBuf},
    process::{self, Stdio},
    time::Duration,
};

use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::{Child, ChildStdin, ChildStdout},
    sync::{mpsc, oneshot},
    task::JoinHandle,
    time::timeout,
};

use super::{Answer, child, plain};

#[cfg(unix)]
mod library;

const MODE: &str = "--recognizer-worker";
const READY: u8 = 1;
const LOADS_WITHIN: Duration = Duration::from_secs(60);
const HEARS_WITHIN: Duration = Duration::from_secs(60);
const MAX_SOUND_BYTES: usize = 64 * 1024 * 1024;
const MAX_TEXT_BYTES: usize = 1024 * 1024;

type Request = (Vec<u8>, oneshot::Sender<Answer<String>>);

pub struct Resident {
    send: mpsc::Sender<Request>,
    task: JoinHandle<()>,
}

impl Drop for Resident {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl Resident {
    /// Loads the model with the options that the sherpa-onnx program takes. The library is the one that came with that program.
    pub async fn load(program: &Path, options: &[OsString]) -> Answer<Self> {
        let library = library_of(program).ok_or("The speech library is not next to its program")?;
        let mut command = child(&env::current_exe().map_err(plain)?);
        command.arg(MODE).arg(library).args(options).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        Self::start(command.spawn().map_err(plain)?).await
    }

    async fn start(child: Child) -> Answer<Self> {
        let mut worker = Worker::start(child).await?;
        let (send, mut requests) = mpsc::channel::<Request>(4);
        let task = tokio::spawn(async move {
            while let Some((sound, answer)) = requests.recv().await {
                // A call can drop a request at any time. The exchange still ends, so the pipe stays in step.
                if answer.is_closed() {
                    continue;
                }
                let text = worker.hear(&sound).await;
                let broken = text.is_err();
                let _ = answer.send(text);
                if broken {
                    break;
                }
            }
        });
        Ok(Self { send, task })
    }

    #[cfg(test)]
    pub(super) fn counting_bytes() -> Self {
        let (send, mut requests) = mpsc::channel::<Request>(4);
        let task = tokio::spawn(async move {
            while let Some((sound, answer)) = requests.recv().await {
                let _ = answer.send(Ok(sound.len().to_string()));
            }
        });
        Self { send, task }
    }

    pub fn is_closed(&self) -> bool {
        self.send.is_closed()
    }

    pub async fn hear(&self, sound: &[u8]) -> Answer<String> {
        #[cfg(unix)]
        let pieces = super::sound::pieces(sound);
        #[cfg(windows)]
        let pieces = [sound];
        let mut words = Vec::with_capacity(pieces.len());
        for piece in pieces {
            let (answer, text) = oneshot::channel();
            self.send.send((piece.to_vec(), answer)).await.map_err(|_| ended())?;
            words.push(text.await.map_err(|_| ended())??);
        }
        Ok(words.join("\n"))
    }
}

fn ended() -> String {
    "The speech recognizer stopped".into()
}

fn library_of(program: &Path) -> Option<PathBuf> {
    let library = fs_path(program)?.parent()?.parent()?.join("lib/libsherpa-onnx-c-api.so");
    library.is_file().then_some(library)
}

fn fs_path(program: &Path) -> Option<PathBuf> {
    std::fs::canonicalize(program).ok()
}

struct Worker {
    _child: Child,
    input: ChildStdin,
    output: ChildStdout,
}

impl Worker {
    async fn start(mut child: Child) -> Answer<Self> {
        let input = child.stdin.take().expect("piped worker input");
        let mut output = child.stdout.take().expect("piped worker output");
        match timeout(LOADS_WITHIN, output.read_u8()).await {
            Ok(Ok(READY)) => Ok(Self { _child: child, input, output }),
            _ => Err("The speech recognizer could not load its model".into()),
        }
    }

    async fn hear(&mut self, sound: &[u8]) -> Answer<String> {
        let exchange = async {
            self.input.write_u32_le(sound.len() as u32).await?;
            self.input.write_all(sound).await?;
            let size = self.output.read_u32_le().await? as usize;
            if size > MAX_TEXT_BYTES {
                return Err(io::Error::other("invalid text size"));
            }
            let mut text = vec![0; size];
            self.output.read_exact(&mut text).await?;
            String::from_utf8(text).map_err(io::Error::other)
        };
        timeout(HEARS_WITHIN, exchange).await.map_err(|_| ended())?.map_err(|_| ended())
    }
}

pub(crate) fn requested() -> bool {
    let mut arguments = env::args_os().skip(1);
    if arguments.next().as_deref() != Some(MODE.as_ref()) {
        return false;
    }
    let library = arguments.next().map(PathBuf::from).unwrap_or_default();
    if let Err(error) = run(&library, &arguments.collect::<Vec<_>>()) {
        eprintln!("orbit: {error}");
        process::exit(1);
    }
    true
}

#[cfg(windows)]
fn run(_: &Path, _: &[OsString]) -> Answer {
    Err(super::no_recorder())
}

#[cfg(unix)]
fn run(library: &Path, options: &[OsString]) -> Answer {
    let engine = library::Engine::load(library, options)?;
    serve(&|sound| engine.hear(sound), &mut BufReader::new(io::stdin().lock()), &mut BufWriter::new(io::stdout().lock())).map_err(plain)
}

#[cfg_attr(windows, allow(dead_code))]
fn serve(hear: &dyn Fn(&[u8]) -> Answer<String>, input: &mut impl Read, output: &mut impl Write) -> io::Result<()> {
    output.write_all(&[READY])?;
    output.flush()?;
    loop {
        let mut size = [0; 4];
        if input.read(&mut size[..1])? == 0 {
            return Ok(());
        }
        input.read_exact(&mut size[1..])?;
        let size = u32::from_le_bytes(size) as usize;
        if size > MAX_SOUND_BYTES || !size.is_multiple_of(2) {
            return Err(io::Error::other("invalid sound size"));
        }
        let mut sound = vec![0; size];
        input.read_exact(&mut sound)?;
        // A failed recognition must close the pipe without writing a zero-length (silence) frame.
        let text = hear(&sound).map_err(io::Error::other)?;
        output.write_all(&(text.len() as u32).to_le_bytes())?;
        output.write_all(text.as_bytes())?;
        output.flush()?;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_recording_gets_its_own_answer() {
        let mut input = vec![];
        for sound in [&[0_u8; 4][..], &[0; 8]] {
            input.extend((sound.len() as u32).to_le_bytes());
            input.extend(sound);
        }
        let mut output = vec![];
        serve(&|sound| Ok(format!("{} bytes", sound.len())), &mut input.as_slice(), &mut output).unwrap();
        assert_eq!(output, [&[READY][..], &[7, 0, 0, 0], b"4 bytes", &[7, 0, 0, 0], b"8 bytes"].concat());
    }

    #[tokio::test]
    async fn a_program_without_its_library_is_refused_before_anything_starts() {
        let folder = tempfile::tempdir().unwrap();
        let program = folder.path().join("sherpa-onnx-offline");
        std::fs::write(&program, "").unwrap();
        assert!(Resident::load(&program, &[]).await.is_err());
    }
}
