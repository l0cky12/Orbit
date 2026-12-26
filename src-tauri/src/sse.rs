use std::time::Duration;

use reqwest::Response;
use tokio::time::timeout;

pub const RETRY: Duration = Duration::from_millis(500);
const SILENT_FOR: Duration = Duration::from_secs(45);

/// Gives the events of each network chunk, until the stream ends or is silent for too long.
pub async fn read_stream(mut answer: Response, mut receive: impl FnMut(Vec<String>)) {
    let mut parser = Parser::default();
    while let Ok(Some(chunk)) = timeout(SILENT_FOR, answer.chunk()).await.unwrap_or(Ok(None)) {
        receive(parser.feed(&chunk));
    }
}

/// Bytes are kept until an event is complete, because a network chunk can end anywhere.
#[derive(Default)]
struct Parser {
    pending: Vec<u8>,
}

impl Parser {
    fn feed(&mut self, chunk: &[u8]) -> Vec<String> {
        let mut resume = self.pending.len().saturating_sub(1);
        self.pending.extend_from_slice(chunk);
        let mut events = Vec::new();
        let mut start = 0;
        while let Some(found) = self.pending[resume..].windows(2).position(|pair| pair == b"\n\n") {
            let end = resume + found;
            events.extend(data_of(&self.pending[start..end]));
            start = end + 2;
            resume = start;
        }
        self.pending.drain(..start);
        events
    }
}

fn data_of(frame: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(frame);
    let lines: Vec<&str> =
        text.lines().filter_map(|line| line.strip_prefix("data:")).map(|data| data.strip_prefix(' ').unwrap_or(data)).collect();
    (!lines.is_empty()).then(|| lines.join("\n"))
}

#[cfg(test)]
mod tests {
    use super::Parser;

    const STREAM: &str = "id: 1\nevent: a\ndata: {\"text\":\"é\"}\n\n: ping\n\nid: 2\nevent: b\ndata: two\n\n";

    #[test]
    fn reads_events_and_skips_heartbeats() {
        assert_eq!(Parser::default().feed(STREAM.as_bytes()), ["{\"text\":\"é\"}", "two"]);
    }

    #[test]
    fn gives_the_same_events_wherever_the_chunks_end() {
        let bytes = STREAM.as_bytes();
        for size in 1..bytes.len() {
            let mut parser = Parser::default();
            let events: Vec<String> = bytes.chunks(size).flat_map(|chunk| parser.feed(chunk)).collect();
            assert_eq!(events, ["{\"text\":\"é\"}", "two"], "chunks of {size} bytes");
        }
    }

    #[test]
    fn holds_an_unfinished_event_back() {
        let mut parser = Parser::default();
        assert!(parser.feed(b"data: half").is_empty());
        assert_eq!(parser.feed(b" done\n\n"), ["half done"]);
    }
}
