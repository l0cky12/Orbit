use std::{
    io,
    net::Ipv4Addr,
    os::windows::{
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
        process::CommandExt,
    },
    process::{Child, Command, Stdio},
    ptr::{null, null_mut},
};

use windows_sys::Win32::{
    Foundation::{ERROR_INSUFFICIENT_BUFFER, ERROR_SUCCESS, HANDLE},
    NetworkManagement::IpHelper::{
        GetExtendedTcpTable, MIB_TCP_STATE_CLOSED, MIB_TCP_STATE_LISTEN, MIB_TCP_STATE_TIME_WAIT, MIB_TCPROW_OWNER_PID,
        MIB_TCPTABLE_OWNER_PID, TCP_TABLE_OWNER_PID_ALL,
    },
    Networking::WinSock::AF_INET,
    Security::{EqualSid, GetTokenInformation, SECURITY_MAX_SID_SIZE, TOKEN_QUERY, TOKEN_USER, TokenUser},
    System::{
        JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
            JobObjectExtendedLimitInformation, SetInformationJobObject,
        },
        Threading::{CREATE_NO_WINDOW, GetCurrentProcess, OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION},
    },
};

pub(super) fn spawn(command: &mut Command) -> io::Result<(Child, OwnedHandle)> {
    // SAFETY: null security attributes create a non-inheritable, unnamed job.
    let job = unsafe { CreateJobObjectW(null(), null()) };
    if job.is_null() {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: CreateJobObjectW returned a new handle owned by this process.
    let job = unsafe { OwnedHandle::from_raw_handle(job) };
    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    // SAFETY: the job stays open and the structure matches the information class.
    if unsafe {
        SetInformationJobObject(
            job.as_raw_handle(),
            JobObjectExtendedLimitInformation,
            (&raw const limits).cast(),
            size_of_val(&limits) as u32,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    let mut child = command.creation_flags(CREATE_NO_WINDOW).env("SKYDOCKED_AGENTD_PARENT", "1").stdin(Stdio::piped()).spawn()?;
    // SAFETY: both handles stay open throughout assignment.
    if unsafe { AssignProcessToJobObject(job.as_raw_handle(), child.as_raw_handle()) } == 0 {
        let error = io::Error::last_os_error();
        let _ = child.kill();
        let _ = child.wait();
        return Err(error);
    }
    Ok((child, job))
}

// TOKEN_USER contains a pointer into its own output buffer. Keep the allocation stable.
fn token_user(process: HANDLE) -> io::Result<Box<[usize]>> {
    let mut token = null_mut();
    // SAFETY: process is live and token receives a newly owned handle on success.
    if unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let token = unsafe { OwnedHandle::from_raw_handle(token) };
    let bytes = size_of::<TOKEN_USER>() + SECURITY_MAX_SID_SIZE as usize;
    let mut user = vec![0usize; bytes.div_ceil(size_of::<usize>())].into_boxed_slice();
    // SAFETY: the allocation is pointer-aligned and holds at least bytes bytes.
    if unsafe { GetTokenInformation(token.as_raw_handle(), TokenUser, user.as_mut_ptr().cast(), bytes as u32, &mut 0) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(user)
}

pub(super) fn serves_port(port: u16) -> io::Result<bool> {
    let mut buffer = Vec::<u32>::new();
    let mut bytes = 0;
    for _ in 0..5 {
        let table = if buffer.is_empty() { null_mut() } else { buffer.as_mut_ptr().cast() };
        // SAFETY: bytes is zero for the size query, then bounded by the DWORD-aligned allocation.
        match unsafe { GetExtendedTcpTable(table, &mut bytes, 0, AF_INET.into(), TCP_TABLE_OWNER_PID_ALL, 0) } {
            ERROR_INSUFFICIENT_BUFFER => buffer.resize((bytes as usize).div_ceil(size_of::<u32>()), 0),
            ERROR_SUCCESS => {
                let count = buffer[0] as usize;
                let offset = std::mem::offset_of!(MIB_TCPTABLE_OWNER_PID, table);
                if count > size_of_val(buffer.as_slice()).saturating_sub(offset) / size_of::<MIB_TCPROW_OWNER_PID>() {
                    return Err(io::Error::other("incomplete TCP table"));
                }
                // SAFETY: the table contains count initialized DWORD-aligned rows, bounded above.
                let rows = unsafe { std::slice::from_raw_parts(table.byte_add(offset).cast::<MIB_TCPROW_OWNER_PID>(), count) };
                let current = token_user(unsafe { GetCurrentProcess() })?;
                return only_this_user_serves(port, rows, |pid| {
                    // SAFETY: OpenProcess returns an owned handle or null for an inaccessible or exited process.
                    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
                    if process.is_null() {
                        return Err(io::Error::last_os_error());
                    }
                    let process = unsafe { OwnedHandle::from_raw_handle(process) };
                    let owner = token_user(process.as_raw_handle())?;
                    // SAFETY: both TokenUser buffers and their embedded SIDs remain live during comparison.
                    unsafe {
                        let sid = |user: &[usize]| (*user.as_ptr().cast::<TOKEN_USER>()).User.Sid;
                        Ok(EqualSid(sid(&current), sid(&owner)) != 0)
                    }
                });
            }
            error => return Err(io::Error::from_raw_os_error(error as i32)),
        }
    }
    Err(io::Error::other("TCP table changed while checking agentd"))
}

fn only_this_user_serves(port: u16, rows: &[MIB_TCPROW_OWNER_PID], mut owned: impl FnMut(u32) -> io::Result<bool>) -> io::Result<bool> {
    let localhost = u32::from_ne_bytes(Ipv4Addr::LOCALHOST.octets());
    let mut listens = false;
    let mut verified = None;
    for row in rows {
        let state = row.dwState as i32;
        if u16::from_be(row.dwLocalPort as u16) != port
            || ![localhost, 0].contains(&row.dwLocalAddr)
            || matches!(state, MIB_TCP_STATE_CLOSED | MIB_TCP_STATE_TIME_WAIT)
        {
            continue;
        }
        if verified != Some(row.dwOwningPid) {
            if row.dwOwningPid == 0 || !owned(row.dwOwningPid)? {
                return Ok(false);
            }
            verified = Some(row.dwOwningPid);
        }
        listens |= row.dwLocalAddr == localhost && state == MIB_TCP_STATE_LISTEN;
    }
    Ok(listens)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{TcpListener, TcpStream};
    use windows_sys::Win32::NetworkManagement::IpHelper::MIB_TCP_STATE_ESTAB;

    #[test]
    fn listener_and_accepted_socket_belong_to_this_account() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let addr = listener.local_addr().unwrap();
        let _client = TcpStream::connect(addr).unwrap();
        let _accepted = listener.accept().unwrap();
        assert!(serves_port(addr.port()).unwrap());
        drop(listener);
        assert!(!serves_port(addr.port()).unwrap());
    }

    #[test]
    fn only_an_exclusive_same_user_loopback_listener_counts() {
        let listener = MIB_TCPROW_OWNER_PID {
            dwLocalAddr: u32::from_ne_bytes(Ipv4Addr::LOCALHOST.octets()),
            dwLocalPort: 7717u16.to_be().into(),
            dwState: MIB_TCP_STATE_LISTEN as u32,
            dwOwningPid: 10,
            ..Default::default()
        };
        let other = MIB_TCPROW_OWNER_PID { dwOwningPid: 20, ..listener };
        let served = |rows: &[_]| only_this_user_serves(7717, rows, |pid| Ok(pid == 10)).unwrap();
        assert!(served(&[listener]));
        assert!(!served(&[other]));
        assert!(!served(&[MIB_TCPROW_OWNER_PID { dwLocalAddr: 0, ..listener }]));
        assert!(!served(&[listener, MIB_TCPROW_OWNER_PID { dwLocalAddr: 0, ..other }]));
        assert!(!served(&[listener, MIB_TCPROW_OWNER_PID { dwState: MIB_TCP_STATE_ESTAB as u32, ..other }]));
        assert!(served(&[listener, MIB_TCPROW_OWNER_PID { dwState: MIB_TCP_STATE_TIME_WAIT as u32, ..other }]));
        assert!(only_this_user_serves(7717, &[listener], |_| Err(io::ErrorKind::PermissionDenied.into())).is_err());
    }

    #[test]
    fn closing_the_job_stops_the_child_even_with_stdin_open() {
        use windows_sys::Win32::{
            Foundation::{WAIT_OBJECT_0, WAIT_TIMEOUT},
            System::Threading::WaitForSingleObject,
        };
        let mut command = Command::new("cmd.exe");
        command.args(["/d", "/q"]).stdout(Stdio::null());
        let (mut child, job) = spawn(&mut command).unwrap();
        let _stdin = child.stdin.take();
        // SAFETY: child retains its process handle for both waits.
        let wait = |ms| unsafe { WaitForSingleObject(child.as_raw_handle(), ms) };
        assert_eq!(wait(100), WAIT_TIMEOUT);
        drop(job);
        assert_eq!(wait(5000), WAIT_OBJECT_0);
        child.wait().unwrap();
    }
}
