use std::{env::consts, fs, os::unix::fs::PermissionsExt};

use orbit_desktop::hardware::{Acceleration, Gpu, Hardware, Vendor, detect};
use serde_json::{Value, json};
use tempfile::TempDir;

struct Computer {
    root: TempDir,
}

impl Computer {
    fn new(files: &[(&str, &str)]) -> Self {
        let root = tempfile::tempdir().unwrap();
        for (name, text) in files {
            let file = root.path().join(name);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, text).unwrap();
        }
        Self { root }
    }

    fn nvidia_smi(self, script: &str) -> Self {
        let program = self.root.path().join("nvidia-smi");
        fs::write(&program, format!("#!/bin/sh\n{script}\n")).unwrap();
        fs::set_permissions(program, fs::Permissions::from_mode(0o755)).unwrap();
        self
    }

    async fn detect(&self) -> Hardware {
        detect(self.root.path(), &[self.root.path().to_owned()]).await
    }
}

const RYZEN: &str = "processor\t: 0\nmodel name\t: AMD Ryzen 9 9950X 16-Core Processor\n\nprocessor\t: 1\nmodel name\t: AMD Ryzen 9 9950X 16-Core Processor\n";
const RADEON: &[(&str, &str)] = &[
    ("sys/class/drm/card1/device/vendor", "0x1002\n"),
    ("sys/class/drm/card1/device/mem_info_vram_total", "25753026560\n"),
    ("sys/class/drm/card1-DP-1/status", "connected\n"),
    ("sys/class/drm/renderD128/device/vendor", "0x1002\n"),
];

#[tokio::test]
async fn three_nvidia_cards_are_found_and_the_page_can_read_them() {
    let computer = Computer::new(&[("proc/cpuinfo", RYZEN), ("proc/meminfo", "MemTotal:       131072000 kB\nMemFree: 1 kB\n")])
        .nvidia_smi("for card in 1 2 3; do echo 'NVIDIA GeForce RTX 5090, 32607, 12.0'; done");
    let shared: Value = serde_json::from_str(include_str!("../../app/test/voice-shell.json")).unwrap();
    let mut expected = shared["hardware"].clone();
    expected["os"] = json!(consts::OS);
    expected["arch"] = json!(consts::ARCH);
    assert_eq!(serde_json::to_value(computer.detect().await).unwrap(), expected);
}

#[tokio::test]
async fn an_amd_card_uses_rocm_only_when_it_is_installed() {
    let found = Computer::new(RADEON).detect().await;
    assert_eq!(found.gpus, [Gpu { name: "AMD GPU".into(), vendor: Vendor::Amd, memory: Some(24560), compute: None }]);
    assert_eq!(found.acceleration, Acceleration::Vulkan);

    let with_rocm =
        [RADEON, &[("opt/rocm/bin/rocminfo", ""), ("sys/class/drm/card1/device/product_name", "Radeon RX 7900 XTX\n")]].concat();
    let found = Computer::new(&with_rocm).detect().await;
    assert_eq!(found.gpus[0].name, "Radeon RX 7900 XTX");
    assert_eq!(found.acceleration, Acceleration::Rocm);
}

#[tokio::test]
async fn every_graphics_card_is_listed_and_the_best_one_sets_the_acceleration() {
    let cards = [RADEON, &[("sys/class/drm/card0/device/vendor", "0x8086\n"), ("sys/class/drm/card2/device/vendor", "0x10de\n")]].concat();
    let names = |found: &Hardware| found.gpus.iter().map(|card| card.name.clone()).collect::<Vec<_>>();

    let found = Computer::new(&cards).nvidia_smi("echo 'NVIDIA GeForce RTX 5090, 32607, 12.0'").detect().await;
    assert_eq!(names(&found), ["NVIDIA GeForce RTX 5090", "Intel GPU", "AMD GPU"]);
    assert_eq!(found.acceleration, Acceleration::Cuda);

    let without_driver = Computer::new(&cards).detect().await;
    assert_eq!(names(&without_driver), ["Intel GPU", "AMD GPU", "NVIDIA GPU"]);
    assert_eq!(without_driver.acceleration, Acceleration::Vulkan);

    let intel = Computer::new(&[("sys/class/drm/card0/device/vendor", "0x8086\n")]).detect().await;
    assert_eq!((intel.gpus[0].vendor, intel.acceleration), (Vendor::Intel, Acceleration::Cpu));
}

#[tokio::test]
async fn a_computer_that_tells_nothing_counts_as_one_without_a_gpu() {
    for computer in [Computer::new(&[]), Computer::new(&[]).nvidia_smi("echo 'No devices were found'; exit 6")] {
        let found = computer.detect().await;
        assert_eq!((found.cpu.as_str(), found.memory, found.gpus.len()), ("", 0, 0));
        assert_eq!(found.acceleration, Acceleration::Cpu);
    }
}

#[tokio::test]
async fn a_gpu_that_shares_the_memory_of_the_computer_has_no_size() {
    let found = Computer::new(&[]).nvidia_smi("echo 'NVIDIA GH200, [N/A], 9.0'").detect().await;
    assert_eq!(found.gpus, [Gpu { name: "NVIDIA GH200".into(), vendor: Vendor::Nvidia, memory: None, compute: Some(9.0) }]);
}

#[tokio::test]
async fn a_driver_that_does_not_know_the_compute_capability_still_gives_its_card() {
    let refuses = "case $1 in *compute_cap*) echo 'Field \"compute_cap\" is not a valid field to query.'; exit 2;; esac";
    let found = Computer::new(&[]).nvidia_smi(&format!("{refuses}; echo 'NVIDIA GeForce GTX 1080 Ti, 11264'")).detect().await;
    assert_eq!(found.gpus, [Gpu { name: "NVIDIA GeForce GTX 1080 Ti".into(), vendor: Vendor::Nvidia, memory: Some(11264), compute: None }]);
}
