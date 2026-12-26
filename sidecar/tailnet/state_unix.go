//go:build !windows

package main

import "os"

func prepareState(dir string) error {
	return os.MkdirAll(dir, 0700)
}
