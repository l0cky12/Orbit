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
    color: String,
) -> Result<String, ApiError> {
    let _active = ACTIVE.try_lock().map_err(|_| ApiError::Busy("Computer Use is already open.".into()))?;
    if client.sessions.is_home() {
        return Err(ApiError::Refused("Computer Use needs a local Bot.".into()));
    }
    if direct_desktop || cfg!(windows) {
        window.hide().map_err(|error| ApiError::Refused(error.to_string()))?;
    }
    let result = run(client, draft, selection, direct_desktop, color).await;
    if direct_desktop || cfg!(windows) {
        window.show().map_err(|error| ApiError::Refused(error.to_string()))?;
    }
    result
}

#[cfg(windows)]
fn windows_python() -> Result<std::path::PathBuf, ApiError> {
    use winreg::{
        RegKey,
        enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE},
    };
    for hive in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
        for minor in (11..=14).rev() {
            let path = format!(r"Software\Python\PythonCore\3.{minor}\InstallPath");
            if let Ok(key) = RegKey::predef(hive).open_subkey(path)
                && let Ok(executable) = key.get_value::<String, _>("ExecutablePath")
            {
                let executable = std::path::PathBuf::from(executable);
                if executable.is_absolute() && executable.is_file() {
                    return Ok(executable);
                }
            }
        }
    }
    Err(ApiError::Refused("Computer Use needs 64-bit Python 3.11–3.14 from python.org and Pillow.".into()))
}

async fn run(
    client: &Client,
    draft: String,
    selection: Selection,
    direct_desktop: bool,
    color: String,
) -> Result<String, ApiError> {
    let folder = tempfile::tempdir()?;
    let package = folder.path().join("computer_use");
    std::fs::create_dir(&package)?;
    std::fs::write(package.join("__init__.py"), "")?;
    for (file, source) in SOURCES {
        std::fs::write(package.join(file), source)?;
    }
    #[cfg(windows)]
    let (mut command, module) = (Command::new(windows_python()?), "computer_use.windows");
    #[cfg(windows)]
    command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
    #[cfg(not(windows))]
    let (mut command, module) = (Command::new("/usr/bin/python3"), "computer_use.session");
    let mut child = command
        .args(["-E", "-B", "-u", "-X", "utf8", "-m", module])
        .current_dir(folder.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    let mut input = child.stdin.take().expect("piped stdin");
    let mut events = BufReader::new(child.stdout.take().expect("piped stdout")).lines();
    let setup = json!({ "draft": draft, "selection": selection, "direct_desktop": direct_desktop, "color": color });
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
    Err(ApiError::Refused("Computer Use closed unexpectedly. Check Python and Pillow, plus GTK on Linux.".into()))
}

const SOURCES: &[(&str, &str)] = &[
    ("controller.py", include_str!("../../sidecar/computer_use/controller.py")),
    ("overlay.py", include_str!("../../sidecar/computer_use/overlay.py")),
    #[cfg(windows)]
    ("windows.py", include_str!("../../sidecar/computer_use/windows.py")),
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
