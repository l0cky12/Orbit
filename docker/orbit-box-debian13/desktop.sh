#!/usr/bin/env bash
set -euo pipefail

config="$(dirname "$0")/desktop"
services=()
# shellcheck disable=SC2329 # The trap calls it.
cleanup() {
  if (( ${#services[@]} )); then
    kill "${services[@]}" 2>/dev/null || true
    wait "${services[@]}" || true
  fi
  rm -f "$VNC_SOCKET" "$XAUTHORITY"
}
trap cleanup EXIT
trap 'exit 0' TERM INT

umask 077
rm -f "$VNC_SOCKET" "$XAUTHORITY"
touch "$XAUTHORITY"
xauth -q add "$DISPLAY" . "$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
# A command with network access shares loopback and abstract sockets. Listen on neither.
coproc SERVER { exec Xvfb "$DISPLAY" -screen 0 1440x900x24 -auth "$XAUTHORITY" -nolisten tcp -nolisten local -displayfd 1; }
services+=("$SERVER_PID")
read -r -t 10 number <&"${SERVER[0]}"
[[ :$number == "$DISPLAY" ]]

openbox --config-file "$config/openbox.xml" >&2 &
services+=($!)
tint2 -c "$config/tint2rc" >&2 &
services+=($!)
x11vnc -display "$DISPLAY" -auth "$XAUTHORITY" -rfbport 0 -rfbportv6 0 -unixsock "$VNC_SOCKET" -forever -shared -nopw -quiet >&2 &
services+=($!)
until [[ -S $VNC_SOCKET ]]; do
  kill -0 "${services[@]}"
  sleep 0.02
done
echo ready
wait -n "${services[@]}" || true
exit 1
