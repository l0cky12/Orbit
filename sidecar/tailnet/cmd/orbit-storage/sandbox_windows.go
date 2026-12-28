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
	"unsafe"

	"golang.org/x/sys/windows"
)

// The helper starts one command in an AppContainer and ends everything it started when the command ends or the input of the helper closes.

const (
	startFailed     = 126
	notFound        = 127
	workspaceRights = "GRGWGX"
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

// Each home has its own names, so a command of one Skydocked cannot open the workspace of another.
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

type jobAccounting struct {
	userTime, kernelTime, periodUserTime, periodKernelTime int64
	pageFaults, total, active, terminated                  uint32
}

func activeIn(job windows.Handle) uint32 {
	var use jobAccounting
	if windows.QueryInformationJobObject(job, windows.JobObjectBasicAccountingInformation, uintptr(unsafe.Pointer(&use)), uint32(unsafe.Sizeof(use)), nil) != nil {
		return 0
	}
	return use.active
}

func openDirectory(path string) (windows.Handle, error) {
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return 0, err
	}
	return windows.CreateFile(name, windows.FILE_READ_ATTRIBUTES, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE, nil, windows.OPEN_EXISTING, windows.FILE_FLAG_BACKUP_SEMANTICS, 0)
}

// A drive letter of the user, such as one from subst, does not exist in the view of the command. The name of the device does.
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
	var container *windows.SID
	name := utf16(c.Container)
	if r, _, _ := createAppContainerProfile.Call(name, name, name, 0, 0, uintptr(unsafe.Pointer(&container))); r != 0 {
		return startFailed, fmt.Errorf("create the container: %w", windows.Errno(r))
	}
	defer deleteAppContainerProfile.Call(name)
	job, err := limitedJob()
	if err != nil {
		return startFailed, fmt.Errorf("limit the command: %w", err)
	}
	var stopped atomic.Bool
	go func() {
		io.Copy(io.Discard, io.MultiReader(input.Buffered(), os.Stdin))
		stopped.Store(true)
		windows.TerminateJobObject(job, 1)
	}()
	code, err := runInView(c, container, job, &stopped)
	if stopped.Load() {
		return 1, nil
	}
	return code, err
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
