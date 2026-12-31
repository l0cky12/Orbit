package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync/atomic"
	"time"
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
	directoryAllAccess    = 0xF000F
	stationAllAccess      = 0x37F
	desktopAllAccess      = 0x1FF
	allUILimits           = 0xFF
	patience              = 2 * time.Second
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
	waitForDebugEvent        = kernel32.NewProc("WaitForDebugEvent")
	continueDebugEvent       = kernel32.NewProc("ContinueDebugEvent")
	createDirectoryObject    = ntdll.NewProc("NtCreateDirectoryObject")
	createSymbolicLinkObject = ntdll.NewProc("NtCreateSymbolicLinkObject")
	setInformationProcess    = ntdll.NewProc("NtSetInformationProcess")
	createWindowStation      = user32.NewProc("CreateWindowStationW")
	setProcessWindowStation  = user32.NewProc("SetProcessWindowStation")
	createDesktop            = user32.NewProc("CreateDesktopW")
	getUserObjectInformation = user32.NewProc("GetUserObjectInformationW")
)

// What a command sees through its device names: the workspace as a drive, pipes of its own, and no names of volumes.
// Windows refuses pipe names outside LOCAL to a container, and libuv then retries forever. Without the volume names, a program keeps the
// path on the workspace drive instead of the real one, whose parent folders it cannot see.
func newView(c command, container *windows.SID) (windows.Handle, error) {
	links := map[string]string{workspaceDrive: c.Device, "pipe": `\Device\NamedPipe\LOCAL`, "MountPointManager": `\Device\SkydockedNone`}
	if !containersOpenNul() {
		path, err := emptyFile(c.Container)
		if err != nil {
			return 0, fmt.Errorf("replace NUL: %w", err)
		}
		links["NUL"] = path
	}
	sd, err := windows.SecurityDescriptorFromString("D:(A;;GA;;;OW)(A;;GA;;;SY)(A;;GR;;;BU)(A;;GR;;;" + container.String() + ")")
	if err != nil {
		return 0, err
	}
	var view windows.Handle
	attributes := windows.OBJECT_ATTRIBUTES{SecurityDescriptor: sd}
	attributes.Length = uint32(unsafe.Sizeof(attributes))
	if status, _, _ := createDirectoryObject.Call(uintptr(unsafe.Pointer(&view)), directoryAllAccess, uintptr(unsafe.Pointer(&attributes))); status != 0 {
		return 0, windows.NTStatus(status)
	}
	for name, target := range links {
		if err := link(view, sd, name, target); err != nil {
			return 0, fmt.Errorf("map %s: %w", name, err)
		}
	}
	return view, nil
}

func link(view windows.Handle, sd *windows.SECURITY_DESCRIPTOR, name, target string) error {
	from, err := windows.NewNTUnicodeString(name)
	if err != nil {
		return err
	}
	to, err := windows.NewNTUnicodeString(target)
	if err != nil {
		return err
	}
	attributes := windows.OBJECT_ATTRIBUTES{RootDirectory: view, ObjectName: from, Attributes: windows.OBJ_CASE_INSENSITIVE, SecurityDescriptor: sd}
	attributes.Length = uint32(unsafe.Sizeof(attributes))
	var h windows.Handle // The link exists until this process ends.
	if status, _, _ := createSymbolicLinkObject.Call(uintptr(unsafe.Pointer(&h)), symbolicLinkAllAccess, uintptr(unsafe.Pointer(&attributes)), uintptr(unsafe.Pointer(to))); status != 0 {
		return windows.NTStatus(status)
	}
	return nil
}

func show(view, process windows.Handle) error {
	const deviceMap = 23
	if status, _, _ := setInformationProcess.Call(uintptr(process), deviceMap, uintptr(unsafe.Pointer(&view)), unsafe.Sizeof(view)); status != 0 {
		return windows.NTStatus(status)
	}
	return nil
}

func runInView(c command, container *windows.SID, job windows.Handle, stopped *atomic.Bool) (int, error) {
	view, err := newView(c, container)
	if err != nil {
		return startFailed, err
	}
	if err := show(view, windows.CurrentProcess()); err != nil {
		return startFailed, fmt.Errorf("map the workspace: %w", err)
	}
	desktop, err := ownDesktop(c.Container, container)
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
	// Only the thread that starts a program receives its debug events.
	runtime.LockOSThread()
	pid, err := startContained(c, container, job, desktop, program, env)
	if err != nil {
		return startFailed, err
	}
	return follow(pid, view, job, stopped)
}

type debugEvent struct {
	code, process, thread uint32
	info                  [20]uint64
}

// Windows does not pass a view on to the programs that a program starts. As the debugger of all of them, the helper hears of each one
// before it runs its first instruction, and gives it the view then. It handles nothing else, so an error in a program ends that program.
func follow(root uint32, view, job windows.Handle, stopped *atomic.Bool) (int, error) {
	const (
		exceptionEvent, createProcessEvent, exitProcessEvent, loadLibraryEvent = 1, 3, 5, 6
		breakpoint, breakpoint32                                               = 0x80000003, 0x4000001F
		handled, notHandled                                                    = 0x00010002, 0x80010001
		pollMilliseconds                                                       = 50
	)
	started := map[uint32]map[uint32]bool{}
	code, ended := 0, false
	var end time.Time
	for {
		if ended && (activeIn(job) == 0 || time.Now().After(end)) {
			return code, nil
		}
		var event debugEvent
		if r, _, err := waitForDebugEvent.Call(uintptr(unsafe.Pointer(&event)), pollMilliseconds); r == 0 {
			if !errors.Is(err, windows.ERROR_SEM_TIMEOUT) {
				return startFailed, fmt.Errorf("follow the command: %w", err)
			}
			if !ended && stopped.Load() {
				ended, end = true, time.Now().Add(patience)
				windows.TerminateJobObject(job, 1)
			}
			continue
		}
		answer := uintptr(handled)
		switch event.code {
		case createProcessEvent:
			windows.CloseHandle(windows.Handle(event.info[0]))
			started[event.process] = map[uint32]bool{}
			if err := show(view, windows.Handle(event.info[1])); err != nil {
				windows.TerminateProcess(windows.Handle(event.info[1]), startFailed)
			}
		case loadLibraryEvent:
			windows.CloseHandle(windows.Handle(event.info[0]))
		case exceptionEvent:
			// The loader stops once for a debugger, and a second time in a 32-bit program.
			kind, seen := uint32(event.info[0]), started[event.process]
			if (kind != breakpoint && kind != breakpoint32) || seen[kind] {
				answer = notHandled
			} else {
				seen[kind] = true
			}
		case exitProcessEvent:
			delete(started, event.process)
			if event.process == root {
				code, ended, end = int(uint32(event.info[0])), true, time.Now().Add(patience)
			}
		}
		if !ended && stopped.Load() {
			ended, end = true, time.Now().Add(patience)
		}
		if ended { // Before the event is answered, so a new program never runs.
			windows.TerminateJobObject(job, 1)
		}
		if r, _, err := continueDebugEvent.Call(uintptr(event.process), uintptr(event.thread), answer); r == 0 {
			return startFailed, fmt.Errorf("continue the command: %w", err)
		}
	}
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

// From the window station of the user, a command could open the desktop of the user and take pictures of the screen. A user has one other
// station for each logon, so commands share it. Each has a desktop of its own there.
func ownDesktop(name string, container *windows.SID) (string, error) {
	const objectName = 2
	station, err := userObject("S-1-15-2-1", func(security uintptr) (uintptr, error) {
		h, _, err := createWindowStation.Call(0, 0, stationAllAccess, security)
		return h, err
	})
	if err != nil {
		return "", err
	}
	if r, _, err := setProcessWindowStation.Call(station); r == 0 {
		return "", err
	}
	// The desktop exists until this process ends.
	if _, err := userObject(container.String(), func(security uintptr) (uintptr, error) {
		h, _, err := createDesktop.Call(utf16(name), 0, 0, 0, desktopAllAccess, security)
		return h, err
	}); err != nil {
		return "", err
	}
	stationName := make([]uint16, 256)
	var needed uint32
	if r, _, err := getUserObjectInformation.Call(station, objectName, uintptr(unsafe.Pointer(&stationName[0])), uintptr(len(stationName)*2), uintptr(unsafe.Pointer(&needed))); r == 0 {
		return "", err
	}
	return windows.UTF16ToString(stationName) + `\` + name, nil
}

func userObject(sid string, create func(security uintptr) (uintptr, error)) (uintptr, error) {
	sd, err := windows.SecurityDescriptorFromString("D:(A;;GA;;;OW)(A;;GA;;;SY)(A;;GA;;;BU)(A;;GA;;;" + sid + ")S:(ML;;NW;;;LW)")
	if err != nil {
		return 0, err
	}
	security := windows.SecurityAttributes{SecurityDescriptor: sd}
	security.Length = uint32(unsafe.Sizeof(security))
	h, err := create(uintptr(unsafe.Pointer(&security)))
	if h == 0 {
		return 0, err
	}
	return h, nil
}

// Windows points LOCALAPPDATA, TEMP and TMP to the folder of the container, which is deleted with it.
func viewEnvironment(c command) []string {
	folder := containerFolder(c.Container)
	// Windows gives every program with a debugger a slow heap unless it finds this variable.
	env := map[string]string{"APPDATA": folder, "USERPROFILE": folder, "_NO_DEBUG_HEAP": "1"}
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

func startContained(c command, container *windows.SID, job windows.Handle, desktop, program string, env []string) (uint32, error) {
	workspace, err := workspaceSid(c.Home)
	if err != nil {
		return 0, err
	}
	capabilities := []windows.SIDAndAttributes{{Sid: workspace, Attributes: windows.SE_GROUP_ENABLED}}
	if c.Network {
		for _, name := range []string{"internetClient", "privateNetworkClientServer"} {
			sid, err := capabilitySid(name)
			if err != nil {
				return 0, err
			}
			capabilities = append(capabilities, windows.SIDAndAttributes{Sid: sid, Attributes: windows.SE_GROUP_ENABLED})
		}
	}
	security := securityCapabilities{container: container, capabilities: &capabilities[0], count: uint32(len(capabilities))}
	nul, err := os.OpenFile(os.DevNull, os.O_RDONLY, 0)
	if err != nil {
		return 0, err
	}
	startup := windows.StartupInfoEx{}
	startup.Cb = uint32(unsafe.Sizeof(startup))
	startup.Flags = windows.STARTF_USESTDHANDLES
	startup.StdInput, startup.StdOutput, startup.StdErr = windows.Handle(nul.Fd()), windows.Handle(os.Stdout.Fd()), windows.Handle(os.Stderr.Fd())
	if startup.Desktop, err = windows.UTF16PtrFromString(desktop); err != nil {
		return 0, err
	}
	handles := []windows.Handle{startup.StdInput, startup.StdOutput, startup.StdErr}
	for _, h := range handles {
		if err := windows.SetHandleInformation(h, windows.HANDLE_FLAG_INHERIT, windows.HANDLE_FLAG_INHERIT); err != nil {
			return 0, err
		}
	}
	attributes, err := windows.NewProcThreadAttributeList(3)
	if err != nil {
		return 0, err
	}
	defer attributes.Delete()
	if err := errors.Join(
		attributes.Update(attributeCapabilities, unsafe.Pointer(&security), unsafe.Sizeof(security)),
		attributes.Update(attributeJobs, unsafe.Pointer(&job), unsafe.Sizeof(job)),
		attributes.Update(windows.PROC_THREAD_ATTRIBUTE_HANDLE_LIST, unsafe.Pointer(&handles[0]), uintptr(len(handles))*unsafe.Sizeof(handles[0])),
	); err != nil {
		return 0, err
	}
	startup.ProcThreadAttributeList = attributes.List()

	block, err := environmentBlock(env)
	if err != nil {
		return 0, err
	}
	line, err := windows.UTF16FromString(windows.ComposeCommandLine(append([]string{program}, c.Args...)))
	if err != nil {
		return 0, err
	}
	if len(line) > maxCommandLine {
		return 0, fmt.Errorf("the program and its arguments need %d characters, and Windows allows %d", len(line), maxCommandLine)
	}
	path, err := windows.UTF16PtrFromString(program)
	if err != nil {
		return 0, err
	}
	directory, err := windows.UTF16PtrFromString(c.Cwd)
	if err != nil {
		return 0, err
	}
	var process windows.ProcessInformation
	flags := uint32(windows.EXTENDED_STARTUPINFO_PRESENT | windows.CREATE_UNICODE_ENVIRONMENT | windows.CREATE_NO_WINDOW | windows.DEBUG_PROCESS)
	if err := windows.CreateProcess(path, &line[0], nil, nil, true, flags, &block[0], directory, &startup.StartupInfo, &process); err != nil {
		return 0, fmt.Errorf("start %s: %w", c.Program, err)
	}
	windows.CloseHandle(process.Thread)
	windows.CloseHandle(process.Process)
	return process.ProcessId, nil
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
