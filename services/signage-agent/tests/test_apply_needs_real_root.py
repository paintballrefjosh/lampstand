"""With the read-only root on, an apply that creates an account, locks a password or enables a unit would only change memory.
The agent refuses it (dashboard lifts the root first) instead of saying it applied."""

from signage_agent import apply, ctl

BASE = {"loginAccount": "dedicated", "setupUser": "pi", "lockSetupPassword": False, "firewall": False, "readOnlyRoot": True}


def test_nothing_to_lift_for_a_first_apply_or_an_unchanged_config():
    assert apply.needs_real_root(None, BASE) == []
    assert apply.needs_real_root(BASE, dict(BASE)) == []


def test_changes_made_with_commands_need_the_real_root():
    assert apply.needs_real_root(BASE, {**BASE, "loginAccount": "setup"})
    assert apply.needs_real_root(BASE, {**BASE, "setupUser": "other"})
    assert apply.needs_real_root(BASE, {**BASE, "lockSetupPassword": True})
    assert apply.needs_real_root(BASE, {**BASE, "firewall": True})


def test_turning_things_off_or_changing_files_does_not():
    on = {**BASE, "lockSetupPassword": True, "firewall": True}
    assert apply.needs_real_root(on, {**BASE, "lockSetupPassword": False, "firewall": False}) == []
    assert apply.needs_real_root(BASE, {**BASE, "refusePasswordLogin": True, "ntpServer": "time.example.com"}) == []


def test_apply_answers_needs_real_root_before_changing_anything(monkeypatch):
    import json

    new = {**BASE, "firewall": True}
    monkeypatch.setattr(apply.render, "check_config", lambda c: c)
    monkeypatch.setattr(apply, "check", lambda log: {})
    monkeypatch.setattr(apply, "overlay_active", lambda: True)
    monkeypatch.setattr(apply, "simulated", lambda: False)
    monkeypatch.setattr(apply, "read_json", lambda p: {"config": BASE})
    touched = []
    monkeypatch.setattr(apply, "packages", lambda log: touched.append("packages"))
    out = ctl.c_apply([], "") if False else None
    monkeypatch.setattr(ctl, "read_stdin", lambda name: json.dumps(new).encode())
    out = ctl.c_apply([], "")
    assert out["ok"] is False and out["needsRealRoot"] and "read-only root" in out["error"]
    assert touched == []
