// Package testnet runs a coordination server on this computer, so a device can sign in without the internet.
package testnet

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"tailscale.com/tailcfg"
	"tailscale.com/tstest/integration"
	"tailscale.com/tstest/integration/testcontrol"
	"tailscale.com/types/logger"
)

const Domain = "skydocked-test.ts.net"

// Start returns the address of the server. Opening a sign-in page there finishes that sign-in, each time as a new user. Opening /notice sends a page to each device.
func Start(t testing.TB) string {
	return start(t, false)
}

// StartWithApproval is Start for a tailnet where an admin approves each device. Opening /admin approves them all.
func StartWithApproval(t testing.TB) string {
	return start(t, true)
}

func start(t testing.TB, needsApproval bool) string {
	control := &testcontrol.Server{
		DERPMap:            integration.RunDERPAndSTUN(t, logger.Discard, "127.0.0.1"),
		DNSConfig:          &tailcfg.DNSConfig{Proxied: true},
		MagicDNSDomain:     Domain,
		RequireAuth:        true,
		RequireMachineAuth: needsApproval,
		Logf:               logger.Discard,
	}
	pages := http.NewServeMux()
	pages.Handle("/", control)
	pages.HandleFunc("GET /auth/", func(w http.ResponseWriter, r *http.Request) {
		if !control.CompleteAuth(r.URL.Path) {
			http.NotFound(w, r)
			return
		}
		fmt.Fprintln(w, "Signed in")
	})
	pages.HandleFunc("GET /admin", func(w http.ResponseWriter, r *http.Request) {
		for _, node := range control.AllNodes() {
			control.CompleteDeviceApproval(control.ExplicitBaseURL, control.ExplicitBaseURL+r.URL.Path, &node.Key)
		}
		fmt.Fprintln(w, "Approved")
	})
	pages.HandleFunc("GET /notice", func(w http.ResponseWriter, r *http.Request) {
		for _, node := range control.AllNodes() {
			for !control.AddRawMapResponse(node.Key, &tailcfg.MapResponse{PopBrowserURL: control.ExplicitBaseURL + "/news"}) {
				time.Sleep(10 * time.Millisecond)
			}
		}
		fmt.Fprintln(w, "Sent")
	})
	server := httptest.NewServer(pages)
	control.ExplicitBaseURL = server.URL
	t.Cleanup(server.Close)
	return server.URL
}
