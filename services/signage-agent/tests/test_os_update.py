"""OS updates: run outside the agent, recover from an interruption, never call an offline run "up to date"."""

import os

import pytest

from signage_agent import agent, ctl, osupdate, paths
from signage_agent.util import write_json


class Pi:
    """Stands in for the commands: records them and fails the ones asked to."""

    def __init__(self) -> None:
        self.calls = []
        self.fail = {}
        self.overlay = False

    def run(self, args, **_kw):
        self.calls.append(list(args))
        line = " ".join(args)
        for needle, err in self.fail.items():
            if needle in line:
                return 100, "", err
        return 0, "", ""

    def ran(self, *words) -> bool:
        return any(all(w in c for w in words) for c in self.calls)


@pytest.fixture
def pi(monkeypatch):
    p = Pi()
    for f in (paths.OS_UPDATE_STATE, paths.APPLIED, paths.SIMULATED):
        if os.path.exists(f):
            os.unlink(f)
    monkeypatch.setattr(osupdate, "run", p.run)
    monkeypatch.setattr(osupdate, "have", lambda _c: True)
    monkeypatch.setattr(osupdate, "overlay_active", lambda: p.overlay)
    monkeypatch.setattr(osupdate, "_boot_id", lambda: "boot-2")
    monkeypatch.setattr(osupdate.console, "say", lambda *_a: True)
    monkeypatch.setattr(osupdate, "NET_WAIT_S", 0)
    monkeypatch.setattr(osupdate.time, "sleep", lambda _s: None)
    applied(readOnlyRoot=True)
    return p


def applied(**config):
    write_json(paths.APPLIED, {"config": config})


def leave(**state):
    write_json(paths.OS_UPDATE_STATE, state)


# ---------------------------------------------------------------- never block the agent


def test_the_update_runs_in_its_own_unit(pi):
    assert osupdate.launch() is True
    cmd = pi.calls[-1]
    assert cmd[0] == "systemd-run" and "--unit=signage-os-update" in cmd and "--collect" in cmd and cmd[-1] == "os-update-run"


def test_supervise_only_starts_the_unit_and_never_runs_apt_itself(pi):
    leave(phase="upgrade-after-boot", bootId="boot-1")
    assert osupdate.supervise() is True
    assert [c[0] for c in pi.calls] == ["systemd-run"]


def test_the_agent_says_ready_before_any_update_work(pi, monkeypatch):
    leave(phase="upgrade-after-boot", bootId="boot-1")
    order = []
    monkeypatch.setattr(agent, "sd_notify", lambda m: order.append(m))
    monkeypatch.setattr(agent.console, "say", lambda *_a: True)
    monkeypatch.setattr(agent.signal, "signal", lambda *_a: None)
    monkeypatch.setattr(osupdate, "supervise", lambda: order.append("supervise"))
    monkeypatch.setattr(osupdate, "job", lambda: pytest.fail("the agent ran the update itself"))

    class NoThread:
        def __init__(self, **_kw):
            pass

        def start(self):
            order.append("thread")

    monkeypatch.setattr(agent.threading, "Thread", NoThread)
    a = agent.Agent()
    a.stop = True
    a.run()
    assert order[0] == "READY=1" and "supervise" not in order


def test_nothing_is_started_while_the_job_holds_the_lock(pi):
    leave(phase="upgrading")
    with osupdate._lock() as mine:
        assert mine and osupdate.running()
        assert osupdate.supervise() is False
        assert ctl.c_os_update([], "")["started"] is False
    assert pi.calls == []


# ---------------------------------------------------------------- an interrupted update


def test_a_leftover_upgrade_is_repaired_retried_and_the_read_only_root_restored(pi):
    leave(phase="upgrading", state="updating packages")  # what agent 1.1.12 left behind
    s = osupdate.job()
    assert s["phase"] is None and s["state"] == "up to date (finished after an interruption)"
    assert pi.calls[0] == ["dpkg", "--force-confold", "--configure", "-a"]
    assert pi.ran("apt-get", "upgrade")
    assert pi.ran("raspi-config", "enable_overlayfs") and pi.ran("systemctl", "reboot")


def test_a_retry_with_the_read_only_root_on_lifts_it_first(pi):
    pi.overlay = True
    leave(phase="upgrading")
    assert osupdate.job()["phase"] == "upgrade-after-boot"
    assert pi.ran("raspi-config", "disable_overlayfs") and not pi.ran("apt-get")


def test_retries_are_limited(pi):
    leave(phase="upgrading", attempts=osupdate.MAX_ATTEMPTS)
    s = osupdate.job()
    assert s["phase"] is None and s["state"].startswith("failed: the update was interrupted") and s["finishedAt"]
    assert not pi.ran("apt-get", "upgrade")
    assert pi.ran("raspi-config", "enable_overlayfs")


def test_an_interrupted_restore_only_restores(pi):
    leave(phase="restoring", result="up to date")
    assert osupdate.job()["state"] == "up to date"
    assert not pi.ran("apt-get") and pi.ran("raspi-config", "enable_overlayfs")


def test_update_now_is_not_blocked_by_a_leftover_phase(pi):
    leave(phase="upgrading")
    assert ctl.c_os_update([], "") == {"started": True}
    assert pi.ran("systemd-run")


def test_waiting_for_the_restart_is_not_an_interruption(pi):
    pi.overlay = True
    leave(phase="upgrade-after-boot", bootId="boot-2", changedAt=osupdate.time.time())
    assert osupdate.supervise() is False


def test_the_read_only_root_still_on_after_the_restart_is_a_failure(pi):
    pi.overlay = True
    leave(phase="upgrade-after-boot", bootId="boot-1", changedAt=osupdate.time.time())
    s = osupdate.job()
    assert s["phase"] is None and "still on" in s["state"]
    assert not pi.ran("apt-get")


def test_kept_back_packages_are_installed_and_counted(pi, monkeypatch):
    from signage_agent import status

    osupdate.job()
    assert pi.ran("apt-get", "--with-new-pkgs", "upgrade")
    asked = []
    monkeypatch.setattr(status, "have", lambda _c: True)
    monkeypatch.setattr(status, "run", lambda cmd, **_k: asked.append(cmd) or (0, "Inst linux-image-new (1)\n", ""))
    assert status.os_updates_pending() == 1 and "--with-new-pkgs" in asked[0]


# ---------------------------------------------------------------- offline


def test_lists_that_cannot_be_fetched_are_a_failure_not_up_to_date(pi):
    pi.fail["update"] = "E: Failed to fetch http://deb.debian.org " + "x" * 400
    s = osupdate.job()
    assert s["state"].startswith("failed: could not reach the package mirrors")
    assert len(s["state"]) <= 200  # the dashboard refuses a longer one
    assert pi.ran("apt-get", "--error-on=any", "update")
    assert not pi.ran("apt-get", "upgrade")
    assert pi.ran("raspi-config", "enable_overlayfs")


def test_it_waits_for_the_network_after_the_restart(pi, monkeypatch):
    monkeypatch.setattr(osupdate, "NET_WAIT_S", 600)
    answers = [100, 100, 0]

    def run(args, **kw):
        if "update" in args:
            pi.calls.append(list(args))
            return answers.pop(0), "", "no network"
        return pi.run(args, **kw)

    monkeypatch.setattr(osupdate, "run", run)
    leave(phase="upgrade-after-boot", bootId="boot-1")
    assert osupdate.job()["state"] == "up to date"
    assert answers == []


# ---------------------------------------------------------------- the window


def window_agent(monkeypatch, pending=3):
    started = []
    monkeypatch.setattr(agent.status, "os_updates_pending", lambda: pending)
    monkeypatch.setattr(osupdate, "launch", lambda: started.append(True) or True)
    monkeypatch.setattr(agent.schedule, "active", lambda _w, _n: True)
    return agent.Agent(), started


def test_the_window_starts_an_update_unless_updates_are_switched_off(pi, monkeypatch):
    a, started = window_agent(monkeypatch)
    applied(osUpdateWindow="Tue 02:00-04:00")
    a.os_window(1_000_000.0)
    assert started == [True]
    applied(osUpdateWindow="Tue 02:00-04:00", osUpdates=False)
    a.os_window(2_000_000.0)
    assert started == [True]


def test_the_window_is_on_the_sites_clock(pi, monkeypatch):
    from datetime import datetime, timezone

    from signage_agent import schedule

    chicago = schedule.site_now("America/Chicago", "UTC")
    utc = datetime.now(timezone.utc).replace(tzinfo=None)
    assert 4.9 * 3600 < (utc - chicago).total_seconds() < 6.1 * 3600
    assert abs((schedule.site_now("Not/AZone", "UTC") - utc).total_seconds()) < 5
