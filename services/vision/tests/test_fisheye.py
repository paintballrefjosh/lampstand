"""Fisheye flattening: draw a known floor through a simulated ceiling camera, flatten it back, and compare with the floor itself."""
import io
import math
import os
import sys
import unittest

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import fisheye  # noqa: E402

W, D = 80.0, 60.0
PPF = 8.0


def truth(floor, w=W, d=D, ppf=PPF):
    xs = (np.arange(int(w * ppf)) + 0.5) / ppf
    ys = (np.arange(int(d * ppf)) + 0.5) / ppf
    gx, gy = np.meshgrid(xs, ys)
    return floor(gx, gy)


def decode(png: bytes) -> np.ndarray:
    return np.asarray(Image.open(io.BytesIO(png)).convert("RGBA")).astype(np.float32)


def error_near(cam, flat, floor, radius_ft):
    """Mean absolute color error of the flattened picture against the real floor, within `radius_ft` of the spot under the camera."""
    ref = truth(floor)
    gx, gy = np.meshgrid((np.arange(flat.shape[1]) + 0.5) / PPF, (np.arange(flat.shape[0]) + 0.5) / PPF)
    near = (np.hypot(gx - cam["x"], gy - cam["y"]) < radius_ft) & (flat[:, :, 3] > 250)
    return float(np.abs(flat[:, :, :3][near] - ref[near]).mean()), int(near.sum())


def ramp(x, y):
    """A floor whose color changes smoothly everywhere, so a wrong lens or a wrong turn shows up in any part of the picture."""
    out = np.empty(x.shape + (3,), dtype=np.float32)
    out[..., 0] = 255 * x / W
    out[..., 1] = 255 * y / D
    out[..., 2] = 128 + 100 * np.sin(x / 5) * np.cos(y / 4)
    return out


class Lens(unittest.TestCase):
    def test_every_lens_inverts(self):
        for lens in fisheye.LENSES:
            theta = np.linspace(0.05, 1.5, 20)
            half = math.radians(100)
            back = fisheye.theta_for(fisheye.radius_for(theta, lens, half), lens, half)
            self.assertTrue(np.allclose(back, theta, atol=1e-6), lens)

    def test_a_bad_camera_is_refused(self):
        with self.assertRaises(ValueError):
            fisheye.clean({"x": 1, "y": 1, "heightFt": 0.2})
        with self.assertRaises(ValueError):
            fisheye.clean({"x": 1, "y": 1, "heightFt": 12, "lens": "rectilinear"})


class Flatten(unittest.TestCase):
    floor = staticmethod(fisheye.demo_floor(W, D))

    def one(self, **over):
        cam = {"x": 40, "y": 30, "heightFt": 14, "rotationDeg": 0, "lens": "equidistant", "fovDeg": 180, "cx": 0.5, "cy": 0.5, "radius": 0.5, "maxAngleDeg": 65}
        cam.update(over)
        jpg = fisheye.simulate(self.floor, cam)
        png, ctype, info = fisheye.compose([(jpg, cam)], W, D, PPF)
        self.assertEqual(ctype, "image/png")
        return cam, decode(png), info

    def test_flattening_gives_back_the_floor(self):
        cam, flat, info = self.one()
        err, n = error_near(cam, flat, self.floor, 18)
        self.assertGreater(n, 5000)
        self.assertLess(err, 14, "the flattened picture should match the real floor")
        self.assertGreater(info["covered"], 0.3)

    def test_other_lenses_and_a_turned_camera(self):
        for over in ({"lens": "equisolid"}, {"lens": "stereographic"}, {"rotationDeg": 37}, {"flip": True}, {"cx": 0.46, "cy": 0.53, "radius": 0.44}):
            cam, flat, _ = self.one(**over)
            err, n = error_near(cam, flat, self.floor, 16)
            self.assertLess(err, 16, over)

    def test_the_wrong_lens_is_visibly_worse(self):
        cam = {"x": 40, "y": 30, "heightFt": 14, "lens": "equidistant"}
        jpg = fisheye.simulate(ramp, cam)
        good, _, _ = fisheye.compose([(jpg, cam)], W, D, PPF)
        bad, _, _ = fisheye.compose([(jpg, {**cam, "lens": "stereographic"})], W, D, PPF)
        self.assertLess(error_near(cam, decode(good), ramp, 18)[0], 4)
        self.assertGreater(error_near(cam, decode(bad), ramp, 18)[0], 8)

    def test_a_turned_camera_is_turned_back(self):
        cam = {"x": 40, "y": 30, "heightFt": 14, "rotationDeg": 90}
        jpg = fisheye.simulate(ramp, cam)
        right, _, _ = fisheye.compose([(jpg, cam)], W, D, PPF)
        wrong, _, _ = fisheye.compose([(jpg, {**cam, "rotationDeg": 0})], W, D, PPF)
        self.assertLess(error_near(cam, decode(right), ramp, 16)[0], 4)
        self.assertGreater(error_near(cam, decode(wrong), ramp, 16)[0], 20)


class Blend(unittest.TestCase):
    floor = staticmethod(fisheye.demo_floor(W, D))

    def test_two_cameras_cover_more_and_agree_in_the_overlap(self):
        a = {"x": 25, "y": 30, "heightFt": 14}
        b = {"x": 55, "y": 30, "heightFt": 14}
        pics = [(fisheye.simulate(self.floor, a), a), (fisheye.simulate(self.floor, b), b)]
        png, _, info = fisheye.compose(pics, W, D, PPF)
        one, _, one_info = fisheye.compose(pics[:1], W, D, PPF)
        self.assertGreater(info["covered"], one_info["covered"] + 0.15)
        flat = decode(png)
        mid = flat[int(20 * PPF) : int(40 * PPF), int(36 * PPF) : int(44 * PPF)]
        ref = truth(self.floor)[int(20 * PPF) : int(40 * PPF), int(36 * PPF) : int(44 * PPF)]
        self.assertGreater(float((mid[:, :, 3] > 250).mean()), 0.9, "the middle is seen by both")
        self.assertLess(float(np.abs(mid[:, :, :3] - ref).mean()), 18)

    def test_jpeg_output_paints_the_unseen_white(self):
        cam = {"x": 10, "y": 10, "heightFt": 10}
        data, ctype, _ = fisheye.compose([(fisheye.simulate(self.floor, cam), cam)], W, D, 4, "jpeg")
        self.assertEqual(ctype, "image/jpeg")
        img = np.asarray(Image.open(io.BytesIO(data)).convert("RGB"))
        self.assertGreater(img[-1, -1].min(), 240)

    def test_limits(self):
        cam = {"x": 10, "y": 10, "heightFt": 10}
        pic = fisheye.simulate(self.floor, cam)
        with self.assertRaises(ValueError):
            fisheye.compose([], W, D, PPF)
        with self.assertRaises(ValueError):
            fisheye.compose([(pic, cam)], 3000, 3000, 20)


if __name__ == "__main__":
    unittest.main()
