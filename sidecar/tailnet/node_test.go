package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/l0cky12/grok-bot-clone/sidecar/tailnet/testnet"
	"tailscale.com/tsnet"
)

type line struct {
	event
	ID     int64           `json:"id"`
	Result json.RawMessage `json:"result"`
	Error  string          `json:"error"`
}

type sidecar struct {
	t      *testing.T
	server *tsnet.Server
	in     *io.PipeWriter
	lines  chan line
	done   chan error
	asked  int64
}

type brokenAnswers struct{ io.WriteCloser }

func (w brokenAnswers) Write(data []byte) (int, error) {
	var read line
	if err := json.Unmarshal(data, &read); err != nil {
		return 0, err
	}
	if read.ID != 0 {
		return 0, io.ErrShortWrite
	}
	return w.WriteCloser.Write(data)
}

func TestFailedAnswerStopsServingWithInputOpen(t *testing.T) {
	server := &tsnet.Server{Dir: t.TempDir(), ControlURL: testnet.Start(t), UserLogf: func(string, ...any) {}}
	in, requests := io.Pipe()
	defer requests.Close()
	output, out := io.Pipe()
	defer output.Close()
	inputClosed := make(chan error, 1)
	go func() {
		io.Copy(io.Discard, output)
		_, err := requests.Write(nil)
		inputClosed <- err
	}()
	done := make(chan error, 1)
	go func() { done <- serve(t.Context(), server, in, brokenAnswers{out}) }()
	go fmt.Fprintln(requests, `{"id":1,"method":"unknown"}`)
	// serve closes both pipes before tsnet.Close, which has its own five-second shutdown deadline.
	select {
	case err := <-inputClosed:
		if !errors.Is(err, io.ErrClosedPipe) {
			t.Fatalf("request pipe still open: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the sidecar kept waiting for input after a failed answer")
	}
	select {
	case err := <-done:
		if !errors.Is(err, io.ErrShortWrite) {
			t.Fatalf("expected the answer write error, got %v", err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("the Tailscale server did not shut down after the pipes closed")
	}
}

func start(t *testing.T, controlURL, dir, hostname string) *sidecar {
	t.Helper()
	in, requests := io.Pipe()
	output, out := io.Pipe()
	server := &tsnet.Server{Dir: dir, Hostname: hostname, ControlURL: controlURL, UserLogf: func(string, ...any) {}}
	s := &sidecar{t: t, server: server, in: requests, lines: make(chan line, 100), done: make(chan error, 1)}
	go func() {
		s.done <- serve(t.Context(), server, in, out)
	}()
	go func() {
		defer close(s.lines)
		for scanner := bufio.NewScanner(output); scanner.Scan(); {
			var read line
			if err := json.Unmarshal(scanner.Bytes(), &read); err != nil {
				t.Errorf("not a JSON line: %s", scanner.Text())
			}
			s.lines <- read
		}
	}()
	t.Cleanup(func() { requests.Close() })
	return s
}

func (s *sidecar) until(what string, wanted func(line) bool) line {
	s.t.Helper()
	timeout := time.After(30 * time.Second)
	for {
		select {
		case read, ok := <-s.lines:
			if !ok {
				s.t.Fatalf("the sidecar left before %s", what)
			}
			if wanted(read) {
				return read
			}
		case <-timeout:
			s.t.Fatalf("no %s in time", what)
		}
	}
}

func (s *sidecar) signIn() *self {
	s.t.Helper()
	s.openSignInPage()
	return s.running()
}

func (s *sidecar) openSignInPage() {
	s.t.Helper()
	s.open(s.until("sign-in page", func(l line) bool { return l.Event == "needs_login" && l.URL != "" }).URL)
}

func (s *sidecar) open(page string) {
	s.t.Helper()
	response, err := http.Get(page)
	if err != nil {
		s.t.Fatal(err)
	}
	response.Body.Close()
}

func (s *sidecar) running() *self {
	s.t.Helper()
	return s.until("connection", func(l line) bool { return l.Event == "running" }).Self
}

func (s *sidecar) ask(method, params string) line {
	s.t.Helper()
	s.asked++
	fmt.Fprintf(s.in, `{"id":%d,"method":%q,"params":%s}`+"\n", s.asked, method, params)
	return s.until("answer to "+method, func(l line) bool { return l.ID == s.asked })
}

func resultOf[T any](s *sidecar, method, params string) T {
	s.t.Helper()
	answer := s.ask(method, params)
	if answer.Error != "" {
		s.t.Fatalf("%s: %s", method, answer.Error)
	}
	var result T
	if err := json.Unmarshal(answer.Result, &result); err != nil {
		s.t.Fatal(err)
	}
	return result
}

func (s *sidecar) stop() {
	s.t.Helper()
	s.in.Close()
	select {
	case err := <-s.done:
		if err != nil {
			s.t.Fatalf("the sidecar failed: %v", err)
		}
	case <-time.After(10 * time.Second):
		s.t.Fatal("the sidecar did not leave when its input closed")
	}
}

func TestTwoAccountsSignInAndReachEachOther(t *testing.T) {
	t.Parallel()
	control := testnet.Start(t)
	one, two := start(t, control, t.TempDir(), "skydocked-one"), start(t, control, t.TempDir(), "skydocked-two")
	first, second := one.signIn(), two.signIn()
	if first.Tailnet != testnet.Domain || first.Login == "" || first.Login == second.Login {
		t.Fatalf("signed in as %+v and %+v", first, second)
	}

	var seen tailnetStatus
	for deadline := time.Now().Add(20 * time.Second); len(seen.Devices) == 0; time.Sleep(100 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("the first device never saw the second")
		}
		seen = resultOf[tailnetStatus](one, "status", `{}`)
	}
	if seen.Devices[0].Name != "skydocked-two" {
		t.Fatalf("devices are %+v", seen.Devices)
	}

	for _, host := range []string{"skydocked-two", "SKYDOCKED-TWO." + testnet.Domain, seen.Devices[0].Addresses[0].String()} {
		if pong := resultOf[reach](one, "ping", fmt.Sprintf(`{"host":%q}`, host)); !pong.Reachable || pong.Path == "" {
			t.Fatalf("ping %s gave %+v", host, pong)
		}
	}
	if closed := resultOf[reach](one, "check_host", `{"host":"skydocked-two","port":9}`); closed.Reachable || closed.Error == "" {
		t.Fatalf("a closed port gave %+v", closed)
	}
	second6 := seen.Devices[0].Addresses[1].String()
	listener, err := two.server.Listen("tcp6", net.JoinHostPort(second6, "8080"))
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	if open := resultOf[reach](one, "check_host", fmt.Sprintf(`{"host":%q,"port":8080}`, second6)); !open.Reachable {
		t.Fatalf("an open port on the second address gave %+v", open)
	}
	named := resultOf[dnsAnswer](one, "dns_query", `{"name":"skydocked-two.`+testnet.Domain+`","type":"A"}`)
	if len(named.Answers) != 1 || named.Answers[0] != seen.Devices[0].Addresses[0].String() {
		t.Fatalf("the name resolved to %+v", named)
	}
	one.stop()
	two.stop()
}

func TestReachesNoHostOutsideTheTailnet(t *testing.T) {
	t.Parallel()
	outside, err := http.Get(testnet.Start(t) + "/key")
	if err != nil {
		t.Fatal(err)
	}
	outside.Body.Close()
	s := start(t, "http://"+outside.Request.URL.Host, t.TempDir(), "skydocked-one")
	s.signIn()
	asked := fmt.Sprintf(`{"host":"127.0.0.1","port":%s}`, outside.Request.URL.Port())
	if answer := s.ask("check_host", asked); !strings.Contains(answer.Error, "no device") {
		t.Fatalf("an address outside the tailnet gave %+v", answer)
	}
}

func TestSaysWhoSignedInWhileAnAdminHasNotApprovedTheDevice(t *testing.T) {
	t.Parallel()
	control := testnet.StartWithApproval(t)
	s := start(t, control, t.TempDir(), "skydocked-one")
	s.openSignInPage()
	waiting := s.until("wait for approval", func(l line) bool { return l.Event == "needs_approval" }).Self
	if waiting.Login == "" || waiting.Tailnet != testnet.Domain {
		t.Fatalf("waits for approval as %+v", waiting)
	}
	s.open(control + "/admin")
	if approved := s.running(); *approved != *waiting {
		t.Fatalf("approved as %+v, not %+v", approved, waiting)
	}
}

func TestStaysSignedInWhenTheControlServerSendsAPage(t *testing.T) {
	t.Parallel()
	control := testnet.Start(t)
	s := start(t, control, t.TempDir(), "skydocked-one")
	s.signIn()
	s.open(control + "/notice")
	for timeout := time.After(3 * time.Second); ; {
		select {
		case read := <-s.lines:
			if read.Event == "needs_login" {
				t.Fatalf("signed out: %+v", read)
			}
		case <-timeout:
			return
		}
	}
}

func TestSignInOutlivesARestartAndEndsAtLogout(t *testing.T) {
	t.Parallel()
	control, dir := testnet.Start(t), filepath.Join(t.TempDir(), "account")
	first := start(t, control, dir, "skydocked-one")
	who := first.signIn()
	first.stop()

	checkStatePermissions(t, dir)

	again := start(t, control, dir, "skydocked-one")
	if same := again.running(); *same != *who {
		t.Fatalf("came back as %+v, not %+v", same, who)
	}
	resultOf[struct{}](again, "logout", `{}`)
	again.stop()

	last := start(t, control, dir, "skydocked-one")
	last.until("sign-in page", func(l line) bool { return l.Event == "needs_login" && l.URL != "" })
	resultOf[struct{}](last, "logout", `{}`)
	last.stop()
}
