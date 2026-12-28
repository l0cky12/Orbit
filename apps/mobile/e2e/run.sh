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
		cp ~/Library/Logs/DiagnosticReports/{Skydocked,Orbit}* ../e2e-output/ 2>/dev/null || true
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
add() {
	curl -fsS -H "authorization: Bearer $token" "http://$address/v1/$1" -d "$2" > /dev/null
}
add routines '{"title":"Plan the day","prompt":"call write_file {\"path\":\"plan.md\",\"content\":\"buy tea\"}","schedule":{"kind":"interval","everySeconds":86400}}'
add skills '{"slug":"weekly-report","name":"Weekly report","description":"Use this to write the update that goes out at the end of the week.","instructions":"# Weekly report\n\nKeep it to **one page**. Send it on Friday before lunch.\n\n## Steps\n\n1. Read the notes in `reports/`.\n2. List what shipped.\n3. Say what is late, and why.\n\n```sh\ngit log --since=1.week --oneline\n```"}'
add skills '{"slug":"meeting-notes","name":"Meeting notes","description":"Use this to turn a transcript into decisions and tasks.","instructions":"Write the decisions first, then the tasks with an owner."}'
add skills '{"slug":"release-check","name":"Release check","description":"Use this before you publish a version.","instructions":"Run the tests and read the changelog."}'

workspace=$AGENTD_HOME/workspace
mkdir -p "$workspace/trip"
printf '# Packing\n\nWe leave on **Friday** at 8.\n\n- Tent and poles\n- Rain coats\n- Two torches\n\n> Ask Fern about the stove.\n' > "$workspace/trip/packing.md"
cp ../assets/icon.png "$workspace/trip/badge.png"
head -c 2048 /dev/zero > "$workspace/trip/route.bin"

# "On My iPhone" in the Files app is a folder that exists after the first start of that app.
xcrun simctl launch booted com.apple.DocumentsApp > /dev/null
for _ in $(seq 60); do
	files=$(xcrun simctl get_app_container booted com.apple.DocumentsApp groups 2> /dev/null | sed -n 's/^group\.com\.apple\.FileProvider\.LocalStorage[[:space:]]*//p')
	[ -n "$files" ] && break
	sleep 1
done
mkdir -p "$files/File Provider Storage"
node desktop-backup.mjs > "$files/File Provider Storage/desktop-backup.json"
xcrun simctl terminate booted com.apple.DocumentsApp

maestro test --test-output-dir ../e2e-output -e "ADDRESS=$address" -e "TOKEN=$token" smoke.yaml

node write-page.mjs "$address" "$token"
for theme in light dark; do
	xcrun simctl ui booted appearance "$theme"
	maestro test --test-output-dir ../e2e-output -e "THEME=$theme" pages.yaml
done
xcrun simctl ui booted appearance light
chat=$(curl -fsS -H "authorization: Bearer $token" "http://$address/v1/sessions" -d '{"title":"Harbor log"}' | node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).id')
for appearance in dark light; do
	xcrun simctl ui booted appearance "$appearance"
	add "sessions/$chat/messages" '{"text":"call ask_question {\"questions\":[{\"id\":\"database\",\"prompt\":\"Which database should the harbor log use?\",\"options\":[{\"id\":\"postgres\",\"label\":\"Postgres\",\"style\":\"primary\"},{\"id\":\"sqlite\",\"label\":\"SQLite\"},{\"id\":\"wipe\",\"label\":\"Wipe the old log and start over\",\"style\":\"danger\"}]}]}"}'
	maestro test --test-output-dir ../e2e-output -e "APPEARANCE=$appearance" question-card.yaml
done

ask() {
	curl -fsS -H "authorization: Bearer $token" "http://$address/v1/$1" "${@:2}"
}

password=dummy-p4ssword-1
chat=$(ask sessions -d '{"title":"Invoices"}' | jq -r .id)
add "sessions/$chat/messages" '{"text":"call request_secret_form {\"name\":\"EXAMPLE_LOGIN\",\"title\":\"Sign in to example.com\",\"reason\":\"I need it to read this month.\",\"fields\":[{\"name\":\"username\",\"label\":\"Username\",\"kind\":\"username\"},{\"name\":\"password\",\"label\":\"Password\"}]}"}'
maestro test --test-output-dir ../e2e-output -e "PASSWORD=$password" vault-form.yaml
ask vault/backup -d '{"passphrase":"simulator test only"}' | PASSWORD="$password" node --input-type=module -e '
  import { openBackup } from "../../../dist/vault/backup.js";
  import { readFileSync } from "node:fs";
  const { bundle } = JSON.parse(readFileSync(0, "utf8"));
  const entries = await openBackup(bundle, "simulator test only");
  const login = entries.find(({ handle }) => handle === "EXAMPLE_LOGIN");
  if (!login?.fields.fields.some(({ name, value }) => name === "EXAMPLE_LOGIN_PASSWORD" && value === process.env.PASSWORD)) process.exit(1);
'
if grep -rlF "$password" "$AGENTD_HOME"; then
	echo 'The password is in a file that is not encrypted.'
	exit 1
fi

chat=$(ask sessions -d '{"title":"Linked chat"}' | jq -r .id)
add "sessions/$chat/messages" '{"text":"call write_file {\"path\":\"linked.md\",\"content\":\"a\"}"}'
for _ in $(seq 50); do
	card=$(ask approvals | jq -r --arg chat "$chat" '.approvals[] | select(.sessionId == $chat) | .callId')
	[ -n "$card" ] && break
	sleep 0.2
done
maestro test --test-output-dir ../e2e-output -e "CHAT=$chat" -e "CARD=$chat.$card" links.yaml

kill "$relay"
wait "$relay" 2> /dev/null || true
maestro test --test-output-dir ../e2e-output offline.yaml
node ../relay/orbit-relay.mjs --host 100.100.100.100 &
maestro test --test-output-dir ../e2e-output online.yaml

# Two Bots for a room. Their chats show in the Chats tab, so this comes after the flows that expect an empty list.
api() {
	curl -fsS -H "authorization: Bearer $token" -H 'content-type: application/json' -X "$1" --data-binary "${3-}" "http://$address/v1/$2"
}
bot() {
	api POST sessions "{\"title\":\"$1\"}" | node -pe 'JSON.parse(require("fs").readFileSync(0, "utf8")).id'
}
marlow=$(bot Marlow)
pip=$(bot Pip)
api PUT agents "{\"agents\":[{\"id\":\"marlow\",\"name\":\"Marlow\",\"instructions\":\"\",\"sessionId\":\"$marlow\"},{\"id\":\"pip\",\"name\":\"Pip\",\"instructions\":\"\",\"sessionId\":\"$pip\"}]}" > /dev/null
# Typing this JSON in the simulator would turn its quotes into smart quotes, so Marlow gets it here.
node -e 'const call = (tool, input) => `call ${tool} ${JSON.stringify(input)}`; process.stdout.write(JSON.stringify({ turnId: "e2e-spawn", text: call("spawn_subagent", { title: "Research", task: call("write_file", { path: "notes.md", content: "done" }) }) }))' > "$AGENTD_HOME/spawn.json"
api POST "sessions/$marlow/messages" "$(cat "$AGENTD_HOME/spawn.json")" > /dev/null
for _ in $(seq 50); do
	[[ $(api GET "subagents?session=$marlow") == *'"callId"'* ]] && break
	sleep 0.2
done
maestro test --test-output-dir ../e2e-output rooms.yaml
