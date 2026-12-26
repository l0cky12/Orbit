//go:build !windows

package main

import (
	"os"
	"path/filepath"
	"testing"
)

func checkStatePermissions(t *testing.T, dir string) {
	t.Helper()
	info, err := os.Stat(dir)
	if err != nil || info.Mode().Perm() != 0o700 {
		t.Fatalf("the state folder has mode %v, %v", info.Mode(), err)
	}
	state, err := os.Stat(filepath.Join(dir, "tailscaled.state"))
	if err != nil || state.Mode().Perm() != 0o600 {
		t.Fatalf("the state file has mode %v, %v", state.Mode(), err)
	}
}
