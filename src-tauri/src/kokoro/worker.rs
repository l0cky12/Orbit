mod sherpa;

use std::{
    env, io,
    io::{BufReader, BufWriter, Read, Write},
    path::Path,
    process::{self, Stdio},
    time::Duration,
};

use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::{Child, ChildStdin, ChildStdout, Command},
    time::timeout,
};

#[cfg(unix)]
use crate::agentd::end_with_this_thread;

use super::Answer;

const MODE: &str = "--kokoro-worker";
const READY: u8 = 1;
const MAX_TEXT_BYTES: usize = 12_000;
const MAX_PCM_BYTES: usize = 32 * 1024 * 1024;
const WAIT: Duration = Duration::from_secs(60);

pub struct Worker {
    child: Child,
    input: ChildStdin,
    output: ChildStdout,
}

impl Worker {
    pub async fn start(executable: &Path, folder: &Path) -> Answer<Self> {
        let mut command = Command::new(executable);
        command.arg(MODE).arg(folder).stdin(Stdio::piped()).stdout(Stdio::piped()).kill_on_drop(true);
        #[cfg(unix)]
        end_with_this_thread(command.as_std_mut());
        let mut child = command.spawn().map_err(|error| format!("Could not start Kokoro Heart: {error}"))?;
        let input = child.stdin.take().expect("piped worker input");
        let mut output = child.stdout.take().expect("piped worker output");
        match timeout(WAIT, output.read_u8()).await {
            Ok(Ok(READY)) => Ok(Self { child, input, output }),
            Ok(_) => Err("Kokoro Heart could not load its local files. Try removing it and installing it again.".into()),
            Err(_) => Err("Kokoro Heart took too long to start.".into()),
        }
    }

    pub fn reuse(mut self) -> Option<Self> {
        self.child.try_wait().is_ok_and(|status| status.is_none()).then_some(self)
    }

    pub async fn speak(&mut self, text: &str) -> Answer<Option<Vec<u8>>> {
        let exchange = async {
            self.input.write_u32_le(text.len() as u32).await?;
            self.input.write_all(text.as_bytes()).await?;
            let size = self.output.read_u32_le().await? as usize;
            if size == 0 {
                return Ok(None);
            }
            if size > MAX_PCM_BYTES || size % 2 != 0 {
                return Err(io::Error::other("invalid PCM size"));
            }
            let mut samples = vec![0; size];
            self.output.read_exact(&mut samples).await?;
            Ok(Some(samples))
        };
        match timeout(WAIT, exchange).await {
            Ok(result) => result.map_err(|error| format!("Kokoro Heart stopped speaking: {error}")),
            Err(_) => Err("Kokoro Heart took too long to speak.".into()),
        }
    }
}

pub fn speech_text(text: &str) -> Answer<&str> {
    let text = text.trim();
    if text.is_empty() || text.as_bytes().contains(&0) {
        return Err("Give Kokoro Heart valid text to speak.".into());
    }
    if text.len() > MAX_TEXT_BYTES {
        return Err(format!("Kokoro Heart can speak up to {MAX_TEXT_BYTES} bytes of text per request."));
    }
    Ok(text)
}

pub fn requested() -> bool {
    let mut args = env::args_os().skip(1);
    if args.next().as_deref() != Some(MODE.as_ref()) {
        return false;
    }
    let result = match (args.next(), args.next()) {
        (Some(folder), None) => run(Path::new(&folder)),
        _ => Err("Kokoro Heart needs its local installation folder.".into()),
    };
    if let Err(error) = result {
        eprintln!("orbit: {error}");
        process::exit(1);
    }
    true
}

fn run(folder: &Path) -> Answer {
    let engine = sherpa::Engine::load(folder)?;
    let mut input = BufReader::new(io::stdin().lock());
    let mut output = BufWriter::new(io::stdout().lock());
    serve(&engine, &mut input, &mut output).map_err(|error| format!("Kokoro Heart's audio pipe closed: {error}"))
}

fn serve(engine: &sherpa::Engine, input: &mut impl Read, output: &mut impl Write) -> io::Result<()> {
    output.write_all(&[READY])?;
    output.flush()?;
    loop {
        let mut size = [0; 4];
        if input.read(&mut size[..1])? == 0 {
            return Ok(());
        }
        input.read_exact(&mut size[1..])?;
        let size = u32::from_le_bytes(size) as usize;
        if !(1..=MAX_TEXT_BYTES).contains(&size) {
            return Err(io::Error::other("invalid text size"));
        }
        let mut bytes = vec![0; size];
        input.read_exact(&mut bytes)?;
        let text = std::str::from_utf8(&bytes).map_err(io::Error::other)?;
        let pcm = engine.speak(text).unwrap_or_default();
        output.write_all(&(pcm.len() as u32).to_le_bytes())?;
        output.write_all(&pcm)?;
        output.flush()?;
    }
}
