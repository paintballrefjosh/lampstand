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
