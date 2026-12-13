import sys
import struct
import json
import signal

running = True

def handle_signal(sig, frame):
    global running
    running = False

signal.signal(signal.SIGTERM, handle_signal)

import cv2
import numpy as np
import mediapipe as mp
from mediapipe.tasks import python
from mediapipe.tasks.python import vision

model_path = None

for candidate in [
    "face_landmarker.task",
    __file__.rsplit("/", 1)[0] + "/face_landmarker.task",
    __file__.rsplit("\\", 1)[0] + "\\face_landmarker.task",
]:
    import os
    if os.path.exists(candidate):
        model_path = candidate
        break

if model_path is None:
    raise RuntimeError("face_landmarker.task not found")

options = vision.FaceLandmarkerOptions(
    base_options=python.BaseOptions(model_asset_path=model_path),
    running_mode=vision.RunningMode.IMAGE,
    output_face_blendshapes=False,
    output_facial_transformation_matrixes=False,
    num_faces=1,
)
landmarker = vision.FaceLandmarker.create_from_options(options)

LEFT_EYE_IDS = [33, 133, 155, 154, 153, 145, 144, 163, 7, 173, 157, 158, 159, 160, 161, 246]
RIGHT_EYE_IDS = [362, 263, 387, 386, 385, 373, 374, 380, 381, 382, 383, 384, 385, 386, 466, 388]
LIPS_INNER = [78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308, 324, 318, 402, 317, 14, 87, 178, 88, 95]
LIPS_OUTER = [61, 146, 91, 181, 184, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185]
FACE_OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109, 10]

# Nose region (bridge + tip + alae) and the two side lines used for shading.
NOSE_HULL = [168, 6, 197, 195, 5, 4, 1, 2, 98, 129, 49, 48, 64, 115, 220, 45,
             275, 440, 344, 278, 439, 279, 294, 327, 358, 326]
NOSE_SIDE_L = [168, 6, 197, 195, 5, 4]
NOSE_SIDE_R = [168, 2, 326, 327, 294, 278]

# Selectable makeup regions. Default = everything (previous behaviour).
REGIONS_ALL = ["lips", "eyes", "nose", "face", "blush", "landmarks"]

def get_pts(landmarks, w, h, indices):
    return [(int(landmarks[i].x * w), int(landmarks[i].y * h)) for i in indices if i < len(landmarks)]

LANDMARK_COLOR = (0, 255, 0)
EYE_OUTLINE_COLOR = (255, 255, 0)
LIP_OUTLINE_COLOR = (0, 200, 255)

def draw_contour(img, pts, color, thickness=2):
    if len(pts) < 2:
        return
    pts_arr = np.array(pts, dtype=np.int32)
    hull = cv2.convexHull(pts_arr)
    cv2.polylines(img, [hull], isClosed=True, color=color, thickness=thickness)

def draw_makeup(img, face_landmarks, regions=None):
    regions = set(regions or REGIONS_ALL)
    h, w, _ = img.shape
    overlay = img.copy()
    detection = img.copy()

    if "lips" in regions:
        pts = get_pts(face_landmarks, w, h, LIPS_OUTER + LIPS_INNER)
        if pts:
            cv2.fillConvexPoly(overlay, cv2.convexHull(np.array(pts)), (60, 60, 220))

    if "eyes" in regions:
        for indices in (LEFT_EYE_IDS, RIGHT_EYE_IDS):
            pts = get_pts(face_landmarks, w, h, indices)
            if pts:
                cv2.fillConvexPoly(overlay, cv2.convexHull(np.array(pts)), (180, 100, 200))

    if "face" in regions:
        all_pts = [(int(lm.x * w), int(lm.y * h)) for lm in face_landmarks]
        if all_pts:
            face_mask = np.zeros((h, w), dtype=np.uint8)
            cv2.fillConvexPoly(face_mask, cv2.convexHull(np.array(all_pts)), 255)

            lips_mask = np.zeros((h, w), dtype=np.uint8)
            lips_pts = get_pts(face_landmarks, w, h, LIPS_OUTER + LIPS_INNER)
            if lips_pts:
                cv2.fillConvexPoly(lips_mask, cv2.convexHull(np.array(lips_pts)), 255)

            foundation_mask = cv2.subtract(face_mask, lips_mask)
            overlay[np.where(foundation_mask > 0)] = (220, 180, 160)

    result = cv2.addWeighted(overlay, 0.45, img, 0.55, 0)

    if "nose" in regions:
        pts = get_pts(face_landmarks, w, h, NOSE_HULL)
        if pts:
            m = np.zeros((h, w, 3), dtype=np.uint8)
            cv2.fillConvexPoly(m, cv2.convexHull(np.array(pts)), (235, 228, 255))
            result = cv2.addWeighted(result, 1.0, m, 0.18, 0)
        for side in (NOSE_SIDE_L, NOSE_SIDE_R):
            pts = get_pts(face_landmarks, w, h, side)
            if len(pts) > 1:
                cv2.polylines(result, [np.array(pts, dtype=np.int32)], False, (120, 90, 70), 2)

    if "blush" in regions:
        for indices in ([50, 117, 118, 119, 120, 121, 123, 50], [280, 425, 426, 427, 428, 429, 430, 280]):
            pts = get_pts(face_landmarks, w, h, indices)
            if pts:
                m = np.zeros((h, w, 3), dtype=np.uint8)
                cv2.fillConvexPoly(m, cv2.convexHull(np.array(pts)), (200, 140, 180))
                result = cv2.addWeighted(result, 1.0, m, 0.25, 0)

    if "landmarks" in regions:
        for name, indices, color, label in [
            ("left_eye", LEFT_EYE_IDS, EYE_OUTLINE_COLOR, "L-EYE"),
            ("right_eye", RIGHT_EYE_IDS, EYE_OUTLINE_COLOR, "R-EYE"),
            ("lips", LIPS_OUTER, LIP_OUTLINE_COLOR, "LIPS"),
        ]:
            pts = get_pts(face_landmarks, w, h, indices)
            if pts:
                draw_contour(detection, pts, color, 2)
                cx = int(np.mean([p[0] for p in pts]))
                cy = int(np.mean([p[1] for p in pts]))
                cv2.putText(detection, label, (cx - 20, cy - 10),
                            cv2.FONT_HERSHEY_SIMPLEX, 0.5, color, 2)

        for lm in face_landmarks:
            x, y = int(lm.x * w), int(lm.y * h)
            cv2.circle(detection, (x, y), 1, LANDMARK_COLOR, -1)

        result = cv2.addWeighted(result, 0.7, detection, 0.3, 0)

    return result

def process_frame(jpeg_bytes, regions=None):
    np_arr = np.frombuffer(jpeg_bytes, np.uint8)
    img = cv2.imdecode(np_arr, cv2.IMREAD_COLOR)
    if img is None:
        return jpeg_bytes

    rgb = cv2.cvtColor(img, cv2.COLOR_BGR2RGB)
    mp_image = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)
    result = landmarker.detect(mp_image)

    if result and result.face_landmarks:
        result_img = draw_makeup(img, result.face_landmarks[0], regions)
    else:
        result_img = img

    ret, buf = cv2.imencode('.jpg', result_img, [cv2.IMWRITE_JPEG_QUALITY, 80])
    if not ret:
        return jpeg_bytes
    return buf.tobytes()

def main():
    regions = None
    while running:
        size_bytes = sys.stdin.buffer.read(4)
        if not size_bytes or len(size_bytes) < 4:
            break
        size = struct.unpack('>I', size_bytes)[0]
        payload = sys.stdin.buffer.read(size)
        if len(payload) < size:
            break

        # A JSON packet updates the selected makeup regions; a JPEG packet is a frame.
        if payload[:1] == b'{':
            try:
                regions = json.loads(payload).get("regions", regions)
            except ValueError:
                pass
            continue

        result = process_frame(payload, regions)

        sys.stdout.buffer.write(struct.pack('>I', len(result)))
        sys.stdout.buffer.write(result)
        sys.stdout.buffer.flush()

if __name__ == '__main__':
    main()
