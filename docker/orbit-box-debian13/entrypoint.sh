#!/usr/bin/env bash
set -euo pipefail

: "${ORBIT_BOX_TOKEN:?agentd and the bridge need a token}"
: "${ORBIT_BOX_PORT:?the bridge needs a port}"

mkdir -p "$AGENTD_HOME"
(umask 077 && printf '%s' "$ORBIT_BOX_TOKEN" >"$AGENTD_HOME/token")
unset ORBIT_BOX_TOKEN
# After a power cut the file can be there but empty, and agentd does not start with that.
if [[ ! -s $AGENTD_HOME/config.json ]]; then
  echo '{ "workspace": "/workspace" }' >"$AGENTD_HOME/config.json"
  sync "$AGENTD_HOME/config.json" "$AGENTD_HOME"
fi

services=()
# A managed workspace has no interactive desktop or VNC socket.
if [[ ! -v ORBIT_HOME_ACCOUNT_ID ]]; then
  # A killed container leaves these behind, and each program refuses to start while its own exists.
  rm -f /tmp/.X{0,{10..25}}-lock /tmp/.X11-unix/X{0,{10..25}} "${HOME:?}"/.config/chromium/Singleton*
  VNC_SOCKET="${ORBIT_RUN:?}/vnc.sock" "$(dirname "$0")/desktop.sh" &
  services+=($!)
fi

node /opt/orbit/dist/main.js &
services+=($!)
node /opt/orbit/docker/orbit-box-debian13/bridge.mjs &
services+=($!)

trap 'kill "${services[@]}" 2>/dev/null; wait "${services[@]}" || true; exit 0' TERM INT
# Docker restarts the box when it exits, so one dead service brings all of them back.
wait -n "${services[@]}" || true
echo 'orbit-box: a service stopped, so the box restarts' >&2
exit 1
