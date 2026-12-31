//! Moves the folders of the old app ID to the new one.
//!
//! The old name stays as a link, so an older version that the user goes back to finds the same data.

use std::{
    fs, io,
    path::{Path, PathBuf},
};

/// Gives a folder its new name. It can stop anywhere, because the next start continues from what it finds.
pub fn rename(old: &Path, new: &Path) -> io::Result<()> {
    let waiting = old.with_extension("link");
    let old_is_gone = is_gone(old)?;
    if leads_to(new, old) {
        return if old_is_gone { remove_link(new) } else { Ok(()) };
    }
    if leads_to(old, new) {
        return Ok(());
    }
    if old_is_gone {
        return if leads_to(&waiting, new) { fs::rename(&waiting, old) } else { Ok(()) };
    }
    if fs::symlink_metadata(new).is_ok() {
        return Err(io::Error::new(io::ErrorKind::AlreadyExists, "both the old and the new folder have data"));
    }
    let linked = leads_to(&waiting, new) || link(new, &waiting).is_ok();
    if fs::rename(old, new).is_err() {
        // Windows does not rename a folder with an open file, and Linux does not rename a mounted one.
        if linked {
            remove_link(&waiting)?;
        }
        return link(old, new);
    }
    if linked { fs::rename(&waiting, old) } else { Ok(()) }
}

/// The old folder when it could not move, so the user keeps the data and the app still starts.
pub fn in_use(old: PathBuf, new: PathBuf) -> PathBuf {
    if leads_to(&old, &new) || new.exists() || is_gone(&old).unwrap_or(false) { new } else { old }
}

/// A folder on a network drive that does not answer is not gone.
fn is_gone(folder: &Path) -> io::Result<bool> {
    match fs::symlink_metadata(folder) {
        Ok(_) => Ok(false),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(true),
        Err(error) => Err(error),
    }
}

fn leads_to(link: &Path, folder: &Path) -> bool {
    fs::read_link(link).is_ok_and(|target| target == folder)
}

#[cfg(unix)]
fn link(target: &Path, at: &Path) -> io::Result<()> {
    std::os::unix::fs::symlink(target, at)
}

#[cfg(unix)]
fn remove_link(link: &Path) -> io::Result<()> {
    fs::remove_file(link)
}

/// Windows lets only administrators make a symbolic link. Everyone can make a junction.
#[cfg(windows)]
fn link(target: &Path, at: &Path) -> io::Result<()> {
    use std::{os::windows::process::CommandExt, process::Command};
    use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

    let made = Command::new("cmd")
        .raw_arg(format!(r#"/d /c mklink /J "{}" "{}""#, at.display(), target.display()))
        .creation_flags(CREATE_NO_WINDOW)
        .output()?;
    if made.status.success() { Ok(()) } else { Err(io::Error::other(format!("mklink stopped with {}", made.status))) }
}

#[cfg(windows)]
fn remove_link(link: &Path) -> io::Result<()> {
    fs::remove_dir(link)
}

#[cfg(test)]
mod tests {
    use tempfile::TempDir;

    use super::*;

    fn folders() -> (TempDir, PathBuf, PathBuf) {
        let home = tempfile::tempdir().unwrap();
        let (old, new) = (home.path().join("io.github.l0cky12.Orbit"), home.path().join("com.skydocked.Desktop"));
        (home, old, new)
    }

    fn write(folder: &Path, text: &str) {
        fs::create_dir_all(folder).unwrap();
        fs::write(folder.join("chats"), text).unwrap();
    }

    fn read(folder: &Path) -> String {
        fs::read_to_string(folder.join("chats")).unwrap()
    }

    fn names(home: &TempDir) -> Vec<String> {
        let mut names: Vec<_> = fs::read_dir(home).unwrap().map(|file| file.unwrap().file_name().into_string().unwrap()).collect();
        names.sort();
        names
    }

    #[test]
    fn both_names_lead_to_the_same_data() {
        let (home, old, new) = folders();
        write(&old, "mine");
        for _ in 0..2 {
            rename(&old, &new).unwrap();
            assert_eq!(names(&home), ["com.skydocked.Desktop", "io.github.l0cky12.Orbit"]);
            assert_eq!(read(&new), "mine");
        }
        write(&old, "written by an older version");
        rename(&old, &new).unwrap();
        assert_eq!(read(&new), "written by an older version");
    }

    #[test]
    fn a_new_user_gets_no_old_name() {
        let (home, old, new) = folders();
        rename(&old, &new).unwrap();
        assert!(names(&home).is_empty());
        write(&new, "mine");
        rename(&old, &new).unwrap();
        assert_eq!(names(&home), ["com.skydocked.Desktop"]);
    }

    #[test]
    fn it_continues_wherever_it_stopped() {
        for renamed in [false, true] {
            let (home, old, new) = folders();
            write(&old, "mine");
            link(&new, &old.with_extension("link")).unwrap();
            if renamed {
                fs::rename(&old, &new).unwrap();
            }
            rename(&old, &new).unwrap();
            assert_eq!(names(&home), ["com.skydocked.Desktop", "io.github.l0cky12.Orbit"]);
            assert_eq!((read(&old), read(&new)), ("mine".into(), "mine".into()));
        }
    }

    #[test]
    fn a_folder_that_the_user_moved_to_another_disk_stays_there() {
        let (home, old, new) = folders();
        let disk = home.path().join("disk");
        write(&disk, "mine");
        link(&disk, &old).unwrap();
        for _ in 0..2 {
            rename(&old, &new).unwrap();
            assert_eq!((read(&disk), read(&old), read(&new)), ("mine".into(), "mine".into(), "mine".into()));
        }
    }

    #[test]
    fn it_never_mixes_two_folders_with_data() {
        let (_home, old, new) = folders();
        write(&old, "old");
        write(&new, "new");
        assert_eq!(rename(&old, &new).unwrap_err().kind(), io::ErrorKind::AlreadyExists);
        assert_eq!((read(&old), read(&new)), ("old".into(), "new".into()));
    }

    #[test]
    fn the_app_starts_after_the_user_deletes_either_name() {
        let (_home, old, new) = folders();
        link(&old, &new).unwrap();
        rename(&old, &new).unwrap();
        let folder = in_use(old.clone(), new.clone());
        assert_eq!(folder, new);
        write(&folder, "fresh");

        rename(&old, &new).unwrap();
        fs::remove_dir_all(&new).unwrap();
        link(&new, &old).unwrap();
        rename(&old, &new).unwrap();
        write(&in_use(old, new.clone()), "fresh");
        assert_eq!(read(&new), "fresh");
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_that_cannot_be_read_is_not_taken_for_missing() {
        use std::os::unix::fs::PermissionsExt;

        let home = tempfile::tempdir().unwrap();
        let drive = home.path().join("drive");
        let (old, new) = (drive.join("old"), home.path().join("new"));
        write(&old, "mine");
        fs::set_permissions(&drive, fs::Permissions::from_mode(0o000)).unwrap();
        assert!(rename(&old, &new).is_err());
        assert_eq!(in_use(old.clone(), new.clone()), old);
        fs::set_permissions(&drive, fs::Permissions::from_mode(0o700)).unwrap();
        rename(&old, &new).unwrap();
        assert_eq!(read(&new), "mine");
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_that_cannot_move_stays_in_use() {
        use std::os::unix::fs::PermissionsExt;

        let (home, old, new) = folders();
        write(&old, "mine");
        fs::set_permissions(home.path(), fs::Permissions::from_mode(0o500)).unwrap();
        assert!(rename(&old, &new).is_err());
        assert_eq!(in_use(old.clone(), new.clone()), old);

        fs::set_permissions(home.path(), fs::Permissions::from_mode(0o700)).unwrap();
        rename(&old, &new).unwrap();
        assert_eq!(in_use(old, new.clone()), new);
        assert_eq!(read(&new), "mine");
    }

    #[cfg(windows)]
    #[test]
    fn an_open_file_does_not_hide_the_data() {
        let (_home, old, new) = folders();
        write(&old, "mine");
        let open = fs::File::open(old.join("chats")).unwrap();
        rename(&old, &new).unwrap();
        assert_eq!(read(&new), "mine");
        drop(open);
        rename(&old, &new).unwrap();
        assert_eq!((read(&old), read(&new)), ("mine".into(), "mine".into()));
    }
}
