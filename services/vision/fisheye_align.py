"""Lining up overlapping ceiling fisheye cameras (docs/attendance.md, "Fisheye cameras").

After flattening, two cameras that see the same floor differ only by a small slide, turn and a wrong guess at the height: typed
positions are a few inches off, a picture is not quite square to the plan, the height was paced out or read from a plan. So this is a
small search, not image stitching. The first camera is held where the admin put it. Each next camera is moved (x, y, turn, height) until
its flattened picture agrees best with the cameras already placed, where they overlap, scored by normalized cross-correlation
(blind to a difference in brightness between the cameras). The search is coarse to fine and returns the new setups for the admin to
review; nothing is saved here.

It needs a floor with something to see (carpet, tape, chairs). A flat floor, or an overlap smaller than `MIN_OVERLAP_PX`, leaves that
camera as it was and says why.
"""
from __future__ import annotations

import io
import math

import numpy as np
from PIL import Image

import fisheye as fe

PPF = 3.0
MIN_OVERLAP_PX = 400
MIN_WEIGHT = 0.05
MIN_STD = 2.0
SOURCE_SIDE = 1000
ACCEPT_GAIN = 0.01


def _load(raw: bytes) -> np.ndarray:
    img = Image.open(io.BytesIO(raw))
    img.draft("RGB", (4000, 4000))
    img = img.convert("RGB")
    if max(img.size) > SOURCE_SIDE:
        k = SOURCE_SIDE / max(img.size)
        img = img.resize((max(1, round(img.size[0] * k)), max(1, round(img.size[1] * k))), Image.BOX)
    return np.asarray(img)


def _gray(rgb: np.ndarray) -> np.ndarray:
    return rgb[..., 0] * 0.299 + rgb[..., 1] * 0.587 + rgb[..., 2] * 0.114


def _ncc(a: np.ndarray, b: np.ndarray) -> float | None:
    a = a - a.mean()
    b = b - b.mean()
    sa, sb = float(a.std()), float(b.std())
    if sa < MIN_STD or sb < MIN_STD:
        return None
    return float((a * b).mean() / (sa * sb))


def _pair(a, b) -> tuple[np.ndarray, np.ndarray] | None:
    """The pixels two layers both see well, as two gray vectors (None when there are too few)."""
    ax, ay, argb, aw = a
    bx, by, brgb, bw = b
    x0, y0 = max(ax, bx), max(ay, by)
    x1, y1 = min(ax + aw.shape[1], bx + bw.shape[1]), min(ay + aw.shape[0], by + bw.shape[0])
    if x1 <= x0 or y1 <= y0:
        return None
    wa = aw[y0 - ay : y1 - ay, x0 - ax : x1 - ax]
    wb = bw[y0 - by : y1 - by, x0 - bx : x1 - bx]
    m = (wa > MIN_WEIGHT) & (wb > MIN_WEIGHT)
    if int(m.sum()) < MIN_OVERLAP_PX:
        return None
    ga = _gray(argb[y0 - ay : y1 - ay, x0 - ax : x1 - ax])[m]
    gb = _gray(brgb[y0 - by : y1 - by, x0 - bx : x1 - bx])[m]
    return ga, gb


def _cost(layer_b, fixed_layers: list) -> tuple[float, int]:
    """1 - correlation against each placed camera, averaged by overlap size; and the pixels it was judged on. (2.0, 0) if nothing to judge."""
    total, n = 0.0, 0
    for fl in fixed_layers:
        pair = _pair(fl, layer_b)
        if pair is None:
            continue
        r = _ncc(*pair)
        if r is None:
            continue
        total += (1.0 - r) * len(pair[0])
        n += len(pair[0])
    return (total / n, n) if n else (2.0, 0)


def _moved(cam: dict, p: tuple[float, float, float, float]) -> dict:
    out = dict(cam)
    out["x"] = cam["x"] + p[0]
    out["y"] = cam["y"] + p[1]
    out["rotationDeg"] = cam["rotationDeg"] + p[2]
    out["heightFt"] = min(200.0, max(1.0, cam["heightFt"] * (1.0 + p[3])))
    return out


def align(pictures: list[tuple[bytes, dict]], plan_w: float, plan_d: float) -> dict:
    """Suggested setups: {"cameras": [{index, camera, moved, before, after, overlapPx, note}]} in the order given.

    `before` and `after` are 1 - correlation with the cameras already placed (0 is a perfect match), or None for the first camera and
    for one with too little to compare.
    """
    if not (1 <= plan_w <= 3000 and 1 <= plan_d <= 3000):
        raise ValueError("the room size is not usable")
    if len(pictures) > fe.MAX_CAMERAS:
        raise ValueError(f"at most {fe.MAX_CAMERAS} cameras")
    out_w, out_h = max(1, int(round(plan_w * PPF))), max(1, int(round(plan_d * PPF)))
    cams = [fe.clean(c) for _, c in pictures]
    imgs = [_load(raw) for raw, _ in pictures]
    result: list[dict] = []
    placed: list = []

    def render(i: int, cam: dict):
        return fe.layer(imgs[i], cam, out_w, out_h, PPF)

    for i, cam in enumerate(cams):
        entry = {"index": i, "camera": dict(cam), "moved": False, "before": None, "after": None, "overlapPx": 0, "note": ""}
        first = render(i, cam)
        if first is None:
            entry["note"] = "This camera sees none of the room."
            result.append(entry)
            continue
        if not placed:
            entry["note"] = "Held where it is: the others are lined up to this one."
            placed.append(first)
            result.append(entry)
            continue
        c0, n0 = _cost(first, placed)
        if n0 == 0:
            entry["note"] = "Not enough floor in common with the cameras before it to line it up."
            placed.append(first)
            result.append(entry)
            continue

        def score(p: tuple[float, float, float, float]) -> float:
            lay = render(i, _moved(cam, p))
            return _cost(lay, placed)[0] if lay is not None else 2.0

        best_p = (0.0, 0.0, 0.0, 0.0)
        best = c0
        # A coarse look first, over every setting, so a start a few feet or degrees out finds the right valley; then a fine search from the best.
        for dx in (-3.0, 0.0, 3.0):
            for dy in (-3.0, 0.0, 3.0):
                for dr in (-6.0, 0.0, 6.0):
                    for dh in (-0.1, 0.0, 0.1):
                        s = score((dx, dy, dr, dh))
                        if s < best:
                            best, best_p = s, (dx, dy, dr, dh)
        for sx, sr, sh in ((1.0, 4.0, 0.10), (0.5, 2.0, 0.05), (0.25, 1.0, 0.025), (0.12, 0.5, 0.0125)):
            for _ in range(6):
                improved = False
                for k, step in enumerate((sx, sx, sr, sh)):
                    for sign in (1.0, -1.0):
                        q = list(best_p)
                        q[k] += sign * step
                        s = score((q[0], q[1], q[2], q[3]))
                        if s < best - 1e-5:
                            best, best_p, improved = s, (q[0], q[1], q[2], q[3]), True
                if not improved:
                    break
        entry["before"] = round(c0, 4)
        entry["overlapPx"] = n0
        if best < c0 - ACCEPT_GAIN:
            cam = _moved(cam, best_p)
            entry["camera"] = dict(cam)
            entry["moved"] = True
            entry["after"] = round(best, 4)
            entry["note"] = "Moved to agree with the cameras before it."
        else:
            entry["after"] = round(c0, 4)
            entry["note"] = "Already agrees with the cameras before it as well as it can."
        placed.append(render(i, cam))
        result.append(entry)
    return {"cameras": result}
