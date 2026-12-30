use std::process::Stdio;

use serde::Deserialize;
use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::Command,
    sync::Mutex,
};

use crate::{
    agentd::{ApiError, Client},
    providers::Selection,
};

static ACTIVE: Mutex<()> = Mutex::const_new(());

#[derive(Deserialize)]
#[serde(tag = "event", rename_all = "camelCase")]
enum Event {
    Plan { observation: Value },
    Finished { message: String },
    Failed { message: String },
}

pub async fn start(
    client: &Client,
    window: &tauri::WebviewWindow,
    draft: String,
    selection: Selection,
    direct_desktop: bool,
) -> Result<String, ApiError> {
    let _active = ACTIVE.try_lock().map_err(|_| ApiError::Busy("Computer Use is already open.".into()))?;
    if client.sessions.is_home() {
        return Err(ApiError::Refused("Computer Use needs a local Bot.".into()));
    }
    if direct_desktop {
        window.hide().map_err(|error| ApiError::Refused(error.to_string()))?;
    }
    let result = run(client, draft, selection, direct_desktop).await;
    if direct_desktop {
        window.show().map_err(|error| ApiError::Refused(error.to_string()))?;
    }
    result
}

async fn run(client: &Client, draft: String, selection: Selection, direct_desktop: bool) -> Result<String, ApiError> {
    let folder = tempfile::tempdir()?;
    let package = folder.path().join("computer_use");
    std::fs::create_dir(&package)?;
    std::fs::write(package.join("__init__.py"), "")?;
    for (file, source) in SOURCES {
        std::fs::write(package.join(file), source)?;
    }
    let mut child = Command::new("/usr/bin/python3")
        .args(["-E", "-B", "-u", "-m", "computer_use.session"])
        .current_dir(folder.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    let mut input = child.stdin.take().expect("piped stdin");
    let mut events = BufReader::new(child.stdout.take().expect("piped stdout")).lines();
    let setup = json!({ "draft": draft, "selection": selection, "direct_desktop": direct_desktop });
    input.write_all(format!("{setup}\n").as_bytes()).await?;
    while let Some(line) = events.next_line().await? {
        let event = serde_json::from_str(&line).map_err(|_| ApiError::Refused("Invalid Computer Use event.".into()))?;
        match event {
            Event::Plan { mut observation } => {
                observation["selection"] = json!(selection);
                let response = tokio::select! {
                    // Read the final failed/finished event even if the helper has exited.
                    _ = child.wait() => continue,
                    result = client.plan_on_device(observation) => result?,
                };
                if let Err(error) = input.write_all(format!("{response}\n").as_bytes()).await {
                    if error.kind() != std::io::ErrorKind::BrokenPipe {
                        return Err(error.into());
                    }
                }
            }
            Event::Finished { message } => return Ok(message),
            Event::Failed { message } => return Err(ApiError::Refused(message)),
        }
    }
    Err(ApiError::Refused("Computer Use closed unexpectedly. Check the Python, GTK and Pillow installation.".into()))
}

const SOURCES: &[(&str, &str)] = &[
    ("controller.py", include_str!("../../sidecar/computer_use/controller.py")),
    ("session.py", include_str!("../../sidecar/computer_use/session.py")),
    ("tab.py", include_str!("../../sidecar/computer_use/tab.py")),
    ("wayland.py", include_str!("../../sidecar/computer_use/wayland.py")),
    ("wl_capture.py", include_str!("../../sidecar/computer_use/wl_capture.py")),
    ("wl_guard.py", include_str!("../../sidecar/computer_use/wl_guard.py")),
    ("wl_input.py", include_str!("../../sidecar/computer_use/wl_input.py")),
    ("wl_keys.py", include_str!("../../sidecar/computer_use/wl_keys.py")),
    ("wl_portal.py", include_str!("../../sidecar/computer_use/wl_portal.py")),
    ("wl_protocols.py", include_str!("../../sidecar/computer_use/wl_protocols.py")),
    ("wl_wire.py", include_str!("../../sidecar/computer_use/wl_wire.py")),
    ("x11_pointer.py", include_str!("../../sidecar/computer_use/x11_pointer.py")),
    ("x11.py", include_str!("../../sidecar/computer_use/x11.py")),
];
