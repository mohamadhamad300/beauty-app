"""
Server-side face landmark detection for the AR makeup screen.

Two independent detectors run on the same upright frame:

  T1  face_landmark.tflite + coarse ROI search/refine (the original path)
  T3  MediaPipe FaceMesh (mp.solutions.face_mesh, Python) on the server

Their 468 normalized landmarks are fused: when both agree they are averaged,
otherwise the more confident result wins. The phone also runs T2 (the same
TFLite model on-device) and fuses that with this result, so three detectors
contribute per frame.
"""

import io
import json
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import numpy as np
from PIL import Image, ImageOps
from ai_edge_litert.interpreter import Interpreter

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
MODEL_PATH = os.path.join(BASE_DIR, "android", "app", "src", "main", "assets", "face_landmark.tflite")

INPUT = 192
NUM_LANDMARKS = 468
PRESENCE_MIN = 3.0  # T1 raw logit threshold
AGREE_DISTANCE = 0.04  # mean normalized distance for T1/T3 agreement

# Standard MediaPipe FaceMesh face-oval ring (same list as landmarks.ts).
FACE_OVAL = [
    10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379,
    378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127,
    162, 21, 54, 103, 67, 109,
]

_executor = ThreadPoolExecutor(max_workers=2)

# ---------------------------------------------------------------- T1 model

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
    # z is in the same model units as x/y; normalize by image width like x.
    zs = ((lm[:, 2] / INPUT) * side_px) / w if lm.shape[1] > 2 else np.zeros_like(xs)
    return np.stack([xs, ys, zs], axis=1)


def _next_roi(landmarks, w, h):
    pts = landmarks[FACE_OVAL][:, :2]
    x1, y1 = pts.min(axis=0)
    x2, y2 = pts.max(axis=0)
    ow = (x2 - x1) * w
    oh = (y2 - y1) * h
    long_edge = max(w, h)
    side = max(0.15, min(1.0, (max(ow, oh) * 1.6) / long_edge))
    return {"cx": float((x1 + x2) / 2.0), "cy": float((y1 + y2) / 2.0), "side": float(side)}


def _detect_t1(rgb):
    """T1: TFLite face_landmark + coarse ROI grid, then refine."""
    global _tracked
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
            "side": round(float(start_side), 2),
            "landmarks": current,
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
        }

    result = refine(best, best_presence, best_side)
    _tracked = _next_roi(np.array(result["landmarks"], dtype=np.float32), w, h)
    return result


# ------------------------------------------------------- T3 MediaPipe FaceMesh

# MediaPipe 0.10.18 solutions break on protobuf>=5 in this venv (descriptor
# .label) and also try to import tensorflow. We load a compat protobuf 4.25.3
# from a side directory and block TF import so solutions.face_mesh works.
_COMPAT_PB = os.path.join(BASE_DIR, "ml_backend", "_compat_pb425")

_mp_lock = threading.Lock()
_mp_mesh = None
_mp_error = None


def _load_mediapipe_face_mesh():
    global _mp_mesh, _mp_error
    if _mp_mesh is not None:
        return _mp_mesh
    if _mp_error is not None:
        raise RuntimeError(_mp_error)
    try:
        import sys
        import types

        # Block tensorflow before mediapipe imports it (TF conflicts with the
        # compat protobuf in this environment and is not needed for FaceMesh).
        for mod in ("tensorflow", "tensorflow.python", "tensorflow.python.framework"):
            if mod not in sys.modules:
                sys.modules[mod] = types.ModuleType(mod)
        if _COMPAT_PB not in sys.path and os.path.isdir(_COMPAT_PB):
            sys.path.insert(0, _COMPAT_PB)

        import mediapipe as mp

        _mp_mesh = mp.solutions.face_mesh.FaceMesh(
            static_image_mode=False,
            max_num_faces=1,
            refine_landmarks=False,
            min_detection_confidence=0.5,
            min_tracking_confidence=0.5,
        )
        return _mp_mesh
    except Exception as exc:
        _mp_error = str(exc)
        raise


def _detect_t3(rgb):
    """T3: MediaPipe FaceMesh (mp.solutions.face_mesh) landmark detection.

    This is a different detector/model pipeline from T1 (face_landmark.tflite
    driven by our own ROI search). We return the same 468 normalized points.
    """
    rgb_uint8, _rgb_float = rgb
    mesh = _load_mediapipe_face_mesh()
    with _mp_lock:
        result = mesh.process(rgb_uint8)
    if not result.multi_face_landmarks:
        return {"face": False, "presence": 0.0, "runs": 1}
    lm = result.multi_face_landmarks[0].landmark
    landmarks = np.array(
        [[float(p.x), float(p.y), float(getattr(p, "z", 0.0))] for p in lm[:NUM_LANDMARKS]],
        dtype=np.float32,
    )
    return {
        "face": True,
        # solutions API does not expose a scalar presence score like T1; use a
        # neutral positive confidence so fusion can still prefer T1 on ties.
        "presence": 1.0,
        "runs": 1,
        "landmarks": landmarks,
    }


# --------------------------------------------------------- 3DMM-lite shape

_MEAN_SHAPE = None  # Nx3 normalized (face box space)


def _load_mean_shape():
    global _MEAN_SHAPE
    if _MEAN_SHAPE is not None:
        return _MEAN_SHAPE
    path = os.path.join(BASE_DIR, "ml_backend", "priv", "scripts", "face_mean_shape.json")
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        arr = np.array(data, dtype=np.float32)
        if arr.shape == (NUM_LANDMARKS, 3):
            _MEAN_SHAPE = arr
            return _MEAN_SHAPE
    except Exception:
        pass
    return None


def _shape3dmm(landmarks):
    """Describe face as mean-shape + deviation (3DMM-lite).

    Returns simple linear params: scale/translation aligning the stored mean to
    this face, and a deviation summary (mean abs residual in normalized units).
    """
    mean = _load_mean_shape()
    if mean is None:
        return None
    pts = np.asarray(landmarks, dtype=np.float32)
    if pts.shape[0] != mean.shape[0]:
        return None
    # normalize detected face into its own box (same space as mean)
    xy = pts[:, :2]
    minxy = xy.min(axis=0)
    maxxy = xy.max(axis=0)
    size = np.maximum(maxxy - minxy, 1e-5)
    norm = (xy - minxy) / size
    mean_xy = mean[:, :2]
    # linear fit: norm ~= s * mean_xy + t  (least squares, uniform scale)
    mean_c = mean_xy - mean_xy.mean(axis=0)
    norm_c = norm - norm.mean(axis=0)
    denom = float(np.sum(mean_c * mean_c)) or 1.0
    s = float(np.sum(mean_c * norm_c) / denom)
    t = (norm.mean(axis=0) - s * mean_xy.mean(axis=0)).tolist()
    pred = s * mean_xy + np.array(t, dtype=np.float32)
    resid = norm - pred
    dev = float(np.mean(np.linalg.norm(resid, axis=1)))
    # per-region deviation gives a compact "how different" signal
    return {
        "scale": round(s, 4),
        "tx": round(float(t[0]), 4),
        "ty": round(float(t[1]), 4),
        "deviation": round(dev, 5),
    }

def _timed(fn, arg):
    t0 = time.time()
    try:
        result = fn(arg)
    except Exception as exc:
        return {
            "face": False,
            "presence": 0.0,
            "runs": 0,
            "ms": int((time.time() - t0) * 1000),
            "error": str(exc),
        }
    result["ms"] = int((time.time() - t0) * 1000)
    return result


def _summary(source):
    if not source:
        return None
    keys = ("face", "presence", "runs", "ms", "side", "error")
    return {k: source[k] for k in keys if source.get(k) is not None}


def _crop_face(rgb_uint8, landmarks, margin=0.18):
    """Crop face pixels by landmark bounding box (with margin) and oval mask."""
    h, w = rgb_uint8.shape[:2]
    pts = np.asarray(landmarks, dtype=np.float32)
    if pts.shape[0] == 0:
        return None
    xy = pts[:, :2]
    x1, y1 = xy.min(axis=0)
    x2, y2 = xy.max(axis=0)
    bw = max(1.0, float((x2 - x1) * w))
    bh = max(1.0, float((y2 - y1) * h))
    mx = bw * margin
    my = bh * margin
    ix1 = int(max(0, np.floor(x1 * w - mx)))
    iy1 = int(max(0, np.floor(y1 * h - my)))
    ix2 = int(min(w, np.ceil(x2 * w + mx)))
    iy2 = int(min(h, np.ceil(y2 * h + my)))
    if ix2 - ix1 < 20 or iy2 - iy1 < 20:
        return None
    crop = rgb_uint8[iy1:iy2, ix1:ix2].copy()
    yy, xx = np.ogrid[: crop.shape[0], : crop.shape[1]]
    cy = crop.shape[0] / 2.0
    cx = crop.shape[1] / 2.0
    ry = crop.shape[0] * 0.52
    rx = crop.shape[1] * 0.45
    mask = (((xx - cx) / max(rx, 1.0)) ** 2 + ((yy - cy) / max(ry, 1.0)) ** 2) <= 1.0
    out = crop.copy()
    out[~mask] = 0
    return out, (ix1, iy1, ix2, iy2)


def _fuse(sources, w, h):
    t1 = sources.get("t1")
    t3 = sources.get("t3")
    t1_face = bool(t1 and t1.get("face") and t1.get("landmarks") is not None)
    t3_face = bool(t3 and t3.get("face") and t3.get("landmarks") is not None)

    summary = {"t1": _summary(t1), "t3": _summary(t3)}
    summary = {k: v for k, v in summary.items() if v is not None}

    if not t1_face and not t3_face:
        presence = max(
            [float(s.get("presence", 0.0)) for s in sources.values()] or [0.0]
        )
        runs = sum(int(s.get("runs", 0)) for s in sources.values())
        return {
            "face": False,
            "presence": round(presence, 2),
            "runs": runs,
            "size": [w, h],
            "sources": summary,
            "fusion": {"method": "none", "distance": -1, "sources": 0},
        }

    if t1_face and not t3_face:
        landmarks = np.asarray(t1["landmarks"], dtype=np.float32)
        presence = float(t1["presence"])
        runs = int(t1.get("runs", 0))
        side = t1.get("side")
        method = "t1"
        distance = -1.0
        used = 1
    elif t3_face and not t1_face:
        landmarks = np.asarray(t3["landmarks"], dtype=np.float32)
        presence = float(t3["presence"])
        runs = int(t3.get("runs", 0))
        side = None
        method = "t3"
        distance = -1.0
        used = 1
    else:
        a = np.asarray(t1["landmarks"], dtype=np.float32)
        b = np.asarray(t3["landmarks"], dtype=np.float32)
        distance = float(np.mean(np.linalg.norm(a - b, axis=1)))
        if distance <= AGREE_DISTANCE:
            weight_t1 = 0.6 if float(t1["presence"]) >= 5.0 else 0.5
            landmarks = a * weight_t1 + b * (1.0 - weight_t1)
            method = "average"
            used = 2
        elif float(t1["presence"]) >= PRESENCE_MIN:
            landmarks = a
            method = "t1"
            used = 1
        else:
            landmarks = b
            method = "t3"
            used = 1
        presence = max(float(t1["presence"]), 1.0 if t3_face else 0.0)
        runs = int(t1.get("runs", 0)) + int(t3.get("runs", 0))
        side = t1.get("side")

    result = {
        "face": True,
        "presence": round(presence, 2),
        "runs": runs,
        "size": [w, h],
        "side": side,
        "landmarks": [
            [round(float(x), 5), round(float(y), 5), round(float(z), 5)]
            for x, y, z in landmarks
        ],
        "sources": summary,
        "fusion": {
            "method": method,
            "distance": round(distance, 4),
            "sources": used,
        },
    }
    shape = _shape3dmm(landmarks)
    if shape is not None:
        result["shape3dmm"] = shape
    return result


def detect_jpeg(jpeg_bytes, mode="all"):
    """Detect landmarks in JPEG bytes.

    mode: "all" = T1 + T3 in parallel (default)
          "t1"  = TFLite + ROI only
          "t3"  = MediaPipe Tasks only
    """
    img = Image.open(io.BytesIO(jpeg_bytes))
    img = ImageOps.exif_transpose(img).convert("RGB")
    rgb_uint8 = np.asarray(img, dtype=np.uint8)
    h, w = rgb_uint8.shape[:2]
    rgb_float = rgb_uint8.astype(np.float32) / 255.0

    sources = {}
    if mode in ("all", "t1"):
        f1 = _executor.submit(_timed, _detect_t1, rgb_float)
    else:
        f1 = None
    if mode in ("all", "t3"):
        f3 = _executor.submit(_timed, _detect_t3, (rgb_uint8, rgb_float))
    else:
        f3 = None

    if f1 is not None:
        sources["t1"] = f1.result()
    if f3 is not None:
        sources["t3"] = f3.result()

    result = _fuse(sources, w, h)

    # Save face-only pixels (masked crop) for skin exam/makeup pipelines.
    if result.get("face") and result.get("landmarks"):
        try:
            crop = _crop_face(rgb_uint8, result["landmarks"])
            if crop is not None:
                face_img, box = crop
                out_dir = os.path.join(BASE_DIR, "local-artifacts")
                os.makedirs(out_dir, exist_ok=True)
                out_path = os.path.join(out_dir, "face_crop.jpg")
                Image.fromarray(face_img).save(out_path, format="JPEG", quality=90)
                result["face_crop"] = {
                    "path": out_path,
                    "box": [int(v) for v in box],
                    "size": [int(face_img.shape[1]), int(face_img.shape[0])],
                }
        except Exception:
            pass

    return result


if __name__ == "__main__":
    import sys

    path = sys.argv[1] if len(sys.argv) > 1 else os.path.join(BASE_DIR, "local-artifacts", "face.jpg")
    with open(path, "rb") as f:
        data = f.read()
    t0 = time.time()
    result = detect_jpeg(data)
    print(f"{time.time() - t0:.2f}s", "face" if result["face"] else "no face",
          "presence", result["presence"], "runs", result["runs"],
          "fusion", result.get("fusion"))
    print("sources", result.get("sources"))
    if result["face"]:
        xs = [p[0] for p in result["landmarks"]]
        ys = [p[1] for p in result["landmarks"]]
        print("x", round(min(xs), 3), round(max(xs), 3), "y", round(min(ys), 3), round(max(ys), 3))
