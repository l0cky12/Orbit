#!/usr/bin/env bash
# Deploy the last commit to the desktop app of this computer and to your Skydocked Home, so both run the same version.
set -euo pipefail
umask 077
repo=$(realpath "$(dirname "$0")/..")
config=${XDG_CONFIG_HOME:-$HOME/.config}/skydocked-deploy.conf
if [[ ! -f $config ]]; then
  cat >&2 <<HELP
Create $config with these three lines:
APP_ROOT=the folder that has reopen.sh, usr and profile
HOME_SSH=user@server
HOME_CONTAINER=the container name of your Home
HELP
  exit 2
fi
# shellcheck source=/dev/null
source "$config"
: "${APP_ROOT:?is missing in $config}" "${HOME_SSH:?is missing in $config}" "${HOME_CONTAINER:?is missing in $config}"
[[ -f $APP_ROOT/reopen.sh && -d $APP_ROOT/usr && -d $APP_ROOT/profile ]] || { echo "$APP_ROOT is not a Skydocked folder." >&2; exit 2; }

revision=$(git -C "$repo" rev-parse HEAD)
short=${revision:0:8}
image=skydocked-home:$short
cache=${XDG_CACHE_HOME:-$HOME/.cache}/skydocked-deploy/$revision
mkdir -p "$cache"/{build,src,pkg}
if [[ -n $(git -C "$repo" status --porcelain) ]]; then echo 'Note: changes that are not committed are not deployed.'; fi
on_home() { ssh -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=15 "$HOME_SSH" "$@"; }

build_app() {
  if compgen -G "$cache/pkg/skydocked-[0-9]*.pkg.tar.zst" >/dev/null; then return; fi
  cd "$repo/packaging/arch"
  BUILDDIR=$cache/build SRCDEST=$cache/src PKGDEST=$cache/pkg makepkg -Ccf --noconfirm
}
build_home() {
  on_home "sudo -n docker image inspect $image >/dev/null 2>&1" && return
  git -C "$repo" archive "$revision" | on_home "sudo -n env DOCKER_BUILDKIT=1 docker build --progress=plain --build-arg HOME_CLI=1 \
    --label org.opencontainers.image.revision=$revision --tag $image --file docker/orbit-box-debian13/Dockerfile -"
}

echo "Building the app and Home from $short. Logs are in $cache"
build_app >"$cache/app.log" 2>&1 & app=$!
build_home >"$cache/home.log" 2>&1 & home=$!
failed=()
wait "$app" || failed+=(app)
wait "$home" || failed+=(home)
for part in "${failed[@]}"; do
  echo "The $part build failed:" >&2
  tail -n 20 "$cache/$part.log" >&2
done
if (( ${#failed[@]} )); then echo 'Nothing was changed.' >&2; exit 1; fi

on_home "sudo -n bash -s -- $(printf '%q ' "$HOME_CONTAINER" "$image" "$revision")" <"$repo/scripts/update-home.sh"

if [[ $(cat "$APP_ROOT/usr/REVISION" 2>/dev/null) == "$revision" ]]; then
  echo "The app already is $revision"
  exit 0
fi
next=$(mktemp -d "$APP_ROOT/next.XXXXXXXX")
tar -xf "$(compgen -G "$cache/pkg/skydocked-[0-9]*.pkg.tar.zst" | head -n 1)" -C "$next" usr/bin usr/lib
[[ -x $next/usr/bin/skydocked && -f $next/usr/lib/skydocked/dist/main.js ]]
echo "$revision" >"$next/usr/REVISION"

is_open() { pgrep -u "$UID" -x skydocked >/dev/null; }
# The app closes its service and saves its work on this signal.
pkill -TERM -u "$UID" -x skydocked || true
for ((i = 0; i < 30; i++)); do is_open || break; sleep 1; done
if is_open; then
  rm -r "$next"
  echo 'Home is updated, but the app did not quit. Quit Skydocked in the tray and run this again.' >&2
  exit 1
fi

previous=$APP_ROOT/previous/$(date +%Y%m%d-%H%M%S)
mkdir -p "$previous"
# Downloaded models and caches are large, and an update does not touch them.
tar -C "$APP_ROOT" --exclude=profile/.agentd/ollama --exclude=profile/.ollama --exclude=profile/.cache -cf "$previous/profile.tar" profile
start_app() { systemd-run --user --collect --quiet --unit="skydocked-$(date +%s%N)" /usr/bin/bash "$APP_ROOT/reopen.sh" --resume; }
mv "$APP_ROOT/usr" "$previous/usr"
mv "$next/usr" "$APP_ROOT/usr"
rmdir "$next"
start_app
sleep "${SKYDOCKED_SETTLE:-8}"
if ! is_open; then
  mv "$APP_ROOT/usr" "$previous/failed-usr"
  mv "$previous/usr" "$APP_ROOT/usr"
  start_app
  echo "The new app did not stay open, so the old app is back. The new one is in $previous/failed-usr" >&2
  exit 1
fi
echo "The app and Home both run $short. The old app and a copy of its data are in $previous"
