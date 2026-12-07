"""Counting under a ceiling fisheye camera, and lining cameras up.

The neural network is not involved: a stand-in detector finds the magenta people the simulator draws (fisheye.simulate puts upright
cylinders on the floor and traces them through the lens), so what is tested is the geometry: the virtual views, turning a box back into
feet on the plan, merging a person seen in two views, the seat change score, and the alignment search.
"""
import math
import os
import sys
import unittest

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import fisheye  # noqa: E402
import fisheye_align  # noqa: E402
import fisheye_count  # noqa: E402

MAGENTA = (255, 0, 255)


def blob_detector(img: Image.Image, min_score: float) -> np.ndarray:
    """Boxes (x1, y1, x2, y2, score) around each connected patch of magenta: what a perfect person detector would answer here."""
    a = np.asarray(img).astype(np.int32)
    mask = (a[..., 0] > 170) & (a[..., 2] > 170) & (a[..., 1] < 110)
    seen = np.zeros(mask.shape, dtype=bool)
    out = []
    ys, xs = np.nonzero(mask)
    for y0, x0 in zip(ys, xs):
        if seen[y0, x0]:
            continue
        stack = [(y0, x0)]
        seen[y0, x0] = True
        x1 = x2 = x0
        y1 = y2 = y0
        n = 0
        while stack:
            y, x = stack.pop()
            n += 1
            x1, x2, y1, y2 = min(x1, x), max(x2, x), min(y1, y), max(y2, y)
            for yy, xx in ((y + 1, x), (y - 1, x), (y, x + 1), (y, x - 1)):
                if 0 <= yy < mask.shape[0] and 0 <= xx < mask.shape[1] and mask[yy, xx] and not seen[yy, xx]:
                    seen[yy, xx] = True
                    stack.append((yy, xx))
        if n >= 60:
            out.append((x1, y1, x2 + 1, y2 + 1, 0.9))
    return np.array(out, dtype=np.float32).reshape(-1, 5)


def carpet(x, y):
    out = np.empty(x.shape + (3,), dtype=np.float32)
    out[:] = (200, 190, 170)
    return out


def standing(x, y, height=5.5):
    return {"x": x, "y": y, "height": height, "radius": 0.8, "color": MAGENTA}


def cam_at(x=50.0, y=40.0, **kw):
    base = {"x": x, "y": y, "heightFt": 14.0, "lens": "equidistant", "fovDeg": 180, "radius": 0.5, "maxAngleDeg": 65}
    base.update(kw)
    return base


def read(cam, people, size=1400):
    jpeg = fisheye.simulate(carpet, cam, size, people)
    return fisheye_count.read(jpeg, None, cam, [], blob_detector)


def nearest(found, x, y):
    return min(found, key=lambda p: math.hypot(p["x"] - x, p["y"] - y))


class Basis(unittest.TestCase):
    def test_axes_are_orthonormal_and_down_is_toward_the_floor(self):
        for tilt, turn in ((0, 0), (30, 0), (45, 130), (62, 250)):
            f, r, d = fisheye_count.basis(tilt, turn)
            self.assertAlmostEqual(float(np.linalg.norm(f)), 1, places=6)
            self.assertAlmostEqual(float(f @ r), 0, places=6)
            self.assertAlmostEqual(float(f @ d), 0, places=6)
            self.assertAlmostEqual(float(r @ d), 0, places=6)
            self.assertGreaterEqual(d[2], -1e-9, "image-down must point toward the floor, so people stand upright")

    def test_views_cover_the_circle(self):
        for m in (20, 45, 65):
            plan = fisheye_count.view_plan(m)
            self.assertGreaterEqual(len(plan), 7)
            self.assertLessEqual(max(t + f / 2 for t, _, f in plan), 120)
            self.assertGreaterEqual(max(t + f / 2 for t, _, f in plan), m)


class OnePerson(unittest.TestCase):
    def test_positions_are_found_in_feet(self):
        cam = cam_at()
        spots = [(50, 40), (56, 40), (50, 47), (42, 33), (60, 50), (38, 44), (47, 28)]
        for sx, sy in spots:
            with self.subTest(at=(sx, sy)):
                got = read(cam, [standing(sx, sy)])["people"]
                self.assertEqual(len(got), 1, got)
                self.assertLess(math.hypot(got[0]["x"] - sx, got[0]["y"] - sy), 1.5)

    def test_a_turned_mirrored_camera_still_finds_the_right_spot(self):
        for lens in fisheye.LENSES:
            for rot, flip in ((0, False), (73, False), (-120, True), (200, True)):
                with self.subTest(lens=lens, rot=rot, flip=flip):
                    cam = cam_at(lens=lens, rotationDeg=rot, flip=flip, x=40, y=30)
                    got = read(cam, [standing(47, 36)], size=1200)["people"]
                    self.assertEqual(len(got), 1, got)
                    self.assertLess(math.hypot(got[0]["x"] - 47, got[0]["y"] - 36), 1.5)

    def test_a_seated_person_is_found_too(self):
        cam = cam_at()
        got = read(cam, [standing(55, 42, height=3.9)])["people"]
        self.assertEqual(len(got), 1)
        # A seated person is what the per-seat view relies on, so it is held to a tighter figure than a standing one (who reads about a foot out).
        self.assertLess(math.hypot(got[0]["x"] - 55, got[0]["y"] - 42), 0.7)

    def test_nobody_past_the_usable_angle(self):
        cam = cam_at(maxAngleDeg=40)
        # 14 ft up, 40 degrees is 11.7 ft out; this person is 20 ft away.
        self.assertEqual(read(cam, [standing(70, 40)])["people"], [])

    def test_the_picture_position_is_reported_for_the_screen(self):
        cam = cam_at()
        p = read(cam, [standing(56, 40)])["people"][0]
        self.assertIsNotNone(p["u"])
        self.assertTrue(0 <= p["u"] <= 1 and 0 <= p["v"] <= 1)
        # The camera's picture has plan +x to the right when it is not turned or mirrored.
        self.assertGreater(p["u"], 0.5)
        self.assertAlmostEqual(p["v"], 0.5, delta=0.05)


class ManyPeople(unittest.TestCase):
    def test_each_person_once_with_no_duplicates_across_views(self):
        cam = cam_at()
        spots = [(44, 34), (50, 34), (56, 34), (44, 41), (56, 41), (44, 48), (50, 48), (56, 48), (62, 40), (38, 40)]
        got = read(cam, [standing(*s) for s in spots], size=1600)["people"]
        self.assertEqual(len(got), len(spots), got)
        for s in spots:
            n = nearest(got, *s)
            self.assertLess(math.hypot(n["x"] - s[0], n["y"] - s[1]), 1.5)

    def test_two_people_close_together_stay_two(self):
        cam = cam_at()
        got = read(cam, [standing(51, 40), standing(55, 40)])["people"]
        self.assertEqual(len(got), 2, got)


class SeatChange(unittest.TestCase):
    def setUp(self):
        self.chairs = [(48 + 2.0 * i, 36 + 3.0 * j) for i in range(4) for j in range(3)]

        def room(x, y):
            out = np.empty(x.shape + (3,), dtype=np.float32)
            out[:] = (200, 190, 170)
            for cx, cy in self.chairs:
                m = (np.abs(x - cx) < 0.7) & (np.abs(y - cy) < 0.7)
                out[m] = (40, 60, 120)
            return out

        self.room = room
        self.cam = cam_at(x=51, y=39)
        self.seats = [{"id": f"s{i}", "x": x, "y": y} for i, (x, y) in enumerate(self.chairs)]

    def test_a_taken_seat_changes_and_an_empty_one_does_not(self):
        empty = fisheye.simulate(self.room, self.cam, 1400)
        taken = {1, 5}
        sat = fisheye.simulate(self.room, self.cam, 1400, [{"x": self.chairs[i][0], "y": self.chairs[i][1], "height": 3.9, "radius": 0.7, "color": (180, 90, 40)} for i in taken])
        out = fisheye_count.read(sat, empty, self.cam, self.seats, blob_detector)["seatChange"]
        self.assertEqual(len(out), len(self.seats))
        for i, s in enumerate(self.seats):
            if i in taken:
                self.assertGreater(out[s["id"]], 0.08, (s, out[s["id"]]))
            else:
                self.assertLess(out[s["id"]], 0.03, (s, out[s["id"]]))

    def test_a_brighter_room_is_not_a_person(self):
        empty = fisheye.simulate(self.room, self.cam, 1400)
        arr = np.asarray(Image.open(__import__("io").BytesIO(empty)).convert("RGB")).astype(np.float32)
        bright = np.clip(arr * 1.25, 0, 255).astype(np.uint8)
        buf = __import__("io").BytesIO()
        Image.fromarray(bright, "RGB").save(buf, "JPEG", quality=92)
        out = fisheye_count.read(buf.getvalue(), empty, self.cam, self.seats, blob_detector)["seatChange"]
        self.assertLess(max(out.values()), 0.04, out)

    def test_a_seat_the_lens_cannot_see_is_left_out(self):
        far = [{"id": "far", "x": 200, "y": 200}]
        empty = fisheye.simulate(self.room, self.cam, 800)
        self.assertEqual(fisheye_count.read(empty, empty, self.cam, far, blob_detector)["seatChange"], {})


def rich(x, y):
    """A floor with something to see everywhere (so two cameras can tell whether they agree)."""
    out = np.empty(x.shape + (3,), dtype=np.float32)
    v = 128 + 40 * np.sin(x * 0.61 + 1.3) * np.cos(y * 0.47) + 35 * np.sin((x + 2 * y) * 0.29) + 25 * np.sin(x * 1.9) * np.sin(y * 1.7)
    out[..., 0] = v
    out[..., 1] = 110 + 0.6 * (v - 128) + 30 * np.sin(y * 0.33)
    out[..., 2] = 100 + 0.4 * (v - 128) + 30 * np.cos(x * 0.37)
    return out


class Align(unittest.TestCase):
    def setUp(self):
        self.a = cam_at(x=30, y=30, heightFt=14, rotationDeg=0)
        self.b = cam_at(x=52, y=32, heightFt=14, rotationDeg=40)
        self.pics = [fisheye.simulate(rich, self.a, 1000), fisheye.simulate(rich, self.b, 1000)]

    def run_with(self, b_guess, a_guess=None):
        return fisheye_align.align([(self.pics[0], a_guess or self.a), (self.pics[1], b_guess)], 90, 60)["cameras"]

    def test_right_already_stays(self):
        out = self.run_with(self.b)
        self.assertFalse(out[1]["moved"], out)
        self.assertLess(out[1]["before"], 0.15)

    def test_finds_a_slide_a_turn_and_a_wrong_height(self):
        guess = dict(self.b, x=self.b["x"] + 1.4, y=self.b["y"] - 1.1, rotationDeg=self.b["rotationDeg"] + 4.0, heightFt=self.b["heightFt"] * 1.07)
        out = self.run_with(guess)
        self.assertTrue(out[1]["moved"], out)
        got = out[1]["camera"]
        self.assertLess(out[1]["after"], out[1]["before"] * 0.5)
        self.assertAlmostEqual(got["x"], self.b["x"], delta=0.6)
        self.assertAlmostEqual(got["y"], self.b["y"], delta=0.6)
        self.assertAlmostEqual(got["rotationDeg"], self.b["rotationDeg"], delta=1.5)
        self.assertAlmostEqual(got["heightFt"], self.b["heightFt"], delta=0.7)
        self.assertGreater(out[1]["overlapPx"], 1500)

    def test_the_first_camera_is_held(self):
        out = self.run_with(self.b)
        self.assertEqual(out[0]["camera"]["x"], self.a["x"])
        self.assertFalse(out[0]["moved"])

    def test_cameras_that_share_no_floor_are_left_alone(self):
        far = dict(self.b, x=500, y=500)
        out = fisheye_align.align([(self.pics[0], self.a), (self.pics[1], far)], 900, 900)["cameras"]
        self.assertFalse(out[1]["moved"])
        self.assertIn("Not enough", out[1]["note"])

    def test_a_flat_floor_changes_nothing(self):
        flat = [fisheye.simulate(carpet, self.a, 800), fisheye.simulate(carpet, self.b, 800)]
        out = fisheye_align.align([(flat[0], self.a), (flat[1], dict(self.b, x=self.b["x"] + 2))], 90, 60)["cameras"]
        self.assertFalse(out[1]["moved"], out)


if __name__ == "__main__":
    unittest.main()
