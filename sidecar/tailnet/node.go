package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"sync"
	"time"

	"tailscale.com/client/local"
	"tailscale.com/ipn"
	"tailscale.com/tsnet"
)

const requestTimeout = 15 * time.Second

type event struct {
	Event   string `json:"event"`
	URL     string `json:"url,omitempty"`
	Message string `json:"message,omitempty"`
	Self    *self  `json:"self,omitempty"`
}

type self struct {
	Login   string `json:"login"`
	Tailnet string `json:"tailnet"`
}

type request struct {
	ID     int64           `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
}

type answer struct {
	ID     int64  `json:"id"`
	Result any    `json:"result,omitempty"`
	Error  string `json:"error,omitempty"`
}

type node struct {
	server *tsnet.Server
	client *local.Client

	mu          sync.Mutex
	out         *json.Encoder
	writeFailed chan error
}

func (n *node) write(line any) {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.out == nil {
		return
	}
	if err := n.out.Encode(line); err != nil {
		n.out = nil
		n.writeFailed <- fmt.Errorf("could not write to the daemon: %w", err)
	}
}

func serve(ctx context.Context, server *tsnet.Server, in io.ReadCloser, out io.WriteCloser) error {
	defer server.Close()
	defer out.Close()
	defer in.Close()
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()

	if err := prepareState(server.Dir); err != nil {
		return fmt.Errorf("cannot protect the Tailscale state: %w", err)
	}

	client, err := server.LocalClient()
	if err != nil {
		return fmt.Errorf("could not start the Tailscale device: %w", err)
	}
	n := &node{server: server, client: client, out: json.NewEncoder(out), writeFailed: make(chan error, 1)}

	failed := make(chan error, 1)
	go func() { failed <- n.watch(ctx) }()
	closed := make(chan error, 1)
	go func() { closed <- n.answerAll(ctx, in) }()

	select {
	case err = <-n.writeFailed:
		return err
	case err = <-failed:
	case err = <-closed:
	case <-ctx.Done():
		return nil
	}
	if errors.Is(err, context.Canceled) {
		return nil
	}
	return err
}

func (n *node) watch(ctx context.Context) error {
	watcher, err := n.client.WatchIPNBus(ctx, ipn.NotifyInitialState)
	if err != nil {
		return err
	}
	defer watcher.Close()
	var state ipn.State
	for {
		notify, err := watcher.Next()
		if err != nil {
			return err
		}
		if notify.ErrMessage != nil {
			n.write(event{Event: "error", Message: *notify.ErrMessage})
		}
		if notify.State != nil {
			state = *notify.State
			if err := n.writeState(ctx, state); err != nil {
				return err
			}
		}
		// A page for a device that is signed in is a notice of the control server. The page of a sign-in can come before NeedsLogin.
		isSignedIn := state == ipn.Running || state == ipn.NeedsMachineAuth
		if notify.BrowseToURL != nil && *notify.BrowseToURL != "" && !isSignedIn {
			n.write(event{Event: "needs_login", URL: *notify.BrowseToURL})
		}
	}
}

func (n *node) writeState(ctx context.Context, state ipn.State) error {
	switch state {
	case ipn.NeedsLogin:
		n.write(event{Event: "needs_login"})
	case ipn.Stopped:
		n.write(event{Event: "error", Message: "Tailscale stopped this device. A tailnet that collects network flow logs refuses Skydocked, because Skydocked sends no logs to Tailscale."})
	case ipn.NeedsMachineAuth, ipn.Running:
		who, err := n.self(ctx)
		if err != nil {
			return err
		}
		name := "running"
		if state == ipn.NeedsMachineAuth {
			name = "needs_approval"
		}
		n.write(event{Event: name, Self: who})
	}
	return nil
}

func (n *node) self(ctx context.Context) (*self, error) {
	status, err := n.client.StatusWithoutPeers(ctx)
	if err != nil {
		return nil, err
	}
	if status.Self == nil || status.CurrentTailnet == nil {
		return nil, errors.New("the device signed in, but Tailscale did not say in which tailnet")
	}
	return &self{
		Login:   status.User[status.Self.UserID].LoginName,
		Tailnet: status.CurrentTailnet.MagicDNSSuffix,
	}, nil
}

func (n *node) answerAll(ctx context.Context, in io.Reader) error {
	lines := bufio.NewScanner(in)
	for lines.Scan() {
		if err := ctx.Err(); err != nil {
			return err
		}
		var asked request
		if err := json.Unmarshal(lines.Bytes(), &asked); err != nil {
			return fmt.Errorf("could not read a request: %w", err)
		}
		go func() {
			ctx, cancel := context.WithTimeout(ctx, requestTimeout)
			defer cancel()
			result, err := n.run(ctx, asked)
			if err != nil {
				n.write(answer{ID: asked.ID, Error: err.Error()})
				return
			}
			n.write(answer{ID: asked.ID, Result: result})
		}()
	}
	return lines.Err()
}

func (n *node) run(ctx context.Context, asked request) (any, error) {
	switch asked.Method {
	case "login":
		return struct{}{}, n.client.StartLoginInteractive(ctx)
	case "logout":
		return struct{}{}, n.client.Logout(ctx)
	case "status":
		return n.status(ctx)
	case "check_host":
		return answerWith(ctx, asked.Params, n.checkHost)
	case "ping":
		return answerWith(ctx, asked.Params, n.ping)
	case "dns_query":
		return answerWith(ctx, asked.Params, n.queryDNS)
	}
	return nil, fmt.Errorf("there is no method %q", asked.Method)
}

func answerWith[P, R any](ctx context.Context, raw json.RawMessage, run func(context.Context, P) (R, error)) (any, error) {
	var params P
	if err := json.Unmarshal(raw, &params); err != nil {
		return nil, fmt.Errorf("could not read the request: %w", err)
	}
	return run(ctx, params)
}
