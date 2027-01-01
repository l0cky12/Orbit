//! A package installs a desktop file that opens Bot template links in Skydocked. An AppImage has to register itself.

use std::{fs, io, path::Path, process::Command};

use crate::{autostart::Program, store::replace_file};

/// Shared links from before the rename use the old name.
const SCHEMES: [&str; 2] = ["skydocked-bot", "orbit-bot"];
const ENTRY: &str = "orbit-bot-links.desktop";

pub fn register(program: &Program, data: &Path) -> io::Result<()> {
    let folder = data.join("applications");
    fs::create_dir_all(&folder)?;
    replace_file(&folder.join(ENTRY), &program.link_entry(&SCHEMES)?)?;
    // Only a cache. `xdg-mime` below is what makes Skydocked the default.
    let _ = Command::new("update-desktop-database").arg(&folder).status();
    for scheme in SCHEMES {
        let links = format!("x-scheme-handler/{scheme}");
        // Under KDE, `xdg-mime default` replaces a symlinked mimeapps.list with a plain file, so it runs only when needed.
        let current = Command::new("xdg-mime").args(["query", "default", &links]).output()?;
        if String::from_utf8_lossy(&current.stdout).trim() == ENTRY {
            continue;
        }
        let status = Command::new("xdg-mime").args(["default", ENTRY, &links]).status()?;
        if !status.success() {
            return Err(io::Error::other(format!("xdg-mime stopped with {status}")));
        }
    }
    Ok(())
}
