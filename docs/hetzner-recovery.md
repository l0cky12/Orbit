# Recover command execution on an existing Hetzner box

A box can answer health checks while `run_command` is unavailable. On affected
hosts the sandbox reports `bwrap: Can't mount proc on /proc: Operation not permitted`.
New servers use the service from [#191](https://github.com/l0cky12/Skydocked/pull/191).
Cloud-init writes it at creation. Starting a server from Skydocked only powers it on.
An app update or reboot leaves the installed unit in place.

## Identify the service

On the dedicated server, inspect the active unit and any overrides privately.
Keep credentials, environment files and full Docker inspection output out of reports.

```sh
systemctl cat orbit-box.service
systemctl show orbit-box.service -p FragmentPath -p DropInPaths
docker inspect --format '{{.Image}} {{.Config.Image}} {{json .HostConfig.Binds}} {{json .HostConfig.PortBindings}}' orbit-box
docker volume inspect --format '{{.Name}}' orbit-home orbit-workspace
docker exec orbit-box agentctl status
```

The legacy unit runs `docker run --rm --name orbit-box` directly. The fixed
unit calls `/usr/local/sbin/orbit-box-create` before `docker start --attach orbit-box`.
If already fixed, investigate the sandbox error before changing anything.
Stop here for a custom unit, a missing image or volume, or unexpected mounts.
The stock box binds 7720 on loopback and mounts `orbit-home` at `/home/orbit`
and `orbit-workspace` at `/workspace`. Docker can silently create an empty
volume if a name is wrong.

## Prepare offline

Record the running container's full local image ID from `{{.Image}}` and
check that `docker image inspect` resolves both it and the old unit's image
reference to that ID. Keep the image available for rollback. In a separate
reviewed checkout with Node 24, set `image_id` to that ID and run

```sh
npm ci
npm run build
node scripts/stage-hetzner-service.mjs "$image_id"
```

The printed directory contains only the helper and unit. Compare them with
the installed service. The helper uses the local image ID, keeps Docker's
masked and read-only paths outside `/proc` and preserves the capability,
resource and port settings. Never add `systempaths=unconfined`. Check that
Bash, jq, curl, Docker and its local socket are available. Verify the original
setup script, metadata and tailnet firewall rules, Tailscale identity and
private `/etc/orbit-box/env` are intact. Do not replay cloud-init or enrol again.

## Schedule a service interruption

The container must be recreated for Docker to change its mounts. Get approval
for downtime before proceeding. Drain work and suspend scheduled runs. Keep a
verified, private backup of both volumes, the image, unit, setup script,
environment and any existing helper. Record a known workspace file and a
non-secret configuration value for comparison. Ensure any final backup is
consistent with the stopped service.

1. Stop `orbit-box.service`. Confirm the old container is gone and both named
   volumes still exist. The new unit removes any container named `orbit-box`
   on startup, so confirm that name belongs exclusively to this service.
2. Install the reviewed helper as root at `/usr/local/sbin/orbit-box-create`
   (0755) first. Install the unit at `/etc/systemd/system/orbit-box.service`
   (0644) last. Stage each in its destination directory and rename atomically.
3. Run `systemctl daemon-reload`, then `systemctl start orbit-box.service`.
   Check the service, image, bindings, volumes and daemon again. Confirm that
   the known file and setting survived. Verify command availability and use
   a Bot's sandboxed command to write and read a unique workspace marker.
   Repeat the checks after an approved service restart, read the same marker
   and remove only that marker. Resume work once verification passes.

## Interrupted upgrade or failed checks

Stop the service to halt retries. Compare the files with the reviewed pair
and backups. If creation stopped before attach, check the stopped container's
image and mounts. The fixed unit removes that container on retry. Recheck
both volumes and the image before restarting. Never prune or remove volumes.

To roll back, remove only a confirmed, stopped replacement container without
volumes. Restore the saved unit and previous helper state, confirm the old
image reference still resolves to the recorded ID, reload systemd and start
the service. Verify the original data and settings. The old sandbox error can
return. Keep affected routines paused and investigate before retrying.

## Verify a new server separately

For [#187](https://github.com/l0cky12/Skydocked/issues/187), use a dedicated
test account and a disposable server created by the current provider. Obtain
cost approval first. Record the initial server, firewall, IP, storage and
tailnet inventory. Use a single-use key. Leave the generated service intact.

Record the provider commit, host OS, kernel, Docker server version, installed
app version and image ID. Record the registry digest separately if available.
Run these checks before and after restarting the test service.

```sh
cat /etc/os-release
uname -r
docker version --format '{{.Server.Version}}'
docker image inspect "$(docker inspect --format '{{.Image}}' orbit-box)" --format '{{.Id}} {{json .RepoDigests}}'
curl -fsS http://127.0.0.1:7720/healthz
docker exec orbit-box agentctl status
docker exec orbit-box node -e '
  const authorization = "Bearer " + require("node:fs").readFileSync("/home/orbit/.agentd/token", "utf8").trim();
  fetch("http://127.0.0.1:7717/v1/tools", { headers: { authorization } })
    .then(response => response.json())
    .then(({ tools }) => {
      const available = tools.some(tool => tool.name === "run_command" && tool.available === true);
      console.log({ available });
      if (!available) process.exitCode = 1;
    });'
docker exec orbit-box grep -E 'CapBnd|NoNewPrivs' /proc/self/status
docker inspect --format '{{json .HostConfig.MaskedPaths}} {{json .HostConfig.ReadonlyPaths}}' orbit-box
```

Expect both health flags true, a running daemon, command availability,
an all-zero capability bound and `NoNewPrivs` set to 1. Compare the path
lists with the same engine's defaults as in `test/boxes-live.test.ts`.
Every default outside `/proc/` must remain. Check that the box user cannot
write `/proc/sys/kernel/core_pattern` or `/proc/sysrq-trigger`. Through a Bot
in the test workspace, write and read a unique marker and verify that host
configuration is hidden. Read the same marker after restart. A successful
`docker exec` alone does not exercise the Bot sandbox.

Even on failure, destroy the disposable server and reconcile the inventories.
Check for a remaining test IP, volume, Tailscale node or unused key. Skydocked
leaves the shared firewall in place. Remove it only if the test created it
and no other server uses it. Record any residual resources and costs.
Redact keys, addresses and account identifiers from the report.
