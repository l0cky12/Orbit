package main

import (
	"bytes"
	"errors"
	"fmt"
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

func run() error {
	if len(os.Args) == 2 && os.Args[1] == "files-v2" {
		return serveFiles()
	}
	if len(os.Args) == 2 && os.Args[1] == "prepare-sandbox" {
		return prepareSandbox()
	}
	if len(os.Args) == 3 && os.Args[1] == "repair-keychain" {
		return repairKeychain(os.Args[2])
	}
	if len(os.Args) == 3 && os.Args[1] == "serve" {
		return serve(os.Args[2])
	}
	return errors.New("unknown command")
}

// The output is the protected or the unprotected key. Other actions have none.
func perform(r request) ([]byte, error) {
	if r.Action == "publishBackup" && len(r.Paths) == 1 {
		return nil, publishBackup(r.Paths[0], r.Destination)
	}
	if r.Action == "secureFiles" {
		for _, path := range r.Paths {
			if err := private.SecureFile(path); err != nil {
				return nil, err
			}
		}
		return nil, nil
	}
	for _, path := range r.Paths {
		if err := private.Check(path, r.Action == "secure" || (r.Action == "protect" && r.Secure)); err != nil {
			return nil, err
		}
	}
	var out windows.DataBlob
	switch r.Action {
	case "check", "secure":
		return nil, nil
	case "protect":
		if len(r.Key) != 32 {
			return nil, errors.New("invalid key")
		}
		in := windows.DataBlob{Size: uint32(len(r.Key)), Data: &r.Key[0]}
		if err := windows.CryptProtectData(&in, nil, nil, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &out); err != nil {
			return nil, err
		}
	case "unprotect":
		if err := private.Check(r.KeyPath, false); err != nil {
			return nil, err
		}
		wrapped, err := os.ReadFile(r.KeyPath)
		if err != nil {
			return nil, err
		}
		if len(wrapped) == 0 {
			return nil, errors.New("empty key")
		}
		in := windows.DataBlob{Size: uint32(len(wrapped)), Data: &wrapped[0]}
		if err := windows.CryptUnprotectData(&in, nil, nil, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &out); err != nil {
			return nil, err
		}
	default:
		return nil, errors.New("unknown operation")
	}
	defer windows.LocalFree(windows.Handle(unsafe.Pointer(out.Data)))
	return bytes.Clone(unsafe.Slice(out.Data, out.Size)), nil
}

func main() {
	if len(os.Args) >= 3 && os.Args[1] == "run" {
		os.Exit(runInJob(os.Args[2:]))
	}
	if len(os.Args) == 2 && os.Args[1] == "sandbox" {
		code, err := runSandbox()
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
		}
		os.Exit(code)
	}
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		if errors.Is(err, private.ErrAccess) {
			os.Exit(2)
		}
		os.Exit(1)
	}
}
