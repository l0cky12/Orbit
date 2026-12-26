// Command serve runs the test coordination server until standard input closes, for tests outside Go.
package main

import (
	"fmt"
	"io"
	"log"
	"os"
	"testing"

	"github.com/l0cky12/grok-bot-clone/sidecar/tailnet/testnet"
)

// process stands in for a test, because the Tailscale helpers report to one. The end of the process cleans up.
type process struct{ testing.TB }

func (process) Helper()                   {}
func (process) Cleanup(func())            {}
func (process) Logf(string, ...any)       {}
func (process) Fatal(args ...any)         { log.Fatal(args...) }
func (process) Fatalf(f string, a ...any) { log.Fatalf(f, a...) }

func main() {
	fmt.Println(testnet.Start(process{}))
	io.Copy(io.Discard, os.Stdin)
}
