"""After a restart a TV that should be off is put in standby, whatever it says about itself."""

import time

import pytest

from signage_agent import agent, tv


class Tv:
    def __init__(self, *states) -> None:
        self.states = list(states) or ["unknown"]
        self.sent = []

    def info(self):
        s = self.states.pop(0) if len(self.states) > 1 else self.states[0]
        return {"power": s, "serial": None, "model": None, "input": None}

    def power(self, state):
        self.sent.append(state)

    def input(self, _name):
        pass


NOW = time.time()


def iso(t):
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(t))


def make(monkeypatch, drv, initial="off", power=(), valid_until=NOW + 86400):
    monkeypatch.setattr(tv, "driver", lambda _b: drv)
    a = agent.Agent()
    a.manifest = {"tv": {"control": "cec"}, "powerInitial": initial, "power": list(power), "validUntil": iso(valid_until)}
    return a


def drive(a, seconds=600):
    for t in range(0, seconds, 5):
        a.drive_tv(NOW + t, True)


@pytest.mark.parametrize("reported", ["unknown", "standby", "on"])
def test_standby_is_sent_whatever_the_tv_reports(monkeypatch, reported):
    drv = Tv(reported)
    a = make(monkeypatch, drv)
    drive(a, 300)
    assert a.boot_off_done and drv.sent[: len(agent.BOOT_OFF_GAPS_S)] == ["off"] * len(agent.BOOT_OFF_GAPS_S)


def test_it_verifies_and_says_when_it_cannot_confirm(monkeypatch):
    a = make(monkeypatch, Tv("unknown"))
    drive(a)
    assert "does not report" in a.tv_note
    a = make(monkeypatch, Tv("standby"))
    drive(a)
    assert a.tv_note is None


@pytest.mark.parametrize("initial", ["on", None])
def test_a_scheduled_on_period_or_unmanaged_power_is_left_alone(monkeypatch, initial):
    drv = Tv("on")
    drive(make(monkeypatch, drv, initial=initial))
    assert "off" not in drv.sent


def test_it_stops_when_a_scheduled_period_begins(monkeypatch):
    drv = Tv("unknown")
    a = make(monkeypatch, drv, power=[{"at": iso(NOW + 40), "state": "on"}])
    drive(a, 600)
    first_on = drv.sent.index("on")
    assert "off" not in drv.sent[first_on:]


def test_it_waits_for_the_clock_and_a_current_manifest(monkeypatch):
    drv = Tv("unknown")
    a = make(monkeypatch, drv, valid_until=NOW - 60)
    drive(a)
    a.drive_tv(NOW, False)
    assert drv.sent == [] and not a.boot_off_done
    a.manifest["validUntil"] = iso(NOW + 86400)
    a.drive_tv(NOW + 1000, True)
    assert drv.sent == ["off"]


def switching(monkeypatch, drv, wanted):
    monkeypatch.setattr(agent.tv, "driver", lambda _block: drv)
    monkeypatch.setattr(agent.mf, "power_at", lambda _m, _now: wanted[0])
    monkeypatch.setattr(agent.Agent, "manifest_current", lambda _self, _now: True)
    a = agent.Agent()
    a.manifest, a.boot_off_done = {"tv": {}}, True
    return a


def run(a, start, seconds):
    for n in range(start, start + seconds, 10):
        a.drive_tv(float(n), True)


def test_a_tv_changed_by_hand_is_left_alone(monkeypatch):
    drv, wanted = Tv("standby", "on"), ["on"]
    a = switching(monkeypatch, drv, wanted)
    run(a, 0, 100)
    assert drv.sent == ["on"]
    drv.states = ["standby"]  # switched off with the remote during the schedule
    run(a, 100, 600)
    assert drv.sent == ["on"]
    wanted[0] = "off"
    run(a, 700, 100)
    drv.states = ["on"]  # and on again outside it
    run(a, 800, 600)
    assert drv.sent == ["on"]  # it was already off when the schedule ended


def test_a_tv_that_never_reports_on_is_told_twice_then_failed(monkeypatch):
    drv, wanted = Tv("unknown"), ["on"]
    a = switching(monkeypatch, drv, wanted)
    run(a, 0, 60)
    assert drv.sent == ["on"]
    run(a, 60, 60)
    assert drv.sent == ["on", "on"] and not a.tv_on_failed
    run(a, 120, 600)
    assert drv.sent == ["on", "on"] and a.tv_on_failed
    drv.states = ["on"]  # someone uses the remote
    run(a, 720, 100)
    assert not a.tv_on_failed
    drv.states = ["unknown"]
    wanted[0] = "off"
    run(a, 820, 30)
    assert drv.sent[2:] == ["off"]


def test_a_tv_that_comes_on_late_is_not_failed(monkeypatch):
    drv = Tv("standby")
    a = switching(monkeypatch, drv, ["on"])
    run(a, 0, 40)
    drv.states = ["on"]
    run(a, 40, 600)
    assert drv.sent == ["on"] and not a.tv_on_failed


def test_a_confirmed_switch_is_not_repeated_when_a_person_turns_the_tv_back_on(monkeypatch):
    """The schedule turned the TV off and a reading confirmed standby; a person then turns it on again before the retry
    time and the Pi must leave it alone."""
    drv = Tv("on", "on", "standby", "on")
    a = make(monkeypatch, drv, initial="on", power=[{"at": iso(NOW + 5), "state": "off"}])
    a.boot_off_done = True
    drive(a, 400)
    assert drv.sent == ["off"]
    assert a.tv_switch_until == 0.0


def test_an_unconfirmed_switch_is_still_retried(monkeypatch):
    drv = Tv("on")
    a = make(monkeypatch, drv, initial="on", power=[{"at": iso(NOW + 5), "state": "off"}])
    a.boot_off_done = True
    drive(a, 120)
    assert drv.sent.count("off") > 1
