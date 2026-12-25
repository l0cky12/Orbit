use std::{
    env::consts,
    fs,
    path::{Path, PathBuf},
    time::Duration,
};

use serde::Serialize;
use tokio::time::timeout;

use crate::voice::{child, on_path};

const GPU_ANSWERS_WITHIN: Duration = Duration::from_secs(5);
const VENDORS: [(&str, Vendor, &str); 3] =
    [("0x10de", Vendor::Nvidia, "NVIDIA GPU"), ("0x1002", Vendor::Amd, "AMD GPU"), ("0x8086", Vendor::Intel, "Intel GPU")];
const MIB: u64 = 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Vendor {
    Nvidia,
    Amd,
    Intel,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Gpu {
    pub name: String,
    pub vendor: Vendor,
    /// In MiB. The system does not always say, and a GPU that shares the memory of the computer has none of its own.
    pub memory: Option<u64>,
    /// The CUDA compute capability, which an old driver does not say.
    pub compute: Option<f64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Acceleration {
    Cuda,
    Rocm,
    Vulkan,
    Metal,
    Cpu,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Hardware {
    pub os: &'static str,
    pub arch: &'static str,
    /// Empty when the system does not name it.
    pub cpu: String,
    pub cores: usize,
    /// In MiB, and 0 when the system does not say.
    pub memory: u64,
    pub gpus: Vec<Gpu>,
    pub acceleration: Acceleration,
}

/// Reads the system files below `root`, and asks the `nvidia-smi` on the search path.
pub async fn detect(root: &Path, search: &[PathBuf]) -> Hardware {
    let cpus = fs::read_to_string(root.join("proc/cpuinfo")).unwrap_or_default();
    let memory = fs::read_to_string(root.join("proc/meminfo")).unwrap_or_default();
    let mut gpus = nvidia(search).await;
    let has_cuda = !gpus.is_empty();
    gpus.extend(cards(&root.join("sys/class/drm")).into_iter().filter(|card| !has_cuda || card.vendor != Vendor::Nvidia));
    let acceleration = if has_cuda {
        Acceleration::Cuda
    } else if gpus.iter().any(|card| card.vendor == Vendor::Amd) {
        if root.join("opt/rocm").is_dir() { Acceleration::Rocm } else { Acceleration::Vulkan }
    } else if (consts::OS, consts::ARCH) == ("macos", "aarch64") {
        Acceleration::Metal
    } else {
        Acceleration::Cpu
    };
    Hardware {
        os: consts::OS,
        arch: consts::ARCH,
        cpu: values(&cpus, "model name").next().unwrap_or_default().to_owned(),
        cores: values(&cpus, "processor").count(),
        memory: values(&memory, "MemTotal").next().and_then(|total| total.split(' ').next()?.parse::<u64>().ok()).unwrap_or(0) / 1024,
        gpus,
        acceleration,
    }
}

fn values<'a>(text: &'a str, name: &'a str) -> impl Iterator<Item = &'a str> {
    text.lines().filter_map(move |line| line.split_once(':').filter(|(key, _)| key.trim() == name).map(|(_, value)| value.trim()))
}

/// In the order that CUDA uses with `CUDA_DEVICE_ORDER=PCI_BUS_ID`.
async fn nvidia(search: &[PathBuf]) -> Vec<Gpu> {
    let Some(program) = on_path(search, "nvidia-smi") else { return vec![] };
    for fields in ["name,memory.total,compute_cap", "name,memory.total"] {
        let asking = child(&program).args([&format!("--query-gpu={fields}"), "--format=csv,noheader,nounits"]).output();
        if let Ok(Ok(output)) = timeout(GPU_ANSWERS_WITHIN, asking).await
            && output.status.success()
        {
            return String::from_utf8_lossy(&output.stdout).lines().filter_map(nvidia_card).collect();
        }
    }
    vec![]
}

fn nvidia_card(line: &str) -> Option<Gpu> {
    let mut values = line.split(',').map(str::trim);
    Some(Gpu {
        name: values.next()?.to_owned(),
        vendor: Vendor::Nvidia,
        memory: values.next()?.parse().ok(),
        compute: values.next().and_then(|compute| compute.parse().ok()),
    })
}

fn cards(folder: &Path) -> Vec<Gpu> {
    let mut devices: Vec<_> = fs::read_dir(folder).into_iter().flatten().flatten().map(|card| card.path().join("device")).collect();
    devices.sort();
    let read = |file: PathBuf| fs::read_to_string(file).map(|text| text.trim().to_owned()).ok();
    devices
        .iter()
        .filter(|device| device.parent().and_then(Path::file_name).is_some_and(|name| name.to_string_lossy().starts_with("card")))
        .filter_map(|device| {
            let id = read(device.join("vendor"))?;
            let (_, vendor, unnamed) = VENDORS.into_iter().find(|(known, ..)| *known == id)?;
            Some(Gpu {
                name: read(device.join("product_name")).filter(|name| !name.is_empty()).unwrap_or_else(|| unnamed.into()),
                vendor,
                memory: read(device.join("mem_info_vram_total")).and_then(|bytes| bytes.parse::<u64>().ok()).map(|bytes| bytes / MIB),
                compute: None,
            })
        })
        .collect()
}
