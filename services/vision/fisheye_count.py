"""People under a ceiling fisheye camera, and where they are on the floor (docs/attendance.md, "Counting from fisheye cameras").

The bundled detector was trained on side-on pictures, where people are upright. In a ceiling fisheye picture they lie along the
radius, upside down on one side, tiny at the rim. So the picture is never given to the detector as it is. Instead a few **virtual
cameras** are placed at the lens, each a flat (pinhole) view looking out and down at a different angle from straight down, turned so
that up in the view is up in the room. In such a view people stand upright and the detector works as it was trained to.

Each person found is turned back into feet on the plan: the middle of their box, seen from the lens, is a ray; the ray meets the
horizontal plane `PERSON_CENTER_FT` above the floor (the middle of a standing or a seated adult) at a spot we know in feet.
How far a person's middle is above the floor is the one thing a single camera cannot know, so the position is good to about
`error_in_height * tan(angle from straight down)`: well under a foot below 45 degrees, several feet near the rim. That is why a
per-seat answer is only trusted close to a camera (`SEAT_MAX_ANGLE_DEG` in the shared package).

No picture is kept. The detector is passed in, so the geometry is tested with a stand-in (tests/test_fisheye_count.py).
"""
from __future__ import annotations

import io
import math
from typing import Callable

import numpy as np
from PIL import Image

import fisheye as fe

PERSON_CENTER_FT = 2.4
VIEW = 640
MERGE_FT = 1.3
MAX_SEATS = 3000
SEAT_PATCH_FT = 2.0
SEAT_PATCH_Z_FT = 1.5

Detector = Callable[[Image.Image, float], np.ndarray]


def view_plan(max_angle_deg: float) -> list[tuple[float, float, float]]:
    """(tilt from straight down, turn around, field of view), degrees, of the virtual cameras that cover the usable circle."""
    m = float(max_angle_deg)
    views: list[tuple[float, float, float]] = [(0.0, 0.0, min(100.0, 2 * m + 20))]
    if m <= 30:
        views += [(round(0.8 * m, 2), k * 60.0, 60.0) for k in range(6)]
        return views
    views += [(round(0.5 * m, 2), k * 60.0, 70.0) for k in range(6)]
    views += [(round(0.9 * m, 2), 22.5 + k * 45.0, 60.0) for k in range(8)]
    return views


def basis(tilt_deg: float, turn_deg: float) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Forward, right and down axes of a virtual camera, in the fisheye's own frame (x right, y down, z along the lens axis, down to the floor)."""
    t, a = math.radians(tilt_deg), math.radians(turn_deg)
    f = np.array([math.sin(t) * math.cos(a), math.sin(t) * math.sin(a), math.cos(t)], dtype=np.float64)
    if tilt_deg < 1e-6:
        return f, np.array([1.0, 0.0, 0.0]), np.array([0.0, 1.0, 0.0])
    d = np.array([0.0, 0.0, 1.0]) - f * f[2]
    d /= np.linalg.norm(d)
    return f, np.cross(d, f), d


def _rays(f: np.ndarray, r: np.ndarray, d: np.ndarray, fov_deg: float, size: int) -> tuple[np.ndarray, float]:
    fpx = (size / 2) / math.tan(math.radians(fov_deg) / 2)
    jj, ii = np.mgrid[0:size, 0:size].astype(np.float64)
    u = (ii + 0.5 - size / 2) / fpx
    v = (jj + 0.5 - size / 2) / fpx
    rays = f[None, None, :] + u[..., None] * r + v[..., None] * d
    rays /= np.linalg.norm(rays, axis=2, keepdims=True)
    return rays, fpx


def render_view(arr: np.ndarray, cam: dict, tilt: float, turn: float, fov: float, size: int = VIEW) -> np.ndarray:
    """The flat view a virtual camera at the lens would see, as an RGB picture (gray where the lens sees nothing)."""
    ph, pw = arr.shape[:2]
    half = math.radians(cam["fovDeg"]) / 2
    f, r, d = basis(tilt, turn)
    rays, _ = _rays(f, r, d, fov, size)
    theta = np.arccos(np.clip(rays[..., 2], -1, 1))
    rn = fe.radius_for(np.minimum(theta, half), cam["lens"], half)
    hyp = np.hypot(rays[..., 0], rays[..., 1])
    safe = np.where(hyp > 1e-9, hyp, 1.0)
    ux = np.where(hyp > 1e-9, rays[..., 0] / safe, 0.0)
    uy = np.where(hyp > 1e-9, rays[..., 1] / safe, 0.0)
    rpx = cam["radius"] * min(pw, ph)
    sx = cam["cx"] * pw + rn * rpx * ux
    sy = cam["cy"] * ph + rn * rpx * uy
    ok = (theta <= half) & (rn <= 1.0) & (sx >= 0) & (sx <= pw - 1.001) & (sy >= 0) & (sy <= ph - 1.001)
    out = np.full((size, size, 3), 114.0, dtype=np.float32)
    out[ok] = fe._bilinear(arr, sx[ok].astype(np.float32), sy[ok].astype(np.float32))
    return np.clip(out, 0, 255).astype(np.uint8)


def _floor_point(cam: dict, ray: np.ndarray, z: float) -> tuple[float, float, float] | None:
    """Where a ray from the lens (frame of the picture) meets the plane `z` feet above the floor: plan x, y and the angle off straight down."""
    if ray[2] < 0.15:
        return None
    below = cam["heightFt"] - z
    if below < 0.5:
        return None
    t = below / ray[2]
    gx, gy = ray[0] * t, ray[1] * t
    wx, wy = fe.img_to_plan(gx, gy, cam)
    return cam["x"] + wx, cam["y"] + wy, math.atan2(math.hypot(gx, gy), below)


def _picture_fraction(cam: dict, x: float, y: float, z: float, pw: int, ph: int) -> tuple[float, float] | None:
    sx, sy, _, ok = fe.to_picture(cam, [x], [y], z, pw, ph)
    if not bool(ok[0]):
        return None
    return float(sx[0] / pw), float(sy[0] / ph)


def _cut(box: np.ndarray, size: int) -> bool:
    """A box that touches the edge of its view is a person cut off by it; another view has them whole."""
    return bool(box[0] <= 2 or box[1] <= 2 or box[2] >= size - 2 or box[3] >= size - 2)


def find_people(arr: np.ndarray, cam: dict, detector: Detector, min_score: float = 0.1) -> tuple[list[dict], int]:
    """Everyone the detector finds under the camera: [{x, y, score, u, v}] (plan feet; `u`, `v` where they are in the picture, 0 to 1) and the views used."""
    ph, pw = arr.shape[:2]
    limit = math.radians(cam["maxAngleDeg"]) + math.radians(2)
    found: list[dict] = []
    views = view_plan(cam["maxAngleDeg"])
    for tilt, turn, fov in views:
        view = render_view(arr, cam, tilt, turn, fov)
        boxes = detector(Image.fromarray(view, "RGB"), min_score)
        if len(boxes) == 0:
            continue
        f, r, d = basis(tilt, turn)
        fpx = (VIEW / 2) / math.tan(math.radians(fov) / 2)
        for x1, y1, x2, y2, score in boxes:
            if _cut(np.array([x1, y1, x2, y2]), VIEW):
                continue
            u = ((x1 + x2) / 2 - VIEW / 2) / fpx
            v = ((y1 + y2) / 2 - VIEW / 2) / fpx
            ray = f + u * r + v * d
            ray /= np.linalg.norm(ray)
            hit = _floor_point(cam, ray, PERSON_CENTER_FT)
            if hit is None or hit[2] > limit:
                continue
            found.append({"x": hit[0], "y": hit[1], "score": float(score)})
    found.sort(key=lambda p: -p["score"])
    kept: list[dict] = []
    for p in found:
        if all(math.hypot(p["x"] - k["x"], p["y"] - k["y"]) > MERGE_FT for k in kept):
            kept.append(p)
    out = []
    for p in kept[:500]:
        uv = _picture_fraction(cam, p["x"], p["y"], PERSON_CENTER_FT, pw, ph)
        out.append({"x": round(p["x"], 2), "y": round(p["y"], 2), "score": round(p["score"], 4), "u": round(uv[0], 4) if uv else None, "v": round(uv[1], 4) if uv else None})
    return out, len(views)


def _gray(a: np.ndarray) -> np.ndarray:
    return a[..., 0] * 0.299 + a[..., 1] * 0.587 + a[..., 2] * 0.114


def _gain(cur: np.ndarray, ref: np.ndarray, cam: dict) -> float:
    """How much brighter the picture is than the empty-room one overall (exposure and daylight), from the middle of the circle."""
    ph, pw = cur.shape[:2]
    ys, xs = np.mgrid[0 : ph : 8, 0 : pw : 8]
    rpx = cam["radius"] * min(pw, ph)
    mid = np.hypot(xs - cam["cx"] * pw, ys - cam["cy"] * ph) < rpx * 0.6
    a = float(np.median(_gray(cur[ys, xs][mid]))) if mid.any() else 1.0
    b = float(np.median(_gray(ref[ys, xs][mid]))) if mid.any() else 1.0
    return a / b if b > 1.0 else 1.0


def seat_change(cur: np.ndarray, ref: np.ndarray, cam: dict, seats: list[dict]) -> dict[str, float]:
    """How much the floor around each seat differs from the empty room, 0 (the same) to 1: {seat id: change}. Seats the lens cannot see are left out.

    A `SEAT_PATCH_FT` square around the seat, `SEAT_PATCH_Z_FT` above the floor (a person sitting there), is read in both pictures; the
    reference is first brought to the same overall brightness so a lamp or a cloud does not read as a person.
    """
    ph, pw = cur.shape[:2]
    if ref.shape[:2] != (ph, pw):
        ref = np.asarray(Image.fromarray(ref).resize((pw, ph), Image.BILINEAR))
    gain = _gain(cur, ref, cam)
    steps = np.linspace(-SEAT_PATCH_FT / 2, SEAT_PATCH_FT / 2, 6, dtype=np.float32)
    ox, oy = np.meshgrid(steps, steps)
    ox, oy = ox.ravel(), oy.ravel()
    out: dict[str, float] = {}
    limit = math.radians(cam["maxAngleDeg"])
    for s in seats[:MAX_SEATS]:
        sx, sy, theta, ok = fe.to_picture(cam, s["x"] + ox, s["y"] + oy, SEAT_PATCH_Z_FT, pw, ph)
        if not bool(ok.all()) or float(theta.max()) > limit:
            continue
        a = _gray(fe._bilinear(cur, sx, sy))
        b = _gray(fe._bilinear(ref, sx, sy)) * gain
        out[str(s["id"])] = round(float(np.clip(np.mean(np.abs(a - b)) / 255.0, 0, 1)), 4)
    return out


def _open(raw: bytes) -> np.ndarray:
    img = Image.open(io.BytesIO(raw))
    img.draft("RGB", (4000, 4000))
    return np.asarray(img.convert("RGB"))


def read(jpeg: bytes, reference: bytes | None, cam: dict, seats: list[dict], detector: Detector, min_score: float = 0.1) -> dict:
    """One reading of a fisheye camera: the people on the floor, and (with an empty-room picture) how much each seat has changed."""
    cam = fe.clean(cam)
    arr = _open(jpeg)
    people, views = find_people(arr, cam, detector, min_score)
    change: dict[str, float] = {}
    if reference is not None and seats:
        change = seat_change(arr, _open(reference), cam, seats)
    return {"people": people, "seatChange": change, "views": views}
