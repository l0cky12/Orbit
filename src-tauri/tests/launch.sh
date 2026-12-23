#!/bin/bash
# Opens the built application on a private display, bus and home, and saves a screenshot.
# Fails unless the window shows the interface, agentd answers, and agentd stops with the application, even after a crash.
# Usage: src-tauri/tests/launch.sh <orbit binary> <screenshot.png>
set -euo pipefail

if [[ ${1:-} != --inside ]]; then
	home=$(mktemp -d)
	trap 'rm -rf "$home"' EXIT
	mkdir "$home/agentd"
	mkdir -m 700 "$home/run"
	echo '{"port":0,"provider":{"kind":"fake"}}' >"$home/agentd/config.json"
	env --unset=WAYLAND_DISPLAY --unset=HYPRLAND_INSTANCE_SIGNATURE \
		HOME="$home" AGENTD_HOME="$home/agentd" XDG_RUNTIME_DIR="$home/run" \
		XDG_DATA_HOME="$home/data" XDG_CONFIG_HOME="$home/config" XDG_CACHE_HOME="$home/cache" \
		GDK_BACKEND=x11 LIBGL_ALWAYS_SOFTWARE=1 \
		timeout 90 xvfb-run --auto-servernum --server-args='-screen 0 1400x900x24' \
		dbus-run-session -- "$0" --inside "$(realpath "$1")" "$2"
	exit
fi

orbit=$2
screenshot=$3

start() {
	"$orbit" &
	app=$!
}
start
trap 'kill "$app" 2>/dev/null || true' EXIT

wait_until() {
	for _ in $(seq 60); do
		if "$1"; then return; fi
		kill -0 "$app" || { echo "Orbit stopped before $1"; exit 1; }
		sleep 0.5
	done
	echo "Timed out: $1"
	exit 1
}

agentd_answers() {
	local url
	url=$(node -p 'JSON.parse(fs.readFileSync(process.argv[1])).url' "$AGENTD_HOME/endpoint.json" 2>/dev/null) &&
		curl --silent --fail --output /dev/null --header "Authorization: Bearer $(<"$AGENTD_HOME/token")" "$url/v1/health"
}

interface_shows() {
	import -window root "$screenshot" && (($(identify -format %k "$screenshot") > 1000))
}

wait_until agentd_answers
wait_until interface_shows
sleep 1
import -window root "$screenshot"

agentd_stopped() {
	! curl --silent --output /dev/null "$url/v1/health"
}

for signal in TERM HUP KILL; do
	wait_until agentd_answers
	url=$(node -p 'JSON.parse(fs.readFileSync(process.argv[1])).url' "$AGENTD_HOME/endpoint.json")
	kill -"$signal" "$app"
	wait "$app" || [[ $signal == KILL ]]
	for _ in $(seq 20); do
		if agentd_stopped; then break; fi
		sleep 0.5
	done
	agentd_stopped || { echo "agentd still runs after $signal ended Orbit"; exit 1; }
	if [[ $signal != KILL ]]; then start; fi
done
echo 'The window and agentd work, and agentd stops with Orbit.'
