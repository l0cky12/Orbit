package private

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

var ErrAccess = errors.New("not a private path owned by this user")

func Check(path string, secure bool) error {
	return check(path, secure, false)
}

func SecureFile(path string) error {
	return check(path, true, true)
}

func check(path string, secure, fileOnly bool) error {
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return err
	}
	access := uint32(windows.READ_CONTROL | windows.FILE_READ_ATTRIBUTES)
	if secure {
		access |= windows.WRITE_DAC
	}
	file, err := windows.CreateFile(name, access, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE, nil, windows.OPEN_EXISTING, windows.FILE_FLAG_BACKUP_SEMANTICS|windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(file)
	var info windows.ByHandleFileInformation
	if err = windows.GetFileInformationByHandle(file, &info); err != nil {
		return err
	}
	if info.FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
		return ErrAccess
	}
	dir := info.FileAttributes&windows.FILE_ATTRIBUTE_DIRECTORY != 0
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return err
	}
	sid := user.User.Sid
	sd, err := windows.GetSecurityInfo(file, windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		return err
	}
	// Windows makes the group the owner of what an elevated administrator creates. It can open every file anyway.
	owner, _, err := sd.Owner()
	if err != nil || !sid.Equals(owner) && !owner.IsWellKnown(windows.WinBuiltinAdministratorsSid) {
		return ErrAccess
	}
	if secure {
		if fileOnly && (dir || info.NumberOfLinks != 1) {
			return ErrAccess
		}
		if !fileOnly && (!dir || filepath.Dir(path) == path || strings.EqualFold(filepath.Clean(os.Getenv("USERPROFILE")), path)) {
			return ErrAccess
		}
		flags := "OICI"
		if fileOnly {
			flags = ""
		}
		desired, err := windows.SecurityDescriptorFromString("D:P(A;" + flags + ";FA;;;" + sid.String() + ")")
		if err != nil {
			return err
		}
		acl, _, err := desired.DACL()
		if err != nil {
			return err
		}
		err = windows.SetSecurityInfo(file, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION, nil, nil, acl, nil)
		if err != nil {
			return err
		}
		sd, err = windows.GetSecurityInfo(file, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION)
		if err != nil {
			return err
		}
	}
	acl, _, err := sd.DACL()
	if err != nil || acl == nil || acl.AceCount == 0 {
		return ErrAccess
	}
	inherited := false
	for i := uint32(0); i < uint32(acl.AceCount); i++ {
		var ace *windows.ACCESS_ALLOWED_ACE
		if err := windows.GetAce(acl, i, &ace); err != nil {
			return err
		}
		if ace.Header.AceType != windows.ACCESS_ALLOWED_ACE_TYPE || !sid.Equals((*windows.SID)(unsafe.Pointer(&ace.SidStart))) {
			return ErrAccess
		}
		const flags = windows.CONTAINER_INHERIT_ACE | windows.OBJECT_INHERIT_ACE
		if ace.Header.AceFlags & ^uint8(windows.INHERITED_ACE) == flags {
			inherited = true
		}
	}
	if dir && !inherited {
		return ErrAccess
	}
	return nil
}
