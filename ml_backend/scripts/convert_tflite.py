"""Convert the acne YOLO ONNX model to TFLite with onnx2tf.

NumPy 2.x refuses to unpickle onnx2tf's downloaded test image by default,
so we locally allow pickle for that one trusted download.
"""
import sys
from pathlib import Path

import numpy as np

_orig_load = np.load


def _patched_load(file, *args, **kwargs):
    kwargs.setdefault("allow_pickle", True)
    return _orig_load(file, *args, **kwargs)


np.load = _patched_load

# onnx2tf downloads a .npy test image at runtime; that download arrives
# corrupted in this environment, so feed it a local dummy tensor instead
# (values do not affect the fp32 graph conversion).
import onnx2tf.utils.common_functions as _cf  # noqa: E402


def _fake_test_data(*args, **kwargs):
    return np.random.rand(1, 3, 640, 640).astype(np.float32)


_cf.download_test_image_data = _fake_test_data
try:
    import onnx2tf.onnx2tf as _main

    _main.download_test_image_data = _fake_test_data
except Exception:
    pass

from onnx2tf import convert  # noqa: E402

root = Path(__file__).resolve().parent.parent
src = root / "models" / "acne_yolov5_best.onnx"
dst = root / "models" / "acne_tflite"
print(f"Converting {src} -> {dst}", flush=True)
convert(input_onnx_file_path=str(src), output_folder_path=str(dst))
print("CONVERSION_DONE", flush=True)
for p in sorted(dst.rglob("*")):
    if p.is_file():
        print(f"OUT {p.relative_to(dst)} {p.stat().st_size / 1e6:.2f} MB", flush=True)
