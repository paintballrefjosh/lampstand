"""Writes a simulated ceiling-fisheye picture of a demo room (for the browser test and to try the screen without a camera).

python3 tests/make_sample.py OUTPUT.jpg [x_ft y_ft]   (from services/vision; the demo room is 80 x 60 ft, the camera 14 ft up)
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import fisheye  # noqa: E402

out = sys.argv[1]
x = float(sys.argv[2]) if len(sys.argv) > 2 else 40.0
y = float(sys.argv[3]) if len(sys.argv) > 3 else 30.0
with open(out, "wb") as f:
    f.write(fisheye.simulate(fisheye.demo_floor(80, 60), {"x": x, "y": y, "heightFt": 14, "rotationDeg": 0}, size=900))
