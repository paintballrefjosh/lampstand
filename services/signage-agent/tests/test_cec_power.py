import pytest

from signage_agent import tv


class FakeCec(tv.Cec):
    """A TV that obeys only the messages named in `obeys`; no cec-ctl, no waiting."""

    def __init__(self, power: str, obeys: set) -> None:
        self.dev = "/dev/cec0"
        self.state = power
        self.obeys = obeys
        self.sent = []

    def _ctl(self, *args: str) -> str:
        if "--give-device-power-status" in args:
            return f"pwr-state: {self.state} (0x00)"
        what = next((a for a in args if a in ("--standby", "--image-view-on") or a.startswith("ui-cmd=")), None)
        if what:
            self.sent.append(what)
            if what in self.obeys:
                self.state = "on" if what in ("--image-view-on", "ui-cmd=0x6d") else "standby"
        return ""


@pytest.fixture(autouse=True)
def no_waiting(monkeypatch):
    monkeypatch.setattr(tv.time, "sleep", lambda _s: None)


def test_a_tv_that_obeys_standby_gets_nothing_more():
    t = FakeCec("on", {"--standby"})
    t.power("off")
    assert t.sent == ["--standby"]


def test_a_tv_that_ignores_standby_gets_the_power_off_key():
    t = FakeCec("on", {"ui-cmd=0x6c"})
    t.power("off")
    assert t.sent == ["--standby", "ui-cmd=0x6c"]
    assert t.state == "standby"


def test_on_falls_back_to_the_power_on_key():
    t = FakeCec("standby", {"ui-cmd=0x6d"})
    t.power("on")
    assert t.sent == ["--image-view-on", "ui-cmd=0x6d"]


def test_a_tv_that_stays_on_is_an_error():
    with pytest.raises(tv.TvError, match="still reports it is on"):
        FakeCec("on", set()).power("off")
