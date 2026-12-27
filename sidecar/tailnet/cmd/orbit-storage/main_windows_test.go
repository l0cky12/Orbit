package main

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"golang.org/x/sys/windows"
)

func TestHoldDirectoryPreventsReplacementUntilReleased(t *testing.T) {
	parent := t.TempDir()
	path := filepath.Join(parent, "folder")
	moved := filepath.Join(parent, "moved")
	if err := os.Mkdir(path, 0700); err != nil {
		t.Fatal(err)
	}
	h, err := holdDirectory(path)
	if err != nil {
		t.Fatal(err)
	}
	rename := os.Rename(path, moved)
	if err := windows.CloseHandle(h); err != nil {
		t.Fatal(err)
	}
	if !errors.Is(rename, windows.ERROR_SHARING_VIOLATION) && !errors.Is(rename, windows.ERROR_ACCESS_DENIED) {
		t.Fatalf("rename of held directory returned %v", rename)
	}
	if err := os.Rename(path, moved); err != nil {
		t.Fatal(err)
	}
}
