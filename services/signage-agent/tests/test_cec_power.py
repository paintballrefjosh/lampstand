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


@pytest.mark.parametrize("state,message", [("on", "--image-view-on"), ("off", "--standby")])
def test_a_tv_that_cannot_say_gets_no_power_key(state, message):
    t = FakeCec("unknown", set())
    t.power(state)
    assert t.sent == [message]


def test_on_announces_the_pi_as_the_active_source():
    class Addressed(FakeCec):
        def _ctl(self, *args):
            if not args:
                return "\tPhysical Address           : 2.0.0.0\n"
            if "--active-source" in args:
                self.sent.append(args[-1])
                return ""
            return super()._ctl(*args)

    t = Addressed("standby", {"--image-view-on"})
    t.power("on")
    assert t.sent == ["--image-view-on", "phys-addr=2.0.0.0"]


class InputCec(tv.Cec):
    """Answers each active-source message with the next of `results` (True: it went out)."""

    def __init__(self, results) -> None:
        self.dev = "/dev/cec0"
        self.results = list(results)
        self.sent = []

    def _ctl(self, *args: str) -> str:
        if "--active-source" in args:
            self.sent.append(args[-1])
            if not self.results.pop(0):
                raise tv.TvError(f"send {len(self.sent)} failed")
        return ""


def test_an_input_change_is_sent_three_times(monkeypatch):
    gaps = []
    monkeypatch.setattr(tv.time, "sleep", gaps.append)
    t = InputCec([True, True, True])
    t.input("InputHDMI2")
    assert t.sent == ["phys-addr=2.0.0.0"] * 3
    assert gaps == [2.0, 2.0]


@pytest.mark.parametrize("results", [(True, False, False), (False, True, False), (False, False, True)])
def test_one_input_message_that_goes_out_is_enough(results):
    t = InputCec(results)
    t.input("InputHDMI1")
    assert len(t.sent) == 3


def test_an_input_change_that_never_goes_out_is_an_error():
    t = InputCec([False, False, False])
    with pytest.raises(tv.TvError, match="send 3 failed"):
        t.input("InputHDMI1")
    assert len(t.sent) == 3
