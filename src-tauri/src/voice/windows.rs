//! Windows shared-mode capture. WASAPI converts the input device's mix format to 16 kHz mono.
use super::{
    Answer, plain,
    sound::{BYTES_PER_SECOND, SAMPLES_PER_SECOND},
};
use cpal::{
    BufferSize, Device, Stream, StreamConfig,
    traits::{DeviceTrait, HostTrait, StreamTrait},
};
use serde::Serialize;
use std::{path::PathBuf, time::Duration};
use tokio::{
    sync::mpsc,
    task::{JoinHandle, spawn_blocking},
    time::timeout,
};

const WAIT: Duration = Duration::from_secs(5);
const LIMIT: usize = 6 * 60 * BYTES_PER_SECOND as usize;
pub type Levels = Box<dyn FnMut(f32) + Send>;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Microphone {
    pub id: String,
    pub name: String,
}

fn devices(wanted: &[String]) -> Answer<Vec<(Microphone, Device)>> {
    let host = cpal::default_host();
    let default = host.default_input_device().and_then(|device| device.id().ok()).map(|id| id.to_string());
    let mut inputs: Vec<_> = host
        .input_devices()
        .map_err(plain)?
        .filter_map(|device| {
            let id = device.id().ok()?.to_string();
            let name = device.description().map(|d| d.name().to_owned()).unwrap_or_else(|_| id.clone());
            Some((Microphone { id, name }, device))
        })
        .collect();
    inputs.sort_by_key(|(mic, _)| (wanted.iter().position(|id| id == &mic.id).unwrap_or(wanted.len()), Some(&mic.id) != default.as_ref()));
    Ok(inputs)
}

pub(super) async fn list(_: &[PathBuf]) -> Answer<Vec<Microphone>> {
    let inputs = spawn_blocking(|| devices(&[])).await.map_err(plain)??;
    Ok(inputs.into_iter().map(|(info, _)| info).collect())
}

pub(super) struct Input {
    _stream: Stream,
    packets: mpsc::Receiver<Answer<Vec<u8>>>,
    packet: Vec<u8>,
    offset: usize,
}

impl Input {
    fn start(device: Device) -> Answer<Self> {
        let config = StreamConfig { channels: 1, sample_rate: SAMPLES_PER_SECOND, buffer_size: BufferSize::Default };
        // Never block the audio callback or queue seconds of stale speech when the consumer falls behind.
        let (send, packets) = mpsc::channel(32);
        let errors = send.clone();
        let stream = device
            .build_input_stream(
                &config,
                move |samples: &[i16], _| {
                    if !samples.is_empty() {
                        let _ = send.try_send(Ok(samples.iter().flat_map(|s| s.to_le_bytes()).collect()));
                    }
                },
                move |error| {
                    let _ = errors.try_send(Err(format!("The microphone stopped. {error}")));
                },
                None,
            )
            .map_err(plain)?;
        stream.play().map_err(plain)?;
        Ok(Self { _stream: stream, packets, packet: Vec::new(), offset: 0 })
    }

    async fn receive(&mut self) -> Answer {
        self.packet = timeout(WAIT, self.packets.recv())
            .await
            .map_err(|_| "No audio is arriving from the microphone")?
            .ok_or("The microphone disconnected")??;
        self.offset = 0;
        Ok(())
    }

    pub(super) fn echo_cancelled(&self) -> bool {
        false
    }

    pub(super) async fn read(&mut self, bytes: &mut [u8]) -> Answer<usize> {
        if self.offset == self.packet.len() {
            self.receive().await?;
        }
        let count = bytes.len().min(self.packet.len() - self.offset);
        bytes[..count].copy_from_slice(&self.packet[self.offset..self.offset + count]);
        self.offset += count;
        Ok(count)
    }
}

pub(super) async fn open_input(_: &[PathBuf], wanted: &[String], _: bool) -> Answer<Input> {
    let wanted = wanted.to_vec();
    let inputs = spawn_blocking(move || devices(&wanted)).await.map_err(plain)??;
    let mut last = "No microphone is connected".to_string();
    for (mic, device) in inputs {
        let open = async {
            let mut input = spawn_blocking(move || Input::start(device)).await.map_err(plain)??;
            input.receive().await?;
            Ok::<_, String>(input)
        };
        match open.await {
            Ok(input) => return Ok(input),
            Err(err) => last = format!("Could not open {}. Check microphone access for desktop apps in Windows Settings. {err}", mic.name),
        }
    }
    Err(last)
}

pub struct Recording {
    finish: tokio::sync::oneshot::Sender<()>,
    sound: JoinHandle<Answer<Vec<u8>>>,
}

pub async fn open_microphone(search: &[PathBuf], wanted: &[String], mut levels: Option<Levels>) -> Answer<Recording> {
    let mut input = open_input(search, wanted, false).await?;
    let (finish, mut stop) = tokio::sync::oneshot::channel();
    let sound = tokio::spawn(async move {
        let mut sound = Vec::new();
        let mut measured = 0;
        const FRAME: usize = BYTES_PER_SECOND as usize / 20;
        loop {
            sound.extend_from_slice(&input.packet);
            if let Some(level) = levels.as_mut() {
                for frame in sound[measured..].chunks_exact(FRAME) {
                    let square =
                        frame.as_chunks::<2>().0.iter().map(|s| (f64::from(i16::from_le_bytes(*s)) / 32768.0).powi(2)).sum::<f64>();
                    level((square / (FRAME / 2) as f64).sqrt() as f32);
                    measured += FRAME;
                }
            }
            if sound.len() >= LIMIT {
                sound.truncate(LIMIT);
                break;
            }
            tokio::select! {
                biased;
                _ = &mut stop => break,
                packet = input.receive() => packet?,
            }
        }
        Ok(sound)
    });
    Ok(Recording { finish, sound })
}

impl Recording {
    pub async fn stop(self) -> Answer<Vec<u8>> {
        let _ = self.finish.send(());
        self.sound.await.map_err(plain)?
    }
}
