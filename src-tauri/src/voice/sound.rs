#[cfg(unix)]
use std::{
    fs::File,
    io::{self, Seek, Write},
};

pub const SAMPLES_PER_SECOND: u32 = 16_000;
pub const BYTES_PER_SECOND: u32 = SAMPLES_PER_SECOND * 2;

const SECOND: usize = BYTES_PER_SECOND as usize;
const LONGEST_PIECE: usize = 28 * SECOND;
const SHORTEST_PIECE: usize = 18 * SECOND;
const PAUSE: usize = SECOND / 5;

/// The RMS of 16-bit samples, from 0 to 1.
pub(super) fn rms(frame: &[u8]) -> f32 {
    let samples = frame.as_chunks::<2>().0;
    let squares: f64 = samples.iter().map(|sample| (f64::from(i16::from_le_bytes(*sample)) / 32768.0).powi(2)).sum();
    (squares / samples.len() as f64).sqrt() as f32
}

/// Small models lose their way after about 30 seconds, so a long recording is cut at its quietest pauses.
pub fn pieces(mut sound: &[u8]) -> Vec<&[u8]> {
    let mut pieces = vec![];
    while sound.len() > LONGEST_PIECE {
        let pauses = (SHORTEST_PIECE..=LONGEST_PIECE - PAUSE).step_by(PAUSE / 2);
        let quietest = pauses.min_by_key(|start| loudness(&sound[*start..*start + PAUSE])).expect("a piece has pauses");
        let (piece, rest) = sound.split_at(quietest + PAUSE / 2);
        pieces.push(piece);
        sound = rest;
    }
    pieces.push(sound);
    pieces
}

fn loudness(sound: &[u8]) -> u64 {
    sound.as_chunks().0.iter().map(|sample| u64::from(i16::from_le_bytes(*sample).unsigned_abs())).sum()
}

/// A file in memory, because the sound of a call must never reach the disk.
#[cfg(target_os = "linux")]
fn unnamed_file() -> io::Result<File> {
    Ok(rustix::fs::memfd_create("sound", rustix::fs::MemfdFlags::CLOEXEC)?.into())
}

/// A file without a name, so nothing stays on the disk after a crash.
#[cfg(all(unix, not(target_os = "linux")))]
fn unnamed_file() -> io::Result<File> {
    tempfile::tempfile()
}

#[cfg(unix)]
pub fn wav_file(sound: &[u8]) -> io::Result<File> {
    let mut file = unnamed_file()?;
    file.write_all(&wav_header(sound.len()))?;
    file.write_all(sound)?;
    file.rewind()?;
    Ok(file)
}

pub fn wav_header(sound_bytes: usize) -> [u8; 44] {
    let sound_bytes = u32::try_from(sound_bytes).expect("a recording has a length limit");
    let mut header = [0; 44];
    let fields: [&[u8]; 13] = [
        b"RIFF",
        &(sound_bytes + 36).to_le_bytes(),
        b"WAVE",
        b"fmt ",
        &16_u32.to_le_bytes(),
        &1_u16.to_le_bytes(),
        &1_u16.to_le_bytes(),
        &SAMPLES_PER_SECOND.to_le_bytes(),
        &BYTES_PER_SECOND.to_le_bytes(),
        &2_u16.to_le_bytes(),
        &16_u16.to_le_bytes(),
        b"data",
        &sound_bytes.to_le_bytes(),
    ];
    header.copy_from_slice(&fields.concat());
    header
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "linux")]
    #[test]
    fn the_sound_for_a_speech_program_is_in_memory_and_on_no_disk() {
        use std::os::fd::AsRawFd;
        let file = wav_file(&loud(1)).unwrap();
        let place = std::fs::read_link(format!("/proc/self/fd/{}", file.as_raw_fd())).unwrap();
        assert!(place.to_string_lossy().starts_with("/memfd:sound"), "{place:?}");
    }

    fn loud(seconds: usize) -> Vec<u8> {
        1000_i16.to_le_bytes().repeat(seconds * SECOND / 2)
    }

    #[test]
    fn a_short_recording_stays_whole() {
        assert_eq!(pieces(&loud(28)), [loud(28)]);
        assert_eq!(pieces(&[]), [[0_u8; 0]]);
    }

    #[test]
    fn a_long_recording_is_cut_in_its_pauses_and_loses_nothing() {
        let mut sound = loud(70);
        for pause in [22 * SECOND, 44 * SECOND] {
            sound[pause..pause + PAUSE].fill(0);
        }
        let cut = pieces(&sound);
        let middles = [22 * SECOND + PAUSE / 2, 22 * SECOND, 26 * SECOND - PAUSE / 2];
        assert_eq!(cut.iter().map(|piece| piece.len()).collect::<Vec<_>>(), middles);
        assert_eq!(cut.concat(), sound);
    }

    #[test]
    fn a_recording_without_a_pause_is_cut_too() {
        let sound = loud(300);
        let cut = pieces(&sound);
        assert!(cut.iter().all(|piece| piece.len() <= LONGEST_PIECE && piece.len() % 2 == 0));
        assert_eq!(cut.concat(), sound);
    }
}
