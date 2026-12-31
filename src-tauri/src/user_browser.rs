//! The browser that the user already has. Pages open there in a new tab, as a clicked link does.

use serde::Deserialize;
use tauri::Url;

use crate::agentd::ApiError;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
pub(crate) enum Name {
    Helium,
    Chrome,
    Edge,
    Firefox,
}

/// `url` is absent when the task belongs in the tab that is already showing.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Page {
    pub name: Option<Name>,
    pub url: Option<Url>,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Browser {
    pub name: String,
    pub path: std::path::PathBuf,
}

pub(crate) fn may_open(url: &Url) -> Result<(), ApiError> {
    if url.as_str() == "about:blank" || crate::windows::is_plain_web_link(url) {
        return Ok(());
    }
    Err(ApiError::Refused("Only a plain web address can be opened.".into()))
}

/// Windows registers a command line, either a bare path or a quoted one with arguments.
#[cfg_attr(not(windows), allow(dead_code))]
fn program_in(command: &str) -> std::path::PathBuf {
    let command = command.trim();
    command.strip_prefix('"').and_then(|rest| rest.split_once('"')).map_or(command, |(path, _)| path).into()
}

#[cfg(windows)]
mod on_windows {
    use std::{
        path::{Path, PathBuf},
        process::{Command, Stdio},
    };

    use windows_sys::Win32::UI::Shell::{ASSOCF_IS_PROTOCOL, ASSOCSTR_EXECUTABLE, AssocQueryStringW};
    use winreg::{
        RegKey,
        enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE},
    };

    use super::{ApiError, Browser, Name, Url, may_open, program_in};

    fn installed() -> Vec<Browser> {
        let mut found = Vec::new();
        for hive in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
            let Ok(browsers) = RegKey::predef(hive).open_subkey(r"Software\Clients\StartMenuInternet") else { continue };
            for id in browsers.enum_keys().flatten() {
                let Ok(browser) = browsers.open_subkey(&id) else { continue };
                let command = browser.open_subkey(r"shell\open\command").and_then(|key| key.get_value::<String, _>(""));
                if let (Ok(name), Ok(command)) = (browser.get_value::<String, _>(""), command) {
                    found.push(Browser { name, path: program_in(&command) });
                }
            }
        }
        found
    }

    fn default_path() -> Option<PathBuf> {
        let mut path = [0u16; 1024];
        let mut length = path.len() as u32;
        // SAFETY: the strings are NUL-terminated, and `length` is the size of `path` in characters.
        let result = unsafe {
            AssocQueryStringW(
                ASSOCF_IS_PROTOCOL,
                ASSOCSTR_EXECUTABLE,
                windows_sys::w!("https"),
                windows_sys::w!("open"),
                path.as_mut_ptr(),
                &mut length,
            )
        };
        let end = path.iter().position(|unit| *unit == 0)?;
        (result == 0 && end > 0).then(|| PathBuf::from(String::from_utf16_lossy(&path[..end])))
    }

    fn is_same(left: &Path, right: &Path) -> bool {
        left.as_os_str().eq_ignore_ascii_case(right.as_os_str())
    }

    pub(crate) fn find(name: Option<Name>) -> Result<Browser, ApiError> {
        let mut browsers = installed().into_iter();
        let Some(name) = name else {
            let path = default_path()
                .filter(|path| path.is_file())
                .ok_or_else(|| ApiError::Refused("Windows has no default browser. Choose one in Settings, Apps, Default apps.".into()))?;
            let label = path.file_stem().unwrap_or_default().to_string_lossy().into_owned();
            return Ok(browsers.find(|browser| is_same(&browser.path, &path)).unwrap_or(Browser { name: label, path }));
        };
        let word = format!("{name:?}");
        browsers
            .find(|browser| browser.name.split_whitespace().any(|part| part == word) && browser.path.is_file())
            .ok_or_else(|| ApiError::Refused(format!("{word} is not installed on this PC.")))
    }

    impl Browser {
        pub(crate) fn open(&self, url: &Url) -> Result<(), ApiError> {
            may_open(url)?;
            let mut command = Command::new(&self.path);
            if self.name.contains("Firefox") {
                command.arg("-new-tab");
            }
            command.arg(url.as_str()).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn()?;
            Ok(())
        }
    }

    /// The controller runs without a window of its own, so Windows lets it raise the browser only with this.
    pub(crate) fn let_raise_windows(process: u32) {
        // SAFETY: takes no pointer. A refusal shows up later, when the controller checks the front window.
        unsafe { windows_sys::Win32::UI::WindowsAndMessaging::AllowSetForegroundWindow(process) };
    }
}

#[cfg(windows)]
pub(crate) use on_windows::{find, let_raise_windows};

#[cfg(not(windows))]
pub(crate) fn find(name: Option<Name>) -> Result<Browser, ApiError> {
    if !cfg!(target_os = "linux") || !matches!(name, None | Some(Name::Helium)) {
        return Err(ApiError::Refused("That browser is unavailable for this desktop task.".into()));
    }
    let path = ["/usr/bin/helium-browser", "/usr/bin/helium", "/usr/local/bin/helium"]
        .into_iter()
        .map(std::path::PathBuf::from)
        .find(|path| path.is_file())
        .ok_or_else(|| ApiError::Refused("Could not find Helium on this computer.".into()))?;
    Ok(Browser { name: "Helium".into(), path })
}

#[cfg(not(windows))]
impl Browser {
    pub(crate) fn open(&self, url: &Url) -> Result<(), ApiError> {
        may_open(url)?;
        std::process::Command::new(&self.path)
            .arg(url.as_str())
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opens_only_plain_web_addresses() {
        let check = |text: &str| may_open(&Url::parse(text).unwrap()).is_ok();
        assert!(check("https://x.com/") && check("http://localhost:3000/") && check("about:blank"));
        for refused in ["file:///C:/Windows/win.ini", "javascript:alert(1)", "about:config", "https://user:secret@x.com/", "ms-settings:"] {
            assert!(!check(refused), "{refused}");
        }
    }

    #[test]
    fn reads_the_program_from_a_registered_command() {
        for command in [r#""C:\a b\chrome.exe" --single-argument %1"#, r"C:\a b\chrome.exe", r#""C:\a b\chrome.exe""#] {
            assert_eq!(program_in(command), std::path::PathBuf::from(r"C:\a b\chrome.exe"));
        }
    }

    #[cfg(windows)]
    #[test]
    fn finds_the_default_browser_and_a_named_one() {
        // A Windows build machine always has Edge. The default can be any installed browser.
        assert!(find(None).unwrap().path.is_file());
        assert!(find(Some(Name::Edge)).unwrap().path.ends_with("msedge.exe"));
    }
}
