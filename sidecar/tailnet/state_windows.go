package main

import (
	"os"

	"github.com/l0cky12/grok-bot-clone/sidecar/tailnet/internal/private"
)

func prepareState(dir string) error {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	return private.Check(dir, true)
}
