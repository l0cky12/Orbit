use std::{
    collections::HashMap,
    ffi::OsString,
    fs, io,
    path::{Path, PathBuf},
};

use crate::store::replace_file;

pub const AT_LOGIN: &str = "--at-login";

/// The entry in the user's own autostart folder that makes the desktop start Orbit at login.
pub struct Autostart {
    entry: PathBuf,
    app_id: String,
    program: PathBuf,
}

impl Autostart {
    pub fn new(config: &Path, app_id: &str, program: PathBuf) -> Self {
        Self { entry: config.join("autostart").join(format!("{app_id}.desktop")), app_id: app_id.to_owned(), program }
    }

    pub fn is_on(&self) -> io::Result<bool> {
        match fs::read(&self.entry) {
            Ok(text) => Ok(starts(&String::from_utf8_lossy(&text))),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
            Err(error) => Err(self.explain("read", &error)),
        }
    }

    pub fn set(&self, on: bool) -> io::Result<()> {
        if on { self.register() } else { self.remove() }
    }

    fn register(&self) -> io::Result<()> {
        let text = entry(&self.app_id, &self.program)?;
        self.entry
            .parent()
            .map_or(Ok(()), fs::create_dir_all)
            .and_then(|()| replace_file(&self.entry, &text))
            .map_err(|error| self.explain("write", &error))
    }

    fn remove(&self) -> io::Result<()> {
        match fs::remove_file(&self.entry) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(self.explain("remove", &error)),
            _ => Ok(()),
        }
    }

    fn explain(&self, verb: &str, error: &io::Error) -> io::Error {
        io::Error::new(error.kind(), format!("Orbit cannot {verb} {}: {}", self.entry.display(), error.kind()))
    }
}

/// An AppImage runs from a mount that is gone after it quits, so its file has to be started instead.
/// Programs started by another AppImage inherit its variables, so they count only when Orbit runs from that mount.
pub fn program(running: PathBuf, appimage: Option<OsString>, appdir: Option<OsString>) -> PathBuf {
    let mount = appdir.and_then(|folder| fs::canonicalize(folder).ok());
    match (appimage, mount) {
        (Some(image), Some(mount)) if running.starts_with(&mount) => image.into(),
        _ => running,
    }
}

fn entry(app_id: &str, program: &Path) -> io::Result<String> {
    let plain = |path: &&str| !path.contains(|c: char| c == '\\' || c.is_control());
    let program = program.to_str().filter(plain).ok_or_else(|| {
        io::Error::new(io::ErrorKind::InvalidInput, format!("Move Orbit to a folder with a simpler name first: {}", program.display()))
    })?;
    let quoted = program.replace('%', "%%").replace('"', r#"\\""#).replace('`', r"\\`").replace('$', r"\\$");
    Ok(format!(
        "[Desktop Entry]\n\
        Type=Application\n\
        Name=Orbit\n\
        Comment=Chat with your Bots\n\
        TryExec={program}\n\
        Exec=\"{quoted}\" {AT_LOGIN}\n\
        Icon={app_id}\n\
        Terminal=false\n\
        StartupNotify=false\n"
    ))
}

/// Desktops keep an entry that the user turned off in their own settings, and skip one whose program is gone.
fn starts(entry: &str) -> bool {
    let values: HashMap<&str, &str> = entry
        .lines()
        .skip_while(|line| line.trim() != "[Desktop Entry]")
        .skip(1)
        .take_while(|line| !line.starts_with('['))
        .filter_map(|line| line.split_once('='))
        .map(|(key, value)| (key.trim(), value.trim()))
        .collect();
    let program_is_there = |program: &&str| Path::new(program).is_relative() || Path::new(program).is_file();
    values.contains_key("Exec")
        && values.get("Hidden") != Some(&"true")
        && values.get("X-GNOME-Autostart-enabled") != Some(&"false")
        && values.get("TryExec").is_none_or(program_is_there)
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::PermissionsExt;

    use tempfile::TempDir;

    use super::*;

    const APP_ID: &str = "io.github.l0cky12.Orbit";

    fn installed() -> (TempDir, Autostart) {
        let home = tempfile::tempdir().unwrap();
        let program = home.path().join("orbit");
        fs::write(&program, "").unwrap();
        let autostart = Autostart::new(&home.path().join("config"), APP_ID, program);
        (home, autostart)
    }

    fn files(folder: &Path) -> Vec<PathBuf> {
        fs::read_dir(folder).unwrap().map(|file| file.unwrap().path()).collect()
    }

    #[test]
    fn turning_it_on_writes_one_entry_and_turning_it_off_removes_it() {
        let (home, autostart) = installed();
        assert!(!autostart.is_on().unwrap());
        for _ in 0..2 {
            autostart.set(true).unwrap();
            assert!(autostart.is_on().unwrap());
        }
        let folder = home.path().join("config/autostart");
        assert_eq!(files(&folder), [folder.join("io.github.l0cky12.Orbit.desktop")]);
        for _ in 0..2 {
            autostart.set(false).unwrap();
            assert!(!autostart.is_on().unwrap());
        }
        assert_eq!(files(&folder), [] as [PathBuf; 0]);
    }

    #[test]
    fn the_entry_starts_the_program_with_the_login_flag() {
        assert_eq!(
            entry(APP_ID, Path::new("/usr/bin/orbit")).unwrap(),
            "[Desktop Entry]\nType=Application\nName=Orbit\nComment=Chat with your Bots\nTryExec=/usr/bin/orbit\n\
            Exec=\"/usr/bin/orbit\" --at-login\nIcon=io.github.l0cky12.Orbit\nTerminal=false\nStartupNotify=false\n"
        );
    }

    #[test]
    fn a_path_with_special_characters_is_escaped() {
        let text = entry(APP_ID, Path::new("/home/me/My \"$Apps\"/100% `Orbit`.AppImage")).unwrap();
        assert!(text.contains("TryExec=/home/me/My \"$Apps\"/100% `Orbit`.AppImage\n"), "{text}");
        assert!(text.contains(r#"Exec="/home/me/My \\"\\$Apps\\"/100%% \\`Orbit\\`.AppImage" --at-login"#), "{text}");
    }

    #[test]
    fn a_path_that_an_entry_cannot_hold_is_refused() {
        for path in ["/home/me/a\nExec=evil/orbit", "/home/me/back\\slash/orbit"] {
            assert!(entry(APP_ID, Path::new(path)).unwrap_err().to_string().contains("simpler name"), "{path:?}");
        }
    }

    #[test]
    fn an_entry_that_changed_outside_orbit_is_read_again() {
        let (home, autostart) = installed();
        autostart.set(true).unwrap();
        let written = fs::read_to_string(&autostart.entry).unwrap();
        for off in ["Hidden=true\n", "X-GNOME-Autostart-enabled=false\n"] {
            fs::write(&autostart.entry, format!("{written}{off}")).unwrap();
            assert!(!autostart.is_on().unwrap(), "{off}");
            autostart.set(true).unwrap();
            assert!(autostart.is_on().unwrap(), "turned on again after {off}");
        }
        fs::write(&autostart.entry, format!("{written}[Desktop Action other]\nHidden=true\n")).unwrap();
        assert!(autostart.is_on().unwrap(), "another group");
        fs::write(&autostart.entry, "").unwrap();
        assert!(!autostart.is_on().unwrap(), "an empty file");
        autostart.set(true).unwrap();
        fs::remove_file(home.path().join("orbit")).unwrap();
        assert!(!autostart.is_on().unwrap(), "the program is gone");
        fs::remove_file(&autostart.entry).unwrap();
        assert!(!autostart.is_on().unwrap(), "the entry is gone");
    }

    #[test]
    fn a_change_that_fails_says_where_and_leaves_the_entry_as_it_was() {
        let (home, autostart) = installed();
        fs::write(home.path().join("config"), "a file in the way").unwrap();
        let error = autostart.set(true).unwrap_err().to_string();
        assert!(error.starts_with("Orbit cannot write ") && error.contains("autostart/io.github.l0cky12.Orbit.desktop"), "{error}");

        fs::remove_file(home.path().join("config")).unwrap();
        fs::create_dir_all(&autostart.entry).unwrap();
        assert!(autostart.is_on().unwrap_err().to_string().starts_with("Orbit cannot read "));
        assert!(autostart.set(false).unwrap_err().to_string().starts_with("Orbit cannot remove "));
    }

    #[test]
    fn a_folder_without_write_permission_keeps_the_switch_on() {
        let (_home, autostart) = installed();
        autostart.set(true).unwrap();
        let folder = autostart.entry.parent().unwrap();
        fs::set_permissions(folder, fs::Permissions::from_mode(0o500)).unwrap();
        let removed = autostart.set(false);
        fs::set_permissions(folder, fs::Permissions::from_mode(0o700)).unwrap();
        if !rustix::process::geteuid().is_root() {
            assert!(removed.unwrap_err().to_string().ends_with(": permission denied"));
            assert!(autostart.is_on().unwrap());
        }
    }

    #[test]
    fn an_appimage_is_started_by_its_file_and_an_installed_orbit_by_its_own_path() {
        let mount = tempfile::tempdir().unwrap();
        let inside = mount.path().canonicalize().unwrap().join("usr/bin/orbit");
        let image = || Some("/home/me/Orbit.AppImage".into());
        let appdir = || Some(mount.path().into());
        assert_eq!(program(inside.clone(), image(), appdir()), Path::new("/home/me/Orbit.AppImage"));
        assert_eq!(program("/usr/bin/orbit".into(), image(), appdir()), Path::new("/usr/bin/orbit"), "started by another AppImage");
        assert_eq!(program("/usr/bin/orbit".into(), None, None), Path::new("/usr/bin/orbit"));
    }
}
