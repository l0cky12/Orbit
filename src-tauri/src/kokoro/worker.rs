mod compact;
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

use super::{Answer, Pack};

const MODE: &str = "--kokoro-worker";
const READY: u8 = 1;
const MAX_TEXT_BYTES: usize = 12_000;
const MAX_PCM_BYTES: usize = 32 * 1024 * 1024;
const WAIT: Duration = Duration::from_secs(60);

// Share the CPU with recognition and local chat. More threads can slow the smaller graphs down.
fn synthesis_threads(pack: Pack) -> usize {
    let limit = match pack {
        Pack::Northern | Pack::Pico | Pack::Kokoro => 6,
        Pack::Paradee | Pack::Supertonic => 4,
        _ => return 2,
    };
    std::thread::available_parallelism().map_or(2, |cpus| (cpus.get() / 2).clamp(1, limit))
}

pub struct Worker {
    pub(super) pack: Pack,
    child: Child,
    input: ChildStdin,
    output: ChildStdout,
}

impl Worker {
    pub async fn start(executable: &Path, folder: &Path, pack: Pack) -> Answer<Self> {
        let mut command = Command::new(executable);
        command.arg(MODE).arg(folder).arg(pack.id()).stdin(Stdio::piped()).stdout(Stdio::piped()).kill_on_drop(true);
        #[cfg(windows)]
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
        #[cfg(unix)]
        end_with_this_thread(command.as_std_mut());
        let mut child = command.spawn().map_err(|error| format!("Could not start the offline voice: {error}"))?;
        let input = child.stdin.take().expect("piped worker input");
        let mut output = child.stdout.take().expect("piped worker output");
        match timeout(WAIT, output.read_u8()).await {
            Ok(Ok(READY)) => Ok(Self { pack, child, input, output }),
            Ok(_) => Err("The offline voice could not load its local files. Try removing it and installing it again.".into()),
            Err(_) => Err("The offline voice took too long to start.".into()),
        }
    }

    // Windows keeps the model and DLL files locked until the process has exited.
    pub async fn stop(mut self) -> Answer {
        self.child.kill().await.map_err(|error| format!("Could not stop the offline voice: {error}"))
    }

    pub fn reuse(mut self) -> Option<Self> {
        self.child.try_wait().is_ok_and(|status| status.is_none()).then_some(self)
    }

    pub async fn speak(&mut self, text: &str, speaker: i32, speed: f32) -> Answer<Option<Vec<u8>>> {
        let exchange = async {
            self.input.write_u32_le(text.len() as u32).await?;
            self.input.write_i32_le(speaker).await?;
            self.input.write_f32_le(speed).await?;
            self.input.write_all(text.as_bytes()).await?;
            let size = self.output.read_u32_le().await? as usize;
            if size == 0 {
                return Ok(None);
            }
            if size > MAX_PCM_BYTES || !size.is_multiple_of(2) {
                return Err(io::Error::other("invalid PCM size"));
            }
            let mut samples = vec![0; size];
            self.output.read_exact(&mut samples).await?;
            Ok(Some(samples))
        };
        match timeout(WAIT, exchange).await {
            Ok(result) => result.map_err(|error| format!("The offline voice stopped speaking: {error}")),
            Err(_) => Err("The offline voice took too long to speak.".into()),
        }
    }
}

pub fn valid_speed(speed: f32) -> bool {
    (0.7..=1.5).contains(&speed)
}

pub fn speech_text(text: &str) -> Answer<&str> {
    let text = text.trim();
    if text.is_empty() || text.as_bytes().contains(&0) {
        return Err("Give the offline voice valid text to speak.".into());
    }
    if text.len() > MAX_TEXT_BYTES {
        return Err(format!("The offline voice can speak up to {MAX_TEXT_BYTES} bytes of text per request."));
    }
    Ok(text)
}

pub fn requested() -> bool {
    let mut args = env::args_os().skip(1);
    if args.next().as_deref() != Some(MODE.as_ref()) {
        return false;
    }
    let result = (|| {
        let folder = args.next().ok_or("The offline voice needs its local installation folder.")?;
        let pack = args.next().and_then(|id| id.into_string().ok()).ok_or("Missing offline voice pack.")?;
        let pack = <Pack as serde::Deserialize>::deserialize(serde::de::value::StringDeserializer::<serde::de::value::Error>::new(pack))
            .map_err(|error| error.to_string())?;
        run(Path::new(&folder), pack)
    })();
    if let Err(error) = result {
        eprintln!("skydocked: {error}");
        process::exit(1);
    }
    true
}

type Synthesize = dyn FnMut(&str, i32, f32) -> Option<Vec<u8>>;

fn run(folder: &Path, pack: Pack) -> Answer {
    let mut engine: Box<Synthesize> = match pack {
        Pack::Paradee | Pack::Pico => {
            let mut model = compact::Engine::load(folder, pack).map_err(|e| e.to_string())?;
            Box::new(move |text, speaker, speed| model.speak(text, speaker, speed))
        }
        _ => {
            let model = sherpa::Engine::load(folder, pack)?;
            Box::new(move |text, speaker, speed| model.speak(text, speaker, speed))
        }
    };
    let mut input = BufReader::new(io::stdin().lock());
    let mut output = BufWriter::new(io::stdout().lock());
    serve(&mut engine, &mut input, &mut output).map_err(|error| format!("The offline voice's audio pipe closed: {error}"))
}

fn serve(engine: &mut impl FnMut(&str, i32, f32) -> Option<Vec<u8>>, input: &mut impl Read, output: &mut impl Write) -> io::Result<()> {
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
        let mut speaker = [0; 4];
        let mut speed = [0; 4];
        input.read_exact(&mut speaker)?;
        input.read_exact(&mut speed)?;
        let speed = f32::from_le_bytes(speed);
        if !valid_speed(speed) {
            return Err(io::Error::other("invalid speed"));
        }
        let mut bytes = vec![0; size];
        input.read_exact(&mut bytes)?;
        let text = std::str::from_utf8(&bytes).map_err(io::Error::other)?;
        let pcm = engine(text, i32::from_le_bytes(speaker), speed).unwrap_or_default();
        output.write_all(&(pcm.len() as u32).to_le_bytes())?;
        output.write_all(&pcm)?;
        output.flush()?;
    }
}
