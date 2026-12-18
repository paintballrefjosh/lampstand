"""The daemon (`signage-agent.service`): plays the manifest, drives the TV, tidies media, starts OS updates in their window,
watches the network.

No network listener. Everything it is told arrives as files written by `signage-ctl` over SSH."""

import os
import signal
import socket
import threading
import time
from typing import Dict, Optional

from . import adoption
from . import manifest as mf
from . import console, media, netwatch, osupdate, paths, player, release, schedule, status, tv
from .apply import model
from .util import read_json, write_json

TICK_S = 0.5
TV_CHECK_S = 60
TV_RETRY_S = 20
# How long after a schedule starts or ends the TV is still told to switch. Past that it is left as people put it.
TV_SWITCH_S = 300
# Switching on: told, told again if it does not report "on" this much later, and reported as failed this much after that.
TV_ON_WAIT_S = 60
TV_ON_TRIES = 2
HOUSEKEEP_S = 3600
OS_CHECK_S = 300
CARE_TICK_S = 5
SUPERVISE_S = 60
# After a restart, with the TV meant to be off: standby is sent this many seconds apart (some TVs wake late, or only when
# the Pi's picture arrives), then its state is read once more.
BOOT_OFF_GAPS_S = (30, 30, 60, 120, 30)
# A slot boundary passed by less than this is on time (the loop ticks every TICK_S): the next item keeps the clock.
LATE_TOLERANCE_S = 1.5
# Further behind than this is a real gap (the agent was stopped, the clock was set): catch up with the wall clock instead.
STALL_GAP_S = 300.0


def sd_notify(msg: str) -> None:
    addr = os.environ.get("NOTIFY_SOCKET")
    if not addr:
        return
    if addr.startswith("@"):
        addr = "\0" + addr[1:]
    try:
        s = socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM)
        s.connect(addr)
        s.sendall(msg.encode())
        s.close()
    except OSError:
        pass


def _playlist_id(key: Optional[str]) -> Optional[str]:
    """A manifest's playlist key is `<playlist id>~<hash of what it plays>`: the part before the `~` is the playlist itself."""
    return key.split("~", 1)[0] if key else None


class Sequencer:
    """Which item of the current timeline entry is on now. A different entry (another schedule or event, the fallback, or
    another playlist) starts from its first item; items whose file is not here yet are skipped; a picture's or video's slot
    is its `dur` seconds.

    **An edited playlist does not restart the show.** A new manifest changes the playlist's key (it carries a hash of the
    content) and moves the first entry's start to the moment it was compiled, so neither may decide "this is a new entry":
    the identity is the source and the playlist's own id. While that is unchanged the cycle in progress is finished from the
    list it began with, and the edited list takes over when the cycle comes round to its first item.

    **A late tick never skips an item.** When the loop is held up past a slot's end (a slow command, a CPU busy decoding
    video), it moves on ONE item and that item gets its full time from now. Until 1.1.7 it caught up with the wall clock,
    so a stall of one slot's length left the previous picture on for twice as long and the next never showed (seen
    2026-11-11: a CEC check in the same loop, on a Pi 3 decoding 1080p in software). Only a gap longer than STALL_GAP_S
    is caught up."""

    def __init__(self) -> None:
        self.ident: Optional[tuple] = None
        self.items: list = []
        self.index = 0
        self.started = 0.0

    def current(self, m: Optional[dict], now: float, synced: bool, have: set) -> Dict:
        entry = mf.entry_at(m, now) if (m and synced) else None
        items = mf.items_for(m, entry) if m else []
        playable = [i for i in items if i["m"] in have]
        if entry:
            ident: tuple = (entry.get("source"), _playlist_id(entry.get("playlist")))
        else:
            ident = ("fallback", _playlist_id(m.get("fallbackPlaylist") if m else None))
        if ident != self.ident:
            self.ident, self.items, self.index, self.started = ident, playable, 0, now
        # The list this cycle began with, less what is no longer on the Pi; when nothing of it is left, the new one.
        cur = [i for i in self.items if i["m"] in have]
        if not cur or not playable:
            cur = self.items = playable
        if not cur:
            return {"item": None, "entry": entry}
        self.index %= len(cur)
        late = now - self.started - float(cur[self.index]["dur"])
        if late >= STALL_GAP_S:
            guard = 0
            while now - self.started >= float(cur[self.index]["dur"]) and guard < 1000:
                self.started += float(cur[self.index]["dur"])
                cur = self._advance(cur, playable)
                guard += 1
            if guard >= 1000:
                self.started = now
        elif late >= 0:
            # On time: keep the wall clock (no drift). Late: the next item starts now, with its full time.
            self.started = self.started + float(cur[self.index]["dur"]) if late < LATE_TOLERANCE_S else now
            cur = self._advance(cur, playable)
        return {"item": cur[self.index], "entry": entry}

    def _advance(self, cur: list, playable: list) -> list:
        self.index += 1
        if self.index >= len(cur):
            # A cycle has finished: this is where an edited playlist begins.
            self.index = 0
            cur = self.items = playable
        return cur


class Agent:
    def __init__(self) -> None:
        self.manifest: Optional[dict] = None
        self.manifest_mtime = 0.0
        self.seq = Sequencer()
        cfg = read_json(paths.LOCAL_CONFIG, {}) or {}
        self.mpv = player.Mpv(hwdec=cfg.get("hwdec") or player.default_hwdec(model()))
        self.tv_state: Dict[str, object] = {"tvPower": "unknown", "tvInput": None, "tvError": None, "roku": None}
        self.tv_next_check = 0.0
        # The wanted power state last seen, how long it may still be sent, and whether it has been.
        self.tv_wanted: Optional[str] = None
        self.tv_switch_until = 0.0
        self.tv_sent = False
        self.tv_tries = 0
        self.tv_on_failed = False
        self.tv_retry_at = 0.0
        self.last_housekeep = 0.0
        self.last_os_check = 0.0
        self.last_supervise = 0.0
        self.last_status = 0.0
        self.netwatch = netwatch.NetWatch()
        # The check after a start that a TV meant to be off is off (drive_tv).
        self.boot_off_done = False
        self.boot_off_sent = 0
        self.boot_off_next = 0.0
        self.tv_note: Optional[str] = None
        self.last_error: Optional[str] = None
        self.stop = False
        self.synced = False

    def load_manifest(self) -> None:
        try:
            mt = os.stat(paths.MANIFEST).st_mtime
        except OSError:
            return
        if mt != self.manifest_mtime:
            m = mf.load(paths.MANIFEST)
            self.manifest_mtime = mt
            if m:
                self.manifest = m
                if self.mpv.orientation != m.get("orientation", "landscape"):
                    self.mpv.orientation = m.get("orientation", "landscape")
                    self.mpv.stop()
            else:
                self.last_error = "the manifest on disk could not be read; keeping the previous one"

    def play(self, now: float, synced: bool) -> Dict:
        if self.mpv.running():
            why = self.mpv.check(time.monotonic())
            if why:
                print(f"player: restarting mpv, {why}", flush=True)
                self.mpv.stop()
        if not self.mpv.running():
            self.mpv.start()
        have = set(media.listing()["media"].keys())
        cur = self.seq.current(self.manifest, now, synced, have)
        ident = read_json(paths.IDENTIFY)
        if ident and ident.get("untilTs", 0) > now:
            self.mpv.overlay(player.identify_ass(ident.get("code", "???"), ident.get("label", "")))
        elif cur["item"] is None:
            # Being adopted (no manifest yet): say which step the setup is on, instead of "Waiting for the dashboard".
            adopting = None if self.manifest else adoption.progress(read_json(paths.ADOPTING), now)
            if adopting:
                self.mpv.overlay(player.adopting_ass(*adopting))
            else:
                self.mpv.overlay(player.logo_ass(os.uname().nodename if self.manifest else "Waiting for the dashboard"))
        else:
            self.mpv.overlay(None)
        if cur["item"] is None:
            self.mpv.blank()
        else:
            it = cur["item"]
            audio = (self.manifest or {}).get("audio") or {}
            vol = audio.get("volume", 100) if isinstance(audio.get("volume", 100), int) else 100
            self.mpv.show(media.path_of(it["m"]), loop=it.get("kind") == "video", sound=bool(it.get("snd")) and not audio.get("muted"), volume=vol)
        return cur

    def tv_loop(self) -> None:
        """TV control on its own thread: a CEC or Roku command can take seconds (15 s at worst), and in the playback loop
        that held up the next picture (see Sequencer)."""
        while not self.stop:
            try:
                self.drive_tv(time.time(), self.synced)
            except Exception as e:  # never let the TV stop the thread
                self.tv_state["tvError"] = f"{type(e).__name__}: {e}"[:300]
            time.sleep(1)

    def drive_tv(self, now: float, synced: bool) -> None:
        if not self.manifest or not synced:
            return
        block = self.manifest.get("tv") or {}
        try:
            drv = tv.driver(block)
        except tv.TvError as e:
            self.tv_state["tvError"] = str(e)
            return
        if drv is None:
            return
        wanted = mf.power_at(self.manifest, now)
        if wanted != "off":
            self.tv_note = None
        if not self.boot_off_done and self.manifest_current(now):
            if wanted == "off":
                self.boot_off(drv, block, now)
                return
            # On, or not managed: nothing to put right.
            self.boot_off_done = True
        # Only a change (a schedule starting or ending, or the first look after a start) switches the TV.
        if wanted != self.tv_wanted:
            self.tv_wanted, self.tv_sent = wanted, False
            self.tv_tries, self.tv_on_failed = 0, False
            self.tv_switch_until = now + TV_SWITCH_S
            self.tv_next_check = self.tv_retry_at = now
        # Off only from a schedule that still covers now, as in the check after a start.
        switching = wanted is not None and now < self.tv_switch_until and (wanted == "on" or self.manifest_current(now))
        due = switching and now >= self.tv_retry_at
        # A decision to send (or to give up) is made on a fresh reading.
        if now >= self.tv_next_check or due:
            try:
                info = drv.info()
                self.tv_state.update({"tvPower": info["power"], "tvError": None})
                if info["power"] == "standby":
                    self.tv_note = None
                if isinstance(drv, tv.Roku):
                    self.tv_state["roku"] = {"ip": block.get("rokuIp"), "serial": info.get("serial"), "model": info.get("model")}
                self.tv_next_check = now + TV_CHECK_S
                # Confirmed as wanted: this switch is over, however much of its window is left. Without this a TV that
                # obeyed and was then turned back on by a person before the next retry was told off (or on) again.
                if self.tv_sent and now < self.tv_switch_until and info["power"] == ("on" if wanted == "on" else "standby"):
                    self.tv_switch_until = 0.0
                    due = False
            except tv.TvError as e:
                self.tv_state.update({"tvPower": "unknown", "tvError": str(e)[:300]})
                self.tv_next_check = now + TV_RETRY_S
        if wanted != "on" or self.tv_state.get("tvPower") == "on":
            self.tv_on_failed = False
        if due:
            self.switch_tv(drv, block, wanted, now)

    def switch_tv(self, drv, block: dict, wanted: str, now: float) -> None:
        """One step of switching the TV after a schedule started or ended."""
        have_state = self.tv_state.get("tvPower")
        # Off: a TV that cannot say (some only report while on) is told once. On: only "on" counts.
        done = have_state == "on" if wanted == "on" else (have_state == "standby" or (self.tv_sent and have_state != "on"))
        if done:
            self.tv_switch_until = 0.0
            return
        if wanted == "on":
            if self.tv_tries >= TV_ON_TRIES:
                self.tv_on_failed, self.tv_switch_until = True, 0.0
                print(f"tv: it did not report on after {TV_ON_TRIES} tries", flush=True)
                return
            self.tv_tries += 1
        self.tv_retry_at = now + (TV_ON_WAIT_S if wanted == "on" else TV_RETRY_S)
        try:
            drv.power(wanted)
            self.tv_sent = True
            if wanted == "on" and block.get("input"):
                time.sleep(3)
                drv.input(block["input"])
                self.tv_state["tvInput"] = block["input"]
        except tv.TvError as e:
            self.tv_state["tvError"] = str(e)[:300]
            # A Roku TV also answers CEC: try it as a backup.
            if block.get("control") == "roku_ecp":
                try:
                    tv.Cec().power(wanted)
                except tv.TvError:
                    pass
        self.tv_next_check = now + 8

    def manifest_current(self, now: float) -> bool:
        """The manifest still covers `now` (a Pi that was off for weeks must not act on an old one's power times)."""
        try:
            return now < mf.parse_instant(self.manifest["validUntil"])  # type: ignore[index]
        except (TypeError, KeyError, ValueError, AttributeError):
            return False

    def boot_off(self, drv, block: dict, now: float) -> None:
        """A restart or update can wake the TV, and its state may then read "unknown", which the ordinary loop does not act
        on. So send standby whatever it reports, several times, then check and say what was found."""
        if now < self.boot_off_next:
            return
        if self.boot_off_sent < len(BOOT_OFF_GAPS_S):
            try:
                drv.power("off")
                self.tv_state["tvError"] = None
            except tv.TvError as e:
                self.tv_state["tvError"] = str(e)[:300]
                if block.get("control") == "roku_ecp":
                    try:
                        tv.Cec().power("off")
                    except tv.TvError:
                        pass
            print(f"tv: standby sent after the start ({self.boot_off_sent + 1} of {len(BOOT_OFF_GAPS_S)})", flush=True)
            self.boot_off_next = now + BOOT_OFF_GAPS_S[self.boot_off_sent]
            self.boot_off_sent += 1
            return
        try:
            power = drv.info()["power"]
        except tv.TvError:
            power = "unknown"
        self.tv_state["tvPower"] = power
        if power == "standby":
            self.tv_note = None
        elif power == "on":
            self.tv_note = "the TV should be off but was still on after the restart"
        else:
            self.tv_note = "standby was sent after the restart, but the TV does not report its state"
        print(f"tv: after the start it reports {power}", flush=True)
        self.boot_off_done = True
        self.tv_wanted = "off"  # that was this state's switching: the ordinary loop waits for the next change
        self.tv_next_check = now + TV_CHECK_S
        self.tv_retry_at = now + TV_RETRY_S

    def housekeep(self, now: float) -> None:
        if now - self.last_housekeep < HOUSEKEEP_S:
            return
        self.last_housekeep = now
        wanted = set(self.manifest["media"].keys()) if self.manifest else set()
        try:
            media.housekeep(wanted, now)
        except OSError as e:
            self.last_error = f"tidying media failed: {e}"

    def os_window(self, now: float) -> None:
        if now - self.last_os_check < OS_CHECK_S:
            return
        self.last_os_check = now
        applied = read_json(paths.APPLIED) or {}
        config = applied.get("config") or {}
        if not osupdate.enabled():
            return
        try:
            windows = schedule.parse(config.get("osUpdateWindow") or "")
        except ValueError:
            return
        local = schedule.site_now((self.manifest or {}).get("timezone"), config.get("timezone"))
        if not windows or not schedule.active(windows, local):
            return
        s = osupdate.state()
        if s.get("phase") or now - float(s.get("finishedAt") or 0) < 20 * 3600:
            return
        if status.os_updates_pending():
            osupdate.launch()

    def care(self, now: float) -> None:
        """Everything that is not playback or the TV: an unfinished OS update, the update window, the network."""
        if now - self.last_supervise >= SUPERVISE_S:
            self.last_supervise = now
            osupdate.supervise()
        self.os_window(now)
        busy = osupdate.running() or bool(osupdate.state().get("phase")) or bool(release.state().get("phase"))
        showing = bool(self.manifest and self.synced and mf.entry_at(self.manifest, now))
        self.netwatch.tick(time.monotonic(), now, busy=busy, showing=showing)

    def care_loop(self) -> None:
        """On its own thread: apt, nmcli and ping take seconds, which in the playback loop would hold up the picture."""
        while not self.stop:
            try:
                self.care(time.time())
            except Exception as e:
                self.last_error = f"{type(e).__name__}: {e}"[:500]
            time.sleep(CARE_TICK_S)

    def write_status(self, now: float, cur: Dict) -> None:
        if now - self.last_status < 10:
            return
        self.last_status = now
        item = cur.get("item")
        entry = cur.get("entry")
        write_json(
            paths.STATUS_CACHE,
            {
                "at": now,
                "running": self.mpv.running(),
                "nowPlaying": {"playlist": (entry or {}).get("playlist") or (self.manifest or {}).get("fallbackPlaylist"), "media": item["m"][:12] if item else None, "source": (entry or {}).get("source") or ("fallback" if item else "logo")},
                "displayMode": player.display_mode(),
                "outputSize": self.mpv.output_size(),
                # Which decoder mpv uses for the video on screen ("v4l2m2m-copy" = the Pi's hardware; "no" = the CPU).
                "decoder": self.mpv.decoder() if item and item.get("kind") == "video" else None,
                "playback": self.mpv.playback() if item and item.get("kind") == "video" else None,
                "lastError": self.last_error,
                **self.tv_state,
                "tvOnFailed": self.tv_on_failed,
                "tvError": self.tv_state.get("tvError") or self.tv_note,
            },
        )
        try:
            with open(paths.HEALTHY, "w", encoding="utf-8") as f:
                f.write(str(now))
        except OSError:
            pass

    def run(self) -> None:
        os.makedirs(paths.RUN, exist_ok=True)
        # Under the player: what the TV shows whenever mpv is not running (a restart, an update), instead of old boot lines.
        console.say(console.STARTING)
        # Nothing slow before READY=1: an unfinished OS update is picked up by the care thread, in its own unit.
        if release.resume_after_boot():
            from .ctl import spawn_detached

            spawn_detached(["release-run"])
        signal.signal(signal.SIGTERM, lambda *_: setattr(self, "stop", True))
        signal.signal(signal.SIGUSR1, lambda *_: self.mpv.stop())
        sd_notify("READY=1")
        threading.Thread(target=self.tv_loop, name="tv", daemon=True).start()
        threading.Thread(target=self.care_loop, name="care", daemon=True).start()
        synced, synced_at = False, 0.0
        while not self.stop:
            now = time.time()
            if now - synced_at > 30:
                synced, synced_at = status.clock_synced(), now
                self.synced = synced
            try:
                self.load_manifest()
                cur = self.play(now, synced)
                self.housekeep(now)
                self.write_status(now, cur)
                sd_notify("WATCHDOG=1")
            except Exception as e:  # keep playing whatever goes wrong; the dashboard sees lastError
                self.last_error = f"{type(e).__name__}: {e}"[:500]
            time.sleep(TICK_S)
        self.mpv.stop()


def main() -> None:
    Agent().run()
