#[cfg(unix)]
use std::{
    fs::File,
    io::{self, Seek, Write},
};

pub const SAMPLES_PER_SECOND: u32 = 16_000;
pub const BYTES_PER_SECOND: u32 = SAMPLES_PER_SECOND * 2;

#[cfg(any(unix, test))]
const SECOND: usize = BYTES_PER_SECOND as usize;
#[cfg(any(unix, test))]
const LONGEST_PIECE: usize = 28 * SECOND;
#[cfg(any(unix, test))]
const SHORTEST_PIECE: usize = 18 * SECOND;
#[cfg(any(unix, test))]
const PAUSE: usize = SECOND / 5;

/// Small models lose their way after about 30 seconds, so a long recording is cut at its quietest pauses.
#[cfg(any(unix, test))]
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

#[cfg(any(unix, test))]
fn loudness(sound: &[u8]) -> u64 {
    sound.as_chunks().0.iter().map(|sample| u64::from(i16::from_le_bytes(*sample).unsigned_abs())).sum()
}

/// A file without a name, so nothing stays on the disk after a crash.
#[cfg(unix)]
pub fn wav_file(sound: &[u8]) -> io::Result<File> {
    let mut file = tempfile::tempfile()?;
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
