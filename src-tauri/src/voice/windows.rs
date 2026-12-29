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
use sonora::{AudioProcessing, Config, StreamConfig as Format, config::EchoCanceller};
use std::{
    collections::VecDeque,
    path::PathBuf,
    sync::{Arc, Mutex, PoisonError},
    time::Duration,
};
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

const FORMAT: StreamConfig = StreamConfig { channels: 1, sample_rate: SAMPLES_PER_SECOND, buffer_size: BufferSize::Default };

/// What the speakers play, on its way to the canceller. Windows sends nothing while they are silent.
#[derive(Clone, Default)]
struct Played(Arc<Mutex<VecDeque<i16>>>);

impl Played {
    /// More than this is left over from a microphone that stood still.
    const MOST: usize = SAMPLES_PER_SECOND as usize / 5;

    fn queue(&self) -> std::sync::MutexGuard<'_, VecDeque<i16>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn push(&self, samples: &[i16]) {
        let mut queue = self.queue();
        queue.extend(samples);
        let excess = queue.len().saturating_sub(Self::MOST);
        queue.drain(..excess);
    }

    /// The sound that belongs to the next `count` samples of the microphone.
    fn take(&self, count: usize) -> Vec<i16> {
        let mut queue = self.queue();
        let ready = queue.len().min(count);
        let mut samples: Vec<_> = queue.drain(..ready).collect();
        samples.resize(count, 0);
        samples
    }
}

pub(super) struct Packet {
    pub heard: Vec<i16>,
    pub played: Vec<i16>,
}

/// Removes the voice of the Bot from the microphone.
pub(super) struct Canceller {
    audio: AudioProcessing,
    waiting: Packet,
}

impl Canceller {
    const FRAME: usize = SAMPLES_PER_SECOND as usize / 100;

    pub fn new() -> Self {
        let format = Format::new(SAMPLES_PER_SECOND, 1);
        // The canceller expects the echo as loud as the speakers until it has learned the room. A guess of 12 dB more
        // costs no interruption, and lets fewer first words through.
        let mut tuning = sonora::config::EchoCanceller3Config::default();
        tuning.render_levels.render_power_gain_db = 12.0;
        let config = Config { echo_canceller: Some(EchoCanceller::default()), ..Config::default() };
        let audio =
            AudioProcessing::builder().config(config).echo_canceller3_config(tuning).capture_config(format).render_config(format).build();
        Self { audio, waiting: Packet { heard: vec![], played: vec![] } }
    }

    /// Gives whole frames. The rest waits for the next packet.
    pub fn clean(&mut self, packet: Packet) -> Answer<Vec<i16>> {
        self.waiting.heard.extend(packet.heard);
        self.waiting.played.extend(packet.played);
        let whole = self.waiting.heard.len() / Self::FRAME * Self::FRAME;
        let mut clean = vec![0; whole];
        let mut unused = [0; Self::FRAME];
        let frames = self.waiting.heard[..whole].chunks_exact(Self::FRAME).zip(self.waiting.played.chunks_exact(Self::FRAME));
        for ((heard, played), clean) in frames.zip(clean.chunks_exact_mut(Self::FRAME)) {
            self.audio.process_render_i16(played, &mut unused).map_err(|error| format!("{error:?}"))?;
            self.audio.set_stream_delay_ms(0).map_err(|error| format!("{error:?}"))?;
            self.audio.process_capture_i16(heard, clean).map_err(|error| format!("{error:?}"))?;
        }
        self.waiting.heard.drain(..whole);
        self.waiting.played.drain(..whole);
        Ok(clean)
    }
}

struct Speakers {
    id: Option<String>,
    stream: Stream,
    played: Played,
}

impl Speakers {
    /// Records what every app plays, so that all of it can be cancelled.
    fn open() -> Option<Self> {
        let device = cpal::default_host().default_output_device()?;
        let id = device.id().ok().map(|id| id.to_string());
        let played = Played::default();
        let queue = played.clone();
        let stream = device.build_input_stream(&FORMAT, move |samples: &[i16], _| queue.push(samples), |_| {}, None).ok()?;
        Some(Self { id, stream, played })
    }
}

/// Opening a microphone can take seconds. So an open one can wait for a call, and only `wake` starts to record.
pub(super) struct Input {
    id: String,
    stream: Stream,
    speakers: Option<(Speakers, Canceller)>,
    packets: mpsc::Receiver<Answer<Packet>>,
    packet: Vec<u8>,
    offset: usize,
}

impl Input {
    fn open(id: String, device: &Device, echo_cancel: bool) -> Answer<Self> {
        // Never block the audio callback or queue seconds of stale speech when the consumer falls behind.
        let (send, packets) = mpsc::channel(32);
        let errors = send.clone();
        let speakers = if echo_cancel { Speakers::open() } else { None };
        let played = speakers.as_ref().map(|speakers| speakers.played.clone());
        let stream = device
            .build_input_stream(
                &FORMAT,
                move |samples: &[i16], _| {
                    if !samples.is_empty() {
                        let played = played.as_ref().map_or_else(Vec::new, |played| played.take(samples.len()));
                        let _ = send.try_send(Ok(Packet { heard: samples.to_vec(), played }));
                    }
                },
                move |error| {
                    let _ = errors.try_send(Err(format!("The microphone stopped. {error}")));
                },
                None,
            )
            .map_err(plain)?;
        Ok(Self { id, stream, speakers: speakers.map(|speakers| (speakers, Canceller::new())), packets, packet: Vec::new(), offset: 0 })
    }

    /// Forgets what is left of the last call, and fails when the device was lost in the meantime.
    pub(super) fn wake(&mut self) -> Answer {
        while let Ok(packet) = self.packets.try_recv() {
            packet?;
        }
        (self.packet, self.offset) = (Vec::new(), 0);
        if let Some((speakers, _)) = &self.speakers {
            speakers.played.queue().clear();
            speakers.stream.play().map_err(plain)?;
        }
        self.stream.play().map_err(plain)
    }

    /// Stops the recording and keeps the device open for the next call.
    pub(super) fn rest(self) -> Option<Self> {
        self.stream.pause().ok()?;
        if let Some((speakers, _)) = &self.speakers {
            speakers.stream.pause().ok()?;
        }
        Some(self)
    }

    /// Whether a new call would open the same devices.
    pub(super) async fn is_current(&mut self, wanted: &[String]) -> bool {
        while let Ok(packet) = self.packets.try_recv() {
            if packet.is_err() {
                return false;
            }
        }
        let wanted = wanted.to_vec();
        let now = spawn_blocking(move || {
            let speakers = cpal::default_host().default_output_device().and_then(|device| device.id().ok()).map(|id| id.to_string());
            (devices(&wanted).ok().and_then(|inputs| Some(inputs.into_iter().next()?.0.id)), speakers)
        });
        let speakers = self.speakers.as_ref().and_then(|(speakers, _)| speakers.id.clone());
        now.await.is_ok_and(|now| now == (Some(self.id.clone()), speakers))
    }

    pub(super) async fn hears_within(&mut self, limit: Duration) -> bool {
        timeout(limit, self.receive()).await.is_ok_and(|heard| heard.is_ok())
    }

    async fn receive(&mut self) -> Answer {
        let packet = timeout(WAIT, self.packets.recv())
            .await
            .map_err(|_| "No audio is arriving from the microphone")?
            .ok_or("The microphone disconnected")??;
        let samples = match &mut self.speakers {
            Some((_, canceller)) => canceller.clean(packet)?,
            None => packet.heard,
        };
        self.packet = samples.iter().flat_map(|sample| sample.to_le_bytes()).collect();
        self.offset = 0;
        Ok(())
    }

    pub(super) fn echo_cancelled(&self) -> bool {
        self.speakers.is_some()
    }

    pub(super) async fn read(&mut self, bytes: &mut [u8]) -> Answer<usize> {
        while self.offset == self.packet.len() {
            self.receive().await?;
        }
        let count = bytes.len().min(self.packet.len() - self.offset);
        bytes[..count].copy_from_slice(&self.packet[self.offset..self.offset + count]);
        self.offset += count;
        Ok(count)
    }
}

/// Opens the microphone that a call would use, and does not record.
pub(super) async fn prepare_input(_: &[PathBuf], wanted: &[String]) -> Option<Input> {
    let wanted = wanted.to_vec();
    let open = move || {
        let (mic, device) = devices(&wanted).ok()?.into_iter().next()?;
        Input::open(mic.id, &device, true).ok()
    };
    spawn_blocking(open).await.ok()?
}

pub(super) async fn open_input(_: &[PathBuf], wanted: &[String], echo_cancel: bool) -> Answer<Input> {
    let wanted = wanted.to_vec();
    let inputs = spawn_blocking(move || devices(&wanted)).await.map_err(plain)??;
    let mut last = "No microphone is connected".to_string();
    for (mic, device) in inputs {
        let open = async {
            let mut input = spawn_blocking(move || Input::open(mic.id, &device, echo_cancel)).await.map_err(plain)??;
            input.wake()?;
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
