use std::fs;

use serde_json::Value;
use skydocked_desktop::hardware::detect;

const RYZEN: &str = "processor\t: 0\nmodel name\t: AMD Ryzen 9 9950X 16-Core Processor\n\nprocessor\t: 1\nmodel name\t: AMD Ryzen 9 9950X 16-Core Processor\n";

#[test]
fn the_page_can_read_the_processor_and_the_memory() {
    let root = tempfile::tempdir().unwrap();
    fs::create_dir(root.path().join("proc")).unwrap();
    fs::write(root.path().join("proc/cpuinfo"), RYZEN).unwrap();
    fs::write(root.path().join("proc/meminfo"), "MemTotal:       131072000 kB\nMemFree: 1 kB\n").unwrap();
    let shared: Value = serde_json::from_str(include_str!("../../app/test/voice-shell.json")).unwrap();
    let mut expected = shared["hardware"].clone();
    expected["offlineVoices"] =
        cfg!(any(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")), all(windows, target_arch = "x86_64")))
            .into();
    expected["arch"] = std::env::consts::ARCH.into();
    assert_eq!(serde_json::to_value(detect(root.path())).unwrap(), expected);
}

#[cfg(windows)]
#[test]
fn windows_measures_the_computer_and_offers_packs_on_x64() {
    let hardware = skydocked_desktop::hardware::current();
    assert!(hardware.cores > 0 && hardware.memory > 0);
    assert_eq!(hardware.offline_voices, cfg!(target_arch = "x86_64"));
}

#[test]
fn a_system_that_tells_nothing_is_not_an_error() {
    let found = detect(tempfile::tempdir().unwrap().path());
    assert_eq!((found.cpu.as_str(), found.cores, found.memory), ("", 0, 0));
}

#[test]
fn hardware_threads_share_a_core_only_on_the_same_processor() {
    let root = tempfile::tempdir().unwrap();
    fs::create_dir(root.path().join("proc")).unwrap();
    let cpu = root.path().join("proc/cpuinfo");
    let threads =
        "processor: 0\nphysical id: 0\ncore id: 0\n\nprocessor: 1\nphysical id: 0\ncore id: 0\n\nprocessor: 2\nphysical id: 1\ncore id: 0";
    fs::write(&cpu, threads).unwrap();
    assert_eq!(detect(root.path()).physical_cores, Some(2));
    fs::write(&cpu, format!("{threads}\n\nprocessor: 3")).unwrap();
    assert_eq!(detect(root.path()).physical_cores, None);
}
