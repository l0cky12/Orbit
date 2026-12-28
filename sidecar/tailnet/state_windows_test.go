package main

import (
	"path/filepath"
	"testing"

	"github.com/l0cky12/grok-bot-clone/sidecar/tailnet/internal/private"
)

func checkStatePermissions(t *testing.T, dir string) {
	t.Helper()
	for _, path := range []string{dir, filepath.Join(dir, "tailscaled.state")} {
		if err := private.Check(path, false); err != nil {
			t.Fatalf("%s: %v", path, err)
		}
	}
}
