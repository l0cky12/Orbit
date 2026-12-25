use std::{env::consts, fs};

use orbit_desktop::hardware::detect;
use serde_json::{Value, json};

const RYZEN: &str = "processor\t: 0\nmodel name\t: AMD Ryzen 9 9950X 16-Core Processor\n\nprocessor\t: 1\nmodel name\t: AMD Ryzen 9 9950X 16-Core Processor\n";

#[test]
fn the_page_can_read_the_processor_and_the_memory() {
    let root = tempfile::tempdir().unwrap();
    fs::create_dir(root.path().join("proc")).unwrap();
    fs::write(root.path().join("proc/cpuinfo"), RYZEN).unwrap();
    fs::write(root.path().join("proc/meminfo"), "MemTotal:       131072000 kB\nMemFree: 1 kB\n").unwrap();
    let shared: Value = serde_json::from_str(include_str!("../../app/test/voice-shell.json")).unwrap();
    let mut expected = shared["hardware"].clone();
    expected["os"] = json!(consts::OS);
    expected["arch"] = json!(consts::ARCH);
    assert_eq!(serde_json::to_value(detect(root.path())).unwrap(), expected);
}

#[test]
fn a_system_that_tells_nothing_is_not_an_error() {
    let found = detect(tempfile::tempdir().unwrap().path());
    assert_eq!((found.cpu.as_str(), found.cores, found.memory), ("", 0, 0));
}
