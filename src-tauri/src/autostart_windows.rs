use std::{ffi::OsString, io, os::windows::ffi::OsStrExt, path::PathBuf};
use winreg::{
    RegKey,
    enums::{HKEY_CURRENT_USER, KEY_SET_VALUE},
};

pub const AT_LOGIN: &str = "--at-login";
const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";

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
