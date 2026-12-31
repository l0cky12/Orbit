use std::{
    collections::HashMap,
    ffi::OsString,
    fs, io,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
};

use crate::store::replace_file;

pub const AT_LOGIN: &str = "--at-login";
/// The name of the app in the entries that versions before Skydocked wrote.
const OLD_NAME: &str = "Orbit";

pub struct Autostart {
    entry: PathBuf,
    app_id: String,
    program: Program,
}

#[derive(Clone)]
pub struct Program {
    file: PathBuf,
    flags: &'static str,
}

impl Program {
    pub fn is_appimage(&self, running: &Path) -> bool {
        self.file != running
    }

    /// The desktop entry that opens links of these schemes in Skydocked.
    /// Outside GNOME and KDE, `xdg-open` takes quotes as part of the path, so only a path that needs them gets them.
    pub fn link_entry(&self, schemes: &[&str]) -> io::Result<String> {
        let quoted = quoted(&self.file)?;
        let is_plain = quoted.chars().all(|c| c.is_alphanumeric() || "/._-+@,".contains(c));
        let program = if is_plain { quoted } else { format!("\"{quoted}\"") };
        let types: String = schemes.iter().map(|scheme| format!("x-scheme-handler/{scheme};")).collect();
        Ok(format!(
            "[Desktop Entry]\n\
            Type=Application\n\
            Name=Skydocked\n\
            Exec={program} {}%u\n\
            MimeType={types}\n\
            Terminal=false\n\
            NoDisplay=true\n",
            self.flags
        ))
    }
}

impl Autostart {
    pub fn new(config: &Path, app_id: &str, program: Program) -> Self {
        Self { entry: config.join("autostart").join(format!("{app_id}.desktop")), app_id: app_id.to_owned(), program }
    }

    pub fn is_on(&self) -> io::Result<bool> {
        let text = self.read()?;
        let entry = fields(&text);
        Ok(wanted(&entry) && entry.get("TryExec").is_none_or(|program| Path::new(program).is_relative() || can_run(Path::new(program))))
    }

    pub fn set(&self, on: bool) -> io::Result<()> {
        if on { self.register() } else { self.remove() }
    }

    /// The entry of an older version has the name and the icon of the old app ID.
    pub fn follow_rename(&self, old_id: &str) -> io::Result<()> {
        let old = self.entry.with_file_name(format!("{old_id}.desktop"));
        let text = match fs::read_to_string(&old) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
            text => text?,
        };
        let text = text.replace(&format!("\nIcon={old_id}\n"), &format!("\nIcon={}\n", self.app_id));
        replace_file(&self.entry, &text)?;
        fs::remove_file(old)
    }

    /// A new AppImage usually has a new name, so an entry that is on would keep starting the old one, or nothing.
    pub fn follow_update(&self) -> io::Result<()> {
        let text = self.read()?;
        let entry = fields(&text);
        let Some(old) = entry.get("TryExec").map(Path::new) else { return Ok(()) };
        let renamed = entry.get("Name") == Some(&OLD_NAME);
        if !wanted(&entry) || (old == self.program.file && !renamed) {
            return Ok(());
        }
        let Ok(old_quoted) = quoted(old) else { return Ok(()) };
        if !["", "--appimage-extract-and-run "].iter().any(|flags| entry["Exec"] == format!("\"{old_quoted}\" {flags}{AT_LOGIN}")) {
            return Ok(());
        }

        let generated = self.entry_text()?;
        let replacement = fields(&generated);
        let mut main = false;
        let mut updated = String::with_capacity(text.len());
        for line in text.split_inclusive('\n') {
            if line.trim_start().starts_with('[') {
                main = line.trim() == "[Desktop Entry]";
            }
            if main
                && let Some((key, _)) = line.split_once('=')
                && (matches!(key.trim(), "Exec" | "TryExec") || (renamed && key.trim() == "Name"))
            {
                updated.push_str(key);
                updated.push('=');
                updated.push_str(replacement[key.trim()]);
                updated.push_str(&line[line.trim_end_matches(['\r', '\n']).len()..]);
            } else {
                updated.push_str(line);
            }
        }
        replace_file(&self.entry, &updated).map_err(|error| self.explain("write", &error))
    }

    fn read(&self) -> io::Result<String> {
        match fs::read_to_string(&self.entry) {
            Ok(text) => Ok(text),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(String::new()),
            Err(error) => Err(self.explain("read", &error)),
        }
    }

    fn entry_text(&self) -> io::Result<String> {
        if !can_run(&self.program.file) {
            let gone = format!("Skydocked is no longer at {}. Quit Skydocked and start it again first.", self.program.file.display());
            return Err(io::Error::new(io::ErrorKind::NotFound, gone));
        }
        entry(&self.app_id, &self.program)
    }

    fn register(&self) -> io::Result<()> {
        let text = self.entry_text()?;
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
        io::Error::new(error.kind(), format!("Skydocked cannot {verb} {}: {}", self.entry.display(), error.kind()))
    }
}

/// An AppImage runs from a mount that is gone after it quits, so its file has to be started instead.
/// Programs started by another AppImage inherit its variables, so they count only when Skydocked runs from that mount.
/// Without FUSE there is no mount. The user then starts the file with a flag that it does not pass on to Skydocked.
pub fn program(running: PathBuf, appimage: Option<OsString>, appdir: Option<OsString>) -> Program {
    let mount = appdir.and_then(|folder| fs::canonicalize(folder).ok());
    match (appimage, mount) {
        (Some(image), Some(mount)) if running.starts_with(&mount) => {
            let extracted = mount.file_name().is_some_and(|name| name.to_string_lossy().starts_with("appimage_extracted_"));
            Program { file: image.into(), flags: if extracted { "--appimage-extract-and-run " } else { "" } }
        }
        _ => Program { file: running, flags: "" },
    }
}

/// GNOME does not start a program with a percent sign in its path, even when the entry escapes it.
fn quoted(file: &Path) -> io::Result<String> {
    let plain = |path: &&str| !path.contains(|c: char| matches!(c, '\\' | '%' | '=') || c.is_control());
    let program = file.to_str().filter(plain).ok_or_else(|| {
        io::Error::new(io::ErrorKind::InvalidInput, format!("The file and folder of Skydocked need a simpler name: {}", file.display()))
    })?;
    Ok(program.replace('"', r#"\\""#).replace('`', r"\\`").replace('$', r"\\$"))
}

fn entry(app_id: &str, Program { file, flags }: &Program) -> io::Result<String> {
    let quoted = quoted(file)?;
    let program = file.display();
    Ok(format!(
        "[Desktop Entry]\n\
        Type=Application\n\
        Name=Skydocked\n\
        Comment=Chat with your Bots\n\
        TryExec={program}\n\
        Exec=\"{quoted}\" {flags}{AT_LOGIN}\n\
        Icon={app_id}\n\
        Terminal=false\n\
        StartupNotify=false\n"
    ))
}

fn fields(entry: &str) -> HashMap<&str, &str> {
    entry
        .lines()
        .skip_while(|line| line.trim() != "[Desktop Entry]")
        .skip(1)
        .take_while(|line| !line.trim_start().starts_with('['))
        .filter_map(|line| line.split_once('='))
        .map(|(key, value)| (key.trim(), value.trim()))
        .collect()
}

/// Desktops keep an entry that the user turned off in their own settings.
fn wanted(entry: &HashMap<&str, &str>) -> bool {
    entry.contains_key("Exec") && entry.get("Hidden") != Some(&"true") && entry.get("X-GNOME-Autostart-enabled") != Some(&"false")
}

fn can_run(program: &Path) -> bool {
    fs::metadata(program).is_ok_and(|file| file.is_file() && file.permissions().mode() & 0o111 != 0)
}

#[cfg(test)]
mod tests {
    use tempfile::TempDir;

    use super::*;

    const APP_ID: &str = "com.skydocked.Desktop";

    fn at(file: impl Into<PathBuf>) -> Program {
        Program { file: file.into(), flags: "" }
    }

    fn started_from(home: &TempDir, name: &str) -> Autostart {
        let file = home.path().join(name);
        fs::write(&file, "").unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
        Autostart::new(&home.path().join("config"), APP_ID, at(file))
    }

    fn installed() -> (TempDir, Autostart) {
        let home = tempfile::tempdir().unwrap();
        let autostart = started_from(&home, "skydocked");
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
        assert_eq!(files(&folder), [folder.join("com.skydocked.Desktop.desktop")]);
        for _ in 0..2 {
            autostart.set(false).unwrap();
            assert!(!autostart.is_on().unwrap());
        }
        assert_eq!(files(&folder), [] as [PathBuf; 0]);
    }

    #[test]
    fn the_entry_starts_the_program_with_the_login_flag() {
        assert_eq!(
            entry(APP_ID, &at("/usr/bin/skydocked")).unwrap(),
            "[Desktop Entry]\nType=Application\nName=Skydocked\nComment=Chat with your Bots\nTryExec=/usr/bin/skydocked\n\
            Exec=\"/usr/bin/skydocked\" --at-login\nIcon=com.skydocked.Desktop\nTerminal=false\nStartupNotify=false\n"
        );
    }

    #[test]
    fn a_path_with_special_characters_is_escaped() {
        let text = entry(APP_ID, &at("/home/me/My \"$Apps\"/`Skydocked`.AppImage")).unwrap();
        assert!(text.contains("TryExec=/home/me/My \"$Apps\"/`Skydocked`.AppImage\n"), "{text}");
        assert!(text.contains(r#"Exec="/home/me/My \\"\\$Apps\\"/\\`Skydocked\\`.AppImage" --at-login"#), "{text}");
    }

    #[test]
    fn a_path_that_an_entry_cannot_hold_is_refused() {
        for path in ["/home/me/a\nb/skydocked", "/home/me/back\\slash/skydocked", "/home/me/100%/skydocked", "/home/me/a=b/skydocked"] {
            assert!(entry(APP_ID, &at(path)).unwrap_err().to_string().contains("simpler name"), "{path:?}");
        }
    }

    #[test]
    fn an_entry_that_changed_outside_skydocked_is_read_again() {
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
        fs::set_permissions(home.path().join("skydocked"), fs::Permissions::from_mode(0o644)).unwrap();
        assert!(!autostart.is_on().unwrap(), "the program may not run");
        fs::remove_file(home.path().join("skydocked")).unwrap();
        assert!(!autostart.is_on().unwrap(), "the program is gone");
        assert!(autostart.set(true).unwrap_err().to_string().starts_with("Skydocked is no longer at "));
        fs::remove_file(&autostart.entry).unwrap();
        assert!(!autostart.is_on().unwrap(), "the entry is gone");
    }

    #[test]
    fn after_an_update_the_entry_starts_the_skydocked_that_runs_now() {
        for keeps_the_old_file in [true, false] {
            let home = tempfile::tempdir().unwrap();
            let old = started_from(&home, "Skydocked_1.AppImage");
            let new = started_from(&home, "Skydocked_2.AppImage");
            new.follow_update().unwrap();
            assert!(!new.is_on().unwrap(), "an update does not turn it on");
            old.set(true).unwrap();
            if !keeps_the_old_file {
                fs::remove_file(&old.program.file).unwrap();
            }
            new.follow_update().unwrap();
            assert!(new.is_on().unwrap());
            assert!(fs::read_to_string(&new.entry).unwrap().contains("Skydocked_2.AppImage\" --at-login"));
        }
    }

    #[test]
    fn an_update_moves_the_entry_of_the_old_app_id() {
        let (home, autostart) = installed();
        autostart.follow_rename("old.Id").unwrap();
        assert!(!autostart.is_on().unwrap(), "an update does not turn it on");
        autostart.set(true).unwrap();
        let new = fs::read_to_string(&autostart.entry).unwrap();
        let old = autostart.entry.with_file_name("old.Id.desktop");
        for text in [new.clone(), format!("{new}Hidden=true\n")] {
            for stopped_before_the_last_step in [false, true] {
                if !stopped_before_the_last_step {
                    fs::remove_file(&autostart.entry).unwrap();
                }
                fs::write(&old, text.replace(APP_ID, "old.Id")).unwrap();
                autostart.follow_rename("old.Id").unwrap();
                assert_eq!(files(&home.path().join("config/autostart")), [autostart.entry.clone()]);
                assert_eq!(fs::read_to_string(&autostart.entry).unwrap(), text);
            }
        }
    }

    #[test]
    fn an_update_renames_an_entry_from_before_skydocked() {
        let (_home, autostart) = installed();
        autostart.set(true).unwrap();
        let new = fs::read_to_string(&autostart.entry).unwrap();
        fs::write(&autostart.entry, new.replace("Name=Skydocked", "Name=Orbit")).unwrap();
        for _ in 0..2 {
            autostart.follow_update().unwrap();
            assert_eq!(fs::read_to_string(&autostart.entry).unwrap(), new);
        }
        let own = new.replace("Name=Skydocked", "Name=My assistant");
        fs::write(&autostart.entry, &own).unwrap();
        autostart.follow_update().unwrap();
        assert_eq!(fs::read_to_string(&autostart.entry).unwrap(), own);
    }

    #[test]
    fn an_update_leaves_an_entry_that_the_user_turned_off_or_changed() {
        let (home, old) = installed();
        old.set(true).unwrap();
        let written = fs::read_to_string(&old.entry).unwrap();
        let new = started_from(&home, "new");
        for (running, text) in [(&new, format!("{written}Hidden=true\n")), (&old, format!("{written}X-GNOME-Autostart-Delay=5\n"))] {
            fs::write(&old.entry, &text).unwrap();
            running.follow_update().unwrap();
            assert_eq!(fs::read_to_string(&old.entry).unwrap(), text);
        }
    }

    #[test]
    fn a_change_that_fails_says_where_and_leaves_the_entry_as_it_was() {
        let (home, autostart) = installed();
        fs::write(home.path().join("config"), "a file in the way").unwrap();
        let error = autostart.set(true).unwrap_err().to_string();
        assert!(error.starts_with("Skydocked cannot write ") && error.contains("autostart/com.skydocked.Desktop.desktop"), "{error}");

        fs::remove_file(home.path().join("config")).unwrap();
        fs::create_dir_all(&autostart.entry).unwrap();
        assert!(autostart.is_on().unwrap_err().to_string().starts_with("Skydocked cannot read "));
        assert!(autostart.set(false).unwrap_err().to_string().starts_with("Skydocked cannot remove "));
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
    fn an_appimage_is_started_by_its_file_and_an_installed_skydocked_by_its_own_path() {
        let folder = tempfile::tempdir().unwrap();
        let exec = |running: PathBuf, appdir: &Path| {
            let text = entry(APP_ID, &program(running, Some("/home/me/Skydocked.AppImage".into()), Some(appdir.into()))).unwrap();
            text.lines().find_map(|line| line.strip_prefix("Exec=")).unwrap().to_owned()
        };
        for (name, expected) in [
            (".mount_SkydockedAbCdEf", r#""/home/me/Skydocked.AppImage" --at-login"#),
            ("appimage_extracted_0123abcd", r#""/home/me/Skydocked.AppImage" --appimage-extract-and-run --at-login"#),
        ] {
            let appdir = folder.path().join(name);
            fs::create_dir(&appdir).unwrap();
            let inside = appdir.canonicalize().unwrap().join("usr/bin/skydocked");
            assert_eq!(exec(inside, &appdir), expected);
            assert_eq!(exec("/usr/bin/skydocked".into(), &appdir), r#""/usr/bin/skydocked" --at-login"#, "started by another AppImage");
        }
        assert_eq!(program("/usr/bin/skydocked".into(), None, None).file, Path::new("/usr/bin/skydocked"));
    }

    #[test]
    fn a_link_entry_quotes_only_a_path_that_needs_it() {
        let exec = |file: &str, flags| {
            let text = Program { file: file.into(), flags }.link_entry(&["skydocked-bot", "orbit-bot"]).unwrap();
            assert!(text.contains("MimeType=x-scheme-handler/skydocked-bot;x-scheme-handler/orbit-bot;\n"), "{text}");
            text.lines().find_map(|line| line.strip_prefix("Exec=")).unwrap().to_owned()
        };
        assert_eq!(exec("/home/me/Skydocked_1.0-x.AppImage", ""), "/home/me/Skydocked_1.0-x.AppImage %u");
        assert_eq!(exec("/home/me/Téléchargements/Skydocked.AppImage", ""), "/home/me/Téléchargements/Skydocked.AppImage %u");
        assert_eq!(exec("/home/me/My Apps/Skydocked.AppImage", ""), r#""/home/me/My Apps/Skydocked.AppImage" %u"#);
        assert_eq!(
            exec("/home/me/Skydocked.AppImage", "--appimage-extract-and-run "),
            "/home/me/Skydocked.AppImage --appimage-extract-and-run %u"
        );
        assert!(Program { file: "/home/me/100%/Skydocked".into(), flags: "" }.link_entry(&["skydocked-bot", "orbit-bot"]).is_err());
    }

    #[test]
    fn moving_only_updates_generated_commands_in_the_main_group() {
        let (home, old) = installed();
        old.set(true).unwrap();
        let new = started_from(&home, "new skydocked");
        let written = fs::read_to_string(&old.entry).unwrap();
        let extra = "# keep\nX-GNOME-Autostart-Delay=5\n[Desktop Action other]\nExec=other\nTryExec=also-other";
        fs::write(&old.entry, format!("{written}{extra}")).unwrap();
        new.follow_update().unwrap();
        assert_eq!(fs::read_to_string(&old.entry).unwrap(), format!("{}{extra}", entry(APP_ID, &new.program).unwrap()));
        let custom = written.replace("--at-login", "--custom --at-login");
        fs::write(&old.entry, &custom).unwrap();
        new.follow_update().unwrap();
        assert_eq!(fs::read_to_string(&old.entry).unwrap(), custom);
    }
}
