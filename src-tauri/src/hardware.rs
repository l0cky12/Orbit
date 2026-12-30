use std::{collections::HashSet, fs, path::Path};

use serde::Serialize;

/// What the page needs to recommend a speech model, which runs on the processor.
#[derive(Debug, PartialEq, Serialize)]
pub struct Hardware {
    #[serde(rename = "offlineVoices")]
    pub offline_voices: bool,
    pub arch: &'static str,
    /// Empty when the system does not name it.
    pub cpu: String,
    pub cores: usize,
    /// Count each physical core once even when Linux exposes two hardware threads.
    #[serde(rename = "physicalCores", skip_serializing_if = "Option::is_none")]
    pub physical_cores: Option<usize>,
    /// In MiB, and 0 when the system does not say.
    pub memory: u64,
}

#[cfg(not(windows))]
pub fn current() -> Hardware {
    detect(Path::new("/"))
}

#[cfg(windows)]
pub fn current() -> Hardware {
    use windows_sys::Win32::System::SystemInformation::{GetSystemInfo, GlobalMemoryStatusEx, MEMORYSTATUSEX, SYSTEM_INFO};
    use winreg::{RegKey, enums::HKEY_LOCAL_MACHINE};

    let mut system = SYSTEM_INFO::default();
    let mut memory = MEMORYSTATUSEX { dwLength: size_of::<MEMORYSTATUSEX>() as u32, ..Default::default() };
    // SAFETY: both output buffers live through the calls, and dwLength describes the full structure.
    let measured = unsafe {
        GetSystemInfo(&mut system);
        GlobalMemoryStatusEx(&mut memory) != 0
    };
    let cpu = RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey(r"HARDWARE\DESCRIPTION\System\CentralProcessor\0")
        .and_then(|key| key.get_value::<String, _>("ProcessorNameString"))
        .unwrap_or_default();
    Hardware {
        offline_voices: crate::kokoro::available(),
        arch: std::env::consts::ARCH,
        cpu: cpu.trim().to_owned(),
        cores: system.dwNumberOfProcessors as usize,
        physical_cores: None,
        memory: if measured { memory.ullTotalPhys / (1024 * 1024) } else { 0 },
    }
}

/// Reads the system files below `root`.
pub fn detect(root: &Path) -> Hardware {
    let cpus = fs::read_to_string(root.join("proc/cpuinfo")).unwrap_or_default();
    let memory = fs::read_to_string(root.join("proc/meminfo")).unwrap_or_default();
    let topology: Option<HashSet<_>> = cpus
        .split("\n\n")
        .filter(|block| values(block, "processor").next().is_some())
        .map(|block| Some((values(block, "physical id").next()?, values(block, "core id").next()?)))
        .collect();
    Hardware {
        offline_voices: crate::kokoro::available(),
        physical_cores: topology.filter(|cores| !cores.is_empty()).map(|cores| cores.len()),
        arch: std::env::consts::ARCH,
        cpu: values(&cpus, "model name").next().unwrap_or_default().to_owned(),
        cores: values(&cpus, "processor").count(),
        memory: values(&memory, "MemTotal").next().and_then(|total| total.split(' ').next()?.parse::<u64>().ok()).unwrap_or(0) / 1024,
    }
}

fn values<'a>(text: &'a str, name: &'a str) -> impl Iterator<Item = &'a str> {
    text.lines().filter_map(move |line| line.split_once(':').filter(|(key, _)| key.trim() == name).map(|(_, value)| value.trim()))
}
