#!/usr/bin/env bash
set -euo pipefail

here=$(dirname "$(realpath "${BASH_SOURCE[0]}")")
# shellcheck source-path=SCRIPTDIR source=common.sh
source "$here/common.sh"

usage() {
  cat <<'TEXT'
Usage: verify-bwrap.sh

Checks that bubblewrap (bwrap) is installed and can start a sandbox, and says
which kernel or AppArmor setting is responsible when it cannot. It only reads
settings.

Exit codes: 0 passed, 1 failed, 2 wrong usage.
TEXT
}

setting() {
  if [[ -r /proc/sys/$1 ]]; then cat "/proc/sys/$1"; else echo absent; fi
}

explain() {
  local error=$1
  if [[ $max_namespaces == 0 ]]; then
    note 'cause: user.max_user_namespaces is 0, so this kernel allows no user namespaces'
  elif [[ $userns_clone == 0 ]]; then
    note 'cause: kernel.unprivileged_userns_clone is 0, so only root can create user namespaces'
  elif [[ $apparmor == 1 && $EUID -ne 0 && $error =~ (uid\ map|new\ namespace|RTM_NEWADDR|Permission\ denied|Operation\ not\ permitted) ]]; then
    note 'likely cause: AppArmor blocks unprivileged user namespaces (kernel.apparmor_restrict_unprivileged_userns is 1), the default since Ubuntu 24.04'
    note 'bwrap needs an AppArmor profile that allows "userns"; see "Ubuntu 24.04 and AppArmor" in scripts/smoke-deb/README.md'
  elif [[ -e /.dockerenv || -e /run/.containerenv ]]; then
    note 'likely cause: this is a container, and container runtimes usually block nested user namespaces'
  else
    note 'the settings above do not explain this failure; the kernel log may name the cause'
  fi
}

probe() {
  local what=$1 error
  shift
  if error=$(bwrap "$@" 2>&1); then
    pass "$what"
  else
    fail "$what: ${error:-bwrap gave no message}"
    if ((failures == 1)); then explain "$error"; fi
  fi
}

case ${1-} in
  -h | --help)
    usage
    exit 0
    ;;
  '') ;;
  *) usage_error "unknown argument: $1" ;;
esac

if ! path=$(command -v bwrap); then
  fail 'bwrap is not installed; the bubblewrap package provides it'
  finish
fi
if version=$(bwrap --version 2>&1); then
  pass "$version at $path"
else
  fail "$path does not run: $version"
  finish
fi

apparmor=$(setting kernel/apparmor_restrict_unprivileged_userns)
userns_clone=$(setting kernel/unprivileged_userns_clone)
max_namespaces=$(setting user/max_user_namespaces)
note "kernel.apparmor_restrict_unprivileged_userns: $apparmor"
note "kernel.unprivileged_userns_clone: $userns_clone"
note "user.max_user_namespaces: $max_namespaces"
if ((EUID == 0)); then
  note 'this is root, which can pass where a normal user fails; run it as a normal user to test what Skydocked gets'
fi

probe 'bwrap runs a command in a user namespace' --ro-bind / / --unshare-user true

home=$(mktemp -d)
trap 'rm -rf -- "$home"' EXIT
mkdir "$home/workspace"
# Keep this in step with src/sandbox.ts, because its extra namespaces and mounts can fail where the first probe passes.
skydocked=(--unshare-user --unshare-pid --unshare-ipc --die-with-parent --cap-drop ALL --ro-bind /usr /usr)
for folder in /bin /sbin /lib /lib32 /lib64 /libx32; do
  if [[ -L $folder ]]; then
    skydocked+=(--symlink "$(readlink "$folder")" "$folder")
  elif [[ -d $folder ]]; then
    skydocked+=(--ro-bind "$folder" "$folder")
  fi
done
skydocked+=(--proc /proc --dev /dev --tmpfs /tmp --tmpfs "$home" --bind "$home/workspace" "$home/workspace")
skydocked+=(--remount-ro "$home" --remount-ro / --chdir "$home/workspace" --clearenv --setenv PATH /usr/bin:/bin)
probe 'bwrap starts the sandbox that agentd uses for run_command' "${skydocked[@]}" -- true

if [[ $apparmor == 1 && $EUID -ne 0 ]] && ((failures == 0)); then
  note 'AppArmor restricts user namespaces here, but it allows bwrap'
fi
finish
