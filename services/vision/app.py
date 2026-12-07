"""Person detector for Lampstand's Attendance module (docs/attendance.md).

POST /compose (body: JSON, see fisheye.py)  ->  a flat top-down picture (PNG or JPEG) of a room made from ceiling fisheye cameras
POST /fisheye/read (body: JSON, see fisheye_count.py)  ->  {"people": [{x, y, score, u, v}], "seatChange": {id: 0..1}, "views": n}: people under a ceiling fisheye camera, in plan feet
POST /align   (body: JSON, see fisheye_align.py)  ->  suggested lens setups that make overlapping cameras agree
POST /detect  (body: a JPEG or PNG; query: min_score, tiles)  ->  {"detections": [{x, y, w, h, score}], "width", "height"}
GET  /health  ->  {"ok": true, "model": "yolox-s"}

Boxes are fractions of the picture (0 to 1), so the caller never needs the picture's size. Only the "person" class is
returned. A big picture is cut into overlapping tiles (`tiles`, default chosen from the width) and the boxes merged, because
people at the back of a large room are only a few dozen pixels tall in a camera frame and the network sees 640 pixels.

The model is YOLOX-s (Apache-2.0), run with ONNX Runtime on the CPU. Nothing here leaves the container: no network access is
needed or used at run time, and no picture is kept.
"""
from __future__ import annotations

import base64
import binascii
import io
import json
import os
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

import numpy as np
import onnxruntime as ort
from PIL import Image

import fisheye
import fisheye_align
import fisheye_count

MODEL_PATH = os.environ.get("VISION_MODEL", "/models/yolox_s.onnx")
MODEL_NAME = "yolox-s"
INPUT = 640
PERSON = 0
MAX_BYTES = 16 * 1024 * 1024
MAX_COMPOSE_BYTES = 48 * 1024 * 1024
MAX_PIXELS = 64_000_000
NMS_IOU = 0.45
STRIDES = (8, 16, 32)

Image.MAX_IMAGE_PIXELS = MAX_PIXELS

_session: ort.InferenceSession | None = None
_lock = threading.Lock()


def session() -> ort.InferenceSession:
    global _session
    if _session is None:
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = int(os.environ.get("VISION_THREADS", "2"))
        _session = ort.InferenceSession(MODEL_PATH, opts, providers=["CPUExecutionProvider"])
    return _session


def _grids() -> tuple[np.ndarray, np.ndarray]:
    """Cell offsets and strides of YOLOX's three output scales, in the order the network concatenates them."""
    grids, strides = [], []
    for s in STRIDES:
        n = INPUT // s
        gy, gx = np.meshgrid(np.arange(n), np.arange(n), indexing="ij")
        grids.append(np.stack((gx, gy), 2).reshape(-1, 2))
        strides.append(np.full((n * n, 1), s))
    return np.concatenate(grids, 0).astype(np.float32), np.concatenate(strides, 0).astype(np.float32)


GRID, STRIDE = _grids()


def letterbox(img: Image.Image) -> tuple[np.ndarray, float]:
    """Scale to fit 640x640 keeping the shape, pad with gray (114) at the bottom and right. Returns CHW float32 and the scale."""
    w, h = img.size
    r = min(INPUT / w, INPUT / h)
    nw, nh = max(1, int(round(w * r))), max(1, int(round(h * r)))
    canvas = np.full((INPUT, INPUT, 3), 114, dtype=np.uint8)
    canvas[:nh, :nw] = np.asarray(img.resize((nw, nh), Image.BILINEAR))
    # YOLOX expects BGR, 0-255, no normalization.
    return np.ascontiguousarray(canvas[:, :, ::-1].transpose(2, 0, 1), dtype=np.float32), r


def nms(boxes: np.ndarray, scores: np.ndarray, iou: float, contain: float = 2.0) -> list[int]:
    """Greedy non-maximum suppression; boxes are x1,y1,x2,y2. `contain` > 1 turns the containment test off."""
    order = scores.argsort()[::-1]
    keep: list[int] = []
    while order.size:
        i = int(order[0])
        keep.append(i)
        if order.size == 1:
            break
        rest = order[1:]
        xx1 = np.maximum(boxes[i, 0], boxes[rest, 0])
        yy1 = np.maximum(boxes[i, 1], boxes[rest, 1])
        xx2 = np.minimum(boxes[i, 2], boxes[rest, 2])
        yy2 = np.minimum(boxes[i, 3], boxes[rest, 3])
        inter = np.maximum(0.0, xx2 - xx1) * np.maximum(0.0, yy2 - yy1)
        area_i = (boxes[i, 2] - boxes[i, 0]) * (boxes[i, 3] - boxes[i, 1])
        area_r = (boxes[rest, 2] - boxes[rest, 0]) * (boxes[rest, 3] - boxes[rest, 1])
        same = inter / (area_i + area_r - inter + 1e-9) > iou
        inside = inter / (np.minimum(area_i, area_r) + 1e-9) > contain
        order = rest[~(same | inside)]
    return keep


def detect_tile(img: Image.Image, min_score: float) -> np.ndarray:
    """People in one picture: rows of x1,y1,x2,y2,score in that picture's own pixels."""
    blob, r = letterbox(img)
    with _lock:
        out = session().run(None, {session().get_inputs()[0].name: blob[None]})[0][0]
    xy = (out[:, 0:2] + GRID) * STRIDE
    wh = np.exp(out[:, 2:4]) * STRIDE
    score = out[:, 4] * out[:, 5 + PERSON]
    mask = score >= min_score
    if not mask.any():
        return np.zeros((0, 5), dtype=np.float32)
    xy, wh, score = xy[mask], wh[mask], score[mask]
    boxes = np.concatenate((xy - wh / 2, xy + wh / 2), 1) / r
    w, h = img.size
    boxes[:, [0, 2]] = boxes[:, [0, 2]].clip(0, w)
    boxes[:, [1, 3]] = boxes[:, [1, 3]].clip(0, h)
    keep = nms(boxes, score, NMS_IOU)
    return np.concatenate((boxes[keep], score[keep, None]), 1)


def auto_tiles(width: int) -> int:
    return 1 if width < 1600 else 2 if width < 3000 else 3


def detect(img: Image.Image, min_score: float, tiles: int) -> list[dict[str, float]]:
    w, h = img.size
    rows: list[np.ndarray] = []
    if tiles <= 1:
        rows.append(detect_tile(img, min_score))
    else:
        # Overlapping tiles (25 % overlap) so a person on a seam is whole in one of them; the whole picture is read too,
        # for the people close to the camera who are bigger than a tile.
        rows.append(detect_tile(img, min_score))
        tw, th = w / tiles, h / tiles
        ow, oh = tw * 0.25, th * 0.25
        for ty in range(tiles):
            for tx in range(tiles):
                x1, y1 = max(0, int(tx * tw - ow)), max(0, int(ty * th - oh))
                x2, y2 = min(w, int((tx + 1) * tw + ow)), min(h, int((ty + 1) * th + oh))
                d = detect_tile(img.crop((x1, y1, x2, y2)), min_score)
                # A box that ends on a seam (not on the picture's own edge) is a person cut in two: the neighboring
                # tile, or the whole-picture pass, has them whole.
                tw_px, th_px = x2 - x1, y2 - y1
                cut = (
                    ((d[:, 0] <= 2) & (x1 > 0))
                    | ((d[:, 2] >= tw_px - 2) & (x2 < w))
                    | ((d[:, 1] <= 2) & (y1 > 0))
                    | ((d[:, 3] >= th_px - 2) & (y2 < h))
                )
                d = d[~cut]
                d[:, [0, 2]] += x1
                d[:, [1, 3]] += y1
                rows.append(d)
    all_rows = np.concatenate(rows, 0) if rows else np.zeros((0, 5), dtype=np.float32)
    if len(all_rows) == 0:
        return []
    keep = nms(all_rows[:, :4], all_rows[:, 4], NMS_IOU, contain=0.8)
    out = []
    for x1, y1, x2, y2, s in all_rows[keep]:
        out.append({"x": float(x1 / w), "y": float(y1 / h), "w": float((x2 - x1) / w), "h": float((y2 - y1) / h), "score": round(float(s), 4)})
    out.sort(key=lambda d: -d["score"])
    return out[:500]


class Handler(BaseHTTPRequestHandler):
    server_version = "lampstand-vision"

    def log_message(self, fmt: str, *args) -> None:  # quiet: one line per request is noise
        pass

    def _send(self, status: int, body: dict) -> None:
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:
        if urlparse(self.path).path == "/health":
            try:
                session()
            except Exception as e:  # noqa: BLE001 - reported to the caller
                self._send(503, {"ok": False, "error": str(e)[:200]})
                return
            self._send(200, {"ok": True, "model": MODEL_NAME})
        else:
            self._send(404, {"error": "not found"})

    def _compose(self) -> None:
        try:
            length = int(self.headers.get("content-length", "0"))
        except ValueError:
            self._send(400, {"error": "bad request"})
            return
        if length <= 0 or length > MAX_COMPOSE_BYTES:
            self._send(413, {"error": "the request is empty or larger than 48 MiB"})
            return
        try:
            body = json.loads(self.rfile.read(length))
            pictures = [(base64.b64decode(c["jpegB64"], validate=True), c) for c in body["cameras"]]
            data, ctype, info = fisheye.compose(pictures, float(body["planW"]), float(body["planD"]), float(body["ppf"]), "jpeg" if body.get("format") == "jpeg" else "png")
        except (ValueError, KeyError, TypeError, binascii.Error) as e:
            self._send(400, {"error": f"cannot compose: {str(e)[:160]}"})
            return
        except Exception as e:  # noqa: BLE001 - an unreadable picture is the caller's 400, anything else a 500
            self._send(400 if "cannot identify" in str(e) else 500, {"error": str(e)[:200]})
            return
        self.send_response(200)
        self.send_header("content-type", ctype)
        self.send_header("content-length", str(len(data)))
        self.send_header("x-compose-info", json.dumps(info))
        self.end_headers()
        self.wfile.write(data)

    def _json_body(self) -> dict | None:
        """The request's JSON object, or None after answering 400/413 itself."""
        try:
            length = int(self.headers.get("content-length", "0"))
        except ValueError:
            self._send(400, {"error": "bad request"})
            return None
        if length <= 0 or length > MAX_COMPOSE_BYTES:
            self._send(413, {"error": "the request is empty or larger than 48 MiB"})
            return None
        try:
            body = json.loads(self.rfile.read(length))
        except ValueError:
            self._send(400, {"error": "the request is not JSON"})
            return None
        if not isinstance(body, dict):
            self._send(400, {"error": "the request is not an object"})
            return None
        return body

    def _fisheye_read(self) -> None:
        body = self._json_body()
        if body is None:
            return
        try:
            jpeg = base64.b64decode(body["jpegB64"], validate=True)
            ref = base64.b64decode(body["referenceB64"], validate=True) if body.get("referenceB64") else None
            seats = [{"id": str(s["id"]), "x": float(s["x"]), "y": float(s["y"])} for s in body.get("seats", [])][: fisheye_count.MAX_SEATS]
            min_score = min(0.95, max(0.01, float(body.get("minScore", 0.1))))
            answer = fisheye_count.read(jpeg, ref, body["camera"], seats, detect_tile, min_score)
        except (ValueError, KeyError, TypeError, binascii.Error) as e:
            self._send(400, {"error": f"cannot read: {str(e)[:160]}"})
            return
        except Exception as e:  # noqa: BLE001 - an unreadable picture is the caller's 400, anything else a 500
            self._send(400 if "cannot identify" in str(e) else 500, {"error": str(e)[:200]})
            return
        self._send(200, answer)

    def _align(self) -> None:
        body = self._json_body()
        if body is None:
            return
        try:
            pictures = [(base64.b64decode(c["jpegB64"], validate=True), c) for c in body["cameras"]]
            answer = fisheye_align.align(pictures, float(body["planW"]), float(body["planD"]))
        except (ValueError, KeyError, TypeError, binascii.Error) as e:
            self._send(400, {"error": f"cannot line up: {str(e)[:160]}"})
            return
        except Exception as e:  # noqa: BLE001
            self._send(400 if "cannot identify" in str(e) else 500, {"error": str(e)[:200]})
            return
        self._send(200, answer)

    def do_POST(self) -> None:
        url = urlparse(self.path)
        if url.path == "/compose":
            self._compose()
            return
        if url.path == "/fisheye/read":
            self._fisheye_read()
            return
        if url.path == "/align":
            self._align()
            return
        if url.path != "/detect":
            self._send(404, {"error": "not found"})
            return
        q = parse_qs(url.query)
        try:
            min_score = min(0.95, max(0.01, float(q.get("min_score", ["0.1"])[0])))
            tiles_q = q.get("tiles", [""])[0]
            length = int(self.headers.get("content-length", "0"))
        except ValueError:
            self._send(400, {"error": "bad query"})
            return
        if length <= 0 or length > MAX_BYTES:
            self._send(413, {"error": "the picture is empty or larger than 16 MiB"})
            return
        raw = self.rfile.read(length)
        try:
            img = Image.open(io.BytesIO(raw))
            img.draft("RGB", (4000, 4000))
            img = img.convert("RGB")
        except Exception:  # noqa: BLE001 - any unreadable file is the caller's 400
            self._send(400, {"error": "not a picture"})
            return
        tiles = int(tiles_q) if tiles_q.isdigit() else auto_tiles(img.size[0])
        tiles = max(1, min(4, tiles))
        try:
            found = detect(img, min_score, tiles)
        except Exception as e:  # noqa: BLE001
            self._send(500, {"error": str(e)[:200]})
            return
        self._send(200, {"detections": found, "width": img.size[0], "height": img.size[1]})


def main() -> None:
    session()  # fail at start, not at the first picture
    port = int(os.environ.get("PORT", "8080"))
    ThreadingHTTPServer(("0.0.0.0", port), Handler).serve_forever()


if __name__ == "__main__":
    main()
