"""OS updates (apt-get upgrade), in the Signage OS update window or on "Update now".

**The work runs in its own transient unit** (`signage-os-update`, systemd-run), never inside the agent's service: an agent
restart, a watchdog kill or systemd's start time-out would take apt with it (a child started with its own session is still in
the same cgroup). Until 1.2.0 the agent finished an update before telling systemd it had started, and a long upgrade was cut
off partway (2026-12-01, pi-lobby-tv6).

With the read-only root on, an upgrade would land in RAM and vanish, so the overlay is lifted first (a reboot), the upgrade
runs on the next boot, the overlay goes back on and the Pi reboots again. The state is in os-update.json. A `phase` says there
is unfinished work; the job holds a lock while it works, so a phase with a free lock is an interrupted update, which
`supervise` (the agent) or "Update now" picks up again."""

import fcntl
import os
import sys
import time
from contextlib import contextmanager
from typing import Dict, Iterator, Optional

from . import console, paths
from .util import have, overlay_active, read_json, run, write_json

ENV = {"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "DEBIAN_FRONTEND": "noninteractive", "LANG": "C.UTF-8"}
UNIT = "signage-os-update"
# Tries of one update (the first and one retry): an upgrade that takes the Pi down every time must not loop.
MAX_ATTEMPTS = 2
# After the restart that lifted the read-only root, Wi-Fi can take a while: keep asking the mirrors this long.
NET_WAIT_S = 600
NET_RETRY_S = 20
# The read-only root was to be lifted and no restart came: after this long, say so instead of waiting for ever.
RESTART_WAIT_S = 900
# The dashboard accepts at most 200 characters of state (signagePiStatusSchema).
STATE_MAX = 200
APT_OPTS = ["-o", "DPkg::Lock::Timeout=300"]


def state() -> Dict:
    return read_json(paths.OS_UPDATE_STATE, {}) or {}


def _set(**kw) -> None:
    s = state()
    s.update(kw)
    if isinstance(s.get("state"), str):
        s["state"] = s["state"][:STATE_MAX]
    s["changedAt"] = time.time()
    write_json(paths.OS_UPDATE_STATE, s, durable=True)  # read again after the restart that lifts the read-only root


def _say(msg: str) -> None:
    print(f"os update: {msg}", flush=True)  # the journal of the signage-os-update unit


def _boot_id() -> str:
    from .release import boot_id

    return boot_id()


def _config() -> Dict:
    return (read_json(paths.APPLIED) or {}).get("config") or {}


def enabled() -> bool:
    """Automatic updates (the Signage setting). Absent from the applied settings = on."""
    return _config().get("osUpdates") is not False


@contextmanager
def _lock() -> Iterator[bool]:
    """True while this process holds the job's lock; False when another does."""
    os.makedirs(paths.RUN, exist_ok=True)
    fd = os.open(paths.OS_UPDATE_LOCK, os.O_RDWR | os.O_CREAT, 0o600)
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            yield False
            return
        yield True
    finally:
        os.close(fd)


def running() -> bool:
    with _lock() as free:
        return not free


def waiting_for_restart(s: Optional[Dict] = None) -> bool:
    """The read-only root has been told to lift and the restart for it has not happened yet."""
    s = state() if s is None else s
    return (
        s.get("phase") == "upgrade-after-boot"
        and overlay_active()
        and s.get("bootId") == _boot_id()
        and time.time() - float(s.get("changedAt") or 0) < RESTART_WAIT_S
    )


def launch() -> bool:
    """Start the job (`os-update-run`) outside this process's service. Returns at once."""
    ctl = os.path.join(paths.CURRENT, "bin", "signage-ctl")
    if have("systemd-run") and not os.path.exists(paths.SIMULATED):
        code, _, err = run(["systemd-run", f"--unit={UNIT}", "--collect", "--property=Nice=10", sys.executable, "-I", ctl, "os-update-run"], timeout=30)
        if code != 0:
            _say(f"could not start the {UNIT} unit: {err.strip()[-200:]}")
        return code == 0
    from .ctl import spawn_detached  # no systemd (the simulated Pi)

    spawn_detached(["os-update-run"])
    return True


def supervise() -> bool:
    """Called by the agent, often and cheaply: start the job again when an update is unfinished and nothing is doing it.
    True when it was started."""
    s = state()
    if not s.get("phase") or running() or waiting_for_restart(s):
        return False
    return launch()


def job() -> Dict:
    """The unit's work: begin an update, or carry on with the one os-update.json says is unfinished."""
    with _lock() as mine:
        # `running()` in another process holds the lock for an instant: one more try before concluding there is another job.
        if mine:
            return _job()
    time.sleep(1)
    with _lock() as mine:
        return _job() if mine else state()


def _job() -> Dict:
    s = state()
    phase = s.get("phase")
    if not phase:
        return _begin()
    if phase == "upgrade-after-boot":
        if not overlay_active():
            return _upgrade()
        if waiting_for_restart(s):
            return s
        return _done("failed: the read-only root was still on after the restart for the update")
    if phase == "restoring":
        return _finish()
    # "upgrading": the job that was doing it is gone (a restart, a power cut, a kill).
    attempts = int(s.get("attempts") or 1)
    if attempts >= MAX_ATTEMPTS or not enabled():
        _say("the update was interrupted; not trying again")
        run(["dpkg", "--force-confold", "--configure", "-a"], timeout=1800, env=ENV)
        why = f"after {attempts} tries" if attempts >= MAX_ATTEMPTS else "and automatic updates are off"
        return _done(f"failed: the update was interrupted, {why}")
    _say("the update was interrupted; trying again")
    _set(recovered=True)
    # The read-only root may be on again by now (an apply, a restore that got that far): upgrading then would only fill memory.
    return _lift() if overlay_active() else _upgrade()


def _begin() -> Dict:
    _set(attempts=0, recovered=False, startedAt=time.time(), finishedAt=None, result=None)
    return _lift() if overlay_active() else _upgrade()


def _lift() -> Dict:
    """Turn the read-only root off; the restart that does it carries on with the upgrade."""
    _set(state="lifting the read-only root for the update", phase="upgrade-after-boot", bootId=_boot_id())
    code, _, err = run(["raspi-config", "nonint", "disable_overlayfs"], timeout=600)
    if code != 0:
        return _done(f"failed: could not lift the read-only root: {err.strip()[-120:]}")
    console.say(console.UPDATING_SYSTEM)
    run(["systemctl", "reboot"])
    return state()


def _refresh_lists() -> Optional[str]:
    """`apt-get update`, waiting for the network. None when every list was fetched, else why not. `--error-on=any` because
    apt otherwise exits 0 when downloads fail, and an offline Pi would then be "up to date"."""
    deadline = time.monotonic() + NET_WAIT_S
    while True:
        code, _, err = run(["apt-get", *APT_OPTS, "--error-on=any", "update"], timeout=900, env=ENV)
        if code == 0:
            return None
        if time.monotonic() >= deadline:
            return err.strip()[-120:] or f"apt-get update exit {code}"
        _say("the package mirrors cannot be reached yet; trying again")
        time.sleep(NET_RETRY_S)


def _upgrade() -> Dict:
    attempts = int(state().get("attempts") or 0) + 1
    _set(state="updating packages", phase="upgrading", attempts=attempts, bootId=_boot_id())
    # Finish whatever an interrupted run left half installed (does nothing on a healthy system).
    code, _, err = run(["dpkg", "--force-confold", "--configure", "-a"], timeout=1800, env=ENV)
    if code != 0:
        return _done(f"failed: dpkg could not finish an earlier install: {err.strip()[-120:]}")
    why = _refresh_lists()
    if why:
        return _done(f"failed: could not reach the package mirrors: {why}")
    _say("installing updates")
    # --with-new-pkgs: also what needs a new dependency (the kernel); it never removes a package.
    code, _, err = run(["apt-get", *APT_OPTS, "-y", "-o", "Dpkg::Options::=--force-confold", "--with-new-pkgs", "upgrade"], timeout=3600, env=ENV)
    if code != 0:
        return _done(f"failed: {err.strip()[-190:]}")
    return _done("up to date (finished after an interruption)" if state().get("recovered") else "up to date")


def _done(result: str) -> Dict:
    """The packages part is over (well or badly): note it, then put the read-only root back."""
    _say(result)
    _set(phase="restoring", state="turning the read-only root back on", result=result)
    return _finish()


def _finish() -> Dict:
    result = str(state().get("result") or "failed: interrupted")
    reboot = os.path.exists(paths.p("/run/reboot-required"))
    # Whatever lifted it (this run, an interrupted one): configured on and not active means turn it on.
    if _config().get("readOnlyRoot") and not overlay_active() and have("raspi-config"):
        code, _, err = run(["raspi-config", "nonint", "enable_overlayfs"], timeout=600)
        if code == 0:
            reboot = True
        else:
            result = f"failed: could not turn the read-only root back on: {err.strip()[-120:]}"
            _say(result)
    _set(state=result, phase=None, result=None, finishedAt=time.time())
    if reboot and have("systemctl"):
        console.say(console.RESTARTING)
        run(["systemctl", "reboot"])
    return state()
