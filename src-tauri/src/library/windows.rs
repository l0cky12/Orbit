use std::{
    fs::{File, OpenOptions},
    os::windows::{
        fs::{MetadataExt, OpenOptionsExt},
        io::{AsRawHandle, FromRawHandle},
    },
    path::{Component, Prefix},
    ptr::{null, null_mut},
};

use windows_sys::{
    Wdk::{
        Foundation::OBJECT_ATTRIBUTES,
        Storage::FileSystem::{
            FILE_DIRECTORY_FILE, FILE_NON_DIRECTORY_FILE, FILE_OPEN, FILE_OPEN_REPARSE_POINT, FILE_SYNCHRONOUS_IO_NONALERT, NtCreateFile,
        },
    },
    Win32::{
        Foundation::{OBJ_CASE_INSENSITIVE, OBJ_DONT_REPARSE, UNICODE_STRING},
        Storage::FileSystem::{
            BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
            FILE_GENERIC_READ, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, GetFileInformationByHandle,
        },
        System::IO::IO_STATUS_BLOCK,
    },
};

use crate::agentd::LocalFiles;

pub(super) fn open_workspace_file(workspace: &LocalFiles, path: &str) -> Option<File> {
    let root = &workspace.root;
    if !root.is_absolute() || !matches!(root.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_))) {
        return None;
    }
    if path.len() > 4096 || path.contains(['\\', ':', '\0']) || path.split('/').any(|part| part.is_empty() || part.ends_with(['.', ' '])) {
        return None;
    }
    let mut folder =
        OpenOptions::new().read(true).custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT).open(root).ok()?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: folder owns the handle and info is writable for the duration of the call.
    if unsafe { GetFileInformationByHandle(folder.as_raw_handle(), &mut info) } == 0
        || info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
    {
        return None;
    }
    let index = (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow);
    if index == 0 || workspace.identity != format!("{}:{index}", info.dwVolumeSerialNumber) || !folder.metadata().ok()?.is_dir() {
        return None;
    }
    // Open one component at a time against the checked parent handle. A rename cannot redirect the next lookup.
    let mut parts = path.split('/').peekable();
    while let Some(name) = parts.next() {
        let directory = parts.peek().is_some();
        let mut wide: Vec<u16> = name.encode_utf16().collect();
        let length = u16::try_from(wide.len() * 2).ok()?;
        let name = UNICODE_STRING { Length: length, MaximumLength: length, Buffer: wide.as_mut_ptr() };
        let attributes = OBJECT_ATTRIBUTES {
            Length: size_of::<OBJECT_ATTRIBUTES>() as u32,
            RootDirectory: folder.as_raw_handle(),
            ObjectName: &name,
            Attributes: OBJ_CASE_INSENSITIVE | OBJ_DONT_REPARSE,
            ..Default::default()
        };
        let kind = if directory { FILE_DIRECTORY_FILE } else { FILE_NON_DIRECTORY_FILE };
        let mut handle = null_mut();
        // SAFETY: the parent, UTF-16 name and output storage remain live through the synchronous open.
        let status = unsafe {
            NtCreateFile(
                &mut handle,
                FILE_GENERIC_READ,
                &attributes,
                &mut IO_STATUS_BLOCK::default(),
                null(),
                0,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                FILE_OPEN,
                kind | FILE_OPEN_REPARSE_POINT | FILE_SYNCHRONOUS_IO_NONALERT,
                null(),
                0,
            )
        };
        if status != 0 || handle.is_null() {
            return None;
        }
        // SAFETY: a successful NtCreateFile returns a fresh owned handle.
        let file = unsafe { File::from_raw_handle(handle) };
        let metadata = file.metadata().ok()?;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return None;
        }
        if !directory {
            return metadata.is_file().then_some(file);
        }
        folder = file;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, process::Command};

    #[test]
    fn local_reads_require_the_same_root_and_reject_junctions_and_streams() {
        let home = tempfile::tempdir().unwrap();
        let root = home.path().join("workspace");
        fs::create_dir_all(root.join("docs")).unwrap();
        fs::write(root.join("docs/été.txt"), "hello").unwrap();
        fs::write(home.path().join("private.txt"), "outside").unwrap();
        let id = Command::new("node")
            .args(["-e", "const s=require('fs').statSync(process.argv[1],{bigint:true});process.stdout.write(s.dev+':'+s.ino)"])
            .arg(&root)
            .output()
            .unwrap();
        assert!(id.status.success());
        let mut workspace = LocalFiles { root: root.clone(), identity: String::from_utf8(id.stdout).unwrap() };
        let file = open_workspace_file(&workspace, "docs/été.txt").unwrap();
        assert_eq!(std::io::read_to_string(file).unwrap(), "hello");
        let junction = Command::new("node")
            .args(["-e", "require('fs').symlinkSync(process.argv[1],process.argv[2],'junction')"])
            .arg(home.path())
            .arg(root.join("outside"))
            .status()
            .unwrap();
        assert!(junction.success());
        for path in
            ["", ".", "..", "docs", "/docs/été.txt", "../private.txt", "docs/../docs/été.txt", "docs/été.txt::$DATA", "outside/private.txt"]
        {
            assert!(open_workspace_file(&workspace, path).is_none(), "{path}");
        }
        workspace.identity = "0:0".into();
        assert!(open_workspace_file(&workspace, "docs/été.txt").is_none());
    }
}
