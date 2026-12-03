import os

import pytest

from signage_agent import netwatch, paths


@pytest.fixture
def net(monkeypatch):
    if os.path.exists(paths.NETWATCH):
        os.unlink(paths.NETWATCH)
    state = {"up": True, "did": []}
    monkeypatch.setattr(netwatch, "reachable", lambda _n: state["up"])
    monkeypatch.setattr(netwatch, "reconnect", lambda: state["did"].append("reconnect"))
    monkeypatch.setattr(netwatch, "reboot", lambda: state["did"].append("reboot"))
    return state


def minutes(w, start, end, showing=False, busy=False):
    for m in range(start, end):
        w.tick(m * 60.0, 1_000_000.0 + m * 60, busy=busy, showing=showing)


def test_a_network_never_seen_working_is_left_alone(net):
    net["up"] = False
    minutes(netwatch.NetWatch(), 0, 600)
    assert net["did"] == []


def test_reconnect_then_one_restart_per_outage(net):
    w = netwatch.NetWatch()
    minutes(w, 0, 2)
    net["up"] = False
    minutes(w, 2, 7)
    assert net["did"] == []
    minutes(w, 7, 40)
    assert net["did"].count("reconnect") >= 4 and net["did"].count("reboot") == 1
    minutes(netwatch.NetWatch(), 40, 900)  # after that restart, still offline
    assert net["did"].count("reboot") == 1


def test_a_restart_waits_for_what_is_showing_and_for_an_update(net):
    w = netwatch.NetWatch()
    minutes(w, 0, 2)
    net["up"] = False
    minutes(w, 2, 120, showing=True)
    assert "reboot" not in net["did"]
    minutes(w, 120, 180, busy=True)
    assert "reboot" not in net["did"]
    minutes(w, 180, 182)
    assert "reboot" in net["did"]


def test_the_gateway_is_read_from_the_route_table(monkeypatch):
    os.makedirs(paths.p("/proc/net"), exist_ok=True)
    with open(paths.p("/proc/net/route"), "w") as f:
        f.write("Iface Destination Gateway Flags\nwlan0 00000000 0101A8C0 0003\n")
    assert netwatch.gateway() == "192.168.1.1"
