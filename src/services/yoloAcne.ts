import { Platform } from 'react-native';
import RNFS from 'react-native-fs';
import { loadImage } from 'react-native-nitro-image';
import { loadTensorflowModel, type TfliteModel } from 'react-native-fast-tflite';
import type { LesionBox } from '../types';

/**
 * On-device acne lesion detection with YOLOv5 (single-class "acne",
 * trained on the ACNE04 dataset). The model is a TFLite (float16) run
 * locally via react-native-fast-tflite. No image leaves the phone.
 *
 * Output rows: [cx, cy, w, h, objConf, clsConf] at 640x640 (25200 anchors).
 * We filter by confidence and apply NMS here.
 *
 * Honest scope: localizes lesions (boxes + count). It does NOT classify
 * lesion subtypes (single-class checkpoint) — subtype distribution still
 * comes from the cloud analysis when configured.
 */

const MODEL_ASSET = 'acne_yolov5.tflite';
const MODEL_DEST = `${RNFS.DocumentDirectoryPath}/acne_yolov5.tflite`;
const INPUT_SIZE = 640;
const CONF_THRESHOLD = 0.35;
const NMS_IOU = 0.45;

let modelPromise: Promise<TfliteModel> | null = null;

async function ensureModelFile(): Promise<string> {
  // Copy the bundled Android asset to a real file path once so fast-tflite
  // can load it via file:// URL (works regardless of Metro bundling).
  if (await RNFS.exists(MODEL_DEST)) {
    return MODEL_DEST;
  }
  const base64 = await RNFS.readFileAssets(MODEL_ASSET, 'base64');
  await RNFS.writeFile(MODEL_DEST, base64, 'base64');
  return MODEL_DEST;
}

async function getModel(): Promise<TfliteModel> {
  if (!modelPromise) {
    modelPromise = (async () => {
      const path = await ensureModelFile();
      return loadTensorflowModel({ url: `file://${path}` }, []);
    })();
  }
  return modelPromise;
}

interface RawBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  confidence: number;
}

function iou(a: RawBox, b: RawBox): number {
  const x1 = Math.max(a.x1, b.x1);
  const y1 = Math.max(a.y1, b.y1);
  const x2 = Math.min(a.x2, b.x2);
  const y2 = Math.min(a.y2, b.y2);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const areaA = Math.max(0, a.x2 - a.x1) * Math.max(0, a.y2 - a.y1);
  const areaB = Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1);
  const union = areaA + areaB - inter;
  return union > 0 ? inter / union : 0;
}

function nms(boxes: RawBox[]): RawBox[] {
  const sorted = [...boxes].sort((a, b) => b.confidence - a.confidence);
  const kept: RawBox[] = [];
  for (const box of sorted) {
    if (kept.every((k) => iou(k, box) <= NMS_IOU)) {
      kept.push(box);
    }
  }
  return kept;
}

export async function detectAcneLesions(imageUri: string): Promise<LesionBox[]> {
  try {
    const model = await getModel();
    const filePath = imageUri.startsWith('file://')
      ? imageUri.slice('file://'.length)
      : imageUri;
    const loaded = await loadImage({ filePath });
    const resized = loaded.resize(INPUT_SIZE, INPUT_SIZE);
    const raw = await resized.toRawPixelDataAsync();
    const data = new Uint8Array(raw.buffer);
    const fmt = String(raw.pixelFormat || '').toLowerCase();
    // nitro-image on Android reports BGRA; iOS reports RGBA.
    let ro = 2;
    let go = 1;
    let bo = 0;
    if (fmt === 'rgba' || fmt === 'rgb') {
      ro = 0;
      go = 1;
      bo = 2;
    } else if (fmt === 'argb') {
      ro = 1;
      go = 2;
      bo = 3;
    } else if (fmt === 'abgr') {
      ro = 3;
      go = 2;
      bo = 1;
    } else if (Platform.OS !== 'android') {
      ro = 0;
      go = 1;
      bo = 2;
    }

    // NHWC float32 [1,640,640,3], normalized 0-1 (matches TFLite input).
    const plane = INPUT_SIZE * INPUT_SIZE;
    const input = new Float32Array(plane * 3);
    for (let i = 0; i < plane; i++) {
      const src = i * 4;
      const dst = i * 3;
      input[dst] = data[src + ro] / 255;
      input[dst + 1] = data[src + go] / 255;
      input[dst + 2] = data[src + bo] / 255;
    }

    const outputs = await model.run([input.buffer as ArrayBuffer]);
    const outBuf = outputs?.[0];
    if (!outBuf) return [];
    const output = new Float32Array(outBuf);

    const candidates: RawBox[] = [];
    const rows = Math.floor(output.length / 6);
    for (let i = 0; i < rows; i++) {
      const base = i * 6;
      const confidence = output[base + 4] * output[base + 5];
      if (confidence < CONF_THRESHOLD) continue;
      const cx = output[base];
      const cy = output[base + 1];
      const w = output[base + 2];
      const h = output[base + 3];
      candidates.push({
        x1: Math.max(0, Math.min(1, (cx - w / 2) / INPUT_SIZE)),
        y1: Math.max(0, Math.min(1, (cy - h / 2) / INPUT_SIZE)),
        x2: Math.max(0, Math.min(1, (cx + w / 2) / INPUT_SIZE)),
        y2: Math.max(0, Math.min(1, (cy + h / 2) / INPUT_SIZE)),
        confidence,
      });
    }

    return nms(candidates).map((b) => ({
      x: b.x1,
      y: b.y1,
      w: Math.max(0, b.x2 - b.x1),
      h: Math.max(0, b.y2 - b.y1),
      confidence: Math.round(b.confidence * 100) / 100,
    }));
  } catch (e) {
    console.warn('[YOLO] acne detection unavailable, continuing without boxes:', e);
    return [];
  }
}
