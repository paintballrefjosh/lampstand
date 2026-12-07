"""Sound from videos (muted unless an item asks) and the per-screen display mode."""

import os

from signage_agent import apply, paths, player

APLAY_PI4 = """**** List of PLAYBACK Hardware Devices ****
card 0: Headphones [bcm2835 Headphones], device 0: bcm2835 Headphones [bcm2835 Headphones]
  Subdevices: 8/8
card 1: vc4hdmi0 [vc4-hdmi-0], device 0: MAI PCM i2s-hifi-0 [MAI PCM i2s-hifi-0]
  Subdevices: 1/1
card 2: vc4hdmi1 [vc4-hdmi-1], device 0: MAI PCM i2s-hifi-0 [MAI PCM i2s-hifi-0]
  Subdevices: 1/1
"""


def test_the_tvs_own_sound_card_is_found_by_name_not_number():
    assert player.hdmi_audio_device(APLAY_PI4) == "alsa/plughw:CARD=vc4hdmi0,DEV=0"
    assert player.hdmi_audio_device("card 0: vc4hdmi [vc4-hdmi], device 0: MAI PCM") == "alsa/plughw:CARD=vc4hdmi,DEV=0"
    assert player.hdmi_audio_device("card 0: Headphones [bcm2835 Headphones], device 0: x") is None
    assert player.hdmi_audio_device("") is None


def test_the_player_starts_muted_and_never_stops_for_a_missing_sound_card():
    args = player.mpv_args("landscape", "auto-safe", None)
    assert "--no-audio" not in args
    assert "--mute=yes" in args and "--audio-fallback-to-null=yes" in args
    assert not any(a.startswith("--audio-device") for a in args)
    assert "--audio-device=alsa/plughw:CARD=vc4hdmi0,DEV=0" in player.mpv_args("landscape", "auto-safe", "alsa/plughw:CARD=vc4hdmi0,DEV=0")


class FakeMpv(player.Mpv):
    def __init__(self):
        super().__init__()
        self.sent = []

    def command(self, *args):
        self.sent.append(args)
        return {"error": "success"}


def test_sound_is_on_only_for_a_video_that_asks_and_changes_only_when_it_must():
    m = FakeMpv()
    m.show("/a.mp4", loop=True, sound=True, volume=60)
    assert ("set_property", "volume", 60) in m.sent and ("set_property", "mute", "no") in m.sent
    m.sent.clear()
    m.show("/a.mp4", loop=True, sound=True, volume=60)  # the same again: nothing to send
    assert m.sent == []
    m.show("/b.jpg", loop=False, sound=True, volume=60)  # a picture has no sound, whatever was asked
    assert ("set_property", "mute", "yes") in m.sent


def test_a_silent_video_stays_muted():
    m = FakeMpv()
    m.show("/a.mp4", loop=True, sound=False, volume=100)
    assert ("set_property", "mute", "yes") in m.sent and ("set_property", "mute", "no") not in m.sent


def test_the_size_mpv_draws_at():
    class Sized(FakeMpv):
        def command(self, *args):
            return {"error": "success", "data": 1280 if args[1] == "display-width" else 720}

    assert Sized().output_size() == "1280x720"


def _cmdline(line, mode=None):
    os.makedirs(os.path.dirname(paths.CMDLINE), exist_ok=True)
    with open(paths.CMDLINE, "w") as f:
        f.write(line)
    c = {"hostname": "", "timezone": "UTC", "ntpServer": ""}
    if mode:
        c["displayMode"] = mode
    return apply.system(c, apply.Log())


def test_a_screen_set_to_720p_gets_its_mode_forced_and_a_restart(monkeypatch):
    monkeypatch.setattr(apply, "have", lambda _c: False)
    changed = _cmdline("console=tty1 root=PARTUUID=abc rootwait quiet consoleblank=0 vt.global_cursor_default=0 video=HDMI-A-1:1920x1080@60D\n", "1280x720@60")
    assert changed is True
    text = open(paths.CMDLINE).read()
    assert "video=HDMI-A-1:1280x720@60D" in text and "1920x1080" not in text
    # Again with the same wish: nothing to rewrite.
    assert _cmdline(text, "1280x720@60") is False


def test_with_no_mode_chosen_a_mode_already_there_is_left_alone(monkeypatch):
    monkeypatch.setattr(apply, "have", lambda _c: False)
    line = "console=tty1 root=PARTUUID=abc rootwait quiet consoleblank=0 vt.global_cursor_default=0 video=HDMI-A-1:1280x720@60D\n"
    assert _cmdline(line) is False
    assert open(paths.CMDLINE).read() == line
