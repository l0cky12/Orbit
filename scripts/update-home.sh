#!/usr/bin/env bash
# Move a Skydocked Home container to another image, with the same settings and data. Runs as root on the Docker host.
# scripts/deploy.sh sends this over SSH. If the new version does not become healthy, the old version and its data return.
set -euo pipefail
umask 077
name=${1:?container name} image=${2:?image} revision=${3:?commit}
updates=${SKYDOCKED_UPDATES:-/var/lib/skydocked-updates}
tries=${SKYDOCKED_TRIES:-90}

mkdir -p "$updates"
exec 9>"$updates/lock"
flock -n 9 || { echo 'Another update of this Home is running.' >&2; exit 1; }

running_image=$(docker inspect -f '{{.Image}}' "$name")
if [[ $(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$running_image") == "$revision" ]]; then
  echo "Home already runs $revision"
  exit 0
fi
if (( $(df --output=avail -k "$updates" | tail -1) < 3145728 )); then
  echo "Home needs 3 GB of free disk space for an update. Old versions are in $updates and in 'docker ps -a'." >&2
  exit 1
fi

stamp=$(date +%Y%m%d-%H%M%S)
work=$updates/$stamp-${revision:0:8}
mkdir "$work"
docker inspect "$name" >"$work/old.json"
docker image inspect "$running_image" >"$work/old-image.json"
old=$(docker inspect -f '{{.Id}}' "$name")

# The new container gets what was set for this Home. Everything that came from the old image comes from the new one.
new=$(python3 -I - "$work" "$image" "$name-next-$stamp" <<'PY'
import json, subprocess, sys
work, image, name = sys.argv[1:]
old = json.load(open(f'{work}/old.json'))[0]
was, base = old['Config'], json.load(open(f'{work}/old-image.json'))[0]['Config']
volumes = [m['Source'] for m in old['Mounts'] if m['Type'] == 'volume']
if not volumes: sys.exit('This Home has no data volume.')
open(f'{work}/volumes', 'w').writelines(f'{v}\n' for v in volumes)
body = {
    'Image': image,
    'Hostname': was['Hostname'],
    'Env': [e for e in was['Env'] if e not in (base.get('Env') or [])],
    'Labels': {k: v for k, v in (was.get('Labels') or {}).items() if (base.get('Labels') or {}).get(k) != v},
    'ExposedPorts': was.get('ExposedPorts') or {},
    'HostConfig': old['HostConfig'],
}
# The command line has no option for a whole HostConfig, so this asks the Docker API.
made = subprocess.run(['curl', '--silent', '--show-error', '--fail-with-body', '--unix-socket', '/var/run/docker.sock', '-H', 'Content-Type: application/json',
    '--data-binary', '@-', f'http://localhost/containers/create?name={name}'], input=json.dumps(body).encode(), stdout=subprocess.PIPE)
if made.returncode: sys.exit(made.stdout.decode())
print(json.loads(made.stdout)['Id'])
PY
)

is_idle() {
  docker exec "$1" node --input-type=module -e '
    import { realpathSync } from "node:fs";
    const { ApiClient } = await import(new URL("client.js", `file://${realpathSync("/usr/local/bin/agentctl")}`));
    const { working } = await ApiClient.local(process.env.AGENTD_HOME).call("GET", "/v1/working");
    process.exit(working === false ? 0 : 1);'
}
is_healthy() {
  for ((i = 0; i < tries; i++)); do
    if [[ $(docker inspect -f '{{.State.Health.Status}}' "$1") == healthy ]]; then return 0; fi
    sleep 1
  done
  return 1
}

step=staged
finish() {
  local status=$?
  trap - EXIT
  if [[ $step == finished ]]; then exit "$status"; fi
  set +e
  echo 'The update did not finish, so the old version stays.' >&2
  if [[ $step == started ]]; then
    docker logs "$new" >"$work/failed.log" 2>&1
    docker stop -t 30 "$new" >/dev/null
    # The new version may have changed the data, so the copy from before it comes back. The changed data is kept too.
    local n=0
    while read -r volume; do
      mv "$volume" "$work/failed-data-$((n++))" || { echo "Could not restore $volume. Its backup is $work/volumes.tar" >&2; exit 1; }
    done <"$work/volumes"
    tar --acls --xattrs --numeric-owner -xpf "$work/volumes.tar" -C / || { echo "Could not restore the data. Its backup is $work/volumes.tar" >&2; exit 1; }
  fi
  docker rm -f "$new" >/dev/null
  if [[ $step != staged ]]; then
    if [[ $(docker inspect -f '{{.Name}}' "$old") != "/$name" ]]; then docker rename "$old" "$name"; fi
    docker start "$old" >/dev/null
    if is_healthy "$old"; then echo 'The old version runs again.' >&2; else echo "The old version is not healthy. The backup is in $work" >&2; fi
  fi
  exit 1
}
trap finish EXIT
trap 'exit 1' HUP INT TERM

if ! is_idle "$old"; then
  echo 'A Bot is working, or Home does not answer. Try again when the Bot is done.' >&2
  exit 1
fi

step=stopped
docker stop -t 30 "$old" >/dev/null
tar --acls --xattrs --numeric-owner -cPpf "$work/volumes.tar" -T "$work/volumes"
tar --acls --xattrs --numeric-owner -P --compare -f "$work/volumes.tar"
docker rename "$old" "$name-before-$stamp"
docker rename "$new" "$name"
step=started
docker start "$new" >/dev/null
is_healthy "$new"
is_idle "$new"
step=finished
echo "Home runs $revision. The old version is the stopped container $name-before-$stamp, and its data is in $work"
