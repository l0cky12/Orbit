#!/bin/bash
# Start one Wayland desktop without a screen and run the whole supervisor in it: desktop.sh labwc|gnome|kde
# Run it as a regular user. GNOME here is Mutter, its window manager. KDE needs a DRM device, such as vkms.
set -u
cd "$(dirname "$(readlink -f "$0")")" || exit
if [ -z "${INSIDE:-}" ]; then
  XDG_RUNTIME_DIR=$(mktemp -d) && export XDG_RUNTIME_DIR
  exec env INSIDE=1 GSETTINGS_BACKEND=memory XDG_SESSION_TYPE=wayland LIBGL_ALWAYS_SOFTWARE=1 dbus-run-session bash ./desktop.sh "$@"
fi
unset DISPLAY WAYLAND_DISPLAY
# A full installation brings this choice along.
export XDG_CONFIG_HOME="$XDG_RUNTIME_DIR/config"
mkdir -p "$XDG_CONFIG_HOME/xdg-desktop-portal"
printf '[preferred]\ndefault=%s\n' "$1" > "$XDG_CONFIG_HOME/xdg-desktop-portal/portals.conf"
pipewire & sleep 1
wireplumber & sleep 1
case $1 in
  labwc) export XDG_CURRENT_DESKTOP=labwc:wlroots
    WLR_BACKENDS=headless WLR_RENDERER=pixman WLR_LIBINPUT_NO_DEVICES=1 labwc & ;;
  gnome) export XDG_CURRENT_DESKTOP=GNOME
    mutter --wayland --headless --virtual-monitor 1280x800 & ;;
  kde) export XDG_CURRENT_DESKTOP=KDE KWIN_WAYLAND_NO_PERMISSION_CHECKS=1
    kwin_wayland --virtual --width 1280 --height 800 --no-lockscreen --xwayland & ;;
esac
trap 'kill $(jobs -p)' EXIT
for _ in $(seq 60); do
  WAYLAND_DISPLAY=$(find "$XDG_RUNTIME_DIR" -maxdepth 1 -name 'wayland-*' ! -name '*.lock' -printf '%f\n' | head -1)
  [ -n "$WAYLAND_DISPLAY" ] && break
  sleep .5
done
sleep 3
export WAYLAND_DISPLAY
dbus-update-activation-environment WAYLAND_DISPLAY XDG_CURRENT_DESKTOP XDG_RUNTIME_DIR LIBGL_ALWAYS_SOFTWARE
pkill -f "^/usr/libexec/xdg-desktop-portal"  # The desktop may have started it before it knew the display.
case $1 in
  gnome)
    XAUTHORITY=$(find "$XDG_RUNTIME_DIR" -name '.mutter-Xwaylandauth.*' | head -1)
    export DISPLAY=:0 XAUTHORITY PERSON="python3 person.py mutter"
    # Turns on remote interaction, passes the clipboard, the screen and Cancel, and presses Share.
    export DIALOG="bash -c 'sleep 10; exec python3 person.py mutter space Tab Tab Tab Tab space wait'" ;;
  kde)
    export PERSON="python3 person.py portal"
    store=org.freedesktop.impl.portal.PermissionStore
    busctl --user call $store /org/freedesktop/impl/portal/PermissionStore $store SetPermission sbssas \
      kde-authorized true remote-desktop "" 1 yes ;;
esac
# The first request starts the portal services, which can take a while.
timeout 60 busctl --user introspect org.freedesktop.portal.Desktop /org/freedesktop/portal/desktop > /dev/null
python3 -u wayland_desktop.py "${2:-}"
