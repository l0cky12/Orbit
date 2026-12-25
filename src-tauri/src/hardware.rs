use std::{env::consts, fs, path::Path};

use serde::Serialize;

/// What the page needs to recommend a speech model, which runs on the processor.
#[derive(Debug, PartialEq, Serialize)]
pub struct Hardware {
    pub os: &'static str,
    pub arch: &'static str,
    /// Empty when the system does not name it.
    pub cpu: String,
    pub cores: usize,
    /// In MiB, and 0 when the system does not say.
    pub memory: u64,
}

/// Reads the system files below `root`.
pub fn detect(root: &Path) -> Hardware {
    let cpus = fs::read_to_string(root.join("proc/cpuinfo")).unwrap_or_default();
    let memory = fs::read_to_string(root.join("proc/meminfo")).unwrap_or_default();
    Hardware {
        os: consts::OS,
        arch: consts::ARCH,
        cpu: values(&cpus, "model name").next().unwrap_or_default().to_owned(),
        cores: values(&cpus, "processor").count(),
        memory: values(&memory, "MemTotal").next().and_then(|total| total.split(' ').next()?.parse::<u64>().ok()).unwrap_or(0) / 1024,
    }
}

fn values<'a>(text: &'a str, name: &'a str) -> impl Iterator<Item = &'a str> {
    text.lines().filter_map(move |line| line.split_once(':').filter(|(key, _)| key.trim() == name).map(|(_, value)| value.trim()))
}
