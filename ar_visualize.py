"""Draw the detected face landmarks (468 points + MediaPipe tessellation
mesh + region outlines) on an image so the algorithm can be verified visually
on the computer, without a phone.

Usage: python ar_visualize.py [input.jpg] [output.png]
"""

import io
import os
import sys

from PIL import Image, ImageDraw, ImageOps

import ar_detect

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
CONNECTIONS_PATH = os.path.join(
    BASE_DIR, "ml_backend", "ml_venv", "Lib", "site-packages",
    "mediapipe", "python", "solutions", "face_mesh_connections.py",
)

NOSE_HULL = [
    168, 6, 197, 195, 5, 4, 1, 2, 98, 129, 49, 48, 64, 115, 220, 45,
    275, 440, 344, 278, 439, 279, 294, 327, 358, 326,
]
NOSE_SIDE_L = [168, 6, 197, 195, 5, 4]
NOSE_SIDE_R = [168, 2, 326, 327, 294, 278]
BLUSH_L = [50, 117, 118, 119, 120, 121, 123]
BLUSH_R = [280, 425, 426, 427, 428, 429, 430]

_connections_cache = None


def load_connections():
    """Execute MediaPipe's connections file with a tiny set-like shim."""
    if not os.path.exists(CONNECTIONS_PATH):
        return {}

    class _Set(list):
        def union(self, *others):
            out = _Set(self)
            for other in others:
                out.extend(other)
            return out

    ns = {"frozenset": _Set}
    with open(CONNECTIONS_PATH, encoding="utf-8") as f:
        exec(compile(f.read(), CONNECTIONS_PATH, "exec"), ns)
    return {k: list(v) for k, v in ns.items() if k.startswith("FACEMESH_")}


def get_connections():
    global _connections_cache
    if _connections_cache is None:
        _connections_cache = load_connections()
    return _connections_cache


def poly(draw, lm, indices, color, width=3, close=True):
    pts = [lm[i] for i in indices if i < len(lm)]
    if len(pts) > 1:
        draw.line(pts + ([pts[0]] if close else []), fill=color, width=width, joint="curve")


def edges(draw, lm, pairs, color, width=2):
    for a, b in pairs:
        if a < len(lm) and b < len(lm):
            draw.line([lm[a], lm[b]], fill=color, width=width)


def render(data, result, mesh=True, points=True, outline=True, label=True,
           pixels_only=False, backdrop=(11, 11, 11)):
    """Return a PIL RGB image with the landmark drawing over the photo.

    `data` is the original image bytes (EXIF orientation is applied),
    `result` is the dict returned by ar_detect.detect_jpeg.

    When `pixels_only` is True, only the face-oval pixels are kept and the
    rest of the frame is replaced by a flat backdrop, so the viewer shows a
    face-only pixel representation instead of the whole photo.
    """
    img = Image.open(io.BytesIO(data))
    img = ImageOps.exif_transpose(img).convert("RGB")
    w, h = img.size

    if not result.get("face"):
        draw = ImageDraw.Draw(img)
        text = f"NO FACE  presence={result.get('presence')}  runs={result.get('runs')}"
        draw.rectangle([8, 8, 14 + len(text) * 7, 36], fill=(0, 0, 0))
        draw.text((14, 15), text, fill=(255, 60, 60))
        return img

    lm = [(p[0] * w, p[1] * h) for p in result["landmarks"]]
    conns = get_connections()

    if pixels_only:
        from ar_detect import FACE_OVAL
        oval = [lm[i] for i in FACE_OVAL if i < len(lm)]
        mask = Image.new("L", (w, h), 0)
        ImageDraw.Draw(mask).polygon(oval, fill=255)
        bg = Image.new("RGB", (w, h), backdrop)
        img = Image.composite(img, bg, mask)

    # Semi-transparent mesh layer: the face as the computer sees it.
    layer = Image.new("RGBA", img.size, (0, 0, 0, 0))
    ld = ImageDraw.Draw(layer)

    if mesh:
        edges(ld, lm, conns.get("FACEMESH_TESSELATION", []), (0, 255, 150, 95), 1)

    if outline:
        for name, color in (
            ("FACEMESH_FACE_OVAL", (255, 255, 255, 230)),
            ("FACEMESH_LIPS", (255, 40, 90, 255)),
            ("FACEMESH_LEFT_EYE", (170, 90, 255, 255)),
            ("FACEMESH_RIGHT_EYE", (170, 90, 255, 255)),
            ("FACEMESH_LEFT_EYEBROW", (90, 190, 255, 230)),
            ("FACEMESH_RIGHT_EYEBROW", (90, 190, 255, 230)),
        ):
            edges(ld, lm, conns.get(name, []), color, 3)

        # Extra regions used by our makeup overlay.
        poly(ld, lm, NOSE_HULL, (0, 220, 255, 220), 2)
        poly(ld, lm, NOSE_SIDE_L, (255, 220, 0, 220), 2, close=False)
        poly(ld, lm, NOSE_SIDE_R, (255, 220, 0, 220), 2, close=False)
        poly(ld, lm, BLUSH_L, (255, 150, 190, 220), 2)
        poly(ld, lm, BLUSH_R, (255, 150, 190, 220), 2)

    if points:
        r = max(1.6, min(w, h) * 0.003)
        for x, y in lm:
            ld.ellipse([x - r, y - r, x + r, y + r], fill=(255, 255, 255, 255))
            ld.ellipse([x - r * 0.5, y - r * 0.5, x + r * 0.5, y + r * 0.5], fill=(0, 230, 90, 255))

    img = Image.alpha_composite(img.convert("RGBA"), layer).convert("RGB")

    if label and not pixels_only:
        draw = ImageDraw.Draw(img)
        text = (f"FACE  presence={result['presence']}  runs={result['runs']}  "
                f"side={result.get('side')}  {w}x{h}  468 pts")
        draw.rectangle([8, 8, 14 + len(text) * 7, 36], fill=(0, 0, 0))
        draw.text((14, 15), text, fill=(0, 255, 120))

    if pixels_only:
        xs = [p[0] for p in oval]
        ys = [p[1] for p in oval]
        mx = (max(xs) - min(xs)) * 0.08
        my = (max(ys) - min(ys)) * 0.08
        box = (
            max(0, int(min(xs) - mx)),
            max(0, int(min(ys) - my)),
            min(w, int(max(xs) + mx)),
            min(h, int(max(ys) + my)),
        )
        img = img.crop(box)

    return img


def main():
    src = sys.argv[1] if len(sys.argv) > 1 else os.path.join(BASE_DIR, "local-artifacts", "face.jpg")
    out = sys.argv[2] if len(sys.argv) > 2 else os.path.join(BASE_DIR, "local-artifacts", "face_landmarks.png")

    with open(src, "rb") as f:
        data = f.read()

    result = ar_detect.detect_jpeg(data)
    img = render(data, result)
    img.save(out)

    if result.get("face"):
        w, h = img.size
        print("face:", f"presence={result['presence']} runs={result['runs']} "
                        f"side={result.get('side')} {w}x{h} 468 pts")
    else:
        print("no face:", result)
    print("saved", out)


if __name__ == "__main__":
    main()

