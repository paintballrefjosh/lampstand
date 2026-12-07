"""Ceiling fisheye cameras to a flat, top-down floor plan picture (docs/attendance.md, "Fisheye cameras").

A camera on the ceiling looking straight down sees the floor through a lens whose geometry is known: a point on the floor at ground
distance `d` from the spot under the camera, with the camera `h` above the floor, is `theta = atan(d / h)` off the optical axis, and the
lens puts it at a radius in the picture that depends only on `theta` (the lens model). So no corner clicking is needed: each pixel of the
plan picture is traced back into the camera picture and read there. Everything here is feet and degrees, y down, like the plan editor.

`compose` flattens every camera and blends them, each camera counting most where it is closest to straight down (weight
`(1 - theta / theta_max) ** 2`), so the seam between two cameras is a smooth fade and the nearest camera wins. Things above the floor
(heads, chair backs) lean away from the camera in a flattened picture; they sit differently in two cameras, which is why the nearest
camera is trusted and the cameras are not simply averaged.
"""
from __future__ import annotations

import io
import math

import numpy as np
from PIL import Image

LENSES = ("equidistant", "equisolid", "stereographic")
MAX_OUTPUT_PIXELS = 6_000_000
MAX_CAMERAS = 12


def radius_for(theta: np.ndarray, lens: str, half: float) -> np.ndarray:
    """How far from the center of the circle (0 at the center, 1 at the edge of the field of view) a ray `theta` off the axis lands."""
    if lens == "equidistant":
        return theta / half
    if lens == "equisolid":
        return np.sin(theta / 2) / math.sin(half / 2)
    if lens == "stereographic":
        return np.tan(theta / 2) / math.tan(half / 2)
    raise ValueError(f"unknown lens {lens}")


def theta_for(rn: np.ndarray, lens: str, half: float) -> np.ndarray:
    """The inverse of `radius_for` (used to draw simulated pictures)."""
    if lens == "equidistant":
        return rn * half
    if lens == "equisolid":
        return 2 * np.arcsin(np.clip(rn * math.sin(half / 2), -1, 1))
    if lens == "stereographic":
        return 2 * np.arctan(rn * math.tan(half / 2))
    raise ValueError(f"unknown lens {lens}")


def clean(cam: dict) -> dict:
    """A camera description with every number checked and defaulted; raises ValueError for one that cannot be drawn."""
    out = {
        "x": float(cam["x"]),
        "y": float(cam["y"]),
        "heightFt": float(cam["heightFt"]),
        "rotationDeg": float(cam.get("rotationDeg", 0)),
        "flip": bool(cam.get("flip", False)),
        "lens": str(cam.get("lens", "equidistant")),
        "fovDeg": float(cam.get("fovDeg", 180)),
        "cx": float(cam.get("cx", 0.5)),
        "cy": float(cam.get("cy", 0.5)),
        "radius": float(cam.get("radius", 0.5)),
        "maxAngleDeg": float(cam.get("maxAngleDeg", 65)),
    }
    if out["lens"] not in LENSES:
        raise ValueError("unknown lens")
    if not (1 <= out["heightFt"] <= 200):
        raise ValueError("the height must be between 1 and 200 feet")
    if not (60 <= out["fovDeg"] <= 240):
        raise ValueError("the field of view must be between 60 and 240 degrees")
    if not (0.05 <= out["radius"] <= 1):
        raise ValueError("the circle radius must be between 5 % and 100 % of the picture")
    if not (5 <= out["maxAngleDeg"] <= 85):
        raise ValueError("the usable angle must be between 5 and 85 degrees")
    if out["maxAngleDeg"] > out["fovDeg"] / 2:
        out["maxAngleDeg"] = out["fovDeg"] / 2
    return out


def img_to_plan(gx, gy, cam: dict):
    """A displacement in the camera picture's own axes (right, down; feet on the floor) as a displacement on the plan."""
    if cam["flip"]:
        gx = -gx
    rot = math.radians(cam["rotationDeg"])
    return gx * math.cos(rot) - gy * math.sin(rot), gx * math.sin(rot) + gy * math.cos(rot)


def plan_to_img(dx, dy, cam: dict):
    """The inverse of `img_to_plan`."""
    rot = math.radians(cam["rotationDeg"])
    ix = dx * math.cos(rot) + dy * math.sin(rot)
    iy = -dx * math.sin(rot) + dy * math.cos(rot)
    if cam["flip"]:
        ix = -ix
    return ix, iy


def to_picture(cam: dict, px, py, z, pw: int, ph: int):
    """Where the plan point (px, py) `z` feet above the floor lands in a `pw` x `ph` picture from `cam`: (sx, sy, theta, ok).

    `theta` is the angle off straight down. `ok` is False for a point the lens cannot see (past its field of view, or off the picture).
    """
    px = np.asarray(px, dtype=np.float32)
    py = np.asarray(py, dtype=np.float32)
    ix, iy = plan_to_img(px - cam["x"], py - cam["y"], cam)
    ground = np.hypot(ix, iy)
    below = max(cam["heightFt"] - z, 0.05)
    theta = np.arctan2(ground, below)
    half = math.radians(cam["fovDeg"]) / 2
    rn = radius_for(np.minimum(theta, half), cam["lens"], half)
    safe = np.where(ground > 1e-6, ground, 1.0)
    ux = np.where(ground > 1e-6, ix / safe, 0.0)
    uy = np.where(ground > 1e-6, iy / safe, 0.0)
    rpx = cam["radius"] * min(pw, ph)
    sx = cam["cx"] * pw + rn * rpx * ux
    sy = cam["cy"] * ph + rn * rpx * uy
    ok = (theta <= half) & (rn <= 1.0) & (sx >= 0) & (sx <= pw - 1.001) & (sy >= 0) & (sy <= ph - 1.001)
    return sx, sy, theta, ok


def _bilinear(img: np.ndarray, sx: np.ndarray, sy: np.ndarray) -> np.ndarray:
    h, w = img.shape[:2]
    x0 = np.clip(np.floor(sx).astype(np.int32), 0, w - 2)
    y0 = np.clip(np.floor(sy).astype(np.int32), 0, h - 2)
    fx = (sx - x0)[:, None].astype(np.float32)
    fy = (sy - y0)[:, None].astype(np.float32)
    a = img[y0, x0].astype(np.float32)
    b = img[y0, x0 + 1].astype(np.float32)
    c = img[y0 + 1, x0].astype(np.float32)
    d = img[y0 + 1, x0 + 1].astype(np.float32)
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy


def layer(img: np.ndarray, cam: dict, out_w: int, out_h: int, ppf: float):
    """One camera on the plan: (x0, y0, rgb, weight) for the window of the plan it can see, or None when it sees none of it."""
    ph, pw = img.shape[:2]
    theta_max = math.radians(cam["maxAngleDeg"])
    reach = cam["heightFt"] * math.tan(theta_max)
    x0 = max(0, int(math.floor((cam["x"] - reach) * ppf)))
    x1 = min(out_w, int(math.ceil((cam["x"] + reach) * ppf)) + 1)
    y0 = max(0, int(math.floor((cam["y"] - reach) * ppf)))
    y1 = min(out_h, int(math.ceil((cam["y"] + reach) * ppf)) + 1)
    if x1 <= x0 or y1 <= y0:
        return None
    gx = (np.arange(x0, x1, dtype=np.float32) + 0.5) / ppf - cam["x"]
    gy = (np.arange(y0, y1, dtype=np.float32) + 0.5) / ppf - cam["y"]
    dx, dy = np.meshgrid(gx, gy)
    rot = math.radians(cam["rotationDeg"])
    # The camera picture's "up" points `rotationDeg` clockwise from the top of the plan.
    ix = dx * math.cos(rot) + dy * math.sin(rot)
    iy = -dx * math.sin(rot) + dy * math.cos(rot)
    if cam["flip"]:
        ix = -ix
    ground = np.hypot(ix, iy)
    theta = np.arctan2(ground, cam["heightFt"])
    half = math.radians(cam["fovDeg"]) / 2
    rn = radius_for(np.minimum(theta, half), cam["lens"], half)
    safe = np.where(ground > 1e-6, ground, 1.0)
    ux = np.where(ground > 1e-6, ix / safe, 0.0)
    uy = np.where(ground > 1e-6, iy / safe, 0.0)
    rpx = cam["radius"] * min(pw, ph)
    sx = cam["cx"] * pw + rn * rpx * ux
    sy = cam["cy"] * ph + rn * rpx * uy
    ok = (theta <= theta_max) & (rn <= 1.0) & (sx >= 0) & (sx <= pw - 1.001) & (sy >= 0) & (sy <= ph - 1.001)
    weight = np.where(ok, np.clip(1 - theta / theta_max, 0, 1) ** 2, 0).astype(np.float32)
    rgb = np.zeros((y1 - y0, x1 - x0, 3), dtype=np.float32)
    rgb[ok] = _bilinear(img, sx[ok], sy[ok])
    return x0, y0, rgb, weight


def compose(pictures: list[tuple[bytes, dict]], plan_w: float, plan_d: float, ppf: float, fmt: str = "png", quality: int = 85) -> tuple[bytes, str, dict]:
    """Flatten and blend. `fmt` "png" keeps what no camera sees transparent; "jpeg" paints it white. Returns (bytes, content type, info)."""
    if not pictures:
        raise ValueError("no cameras")
    if len(pictures) > MAX_CAMERAS:
        raise ValueError(f"at most {MAX_CAMERAS} cameras")
    if not (1 <= plan_w <= 3000 and 1 <= plan_d <= 3000) or ppf <= 0:
        raise ValueError("the room size is not usable")
    out_w, out_h = max(1, int(round(plan_w * ppf))), max(1, int(round(plan_d * ppf)))
    if out_w * out_h > MAX_OUTPUT_PIXELS:
        raise ValueError("the picture would be too large")
    acc = np.zeros((out_h, out_w, 3), dtype=np.float32)
    wsum = np.zeros((out_h, out_w), dtype=np.float32)
    wmax = np.zeros((out_h, out_w), dtype=np.float32)
    seen: list[float] = []
    for raw, cam in pictures:
        img = Image.open(io.BytesIO(raw))
        img.draft("RGB", (4000, 4000))
        arr = np.asarray(img.convert("RGB"))
        got = layer(arr, clean(cam), out_w, out_h, ppf)
        if got is None:
            seen.append(0.0)
            continue
        x0, y0, rgb, w = got
        h, wd = w.shape
        acc[y0 : y0 + h, x0 : x0 + wd] += rgb * w[:, :, None]
        wsum[y0 : y0 + h, x0 : x0 + wd] += w
        wmax[y0 : y0 + h, x0 : x0 + wd] = np.maximum(wmax[y0 : y0 + h, x0 : x0 + wd], w)
        seen.append(float((w > 0).sum()) / (out_w * out_h))
    covered = wsum > 0
    rgb = np.zeros_like(acc)
    rgb[covered] = acc[covered] / wsum[covered][:, None]
    # Opaque wherever any camera sees well; only the last few degrees before a camera's limit fade out.
    alpha = np.clip(wmax * 50, 0, 1)
    info = {"width": out_w, "height": out_h, "covered": float(covered.sum()) / (out_w * out_h), "perCamera": seen}
    buf = io.BytesIO()
    if fmt == "jpeg":
        flat = rgb * alpha[:, :, None] + 255.0 * (1 - alpha[:, :, None])
        Image.fromarray(np.clip(flat, 0, 255).astype(np.uint8), "RGB").save(buf, "JPEG", quality=quality, optimize=True)
        return buf.getvalue(), "image/jpeg", info
    rgba = np.dstack((np.clip(rgb, 0, 255), alpha * 255)).astype(np.uint8)
    Image.fromarray(rgba, "RGBA").save(buf, "PNG", optimize=False)
    return buf.getvalue(), "image/png", info


def simulate(floor, cam: dict, size: int = 1200, people: list[dict] | None = None) -> bytes:
    """A picture such a camera would take of `floor(x_ft, y_ft) -> rgb array` (for tests and for trying the screen without hardware).

    Walks the other way round from `layer`: every pixel of the circle is traced out to the floor. `people` are upright cylinders
    standing on the floor (`x`, `y`, `radius` and `height` in feet, `color`), traced the same way, so they lean away from the
    camera as real people do and hide what is behind them.
    """
    c = clean(cam)
    half = math.radians(c["fovDeg"]) / 2
    ys, xs = np.mgrid[0:size, 0:size].astype(np.float32)
    px = xs + 0.5 - c["cx"] * size
    py = ys + 0.5 - c["cy"] * size
    rpx = c["radius"] * size
    r = np.hypot(px, py)
    rn = r / rpx
    inside = rn <= 1.0
    theta = theta_for(np.minimum(rn, 1.0), c["lens"], half)
    usable = inside & (theta < math.radians(85))
    ground = c["heightFt"] * np.tan(np.minimum(theta, math.radians(85)))
    safe = np.where(r > 1e-6, r, 1.0)
    ux, uy = px / safe, py / safe
    wdx, wdy = img_to_plan(ux, uy, c)
    wx, wy = ground * wdx, ground * wdy
    img = np.full((size, size, 3), 12, dtype=np.uint8)
    img[usable] = np.clip(floor(c["x"] + wx[usable], c["y"] + wy[usable]), 0, 255).astype(np.uint8)
    if people:
        h = c["heightFt"]
        sin_t = np.sin(np.minimum(theta, math.radians(85)))
        cos_t = np.cos(np.minimum(theta, math.radians(85)))
        best = np.where(usable, h / cos_t, np.inf)
        for p in people:
            rad, top = float(p.get("radius", 0.8)), float(p.get("height", 5.5))
            ox, oy = c["x"] - float(p["x"]), c["y"] - float(p["y"])
            a = sin_t**2
            b = 2 * sin_t * (ox * wdx + oy * wdy)
            cc = ox * ox + oy * oy - rad * rad
            disc = b * b - 4 * a * cc
            ok = usable & (a > 1e-9) & (disc >= 0)
            t1 = np.where(ok, (-b - np.sqrt(np.maximum(disc, 0))) / (2 * np.where(a > 1e-9, a, 1.0)), np.inf)
            z1 = h - t1 * cos_t
            side = ok & (t1 > 0) & (z1 >= 0) & (z1 <= top) & (t1 < best)
            t_cap = np.where(usable & (cos_t > 1e-6) & (h > top), (h - top) / cos_t, np.inf)
            cx_, cy_ = ox + t_cap * sin_t * wdx, oy + t_cap * sin_t * wdy
            cap = usable & (t_cap < best) & (cx_ * cx_ + cy_ * cy_ <= rad * rad) & ~side
            col = np.array(p.get("color", (255, 0, 255)), dtype=np.float32)
            img[side] = (col * 0.85).astype(np.uint8)
            img[cap] = col.astype(np.uint8)
            best = np.where(side, t1, np.where(cap, t_cap, best))
    buf = io.BytesIO()
    Image.fromarray(img, "RGB").save(buf, "JPEG", quality=92)
    return buf.getvalue()


def demo_floor(width: float, depth: float):
    """A recognizable floor: a light carpet with a 10 ft grid, a stage at the top, aisles and rows of chairs in colored blocks."""

    def floor(x: np.ndarray, y: np.ndarray) -> np.ndarray:
        out = np.empty(x.shape + (3,), dtype=np.float32)
        out[:] = (205, 196, 180)
        grid = (np.abs(x % 10 - 5) > 4.7) | (np.abs(y % 10 - 5) > 4.7)
        out[grid] = (170, 160, 145)
        stage = (y < depth * 0.18) & (x > width * 0.25) & (x < width * 0.75)
        out[stage] = (110, 80, 60)
        for i, (x0, x1) in enumerate(((0.08, 0.4), (0.6, 0.92))):
            block = (x > width * x0) & (x < width * x1) & (y > depth * 0.3) & (y < depth * 0.9)
            rows = block & (np.floor(y / 3.2) % 2 == 0)
            out[rows] = (40, 90, 160) if i == 0 else (160, 60, 60)
        out[(x < 1) | (x > width - 1) | (y < 1) | (y > depth - 1)] = (60, 60, 60)
        return out

    return floor
