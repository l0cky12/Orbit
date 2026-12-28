package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	workspaceDrive        = "W:"
	maxProcesses          = 1024
	maxCommandLine        = 32_767
	attributeJobs         = 0x0002000D
	attributeCapabilities = 0x00020009
	symbolicLinkAllAccess = 0xF0001
	stationAllAccess      = 0x37F
	desktopAllAccess      = 0x1FF
	allUILimits           = 0xFF
)

type securityCapabilities struct {
	container    *windows.SID
	capabilities *windows.SIDAndAttributes
	count        uint32
	_            uint32
}

type memoryStatus struct {
	length, load                                                    uint32
	physical, available, pageFile, freePageFile, virtual, free, ext uint64
}

var (
	kernel32 = windows.NewLazySystemDLL("kernel32.dll")
	ntdll    = windows.NewLazySystemDLL("ntdll.dll")
	user32   = windows.NewLazySystemDLL("user32.dll")

	globalMemoryStatus       = kernel32.NewProc("GlobalMemoryStatusEx")
	createSymbolicLinkObject = ntdll.NewProc("NtCreateSymbolicLinkObject")
	createWindowStation      = user32.NewProc("CreateWindowStationW")
	setProcessWindowStation  = user32.NewProc("SetProcessWindowStation")
	createDesktop            = user32.NewProc("CreateDesktopW")
	getUserObjectInformation = user32.NewProc("GetUserObjectInformationW")
	deriveAppContainerSid    = userenv.NewProc("DeriveAppContainerSidFromAppContainerName")
)

func runView() (int, error) {
	var c command
	if err := json.NewDecoder(os.Stdin).Decode(&c); err != nil {
		return startFailed, err
	}
	var container *windows.SID
	if r, _, _ := deriveAppContainerSid.Call(utf16(c.Container), uintptr(unsafe.Pointer(&container))); r != 0 {
		return startFailed, fmt.Errorf("find the container: %w", windows.Errno(r))
	}
	// Windows refuses pipe names outside LOCAL to a container, and libuv then retries forever. Without the volume names, a program
	// keeps the path on the workspace drive instead of the real one, whose parent folders it cannot see.
	links := map[string]string{workspaceDrive: c.Device, "pipe": `\Device\NamedPipe\LOCAL`, "MountPointManager": `\Device\OrbitNone`}
	if !containersOpenNul() {
		path, err := emptyFile(c.Container)
		if err != nil {
			return startFailed, fmt.Errorf("replace NUL: %w", err)
		}
		links["NUL"] = path
	}
	for name, target := range links {
		if err := linkInSession(name, target, container); err != nil {
			return startFailed, fmt.Errorf("map %s: %w", name, err)
		}
	}
	desktop, err := ownDesktop(container)
	if err != nil {
		return startFailed, fmt.Errorf("create a desktop: %w", err)
	}
	env := viewEnvironment(c)
	program, err := findProgram(c, env)
	if err != nil {
		if errors.Is(err, exec.ErrNotFound) || errors.Is(err, os.ErrNotExist) {
			return notFound, fmt.Errorf("%s: not found", c.Program)
		}
		return startFailed, err
	}
	return startContained(c, container, desktop, program, env)
}

// Windows Server 2025 and older versions refuse NUL to a container. Git needs it, and Node opens it for each program whose output it ignores.
func containersOpenNul() bool {
	nul, err := windows.UTF16PtrFromString(`\\.\NUL`)
	if err != nil {
		return false
	}
	h, err := windows.CreateFile(nul, windows.READ_CONTROL, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE, nil, windows.OPEN_EXISTING, 0, 0)
	if err != nil {
		return false
	}
	defer windows.CloseHandle(h)
	sd, err := windows.GetSecurityInfo(h, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		return false
	}
	acl, _, err := sd.DACL()
	everyContainer, sidErr := windows.CreateWellKnownSid(windows.WinBuiltinAnyPackageSid)
	if err != nil || sidErr != nil {
		return false
	}
	_, direct := entriesOf(acl, everyContainer)
	return direct
}

func containerFolder(container string) string {
	return filepath.Join(os.Getenv("LOCALAPPDATA"), "Packages", container, "AC")
}

// It keeps what a program writes to it until the next redirection to NUL, and cmd.exe cannot redirect to it twice at the same time.
func emptyFile(container string) (string, error) {
	folder := filepath.Join(containerFolder(container), "Temp")
	file, err := os.Create(filepath.Join(folder, "nothing"))
	if err != nil {
		return "", err
	}
	device, err := devicePath(folder)
	return device + `\nothing`, errors.Join(err, file.Close())
}

func linkInSession(name, target string, container *windows.SID) error {
	sd, err := windows.SecurityDescriptorFromString("D:(A;;GA;;;OW)(A;;GA;;;SY)(A;;GR;;;BU)(A;;GR;;;" + container.String() + ")")
	if err != nil {
		return err
	}
	from, err := windows.NewNTUnicodeString(`\??\` + name)
	if err != nil {
		return err
	}
	to, err := windows.NewNTUnicodeString(target)
	if err != nil {
		return err
	}
	object := windows.OBJECT_ATTRIBUTES{ObjectName: from, Attributes: windows.OBJ_CASE_INSENSITIVE, SecurityDescriptor: sd}
	object.Length = uint32(unsafe.Sizeof(object))
	var link windows.Handle // The link exists until this process ends.
	if status, _, _ := createSymbolicLinkObject.Call(uintptr(unsafe.Pointer(&link)), symbolicLinkAllAccess, uintptr(unsafe.Pointer(&object)), uintptr(unsafe.Pointer(to))); status != 0 {
		return windows.NTStatus(status)
	}
	return nil
}

// On the desktop of the user, a command could take pictures of the screen.
func ownDesktop(container *windows.SID) (string, error) {
	const objectName = 2
	sd, err := windows.SecurityDescriptorFromString("D:(A;;GA;;;OW)(A;;GA;;;SY)(A;;GA;;;BU)(A;;GA;;;" + container.String() + ")S:(ML;;NW;;;LW)")
	if err != nil {
		return "", err
	}
	security := windows.SecurityAttributes{SecurityDescriptor: sd}
	security.Length = uint32(unsafe.Sizeof(security))
	station, _, err := createWindowStation.Call(0, 0, stationAllAccess, uintptr(unsafe.Pointer(&security)))
	if station == 0 {
		return "", err
	}
	if r, _, err := setProcessWindowStation.Call(station); r == 0 {
		return "", err
	}
	if r, _, err := createDesktop.Call(utf16("default"), 0, 0, 0, desktopAllAccess, uintptr(unsafe.Pointer(&security))); r == 0 {
		return "", err
	}
	name := make([]uint16, 256)
	var needed uint32
	if r, _, err := getUserObjectInformation.Call(station, objectName, uintptr(unsafe.Pointer(&name[0])), uintptr(len(name)*2), uintptr(unsafe.Pointer(&needed))); r == 0 {
		return "", err
	}
	return windows.UTF16ToString(name) + `\default`, nil
}

// Windows points LOCALAPPDATA, TEMP and TMP to the folder of the container, which is deleted with it.
func viewEnvironment(c command) []string {
	folder := containerFolder(c.Container)
	env := map[string]string{"APPDATA": folder, "USERPROFILE": folder}
	for name, value := range c.Env {
		if upper := strings.ToUpper(name); upper == "APPDATA" || upper == "USERPROFILE" {
			delete(env, upper)
		}
		env[name] = value
	}
	var list []string
	for name, value := range env {
		list = append(list, name+"="+value)
	}
	slices.SortFunc(list, func(a, b string) int { return strings.Compare(strings.ToUpper(a), strings.ToUpper(b)) })
	return list
}

func findProgram(c command, env []string) (string, error) {
	for _, variable := range env {
		if name, value, _ := strings.Cut(variable, "="); strings.EqualFold(name, "PATH") || strings.EqualFold(name, "PATHEXT") {
			if err := os.Setenv(name, value); err != nil {
				return "", err
			}
		}
	}
	path, err := exec.LookPath(c.Program)
	if err != nil {
		return "", err
	}
	if extension := strings.ToLower(filepath.Ext(path)); extension == ".bat" || extension == ".cmd" {
		// cmd.exe reads the arguments of a batch file again, so they could run something that the approval card does not show.
		return "", fmt.Errorf("%s is a batch file. Run cmd.exe with the arguments /d /c %s instead", filepath.Base(path), c.Program)
	}
	return path, nil
}

func startContained(c command, container *windows.SID, desktop, program string, env []string) (int, error) {
	workspace, err := workspaceSid(c.Home)
	if err != nil {
		return startFailed, err
	}
	capabilities := []windows.SIDAndAttributes{{Sid: workspace, Attributes: windows.SE_GROUP_ENABLED}}
	if c.Network {
		for _, name := range []string{"internetClient", "privateNetworkClientServer"} {
			sid, err := capabilitySid(name)
			if err != nil {
				return startFailed, err
			}
			capabilities = append(capabilities, windows.SIDAndAttributes{Sid: sid, Attributes: windows.SE_GROUP_ENABLED})
		}
	}
	security := securityCapabilities{container: container, capabilities: &capabilities[0], count: uint32(len(capabilities))}
	job, err := limitedJob()
	if err != nil {
		return startFailed, fmt.Errorf("limit the command: %w", err)
	}
	nul, err := os.OpenFile(os.DevNull, os.O_RDONLY, 0)
	if err != nil {
		return startFailed, err
	}
	startup := windows.StartupInfoEx{}
	startup.Cb = uint32(unsafe.Sizeof(startup))
	startup.Flags = windows.STARTF_USESTDHANDLES
	startup.StdInput, startup.StdOutput, startup.StdErr = windows.Handle(nul.Fd()), windows.Handle(os.Stdout.Fd()), windows.Handle(os.Stderr.Fd())
	if startup.Desktop, err = windows.UTF16PtrFromString(desktop); err != nil {
		return startFailed, err
	}
	handles := []windows.Handle{startup.StdInput, startup.StdOutput, startup.StdErr}
	for _, h := range handles {
		if err := windows.SetHandleInformation(h, windows.HANDLE_FLAG_INHERIT, windows.HANDLE_FLAG_INHERIT); err != nil {
			return startFailed, err
		}
	}
	attributes, err := windows.NewProcThreadAttributeList(3)
	if err != nil {
		return startFailed, err
	}
	defer attributes.Delete()
	if err := errors.Join(
		attributes.Update(attributeCapabilities, unsafe.Pointer(&security), unsafe.Sizeof(security)),
		attributes.Update(attributeJobs, unsafe.Pointer(&job), unsafe.Sizeof(job)),
		attributes.Update(windows.PROC_THREAD_ATTRIBUTE_HANDLE_LIST, unsafe.Pointer(&handles[0]), uintptr(len(handles))*unsafe.Sizeof(handles[0])),
	); err != nil {
		return startFailed, err
	}
	startup.ProcThreadAttributeList = attributes.List()

	block, err := environmentBlock(env)
	if err != nil {
		return startFailed, err
	}
	line, err := windows.UTF16FromString(windows.ComposeCommandLine(append([]string{program}, c.Args...)))
	if err != nil {
		return startFailed, err
	}
	if len(line) > maxCommandLine {
		return startFailed, fmt.Errorf("the program and its arguments need %d characters, and Windows allows %d", len(line), maxCommandLine)
	}
	path, err := windows.UTF16PtrFromString(program)
	if err != nil {
		return startFailed, err
	}
	directory, err := windows.UTF16PtrFromString(c.Cwd)
	if err != nil {
		return startFailed, err
	}
	var process windows.ProcessInformation
	flags := uint32(windows.EXTENDED_STARTUPINFO_PRESENT | windows.CREATE_UNICODE_ENVIRONMENT | windows.CREATE_NO_WINDOW)
	if err := windows.CreateProcess(path, &line[0], nil, nil, true, flags, &block[0], directory, &startup.StartupInfo, &process); err != nil {
		return startFailed, fmt.Errorf("start %s: %w", c.Program, err)
	}
	windows.CloseHandle(process.Thread)
	if _, err := windows.WaitForSingleObject(process.Process, windows.INFINITE); err != nil {
		return startFailed, err
	}
	var code uint32
	err = windows.GetExitCodeProcess(process.Process, &code)
	return int(code), err
}

func limitedJob() (windows.Handle, error) {
	memory := memoryStatus{}
	memory.length = uint32(unsafe.Sizeof(memory))
	if r, _, err := globalMemoryStatus.Call(uintptr(unsafe.Pointer(&memory))); r == 0 {
		return 0, err
	}
	var limits windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
	limits.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_ACTIVE_PROCESS | windows.JOB_OBJECT_LIMIT_JOB_MEMORY
	limits.BasicLimitInformation.ActiveProcessLimit = maxProcesses
	limits.JobMemoryLimit = uintptr(memory.physical / 2)
	job, err := newJob(limits)
	if err != nil {
		return 0, err
	}
	ui := windows.JOBOBJECT_BASIC_UI_RESTRICTIONS{UIRestrictionsClass: allUILimits}
	_, err = windows.SetInformationJobObject(job, windows.JobObjectBasicUIRestrictions, uintptr(unsafe.Pointer(&ui)), uint32(unsafe.Sizeof(ui)))
	return job, err
}
