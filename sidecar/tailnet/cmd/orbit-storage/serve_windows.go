package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"io"
	"os"
	"time"
	"unsafe"

	"github.com/l0cky12/grok-bot-clone/sidecar/tailnet/internal/private"
	"golang.org/x/sys/windows"
)

const longestAnswer = 10 * time.Second

type reply struct {
	Output     []byte `json:"output,omitempty"`
	Error      string `json:"error,omitempty"`
	NotPrivate bool   `json:"notPrivate,omitempty"`
}

// Answers one request at a time over a pipe, because agentd can wait for a pipe without giving up its thread.
// Only the process that started this one may connect. This process ends when that one closes the pipe or ends.
// The first line of the input goes back over the pipe, so that the other process knows who answers.
func serve(name string) error {
	input := bufio.NewReader(os.Stdin)
	secret, err := input.ReadString('\n')
	if err != nil {
		return err
	}
	go func() {
		io.Copy(io.Discard, input)
		os.Exit(0)
	}()
	pipe, err := listen(name)
	if err != nil {
		return err
	}
	defer pipe.Close()
	if _, err := io.WriteString(pipe, secret); err != nil {
		return err
	}
	in, out := json.NewDecoder(pipe), json.NewEncoder(pipe)
	for {
		var r request
		if err := in.Decode(&r); errors.Is(err, io.EOF) || errors.Is(err, windows.ERROR_BROKEN_PIPE) {
			return nil
		} else if err != nil {
			return err
		}
		stuck := time.AfterFunc(longestAnswer, func() { os.Exit(1) })
		output, err := perform(r)
		stuck.Stop()
		answer := reply{Output: output}
		if err != nil {
			answer = reply{Error: err.Error(), NotPrivate: errors.Is(err, private.ErrAccess)}
		}
		if err := out.Encode(answer); err != nil {
			return err
		}
	}
}

func listen(name string) (*os.File, error) {
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return nil, err
	}
	onlyUser, err := windows.SecurityDescriptorFromString("D:P(A;;GA;;;" + user.User.Sid.String() + ")")
	if err != nil {
		return nil, err
	}
	security := windows.SecurityAttributes{SecurityDescriptor: onlyUser}
	security.Length = uint32(unsafe.Sizeof(security))
	path, err := windows.UTF16PtrFromString(`\\.\pipe\` + name)
	if err != nil {
		return nil, err
	}
	pipe, err := windows.CreateNamedPipe(path, windows.PIPE_ACCESS_DUPLEX|windows.FILE_FLAG_FIRST_PIPE_INSTANCE, windows.PIPE_TYPE_BYTE|windows.PIPE_REJECT_REMOTE_CLIENTS, 1, 1<<16, 1<<16, 0, &security)
	if err != nil {
		return nil, err
	}
	if err := windows.ConnectNamedPipe(pipe, nil); err != nil && !errors.Is(err, windows.ERROR_PIPE_CONNECTED) {
		windows.CloseHandle(pipe)
		return nil, err
	}
	var client uint32
	if err := windows.GetNamedPipeClientProcessId(pipe, &client); err != nil || int(client) != os.Getppid() {
		windows.CloseHandle(pipe)
		return nil, errors.New("another process opened the pipe")
	}
	return os.NewFile(uintptr(pipe), name), nil
}
