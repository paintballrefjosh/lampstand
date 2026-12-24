"""TV control: Roku ECP (HTTP on port 8060, the Roku on the Pi's own network) and HDMI-CEC (`cec-ctl`).

The wanted state comes from the manifest's `tv` block; the agent retries until the TV reports it."""

import ipaddress
import re
import socket
import time
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from typing import Dict, Optional

from .util import have, run

INPUTS = {"InputHDMI1", "InputHDMI2", "InputHDMI3", "InputHDMI4", "InputAV1", "InputTuner"}
CEC_INPUTS = {"InputHDMI1": "1.0.0.0", "InputHDMI2": "2.0.0.0", "InputHDMI3": "3.0.0.0", "InputHDMI4": "4.0.0.0"}


# CEC "user control" codes that mean exactly off and exactly on (never the toggles, 0x40 and 0x6b, which could wake a TV).
CEC_KEY = {"off": "0x6c", "on": "0x6d"}
CEC_SETTLE_POLLS = 4
CEC_SETTLE_S = 2.0
# An input change is one broadcast that a TV sometimes misses, and it cannot be asked afterwards: say it more than once.
CEC_INPUT_SENDS = 3
CEC_INPUT_GAP_S = 2.0


class TvError(Exception):
    pass


def _private(ip: str) -> bool:
    try:
        a = ipaddress.ip_address(ip)
        return a.version == 4 and a.is_private and not a.is_loopback and not a.is_link_local
    except ValueError:
        return False


class Roku:
    def __init__(self, ip: str, timeout: float = 5.0) -> None:
        if not _private(ip):
            raise TvError(f"{ip} is not a private address")
        self.base = f"http://{ip}:8060"
        self.timeout = timeout

    def _req(self, method: str, path: str) -> bytes:
        req = urllib.request.Request(self.base + path, method=method, data=b"" if method == "POST" else None)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as r:  # noqa: S310 (private address, fixed port)
                return r.read(256 * 1024)
        except (urllib.error.URLError, OSError) as e:
            raise TvError(f"the Roku at {self.base} did not answer: {e}") from None

    def info(self) -> Dict[str, Optional[str]]:
        root = ET.fromstring(self._req("GET", "/query/device-info"))
        def t(name: str) -> Optional[str]:
            el = root.find(name)
            return el.text if el is not None else None
        mode = (t("power-mode") or "").lower()
        return {"power": "on" if mode == "poweron" else ("standby" if mode else "unknown"), "serial": t("serial-number"), "model": t("model-name"), "input": None}

    def power(self, state: str) -> None:
        self._req("POST", "/keypress/PowerOn" if state == "on" else "/keypress/PowerOff")

    def input(self, name: str) -> None:
        if name not in INPUTS:
            raise TvError("unknown input")
        self._req("POST", f"/keypress/{name}")


class Cec:
    """HDMI-CEC through the kernel's CEC device (vc4 on the Pi). The Pi registers as a playback device."""

    def __init__(self, device: str = "/dev/cec0") -> None:
        if not have("cec-ctl"):
            raise TvError("cec-ctl is not installed")
        self.dev = device

    def _ctl(self, *args: str) -> str:
        code, out, err = run(["cec-ctl", "-d", self.dev, *args], timeout=15)
        if code != 0:
            raise TvError((err or out).strip()[-300:] or f"cec-ctl failed ({code})")
        return out

    def setup(self) -> None:
        self._ctl("--playback", "-o", "Signage")

    def info(self) -> Dict[str, Optional[str]]:
        self.setup()
        return {"power": self._power_state(), "serial": None, "model": None, "input": None}

    def _power_state(self) -> str:
        out = self._ctl("--to", "0", "--give-device-power-status")
        m = re.search(r"pwr-state:\s*(\S+)", out)
        state = (m.group(1) if m else "").lower()
        return "on" if state in ("on", "to-on") else ("standby" if state in ("standby", "to-standby") else "unknown")

    def _settled(self, wanted: str) -> str:
        """The TV's power state, given a few seconds to reach `wanted`."""
        found = "unknown"
        for _ in range(CEC_SETTLE_POLLS):
            time.sleep(CEC_SETTLE_S)
            try:
                found = self._power_state()
            except TvError:
                found = "unknown"
            if found == wanted:
                break
        return found

    def power(self, state: str) -> None:
        """Send the standard message, then ask. Some TVs (a Roku 55R4AX) acknowledge `standby` and stay on, but obey the
        remote's "power off" key: send that when the TV reports the other state. A TV that does not report one gets only the
        standard message: a Sceptre that cannot say took the "power on" key as a toggle and switched itself off."""
        self.setup()
        self._ctl("--to", "0", "--image-view-on" if state == "on" else "--standby")
        if state == "on":
            self._announce()
        wanted = "on" if state == "on" else "standby"
        if self._settled(wanted) in (wanted, "unknown"):
            return
        self._ctl("--to", "0", "--user-control-pressed", f"ui-cmd={CEC_KEY[state]}")
        self._ctl("--to", "0", "--user-control-released")
        # A TV that stops saying here is given the benefit of the doubt; one that says the opposite did not do it.
        if self._settled(wanted) == ("standby" if state == "on" else "on"):
            raise TvError(f"the TV was told to switch {state} over HDMI-CEC but still reports it is {'off' if state == 'on' else 'on'}")

    def _announce(self) -> None:
        """"I am the active source", on the input the Pi is plugged into: some TVs do not wake for `image-view-on` alone."""
        try:
            m = re.search(r"Physical Address\s*:\s*([0-9a-f](?:\.[0-9a-f]){3})", self._ctl())
            if m and m.group(1) != "f.f.f.f":
                self._ctl("--to", "15", "--active-source", f"phys-addr={m.group(1)}")
        except TvError:
            pass  # the power message has gone; this only helps it

    def input(self, name: str) -> None:
        addr = CEC_INPUTS.get(name)
        if not addr:
            raise TvError(f"{name} cannot be chosen over CEC")
        self.setup()
        sent = False
        error: Optional[TvError] = None
        for i in range(CEC_INPUT_SENDS):
            if i:
                time.sleep(CEC_INPUT_GAP_S)
            try:
                self._ctl("--to", "15", "--active-source", f"phys-addr={addr}")
                sent = True
            except TvError as e:
                error = e
        if not sent and error:
            raise error


def driver(tv: Dict):
    """The driver for a manifest's `tv` block, or None when the TV is not controlled."""
    control = (tv or {}).get("control")
    if control == "roku_ecp" and tv.get("rokuIp"):
        return Roku(tv["rokuIp"])
    if control in ("cec", "roku_ecp"):
        return Cec()
    return None


def ssdp_find_roku(timeout: float = 3.0) -> Optional[str]:
    """Ask the Pi's own network segment for a Roku (SSDP). Returns its address, or None."""
    msg = b"M-SEARCH * HTTP/1.1\r\nHost: 239.255.255.250:1900\r\nMan: \"ssdp:discover\"\r\nST: roku:ecp\r\n\r\n"
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
    s.settimeout(timeout)
    try:
        s.sendto(msg, ("239.255.255.250", 1900))
        while True:
            data, _ = s.recvfrom(2048)
            m = re.search(rb"(?im)^location:\s*http://([0-9.]+):8060", data)
            if m and _private(m.group(1).decode()):
                return m.group(1).decode()
    except OSError:
        return None
    finally:
        s.close()
