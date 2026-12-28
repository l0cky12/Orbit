// Command orbit-tailnet is one Skydocked device in one tailnet. The daemon runs one process for each account.
//
// It writes one JSON object per line to standard output: an event when the connection changes, and an answer
// for each request that it reads from standard input. It leaves when standard input closes.
package main

import (
	"context"
	"flag"
	"log"
	"os"
	"os/signal"
	"syscall"

	"tailscale.com/envknob"
	"tailscale.com/tsnet"
)

func main() {
	log.SetFlags(0)
	dir := flag.String("dir", "", "the folder that holds the state of this account")
	hostname := flag.String("hostname", "orbit", "the name of the device in the tailnet")
	controlURL := flag.String("control-url", "", "the coordination server, when it is not Tailscale's own")
	flag.Parse()
	if *dir == "" {
		log.Fatal("--dir is required")
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	// The logs name the devices and addresses of a tailnet, so they stay on this computer.
	envknob.SetNoLogsNoSupport()
	server := &tsnet.Server{
		Dir:        *dir,
		Hostname:   *hostname,
		ControlURL: *controlURL,
		UserLogf:   func(string, ...any) {},
	}
	if err := serve(ctx, server, os.Stdin, os.Stdout); err != nil {
		log.Fatal(err)
	}
}
