#!/usr/bin/env bash
set -euo pipefail

here=$(dirname "$(realpath "${BASH_SOURCE[0]}")")
# shellcheck source-path=SCRIPTDIR source=common.sh
source "$here/common.sh"

usage() {
  cat <<'TEXT'
Usage: verify-agentd-health.sh [--running]

Starts agentd with a temporary home, a free port and the built-in fake provider,
checks that GET /v1/health answers {"status":"ok"}, then stops it. Your own
~/.agentd is not used.

It starts the first of these that exists, in the same order as the Skydocked app:
  1. $SKYDOCKED_AGENTD (a program, or a .js file to run with node)
  2. agentd on PATH
  3. dist/main.js in this checkout

Options:
  --running   Check the daemon that is already running with $AGENTD_HOME
              (default ~/.agentd) instead. The daemon is left running.
  -h, --help  Show this text.

Exit codes: 0 passed, 1 failed, 2 wrong usage, 77 skipped.
TEXT
}

readonly START_SECONDS=20 STOP_SECONDS=10
daemon=''
scratch=''

# Prints the health answer. The token goes through standard input to keep it out of the process list.
ask_health() {
  local home=$1 url token
  url=$(sed -nE 's/.*"url":"(http:\/\/127\.0\.0\.1:[0-9]+)".*/\1/p' "$home/endpoint.json" 2>/dev/null) || true
  token=$(cat "$home/token" 2>/dev/null) || true
  if [[ -z $url || -z $token ]]; then
    echo "$home has no usable endpoint.json and token"
    return 1
  fi
  curl --silent --show-error --noproxy '*' --max-time 5 --header @- "$url/v1/health" <<<"Authorization: Bearer $token" 2>&1
}

is_healthy() { [[ $1 == '{"status":"ok"}' ]]; }

stop_daemon() {
  local pid=$daemon status=0 deadline=$((SECONDS + STOP_SECONDS))
  daemon=''
  kill -TERM "$pid" 2>/dev/null || true
  while kill -0 "$pid" 2>/dev/null && ((SECONDS < deadline)); do sleep 0.1; done
  kill -KILL "$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || status=$?
  return "$status"
}

# shellcheck disable=SC2329 # The EXIT trap calls it.
clean_up() {
  if [[ -n $daemon ]]; then stop_daemon || true; fi
  if [[ -n $scratch ]]; then rm -rf -- "$scratch"; fi
}

check_running() {
  local home=${AGENTD_HOME:-$HOME/.agentd} answer
  if answer=$(ask_health "$home") && is_healthy "$answer"; then
    pass "the running agentd with home $home is healthy: $answer"
  else
    fail "no healthy agentd with home $home: $answer"
  fi
}

find_agentd() {
  local built="$here/../../dist/main.js" found
  if [[ -n ${SKYDOCKED_AGENTD-} ]]; then
    found=$SKYDOCKED_AGENTD
    [[ -f $found ]] || usage_error "SKYDOCKED_AGENTD is not a file: $found"
  elif found=$(command -v agentd); then
    :
  elif [[ -f $built ]]; then
    found=$(realpath "$built")
  else
    skip 'agentd is not installed or built; install the package, or run "npm ci && npm run build" in the checkout'
  fi
  agentd=("$found")
  if [[ $found == *.js ]]; then
    command -v node >/dev/null || skip "node is not installed, and $found needs it"
    agentd=(node "$found")
  fi
}

check_new() {
  local answer='' deadline status=0
  find_agentd
  scratch=$(mktemp -d)
  echo '{"port":0,"provider":{"kind":"fake"}}' >"$scratch/config.json"
  note "starting ${agentd[*]}"
  env -i PATH="$PATH" HOME="$scratch" AGENTD_HOME="$scratch" "${agentd[@]}" >"$scratch/agentd.log" 2>&1 </dev/null &
  daemon=$!

  deadline=$((SECONDS + START_SECONDS))
  while kill -0 "$daemon" 2>/dev/null && ((SECONDS < deadline)); do
    if [[ -s $scratch/endpoint.json ]] && answer=$(ask_health "$scratch") && is_healthy "$answer"; then break; fi
    sleep 0.1
  done

  if is_healthy "$answer"; then
    pass "agentd is healthy: $answer"
  elif kill -0 "$daemon" 2>/dev/null; then
    fail "agentd was not healthy within $START_SECONDS seconds: ${answer:-it wrote no endpoint.json}"
  else
    fail 'agentd exited before it was healthy'
  fi
  if grep -q 'run_command is off' "$scratch/agentd.log"; then
    note 'agentd turned run_command off, because bwrap cannot start; run verify-bwrap.sh'
  fi

  stop_daemon || status=$?
  if ((failures == 0 && status == 0)); then
    pass 'agentd stopped cleanly'
  elif ((failures == 0)); then
    fail "agentd did not stop cleanly within $STOP_SECONDS seconds (exit code $status)"
  fi
  if ((failures > 0)); then
    note 'the end of the agentd log:'
    tail -n 20 "$scratch/agentd.log" | sed 's/^/      /'
  fi
}

running=false
while (($# > 0)); do
  case $1 in
    -h | --help)
      usage
      exit 0
      ;;
    --running) running=true ;;
    *) usage_error "unknown argument: $1" ;;
  esac
  shift
done

command -v curl >/dev/null || skip 'curl is not installed, and this check needs it'
trap clean_up EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
if $running; then check_running; else check_new; fi
finish
