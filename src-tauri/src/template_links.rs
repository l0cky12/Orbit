//! A package installs a desktop file that opens Bot template links in Orbit. An AppImage has to register itself.

use std::{fs, io, path::Path, process::Command};

use crate::{autostart::Program, store::replace_file};

const SCHEME: &str = "orbit-bot";
const ENTRY: &str = "orbit-bot-links.desktop";

pub fn register(program: &Program, data: &Path) -> io::Result<()> {
    let folder = data.join("applications");
    fs::create_dir_all(&folder)?;
    replace_file(&folder.join(ENTRY), &program.link_entry(SCHEME)?)?;
    // Only a cache. `xdg-mime` below is what makes Orbit the default.
    let _ = Command::new("update-desktop-database").arg(&folder).status();
    let status = Command::new("xdg-mime").args(["default", ENTRY, &format!("x-scheme-handler/{SCHEME}")]).status()?;
    if status.success() { Ok(()) } else { Err(io::Error::other(format!("xdg-mime stopped with {status}"))) }
}
