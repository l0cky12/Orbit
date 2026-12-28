package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// The helper runs twice for each command. The outer process owns the lifetime: it starts the inner one in a logon session of its own,
// and ends everything when its input closes. The inner process builds what the command sees. Drive letters belong to a logon session,
// so the workspace drive and the private pipes reach every descendant of the command and nobody else.

const (
	startFailed             = 126
	notFound                = 127
	logonNetCredentialsOnly = 2
	workspaceRights         = "GRGWGX"
)

type command struct {
	Home, Workspace, Cwd, Program string
	Args                          []string
	Env                           map[string]string
	Network                       bool
	Container, Device             string
}

var (
	advapi32   = windows.NewLazySystemDLL("advapi32.dll")
	kernelbase = windows.NewLazySystemDLL("kernelbase.dll")
	userenv    = windows.NewLazySystemDLL("userenv.dll")

	createProcessWithLogon    = advapi32.NewProc("CreateProcessWithLogonW")
	setFileSecurity           = advapi32.NewProc("SetFileSecurityW")
	deriveCapabilitySids      = kernelbase.NewProc("DeriveCapabilitySidsFromName")
	createAppContainerProfile = userenv.NewProc("CreateAppContainerProfile")
	deleteAppContainerProfile = userenv.NewProc("DeleteAppContainerProfile")
)

func utf16(s string) uintptr {
	p, err := windows.UTF16PtrFromString(s)
	if err != nil {
		panic(err)
	}
	return uintptr(unsafe.Pointer(p))
}

// Each home has its own names, so a command of one Orbit cannot open the workspace of another.
func homeID(home string) string {
	sum := sha256.Sum256([]byte(strings.ToLower(filepath.Clean(home))))
	return hex.EncodeToString(sum[:8])
}

func containerPrefix(home string) string { return "orbit." + homeID(home) + "." }

func workspaceSid(home string) (*windows.SID, error) {
	return capabilitySid("orbit.workspace." + homeID(home))
}

func capabilitySid(name string) (*windows.SID, error) {
	var groups, sids **windows.SID
	var groupCount, sidCount uint32
	r, _, err := deriveCapabilitySids.Call(utf16(name), uintptr(unsafe.Pointer(&groups)), uintptr(unsafe.Pointer(&groupCount)), uintptr(unsafe.Pointer(&sids)), uintptr(unsafe.Pointer(&sidCount)))
	if r == 0 || sidCount == 0 {
		return nil, fmt.Errorf("name the capability %s: %w", name, err)
	}
	return *sids, nil
}

func newJob(limits windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION) (windows.Handle, error) {
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return 0, err
	}
	limits.BasicLimitInformation.LimitFlags |= windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	_, err = windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&limits)), uint32(unsafe.Sizeof(limits)))
	return job, err
}

type jobAccounting struct {
	userTime, kernelTime, periodUserTime, periodKernelTime int64
	pageFaults, total, active, terminated                  uint32
}

func waitUntilEmpty(job windows.Handle, patience time.Duration) {
	var use jobAccounting
	for end := time.Now().Add(patience); time.Now().Before(end); time.Sleep(5 * time.Millisecond) {
		err := windows.QueryInformationJobObject(job, windows.JobObjectBasicAccountingInformation, uintptr(unsafe.Pointer(&use)), uint32(unsafe.Sizeof(use)), nil)
		if err != nil || use.active == 0 {
			return
		}
	}
}

func environmentBlock(env []string) ([]uint16, error) {
	var block []uint16
	for _, variable := range env {
		words, err := windows.UTF16FromString(variable)
		if err != nil {
			return nil, err
		}
		block = append(block, words...)
	}
	return append(block, 0, 0), nil
}

func openDirectory(path string) (windows.Handle, error) {
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return 0, err
	}
	return windows.CreateFile(name, windows.FILE_READ_ATTRIBUTES, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE, nil, windows.OPEN_EXISTING, windows.FILE_FLAG_BACKUP_SEMANTICS, 0)
}

// A drive letter of the user, such as one from subst, does not exist in the session of the command. The name of the device does.
func devicePath(path string) (string, error) {
	const volumeNameNT = 2
	h, err := openDirectory(path)
	if err != nil {
		return "", err
	}
	defer windows.CloseHandle(h)
	name := make([]uint16, windows.MAX_LONG_PATH)
	n, err := windows.GetFinalPathNameByHandle(h, &name[0], uint32(len(name)), volumeNameNT)
	if err != nil {
		return "", err
	}
	return windows.UTF16ToString(name[:n]), nil
}

func runSandbox() (int, error) {
	input := json.NewDecoder(os.Stdin)
	var c command
	if err := input.Decode(&c); err != nil {
		return startFailed, err
	}
	var err error
	if c.Device, err = devicePath(c.Workspace); err != nil {
		return startFailed, fmt.Errorf("open the workspace: %w", err)
	}
	c.Container = fmt.Sprintf("%s%d.%s", containerPrefix(c.Home), os.Getpid(), rand.Text()[:8])
	var sid *windows.SID
	name := utf16(c.Container)
	if r, _, _ := createAppContainerProfile.Call(name, name, name, 0, 0, uintptr(unsafe.Pointer(&sid))); r != 0 {
		return startFailed, fmt.Errorf("create the container: %w", windows.Errno(r))
	}
	defer deleteAppContainerProfile.Call(name)

	job, err := newJob(windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION{})
	if err != nil {
		return startFailed, fmt.Errorf("create the job: %w", err)
	}
	inner, feed, err := startInOwnSession(job)
	if err != nil {
		return startFailed, err
	}
	defer windows.CloseHandle(inner)
	var stopped atomic.Bool
	go func() {
		io.Copy(io.Discard, io.MultiReader(input.Buffered(), os.Stdin))
		stopped.Store(true)
		windows.TerminateJobObject(job, 1)
	}()
	err = json.NewEncoder(feed).Encode(c)
	feed.Close()
	if err == nil {
		_, err = windows.WaitForSingleObject(inner, windows.INFINITE)
	}
	windows.TerminateJobObject(job, 1)
	waitUntilEmpty(job, 2*time.Second)
	if stopped.Load() {
		return 1, nil
	}
	if err != nil {
		return startFailed, err
	}
	var code uint32
	err = windows.GetExitCodeProcess(inner, &code)
	return int(code), err
}

// CreateProcessWithLogon is what "runas /netonly" uses. The new session has the same user, but no network identity.
func startInOwnSession(job windows.Handle) (windows.Handle, *os.File, error) {
	executable, err := os.Executable()
	if err != nil {
		return 0, nil, err
	}
	env, err := environmentBlock(os.Environ())
	if err != nil {
		return 0, nil, err
	}
	stdin, feed, err := os.Pipe()
	if err != nil {
		return 0, nil, err
	}
	defer stdin.Close()
	startup := windows.StartupInfo{Flags: windows.STARTF_USESTDHANDLES, StdInput: windows.Handle(stdin.Fd()), StdOutput: windows.Handle(os.Stdout.Fd()), StdErr: windows.Handle(os.Stderr.Fd())}
	startup.Cb = uint32(unsafe.Sizeof(startup))
	for _, h := range []windows.Handle{startup.StdInput, startup.StdOutput, startup.StdErr} {
		if err := windows.SetHandleInformation(h, windows.HANDLE_FLAG_INHERIT, windows.HANDLE_FLAG_INHERIT); err != nil {
			return 0, nil, err
		}
	}
	var process windows.ProcessInformation
	flags := uintptr(windows.CREATE_NO_WINDOW | windows.CREATE_SUSPENDED | windows.CREATE_UNICODE_ENVIRONMENT)
	line := windows.ComposeCommandLine([]string{executable, "sandbox-view"})
	r, _, err := createProcessWithLogon.Call(utf16("orbit"), utf16("."), utf16("none"), logonNetCredentialsOnly, utf16(executable), utf16(line), flags,
		uintptr(unsafe.Pointer(&env[0])), utf16(filepath.Dir(executable)), uintptr(unsafe.Pointer(&startup)), uintptr(unsafe.Pointer(&process)))
	if r == 0 {
		return 0, nil, fmt.Errorf("start a private logon session, which needs the Windows service Secondary Logon: %w", err)
	}
	defer windows.CloseHandle(process.Thread)
	if err = windows.AssignProcessToJobObject(job, process.Process); err == nil {
		_, err = windows.ResumeThread(process.Thread)
	}
	if err != nil {
		windows.TerminateProcess(process.Process, 1)
		windows.CloseHandle(process.Process)
		return 0, nil, err
	}
	return process.Process, feed, nil
}

func prepareSandbox() error {
	var c command
	if err := json.NewDecoder(os.Stdin).Decode(&c); err != nil {
		return err
	}
	removeAbandoned(containerPrefix(c.Home))
	sid, err := workspaceSid(c.Home)
	if err != nil {
		return err
	}
	return admitToWorkspace(c.Workspace, sid)
}

func removeAbandoned(prefix string) {
	entries, _ := os.ReadDir(filepath.Join(os.Getenv("LOCALAPPDATA"), "Packages"))
	for _, entry := range entries {
		owner, found := strings.CutPrefix(entry.Name(), prefix)
		owner, _, _ = strings.Cut(owner, ".")
		pid, err := strconv.ParseUint(owner, 10, 32)
		if !found || err != nil {
			continue
		}
		h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
		if err == nil {
			windows.CloseHandle(h)
			continue
		}
		if errors.Is(err, windows.ERROR_INVALID_PARAMETER) {
			deleteAppContainerProfile.Call(utf16(entry.Name()))
		}
	}
}

// Windows copies an inheritable entry to every file, which takes a while in a large workspace. The entry for the folder itself comes last,
// so a workspace has both only when an earlier run finished.
func admitToWorkspace(path string, sid *windows.SID) error {
	const kind, part = windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION
	sd, err := windows.GetNamedSecurityInfo(path, kind, part)
	if err != nil {
		return err
	}
	acl, _, err := sd.DACL()
	if err != nil {
		return err
	}
	inherited, direct := entriesOf(acl, sid)
	if inherited && direct {
		return nil
	}
	if !inherited {
		if acl, err = withEntry(acl, "(A;OICIIO;"+workspaceRights+"SD;;;"+sid.String()+")"); err != nil {
			return err
		}
	}
	if err = windows.SetNamedSecurityInfo(path, kind, part, nil, nil, acl, nil); err != nil {
		return err
	}
	if sd, err = windows.GetNamedSecurityInfo(path, kind, part); err != nil {
		return err
	}
	if acl, _, err = sd.DACL(); err != nil {
		return err
	}
	if acl, err = withEntry(acl, "(A;;"+workspaceRights+";;;"+sid.String()+")"); err != nil {
		return err
	}
	return setOwnEntries(path, sd, acl)
}

func entriesOf(acl *windows.ACL, sid *windows.SID) (inherited, direct bool) {
	if acl == nil {
		return false, false
	}
	for i := uint32(0); i < uint32(acl.AceCount); i++ {
		var ace *windows.ACCESS_ALLOWED_ACE
		if windows.GetAce(acl, i, &ace) != nil || ace.Header.AceType != windows.ACCESS_ALLOWED_ACE_TYPE || !sid.Equals((*windows.SID)(unsafe.Pointer(&ace.SidStart))) {
			continue
		}
		if ace.Header.AceFlags&windows.INHERIT_ONLY_ACE != 0 {
			inherited = true
		} else if ace.Header.AceFlags&windows.INHERITED_ACE == 0 {
			direct = true
		}
	}
	return inherited, direct
}

func withEntry(acl *windows.ACL, entry string) (*windows.ACL, error) {
	added, err := windows.SecurityDescriptorFromString("D:" + entry)
	if err != nil {
		return nil, err
	}
	extra, _, err := added.DACL()
	if err != nil {
		return nil, err
	}
	var ace *windows.ACCESS_ALLOWED_ACE
	if err := windows.GetAce(extra, 0, &ace); err != nil {
		return nil, err
	}
	return windows.ACLFromEntries([]windows.EXPLICIT_ACCESS{{
		AccessPermissions: ace.Mask,
		AccessMode:        windows.GRANT_ACCESS,
		Inheritance:       uint32(ace.Header.AceFlags),
		Trustee:           windows.TRUSTEE{TrusteeForm: windows.TRUSTEE_IS_SID, TrusteeValue: windows.TrusteeValueFromSID((*windows.SID)(unsafe.Pointer(&ace.SidStart)))},
	}}, acl)
}

func setOwnEntries(path string, current *windows.SECURITY_DESCRIPTOR, acl *windows.ACL) error {
	next, err := windows.NewSecurityDescriptor()
	if err != nil {
		return err
	}
	if err := next.SetDACL(acl, true, false); err != nil {
		return err
	}
	control, _, err := current.Control()
	if err != nil {
		return err
	}
	const kept = windows.SE_DACL_AUTO_INHERITED | windows.SE_DACL_PROTECTED
	if err := next.SetControl(kept, control&kept); err != nil {
		return err
	}
	if r, _, err := setFileSecurity.Call(utf16(path), windows.DACL_SECURITY_INFORMATION, uintptr(unsafe.Pointer(next))); r == 0 {
		return err
	}
	return nil
}
