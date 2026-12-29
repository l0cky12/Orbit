#!/usr/bin/env bash
set -euo pipefail

: "${ORBIT_BOX_TOKEN:?agentd and the bridge need a token}"
: "${ORBIT_BOX_PORT:?the bridge needs a port}"

mkdir -p "$AGENTD_HOME"
(umask 077 && printf '%s' "$ORBIT_BOX_TOKEN" >"$AGENTD_HOME/token")
unset ORBIT_BOX_TOKEN
[[ -e $AGENTD_HOME/config.json ]] || echo '{ "workspace": "/workspace" }' >"$AGENTD_HOME/config.json"

services=()
# A managed workspace has no interactive desktop or VNC socket.
if [[ ! -v ORBIT_HOME_ACCOUNT_ID ]]; then
  # A killed container leaves these behind, and each program refuses to start while its own exists.
  rm -f /tmp/.X0-lock /tmp/.X11-unix/X0 "${ORBIT_RUN:?}/vnc.sock" "${HOME:?}"/.config/chromium/Singleton*

  touch "$XAUTHORITY"
  xauth -q add "$DISPLAY" . "$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
  # A command that a Bot runs with network access shares the loopback interface and abstract sockets, so the screen listens on neither.
  Xvfb "$DISPLAY" -screen 0 1440x900x24 -auth "$XAUTHORITY" -nolisten tcp -nolisten local &
  services=($!)
  until [[ -S /tmp/.X11-unix/X0 ]]; do
    kill -0 "${services[0]}"
    sleep 0.02
  done

  x11vnc -display "$DISPLAY" -auth "$XAUTHORITY" -rfbport 0 -rfbportv6 0 -unixsock "$ORBIT_RUN/vnc.sock" -forever -shared -nopw -quiet &
  services+=($!)
  openbox --config-file /opt/orbit/docker/orbit-box-debian13/desktop/openbox.xml &
  services+=($!)
  tint2 -c /opt/orbit/docker/orbit-box-debian13/desktop/tint2rc &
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
