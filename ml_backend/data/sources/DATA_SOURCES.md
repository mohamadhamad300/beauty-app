# Data sources for Glow (skin exam + AR makeup)

All sources below were found via web search and verified on 2026-12-12.
Licenses matter: do not ship commercial product trained on academic-only data
without permission.

## 1. ACNE04 — acne lesion dataset (faces, bounding boxes)

- Original paper/repo: https://github.com/xpwu95/LDL (Wu et al., ICCV 2019,
  "Joint Acne Image Grading and Counting via Label Distribution Learning")
- Download (Google Drive): https://drive.google.com/drive/folders/18yJcHXhzOv7H89t-Lda6phheAicLqMuZ
- Baidu mirror: https://pan.baidu.com/s/15JQlymnhnEmEt8Q5zpJQDw (password: fbrm)
- Classes match this app's types exactly: blackhead, whitehead, papule,
  pustule, nodule, cyst — with bounding-box annotations per lesion.
- License: **free for academic usage; for other purposes contact the author**
  (xpwu95@163.com). Dev/test use OK; commercial release needs permission or
  a different dataset (see Ultralytics acne-merged below).

## 2. Pre-trained YOLOv5 acne detector (trained on ACNE-04)

- Repo: https://github.com/changchuntzu0618/Acne-detection-yolov5
- Weights: `best.pt` in repo root (downloaded locally to
  `ml_backend/models/acne_yolov5_best.pt`), mAP@0.5 = 38.5 reported.
- Use: convert to TFLite/ONNX (Ultralytics export) and run on-device with
  react-native-fast-tflite to get REAL lesion boxes (replaces random markers).
- License: no LICENSE file in repo — treat as reference/test only until
  clarified with author. Same ACNE-04 academic constraint applies.

## 3. Ultralytics platform acne dataset

- https://platform.ultralytics.com/th-hng-phm/datasets/acne-merged-yolov8
- Close-up facial acne photos labeled for object detection; classes:
  blackheads, cysts, nodules, papules, pustules, whiteheads.
- Candidate alternative if ACNE-04 permission is unavailable.

## 4. HAM10000 / ISIC — pigmented lesion (dermoscopy) dataset

- https://dataverse.harvard.edu/dataset.xhtml?persistentId=doi:10.7910/DVN/DBW86T
- 10,015 dermatoscopic images, 7 diagnostic classes.
- License: **CC BY-NC 4.0 (non-commercial)** and images are dermatoscope
  close-ups, NOT phone selfies — only useful for a future research
  pigmentation-lesion classifier, not for this app's face scan.

## 5. AR makeup references

- MediaPipe Face Landmarker (Google, Apache-2.0 model already in project):
  `ml_backend/priv/scripts/face_landmarker.task` +
  `assets/models/face_landmark.tflite`. Source of the 468/478 landmarks.
- Jayanths9/Virtual_Makeup (no LICENSE file — reference only, do not copy
  code commercially): MediaPipe + OpenCV makeup, LAB-space blending,
  shade adaptation to measured skin tone/light, `presets.json` looks.
  Presets data mirrored locally to
  `ml_backend/data/sources/virtual_makeup_presets.json` for reference.
- BarakBurger/cmein-makeup (MIT): skin-tone sampling (10 tones from
  forehead/cheeks/brows), natural lip colour reading, 17 ready-made looks,
  shade lists (SKIN_TONES/LIP_SHADES/EYE_SHADES/BLUSH_SHADES/...).
  Pattern to replace our random skin-tone generation: sample real pixels.
- ehsanwwe/OpenMakeupSDK (MIT): MediaPipe+WebGL foundation/lipstick/blush/
  eyeliner/mascara/eyeshadow reference implementation.
- FFHQ-Makeup (Hugging Face cyberagent/FFHQ-Makeup): 90K synthetic paired
  bare-makeup images — only relevant if training a makeup-transfer model.

## 6. Curated index

- https://github.com/sfu-mial/awesome-skin-image-analysis-datasets (MIT list
  of skin datasets, incl. ACNE04, Fitzpatrick17k, DDI, DermX...)

## Integration plan (replaces current random/mock generation)

1. Skin exam: YOLO acne detector (TFLite) -> real boxes/types/counts ->
   markers drawn at detected positions; severity from real counts/types.
2. Skin tone/type: sample pixels from forehead/cheeks (cmein-makeup method)
   instead of random palette picks.
3. AR makeup: landmark-group masks (lips/eyes/brows/cheeks/face oval) with
   LAB blending + presets looks (Virtual_Makeup technique, MIT alternatives
   preferred for code), applied in ar_makeup.py (server) and on-device.
