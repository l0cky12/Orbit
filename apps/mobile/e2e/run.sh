#!/usr/bin/env bash
# Runs smoke.yaml in the booted simulator against a throwaway daemon that is behind the relay on a Tailscale address.
# Needs macOS, Maestro, the built daemon in dist/, and a loopback alias: sudo ifconfig lo0 alias 100.100.100.100
set -euo pipefail
cd "$(dirname "$0")"
root=$(cd ../../.. && pwd)
export AGENTD_HOME
AGENTD_HOME=$(mktemp -d)
mkdir -p ../e2e-output
finish() {
	if [ $? -ne 0 ]; then
		uptime
		ps -Aro pcpu,comm | head -15 || true
		xcrun simctl io booted screenshot ../e2e-output/at-failure.png || true
		cp ~/Library/Logs/DiagnosticReports/Orbit* ../e2e-output/ 2>/dev/null || true
	fi
	kill $(jobs -p) 2>/dev/null || true
	rm -rf "$AGENTD_HOME"
}
trap finish EXIT

echo '{"provider":{"kind":"fake"},"port":0}' > "$AGENTD_HOME/config.json"
node "$root/dist/main.js" &
node ../relay/orbit-relay.mjs --host 100.100.100.100 &
relay=$!

address=100.100.100.100:7718
for _ in $(seq 50); do
	[ -f "$AGENTD_HOME/token" ] && curl -fs -m 2 -H "authorization: Bearer $(cat "$AGENTD_HOME/token")" "http://$address/v1/health" > /dev/null && break
	sleep 0.2
done
token=$(cat "$AGENTD_HOME/token")
curl -fsS -H "authorization: Bearer $token" "http://$address/v1/routines" -d '{"title":"Plan the day","prompt":"call write_file {\"path\":\"plan.md\",\"content\":\"buy tea\"}","schedule":{"kind":"interval","everySeconds":86400}}' > /dev/null

maestro test --test-output-dir ../e2e-output -e "ADDRESS=$address" -e "TOKEN=$token" smoke.yaml

kill "$relay"
wait "$relay" 2> /dev/null || true
maestro test --test-output-dir ../e2e-output offline.yaml
node ../relay/orbit-relay.mjs --host 100.100.100.100 &
maestro test --test-output-dir ../e2e-output online.yaml
