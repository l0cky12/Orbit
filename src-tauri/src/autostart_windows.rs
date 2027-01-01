use std::{ffi::OsString, io, os::windows::ffi::OsStrExt, path::PathBuf};
use winreg::{
    RegKey,
    enums::{HKEY_CURRENT_USER, KEY_QUERY_VALUE, KEY_SET_VALUE},
};

pub const AT_LOGIN: &str = "--at-login";
const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
/// Task Manager keeps the apps here that the user turned off.
const APPROVED: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";

pub struct Autostart {
    name: String,
    command: OsString,
}

impl Autostart {
    pub fn new(app_id: &str, program: PathBuf) -> Self {
        let mut command = OsString::from("\"");
        command.push(program);
        command.push("\" ");
        command.push(AT_LOGIN);
        Self { name: app_id.into(), command }
    }

    fn entry(&self) -> io::Result<Option<OsString>> {
        let value = RegKey::predef(HKEY_CURRENT_USER).open_subkey(RUN).and_then(|key| key.get_value(&self.name));
        match value {
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
            result => result.map(Some),
        }
    }

    pub fn is_on(&self) -> io::Result<bool> {
        Ok(self.entry()?.is_some())
    }

    pub fn set(&self, on: bool) -> io::Result<()> {
        let user = RegKey::predef(HKEY_CURRENT_USER);
        if on {
            if self.command.encode_wide().count() >= 260 {
                return Err(io::Error::other("Skydocked's path is too long for Windows startup."));
            }
            user.create_subkey_with_flags(RUN, KEY_SET_VALUE)?.0.set_value(&self.name, &self.command)
        } else {
            match user.open_subkey_with_flags(RUN, KEY_SET_VALUE).and_then(|key| key.delete_value(&self.name)) {
                Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
                result => result,
            }
        }
    }

    /// The entry of an older version has the name of the old app ID.
    pub fn follow_rename(&self, old_id: &str) -> io::Result<()> {
        let user = RegKey::predef(HKEY_CURRENT_USER);
        for path in [APPROVED, RUN] {
            let key = match user.open_subkey_with_flags(path, KEY_QUERY_VALUE | KEY_SET_VALUE) {
                Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
                key => key?,
            };
            match key.get_raw_value(old_id) {
                Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
                value => key.set_raw_value(&self.name, &value?)?,
            }
            key.delete_value(old_id)?;
        }
        Ok(())
    }

    pub fn follow_update(&self) -> io::Result<()> {
        if self.entry()?.is_some_and(|old| old != self.command) {
            self.set(true)?;
        }
        Ok(())
    }
}

#[test]
fn startup_quotes_the_entire_program_path() {
    let startup = Autostart::new("test", r"C:\Program Files\Skydocked\skydocked.exe".into());
    assert_eq!(startup.command, r#""C:\Program Files\Skydocked\skydocked.exe" --at-login"#);
}

#[test]
fn an_update_moves_the_entry_of_the_old_app_id_and_keeps_it_turned_off() {
    let user = RegKey::predef(HKEY_CURRENT_USER);
    let [run, approved] = [RUN, APPROVED].map(|path| user.create_subkey(path).unwrap().0);
    let old = Autostart::new("skydocked-test-old", r"C:\old.exe".into());
    let new = Autostart::new("skydocked-test-new", r"C:\new.exe".into());
    new.follow_rename(&old.name).unwrap();
    assert!(!new.is_on().unwrap(), "an update does not turn it on");
    old.set(true).unwrap();
    approved.set_value(&old.name, &"off").unwrap();
    for _ in 0..2 {
        new.follow_rename(&old.name).unwrap();
        new.follow_update().unwrap();
        assert_eq!((old.entry().unwrap(), new.entry().unwrap()), (None, Some(new.command.clone())));
        assert_eq!(approved.get_value::<String, _>(&new.name).unwrap(), "off");
    }
    run.delete_value(&new.name).unwrap();
    approved.delete_value(&new.name).unwrap();
}
