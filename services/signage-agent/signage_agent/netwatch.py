"""When the Pi drops off the network: reconnect, and as a last resort restart.

"Reachable" = the dashboard ran a command lately, or the default gateway answers a ping (or is in the neighbour table as
reachable, for a router that drops pings). It only acts on a Pi whose network has been seen working this way, so a network
that never answers the check cannot cause restarts. Reconnect after 5 minutes (and every 5 after); restart after 30, once per
outage and at most once in 6 hours. A restart interrupts the screen, and a Pi that comes back without the network has no
synced clock (so it plays only the fallback): it waits while something scheduled is on, up to 6 hours. Playback is otherwise
never touched, and every action is printed to the journal."""

import os
import socket
import struct
import time
from typing import Optional

from . import console, paths
from .util import have, read_json, run, write_json

CHECK_S = 60
CONTACT_FRESH_S = 300
RECONNECT_AFTER_S = 300
RECONNECT_EVERY_S = 300
REBOOT_AFTER_S = 1800
REBOOT_LATEST_S = 6 * 3600
REBOOT_MIN_GAP_S = 6 * 3600


def _log(msg: str) -> None:
    print(f"network: {msg}", flush=True)


def gateway() -> Optional[str]:
    """The default route's gateway (/proc/net/route: little-endian hex)."""
    try:
        with open(paths.p("/proc/net/route"), encoding="utf-8") as f:
            for line in f.read().splitlines()[1:]:
                cols = line.split()
                if len(cols) > 2 and cols[1] == "00000000" and cols[2] != "00000000":
                    return socket.inet_ntoa(struct.pack("<I", int(cols[2], 16)))
    except (OSError, ValueError):
        pass
    return None


def reachable(now: float) -> bool:
    try:
        if 0 <= now - os.stat(paths.CONTACT).st_mtime < CONTACT_FRESH_S:
            return True
    except OSError:
        pass
    gw = gateway()
    if not gw:
        return False
    if run(["ping", "-c", "2", "-W", "3", gw], timeout=15)[0] == 0:
        return True
    return "REACHABLE" in run(["ip", "neigh", "show", gw], timeout=5)[1]


def reconnect() -> None:
    if have("nmcli"):
        if os.path.exists(paths.p("/sys/class/net/wlan0")):
            _log("turning Wi-Fi off and on")
            try:
                run(["nmcli", "radio", "wifi", "off"], timeout=30)
                time.sleep(5)
            finally:
                run(["nmcli", "radio", "wifi", "on"], timeout=30)
        if os.path.exists(paths.p("/sys/class/net/eth0")):
            run(["nmcli", "device", "connect", "eth0"], timeout=60)
    else:
        _log("nmcli is not here: cannot reconnect")


def reboot() -> None:
    console.say(console.RESTARTING)
    run(["systemctl", "reboot"])


class NetWatch:
    """Durations are on the monotonic clock: an offline Pi's wall clock cannot be trusted."""

    def __init__(self) -> None:
        self.last_check: Optional[float] = None
        self.down_since: Optional[float] = None
        self.last_reconnect = 0.0

    def tick(self, mono: float, now: float, busy: bool, showing: bool) -> None:
        if self.last_check is not None and mono - self.last_check < CHECK_S:
            return
        self.last_check = mono
        saved = read_json(paths.NETWATCH, {}) or {}
        if reachable(now):
            if self.down_since is not None:
                _log(f"back after {round((mono - self.down_since) / 60)} min")
                self.down_since = None
            if not saved.get("armed") or saved.get("rebootedThisOutage"):
                saved.update(armed=True, rebootedThisOutage=False)
                write_json(paths.NETWATCH, saved, durable=True)
            return
        if not saved.get("armed"):
            return
        if self.down_since is None:
            self.down_since = mono
            self.last_reconnect = 0.0
            _log("the gateway and the dashboard cannot be reached")
        down = mono - self.down_since
        if busy:  # an OS update or reset restarts the Pi and the network itself: leave it alone
            return
        if down >= REBOOT_AFTER_S and not saved.get("rebootedThisOutage") and (not showing or down >= REBOOT_LATEST_S):
            last = float(saved.get("rebootedAt") or 0)
            if not 0 <= now - last < REBOOT_MIN_GAP_S:
                _log(f"still unreachable after {round(down / 60)} min: restarting the Pi (once for this outage)")
                saved.update(rebootedAt=now, rebootedThisOutage=True)
                write_json(paths.NETWATCH, saved, durable=True)
                reboot()
                return
        if down >= RECONNECT_AFTER_S and mono - self.last_reconnect >= RECONNECT_EVERY_S:
            self.last_reconnect = mono
            _log(f"unreachable for {round(down / 60)} min: reconnecting")
            reconnect()
