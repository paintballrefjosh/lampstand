"""Unit tests for the pure parts of the detector (no model needed): python -m unittest discover -s tests (from services/vision)."""
import os
import sys
import unittest

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import app  # noqa: E402


class Pure(unittest.TestCase):
    def test_letterbox_keeps_shape_and_pads_gray(self):
        blob, r = app.letterbox(Image.new("RGB", (1280, 640), (10, 20, 30)))
        self.assertEqual(blob.shape, (3, 640, 640))
        self.assertAlmostEqual(r, 0.5)
        self.assertEqual(blob[0, 0, 0], 30)  # BGR: blue first
        self.assertEqual(blob[0, 639, 0], 114)  # padding below the picture

    def test_nms_drops_overlaps_and_keeps_the_best(self):
        boxes = np.array([[0, 0, 10, 10], [1, 1, 11, 11], [50, 50, 60, 60]], dtype=np.float32)
        self.assertEqual(sorted(app.nms(boxes, np.array([0.5, 0.9, 0.7]), 0.45)), [1, 2])

    def test_containment_merges_a_part_into_the_whole(self):
        boxes = np.array([[0, 0, 100, 100], [10, 10, 30, 30]], dtype=np.float32)
        self.assertEqual(len(app.nms(boxes, np.array([0.9, 0.8]), 0.45)), 2)
        self.assertEqual(len(app.nms(boxes, np.array([0.9, 0.8]), 0.45, contain=0.8)), 1)

    def test_grid_covers_all_three_scales(self):
        self.assertEqual(app.GRID.shape, (8400, 2))
        self.assertEqual(app.STRIDE.shape, (8400, 1))

    def test_tiles_follow_the_width(self):
        self.assertEqual([app.auto_tiles(w) for w in (1280, 1920, 3840)], [1, 2, 3])


if __name__ == "__main__":
    unittest.main()
