"""
Server-side face landmark detection for the AR makeup screen.

The phone POSTs an upright JPEG (the same image it displays) and receives
468 normalized landmarks. Uses the exact same MediaPipe face_landmark.tflite
model and the same ROI search/refine strategy as the on-device TS pipeline,
so overlays match when the phone draws them.
"""

import io
import os
import threading

import numpy as np
from PIL import Image, ImageOps
from ai_edge_litert.interpreter import Interpreter

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
MODEL_PATH = os.path.join(BASE_DIR, "android", "app", "src", "main", "assets", "face_landmark.tflite")

INPUT = 192
NUM_LANDMARKS = 468
PRESENCE_MIN = 3.0  # raw logit threshold

# Standard MediaPipe FaceMesh face-oval ring (same list as landmarks.ts).
FACE_OVAL = [
    10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379,
    378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127,
    162, 21, 54, 103, 67, 109,
]

_lock = threading.Lock()
_interp = None
_input_index = None
_landmark_index = None
_presence_index = None
# Last known face ROI (like the phone's tracker) so follow-up frames only
# run the model 3 times instead of searching the whole coarse grid.
_tracked = None


def reset_tracking():
    global _tracked
    _tracked = None


def _load_model():
    global _interp, _input_index, _landmark_index, _presence_index
    if _interp is not None:
        return
    interp = Interpreter(model_path=MODEL_PATH, num_threads=4)
    interp.allocate_tensors()
    _interp = interp
    _input_index = interp.get_input_details()[0]["index"]
    for out in interp.get_output_details():
        size = int(np.prod(out["shape"]))
        if size == NUM_LANDMARKS * 3:
            _landmark_index = out["index"]
        elif size == 1:
            _presence_index = out["index"]
    if _landmark_index is None or _presence_index is None:
        raise RuntimeError("unexpected face_landmark model outputs")


def _coarse_rois():
    rois = []

    def add(cx, cy, side):
        key = (cx, cy, side)
        if key not in rois:
            rois.append(key)

    rois.append((0.5, 0.35, 0.45))
    rois.append((0.5, 0.35, 0.6))
    for side in (0.4, 0.6):
        for cx in (0.3, 0.5, 0.7):
            for cy in (0.15, 0.3, 0.45, 0.6):
                if (cx, cy, side) not in rois:
                    rois.append((cx, cy, side))
    return [{"cx": cx, "cy": cy, "side": side} for cx, cy, side in rois]


COARSE_ROIS = _coarse_rois()


def _sample(rgb, roi):
    """Bilinear sample of a square ROI into a 192x192x3 float tensor (0..1)."""
    h, w = rgb.shape[:2]
    long_edge = max(w, h)
    side_px = max(32.0, roi["side"] * long_edge)
    x1 = roi["cx"] * w - side_px / 2.0
    y1 = roi["cy"] * h - side_px / 2.0
    step = side_px / INPUT

    xs = x1 + (np.arange(INPUT, dtype=np.float32) + 0.5) * step - 0.5
    ys = y1 + (np.arange(INPUT, dtype=np.float32) + 0.5) * step - 0.5
    gx = np.broadcast_to(xs[None, :], (INPUT, INPUT))
    gy = np.broadcast_to(ys[:, None], (INPUT, INPUT))

    x0 = np.floor(gx).astype(np.int32)
    y0 = np.floor(gy).astype(np.int32)
    fx = (gx - x0).astype(np.float32)
    fy = (gy - y0).astype(np.float32)
    valid = (gx >= 0) & (gy >= 0) & (gx < w - 1) & (gy < h - 1)

    x0c = np.clip(x0, 0, w - 2)
    y0c = np.clip(y0, 0, h - 2)
    fx3 = fx[..., None]
    fy3 = fy[..., None]
    i00 = rgb[y0c, x0c]
    i10 = rgb[y0c, x0c + 1]
    i01 = rgb[y0c + 1, x0c]
    i11 = rgb[y0c + 1, x0c + 1]
    top = i00 * (1.0 - fx3) + i10 * fx3
    bot = i01 * (1.0 - fx3) + i11 * fx3
    out = top * (1.0 - fy3) + bot * fy3
    out[~valid] = 0.0
    return out.astype(np.float32)[None, ...]


def _run(rgb, roi):
    _load_model()
    tensor = _sample(rgb, roi)
    with _lock:
        _interp.set_tensor(_input_index, tensor)
        _interp.invoke()
        lm = _interp.get_tensor(_landmark_index).reshape(-1, 3)
        presence = float(_interp.get_tensor(_presence_index).reshape(-1)[0])
    return lm, presence


def _to_normalized(lm, roi, w, h):
    long_edge = max(w, h)
    side_px = max(32.0, roi["side"] * long_edge)
    x1 = roi["cx"] * w - side_px / 2.0
    y1 = roi["cy"] * h - side_px / 2.0
    xs = (x1 + (lm[:, 0] / INPUT) * side_px) / w
    ys = (y1 + (lm[:, 1] / INPUT) * side_px) / h
    return np.stack([xs, ys], axis=1)


def _next_roi(landmarks, w, h):
    pts = landmarks[FACE_OVAL]
    x1, y1 = pts.min(axis=0)
    x2, y2 = pts.max(axis=0)
    ow = (x2 - x1) * w
    oh = (y2 - y1) * h
    long_edge = max(w, h)
    side = max(0.15, min(1.0, (max(ow, oh) * 1.6) / long_edge))
    return {"cx": float((x1 + x2) / 2.0), "cy": float((y1 + y2) / 2.0), "side": float(side)}


def detect_jpeg(jpeg_bytes):
    """Detect face landmarks in JPEG bytes. Returns a JSON-friendly dict."""
    global _tracked
    img = Image.open(io.BytesIO(jpeg_bytes))
    img = ImageOps.exif_transpose(img).convert("RGB")
    rgb = np.asarray(img, dtype=np.float32) / 255.0
    h, w = rgb.shape[:2]

    runs = 0

    def refine(start, start_presence, start_side):
        nonlocal runs
        current = start
        for _ in range(2):
            roi = _next_roi(current, w, h)
            lm, presence = _run(rgb, roi)
            runs += 1
            if presence < PRESENCE_MIN:
                break
            current = _to_normalized(lm, roi, w, h)
        return {
            "face": True,
            "presence": round(float(start_presence), 2),
            "runs": runs,
            "size": [w, h],
            "side": round(float(start_side), 2),
            "landmarks": [[round(float(x), 5), round(float(y), 5)] for x, y in current],
        }

    # Fast path: try the previously tracked ROI first.
    if _tracked is not None:
        lm, presence = _run(rgb, _tracked)
        runs += 1
        if presence >= PRESENCE_MIN:
            start_side = _tracked["side"]
            start = _to_normalized(lm, _tracked, w, h)
            result = refine(start, presence, start_side)
            _tracked = _next_roi(
                np.array(result["landmarks"], dtype=np.float32), w, h
            )
            return result
        _tracked = None

    best = None
    best_presence = -1e9
    best_side = 0.0

    for roi in COARSE_ROIS:
        lm, presence = _run(rgb, roi)
        runs += 1
        if presence > best_presence:
            best_presence = presence
            best_side = roi["side"]
            best = _to_normalized(lm, roi, w, h)
        if best_presence > 20:
            break

    if best is None or best_presence < PRESENCE_MIN:
        return {
            "face": False,
            "presence": round(float(best_presence), 2),
            "runs": runs,
            "size": [w, h],
        }

    result = refine(best, best_presence, best_side)
    _tracked = _next_roi(np.array(result["landmarks"], dtype=np.float32), w, h)
    return result


if __name__ == "__main__":
    import sys
    import time

    path = sys.argv[1] if len(sys.argv) > 1 else os.path.join(BASE_DIR, "local-artifacts", "face.jpg")
    with open(path, "rb") as f:
        data = f.read()
    t0 = time.time()
    result = detect_jpeg(data)
    print(f"{time.time() - t0:.2f}s", "face" if result["face"] else "no face",
          "presence", result["presence"], "runs", result["runs"])
    if result["face"]:
        xs = [p[0] for p in result["landmarks"]]
        ys = [p[1] for p in result["landmarks"]]
        print("x", round(min(xs), 3), round(max(xs), 3), "y", round(min(ys), 3), round(max(ys), 3))
