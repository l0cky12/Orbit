# shellcheck shell=bash
# Sourced by the other scripts. README.md lists the exit codes.

# shellcheck disable=SC2034 # The scripts that source this file use it.
readonly EXIT_SKIP=77
failures=0

pass() { printf 'ok    %s\n' "$*"; }
note() { printf 'note  %s\n' "$*"; }
fail() {
  printf 'FAIL  %s\n' "$*"
  failures=$((failures + 1))
}
skip() {
  printf 'skip  %s\n' "$*"
  exit "$EXIT_SKIP"
}
usage_error() {
  printf '%s: %s\n\n' "${0##*/}" "$*" >&2
  usage >&2
  exit 2
}
finish() {
  ((failures == 0)) || exit 1
  exit 0
}
