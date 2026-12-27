package main

import (
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"unsafe"

	"github.com/l0cky12/grok-bot-clone/sidecar/tailnet/internal/private"
	"golang.org/x/sys/windows"
)

type request struct {
	Paths       []string
	Secure      bool
	Action      string
	Key         []byte
	KeyPath     string
	Destination string
}

func publishBackup(path, destination string) error {
	if err := private.Check(path, false); err != nil {
		return err
	}
	f, err := os.OpenFile(path, os.O_RDWR, 0)
	if err != nil {
		return err
	}
	if err := errors.Join(f.Sync(), f.Close()); err != nil {
		return err
	}
	from, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return err
	}
	to, err := windows.UTF16PtrFromString(destination)
	if err != nil {
		return err
	}
	return windows.MoveFileEx(from, to, windows.MOVEFILE_WRITE_THROUGH)
}

func repairKeychain(directory string) error {
	if !filepath.IsAbs(directory) || filepath.Base(directory) != "keychain" {
		return private.ErrAccess
	}
	if err := private.Check(directory, true); err != nil {
		return err
	}
	for _, name := range []string{"key", "secrets.enc"} {
		path := filepath.Join(directory, name)
		if err := private.SecureFile(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	return nil
}

func holdDirectory(path string) (windows.Handle, error) {
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return 0, err
	}
	flags := uint32(windows.FILE_FLAG_BACKUP_SEMANTICS | windows.FILE_FLAG_OPEN_REPARSE_POINT)
	h, err := windows.CreateFile(name, windows.FILE_LIST_DIRECTORY|windows.FILE_READ_ATTRIBUTES, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE, nil, windows.OPEN_EXISTING, flags, 0)
	if err != nil {
		return 0, err
	}
	var info windows.ByHandleFileInformation
	err = windows.GetFileInformationByHandle(h, &info)
	if err != nil || info.FileAttributes&(windows.FILE_ATTRIBUTE_DIRECTORY|windows.FILE_ATTRIBUTE_REPARSE_POINT) != windows.FILE_ATTRIBUTE_DIRECTORY {
		windows.CloseHandle(h)
		return 0, private.ErrAccess
	}
	return h, nil
}

func holdDirectories() error {
	in := json.NewDecoder(os.Stdin)
	out := json.NewEncoder(os.Stdout)
	var handles []windows.Handle
	for {
		var paths []string
		err := in.Decode(&paths)
		for _, h := range handles {
			windows.CloseHandle(h)
		}
		handles = handles[:0]
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return err
		}
		for _, path := range paths {
			h, err := holdDirectory(path)
			if err != nil {
				break
			}
			handles = append(handles, h)
		}
		if err := out.Encode(len(handles) == len(paths)); err != nil {
			return err
		}
	}
}

func run() error {
	if len(os.Args) == 2 && os.Args[1] == "hold-directories" {
		return holdDirectories()
	}
	if len(os.Args) == 3 && os.Args[1] == "repair-keychain" {
		return repairKeychain(os.Args[2])
	}
	var r request
	if err := json.NewDecoder(os.Stdin).Decode(&r); err != nil {
		return err
	}
	if r.Action == "publishBackup" && len(r.Paths) == 1 {
		return publishBackup(r.Paths[0], r.Destination)
	}
	if r.Action == "secureFiles" {
		for _, path := range r.Paths {
			if err := private.SecureFile(path); err != nil {
				return err
			}
		}
		return nil
	}
	for _, path := range r.Paths {
		if err := private.Check(path, r.Action == "secure" || (r.Action == "protect" && r.Secure)); err != nil {
			return err
		}
	}
	var out windows.DataBlob
	switch r.Action {
	case "check", "secure":
		return nil
	case "protect":
		if len(r.Key) != 32 {
			return errors.New("invalid key")
		}
		in := windows.DataBlob{Size: uint32(len(r.Key)), Data: &r.Key[0]}
		if err := windows.CryptProtectData(&in, nil, nil, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &out); err != nil {
			return err
		}
	case "unprotect":
		if err := private.Check(r.KeyPath, false); err != nil {
			return err
		}
		wrapped, err := os.ReadFile(r.KeyPath)
		if err != nil {
			return err
		}
		if len(wrapped) == 0 {
			return errors.New("empty key")
		}
		in := windows.DataBlob{Size: uint32(len(wrapped)), Data: &wrapped[0]}
		if err := windows.CryptUnprotectData(&in, nil, nil, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &out); err != nil {
			return err
		}
	default:
		return errors.New("unknown operation")
	}
	defer windows.LocalFree(windows.Handle(unsafe.Pointer(out.Data)))
	_, err := os.Stdout.Write(unsafe.Slice(out.Data, out.Size))
	return err
}

func main() {
	if len(os.Args) >= 3 && os.Args[1] == "run" {
		os.Exit(runInJob(os.Args[2:]))
	}
	if err := run(); err != nil {
		if errors.Is(err, private.ErrAccess) {
			os.Exit(2)
		}
		os.Exit(1)
	}
}
