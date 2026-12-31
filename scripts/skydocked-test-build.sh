#!/usr/bin/env bash
# Run a trusted Skydocked Arch package without installing it. Quit Skydocked first.
set -euo pipefail
umask 077
if [[ "${1:-}" != --resume && ( $# != 1 || ! -f "$1" || "$1" != *.pkg.tar.zst ) ]]; then
  echo 'Pass one extracted Skydocked .pkg.tar.zst file.' >&2
  exit 2
fi
if pgrep -u "$UID" -x 'skydocked|orbit' >/dev/null; then
  echo 'Quit Skydocked in the tray first.' >&2
  exit 1
fi
if [[ "$1" == --resume ]]; then
  root=$(dirname "$(realpath "$0")")
  [[ -d "$root/profile/.agentd" ]] || exit 2
else
  root=$(mktemp -d "$HOME/skydocked-test.XXXXXXXX")
  printf 'Test files stay in %s\n' "$root"
  tar -xf "$1" -C "$root" usr/bin usr/lib
  cp "$0" "$root/reopen.sh"
fi
# Packages from before the rename have only the old name.
program=skydocked
if [[ ! -e "$root/usr/bin/$program" ]]; then program=orbit; fi
[[ -x "$root/usr/bin/$program" ]] || exit 2
printf 'Resume this profile with: bash %q --resume\n' "$root/reopen.sh"

# The test profile has no default browser, and a browser started in it would lack your sign-ins.
# So web links open with the environment from before the switch to the test profile.
real_env=("HOME=$HOME")
for name in XDG_CONFIG_HOME XDG_DATA_HOME XDG_CACHE_HOME XDG_STATE_HOME; do
  if [[ -n "${!name:-}" ]]; then real_env+=("$name=${!name}"); fi
done
cat > "$root/usr/lib/$program/xdg-open" <<EOF
#!/usr/bin/env bash
case "\${1:-}" in
  http://* | https://*)
    unset AGENTD_HOME XDG_CONFIG_HOME XDG_DATA_HOME XDG_CACHE_HOME XDG_STATE_HOME
    export ${real_env[*]@Q}
    ;;
esac
exec /usr/bin/xdg-open "\$@"
EOF
chmod 700 "$root/usr/lib/$program/xdg-open"

export HOME="$root/profile" AGENTD_HOME="$root/profile/.agentd"
export XDG_CONFIG_HOME="$HOME/.config" XDG_DATA_HOME="$HOME/.local/share" XDG_CACHE_HOME="$HOME/.cache" XDG_STATE_HOME="$HOME/.local/state"
mkdir -p "$AGENTD_HOME" "$XDG_CONFIG_HOME" "$XDG_DATA_HOME" "$XDG_CACHE_HOME" "$XDG_STATE_HOME"
if [[ ! -e "$AGENTD_HOME/config.json" ]]; then printf '%s\n' '{"port":0}' > "$AGENTD_HOME/config.json"; fi
export PATH="$root/usr/lib/$program:/usr/local/bin:/usr/bin:/bin"
export SKYDOCKED_AGENTD="$root/usr/lib/$program/dist/main.js"
export ORBIT_AGENTD="$SKYDOCKED_AGENTD"
unset ORBIT_HOME_ACCOUNT_ID
cd "$HOME"
exec "$root/usr/bin/$program"
