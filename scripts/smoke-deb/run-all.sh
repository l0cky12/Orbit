#!/usr/bin/env bash
set -euo pipefail

here=$(dirname "$(realpath "${BASH_SOURCE[0]}")")
# shellcheck source-path=SCRIPTDIR source=common.sh
source "$here/common.sh"

usage() {
  cat <<'TEXT'
Usage: run-all.sh [--strict] [--install] [PACKAGE.deb]

Runs verify-bwrap.sh, verify-deb-install.sh and verify-agentd-health.sh, then
prints a summary. Without PACKAGE.deb, the package check is skipped.

Options:
  --install   Pass --install to verify-deb-install.sh. Needs root and a
              disposable machine.
  --strict    Count a skipped check as a failure.
  -h, --help  Show this text.

Exit codes: 0 no check failed, 1 a check failed, 2 wrong usage.
TEXT
}

summary=()

record() {
  summary+=("$1  $2")
  if [[ $1 == FAIL ]] || { [[ $1 == SKIP ]] && $strict; }; then failures=$((failures + 1)); fi
}

run() {
  local script=$1 status=0
  shift
  printf '== %s\n' "$script"
  bash "$here/$script" "$@" || status=$?
  case $status in
    0) record PASS "$script" ;;
    "$EXIT_SKIP") record SKIP "$script" ;;
    *) record FAIL "$script (exit code $status)" ;;
  esac
  echo
}

strict=false
install=()
deb=''
while (($# > 0)); do
  case $1 in
    -h | --help)
      usage
      exit 0
      ;;
    --strict) strict=true ;;
    --install) install=(--install) ;;
    -*) usage_error "unknown option: $1" ;;
    *)
      [[ -z $deb ]] || usage_error 'give only one package'
      deb=$1
      ;;
  esac
  shift
done
[[ -n $deb || ${#install[@]} -eq 0 ]] || usage_error '--install needs the path of a .deb file'
[[ -z $deb || -f $deb ]] || usage_error "there is no such file: $deb"

run verify-bwrap.sh
if [[ -n $deb ]]; then
  run verify-deb-install.sh "${install[@]}" "$(realpath "$deb")"
else
  record SKIP 'verify-deb-install.sh (no .deb file given)'
fi
run verify-agentd-health.sh

echo '== summary'
printf '%s\n' "${summary[@]}"
finish
