package main

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"golang.org/x/sys/windows"
)

// A path can change between a check and its use. os.Root opens each folder from inside the one before it and refuses every link that leaves,
// so a program that swaps a folder for a junction cannot redirect these operations.

type fileRequest struct {
	Root, Op, Path string
	Content        []byte
	Limit          int
}

type fileEntry struct {
	Name string `json:"name"`
	Kind string `json:"kind"`
}

type fileReply struct {
	Code       string      `json:"code,omitempty"`
	Message    string      `json:"message,omitempty"`
	Entries    []fileEntry `json:"entries,omitempty"`
	Regular    bool        `json:"regular"`
	Size       int64       `json:"size"`
	ModifiedAt int64       `json:"modifiedAt"`
	Volume     string      `json:"volume,omitempty"`
	Index      string      `json:"index,omitempty"`
}

var errNotRegular = errors.New("not a regular file")

func serveFiles() error {
	in, out := json.NewDecoder(os.Stdin), json.NewEncoder(os.Stdout)
	for {
		var r fileRequest
		if err := in.Decode(&r); errors.Is(err, io.EOF) {
			return nil
		} else if err != nil {
			return err
		}
		reply, err := answer(r)
		if err != nil {
			reply = fileReply{Code: codeOf(err), Message: err.Error()}
		}
		if err := out.Encode(reply); err != nil {
			return err
		}
	}
}

func answer(r fileRequest) (reply fileReply, err error) {
	root, err := os.OpenRoot(r.Root)
	if err != nil {
		return reply, err
	}
	defer root.Close()
	switch r.Op {
	case "names":
		reply.Entries, err = names(root, r.Path, r.Limit)
	case "metadata":
		var info fs.FileInfo
		if info, err = root.Lstat(r.Path); err == nil && info.Mode().IsRegular() {
			// Node rounds the time of an open file, so the list and the preview agree.
			reply.Regular, reply.Size, reply.ModifiedAt = true, info.Size(), info.ModTime().Round(time.Millisecond).UnixMilli()
		}
	case "identity":
		reply.Volume, reply.Index, err = identity(root, r.Path)
	case "write":
		err = write(root, r.Path, r.Content)
	case "removeFile":
		if err = checkRegular(root, r.Path); err == nil {
			err = root.Remove(r.Path)
		}
	case "remove":
		doomed := temporary(r.Path)
		if err = root.Rename(r.Path, doomed); err == nil {
			err = root.RemoveAll(doomed)
		}
	default:
		err = fmt.Errorf("unknown operation %q", r.Op)
	}
	return reply, err
}

func temporary(path string) string {
	return filepath.Join(filepath.Dir(path), ".agentd-"+rand.Text()+".tmp")
}

func names(root *os.Root, path string, limit int) ([]fileEntry, error) {
	folder, err := root.Open(path)
	if err != nil {
		return nil, err
	}
	defer folder.Close()
	found, err := folder.ReadDir(limit)
	if err != nil && !errors.Is(err, io.EOF) {
		return nil, err
	}
	entries := make([]fileEntry, len(found))
	for i, entry := range found {
		entries[i] = fileEntry{Name: entry.Name(), Kind: "other"}
		if entry.IsDir() {
			entries[i].Kind = "folder"
		} else if entry.Type().IsRegular() {
			entries[i].Kind = "file"
		}
	}
	return entries, nil
}

func checkRegular(root *os.Root, path string) error {
	info, err := root.Lstat(path)
	if err == nil && !info.Mode().IsRegular() {
		return errNotRegular
	}
	return err
}

func identity(root *os.Root, path string) (volume, index string, err error) {
	file, err := root.Open(path)
	if err != nil {
		return "", "", err
	}
	defer file.Close()
	var info windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(windows.Handle(file.Fd()), &info); err != nil {
		return "", "", err
	}
	return strconv.FormatUint(uint64(info.VolumeSerialNumber), 10), strconv.FormatUint(uint64(info.FileIndexHigh)<<32|uint64(info.FileIndexLow), 10), nil
}

func write(root *os.Root, path string, content []byte) (err error) {
	if err := root.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	if err := checkRegular(root, path); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	draft := temporary(path)
	file, err := root.OpenFile(draft, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		return err
	}
	defer func() {
		if err != nil {
			root.Remove(draft)
		}
	}()
	_, err = file.Write(content)
	if err = errors.Join(err, file.Sync(), file.Close()); err != nil {
		return err
	}
	return root.Rename(draft, path)
}

func codeOf(err error) string {
	switch {
	case strings.Contains(err.Error(), "path escapes from parent"), errors.Is(err, syscall.ELOOP):
		return "OUTSIDE"
	case errors.Is(err, errNotRegular):
		return "NOT_REGULAR"
	case errors.Is(err, windows.ERROR_SHARING_VIOLATION), errors.Is(err, windows.ERROR_LOCK_VIOLATION):
		return "EBUSY"
	case errors.Is(err, syscall.ENOTDIR), errors.Is(err, windows.ERROR_DIRECTORY):
		return "ENOTDIR"
	case errors.Is(err, fs.ErrNotExist):
		return "ENOENT"
	case errors.Is(err, fs.ErrPermission):
		return "EPERM"
	case errors.Is(err, fs.ErrExist):
		return "EEXIST"
	}
	return "EIO"
}
