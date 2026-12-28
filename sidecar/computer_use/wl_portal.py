"""Probe for xdg-desktop-portal ScreenCast / RemoteDesktop / GlobalShortcuts.

This is a *probe*, not a backend: it only reads which portal interfaces the
running desktop offers. Driving a portal session (CreateSession, SelectSources,
Start, OpenPipeWireRemote, then reading frames from PipeWire) needs a portal
backend, and Hyprland's (xdg-desktop-portal-hyprland) offers ScreenCast and
GlobalShortcuts but not RemoteDesktop, so the portal route cannot inject input
there. See WAYLAND.md.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

BUS = "org.freedesktop.portal.Desktop"
PATH = "/org/freedesktop/portal/desktop"
_IFACES = {
    "screencast": ("org.freedesktop.portal.ScreenCast", "AvailableSourceTypes"),
    "remote_desktop": ("org.freedesktop.portal.RemoteDesktop", "AvailableDeviceTypes"),
    "global_shortcuts": ("org.freedesktop.portal.GlobalShortcuts", None),
}


@dataclass
class PortalReport:
    reachable: bool = False
    # interface -> version, absent when the interface is not offered
    versions: dict[str, int] = field(default_factory=dict)
    # ScreenCast source-type bitmask and RemoteDesktop device-type bitmask
    capabilities: dict[str, int] = field(default_factory=dict)
    notes: list[str] = field(default_factory=list)

    def offers(self, name: str) -> bool:
        return name in self.versions


def probe(timeout_ms: int = 3000) -> PortalReport:
    report = PortalReport()
    try:
        import gi

        gi.require_version("Gio", "2.0")
        from gi.repository import Gio, GLib
    except (ImportError, ValueError) as e:
        report.notes.append(f"PyGObject/Gio not available: {e}")
        return report
    try:
        bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    except GLib.Error as e:
        report.notes.append(f"no session bus: {e.message}")
        return report

    def get(iface: str, prop: str):
        return bus.call_sync(
            BUS, PATH, "org.freedesktop.DBus.Properties", "Get",
            GLib.Variant("(ss)", (iface, prop)), GLib.VariantType("(v)"),
            Gio.DBusCallFlags.NONE, timeout_ms, None,
        ).unpack()[0]

    try:  # starts the portal if it is activatable; the object lists what it really offers
        xml = bus.call_sync(
            BUS, PATH, "org.freedesktop.DBus.Introspectable", "Introspect", None,
            GLib.VariantType("(s)"), Gio.DBusCallFlags.NONE, timeout_ms, None,
        ).unpack()[0]
    except GLib.Error as e:
        report.notes.append(f"xdg-desktop-portal not reachable: {e.message}")
        return report
    report.reachable = True
    offered = set(re.findall(r'<interface name="([^"]+)"', xml))
    for name, (iface, cap_prop) in _IFACES.items():
        if iface not in offered:
            continue  # the running desktop has no backend for it
        try:
            report.versions[name] = int(get(iface, "version"))
        except GLib.Error as e:
            report.notes.append(f"{iface} listed but unreadable: {e.message}")
            continue
        if cap_prop:
            try:
                report.capabilities[name] = int(get(iface, cap_prop))
            except GLib.Error as e:
                report.notes.append(f"{iface}.{cap_prop} unreadable: {e.message}")
    return report
