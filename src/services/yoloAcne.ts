import { Platform } from 'react-native';
import RNFS from 'react-native-fs';
import { loadImage } from 'react-native-nitro-image';
import { InferenceSession, Tensor } from 'onnxruntime-react-native';
import type { LesionBox } from '../types';

/**
 * On-device acne lesion detection with YOLOv5 (single-class "acne",
 * trained on the ACNE04 dataset), converted to ONNX and run locally via
 * ONNX Runtime. No image leaves the phone for this step.
 *
 * The model emits raw rows [cx, cy, w, h, objConf, clsConf] at 640x640
 * (25200 anchors); we filter by confidence and apply NMS here.
 *
 * Honest scope: this detector localizes lesions (boxes + count). It does
 * NOT classify lesion types (the checkpoint is single-class) — type
 * distribution still comes from the cloud analysis when configured.
 */

const MODEL_ASSET = 'acne_yolov5.onnx';
const MODEL_DEST = `${RNFS.DocumentDirectoryPath}/acne_yolov5.onnx`;
const INPUT_SIZE = 640;
const CONF_THRESHOLD = 0.35;
const NMS_IOU = 0.45;

let sessionPromise: Promise<InferenceSession> | null = null;

async function ensureModelFile(): Promise<string> {
  if (await RNFS.exists(MODEL_DEST)) {
    return MODEL_DEST;
  }
  const base64 = await RNFS.readFileAssets(MODEL_ASSET, 'base64');
  await RNFS.writeFile(MODEL_DEST, base64, 'base64');
  return MODEL_DEST;
}

async function getSession(): Promise<InferenceSession> {
  if (!sessionPromise) {
    sessionPromise = (async () => {
      const path = await ensureModelFile();
      try {
        return await InferenceSession.create(path);
      } catch {
        return InferenceSession.create(`file://${path}`);
      }
    })();
  }
  return sessionPromise;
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
    const session = await getSession();
    const filePath = imageUri.startsWith('file://')
      ? imageUri.slice('file://'.length)
      : imageUri;
    const loaded = await loadImage({ filePath });
    const resized = loaded.resize(INPUT_SIZE, INPUT_SIZE);
    const raw = await resized.toRawPixelDataAsync();
    const data = new Uint8Array(raw.buffer);
    const fmt = String(raw.pixelFormat || '').toLowerCase();
    let ro = 2;
    let go = 1;
    let bo = 0;
    if (fmt === 'rgba' || fmt === 'rgb') {
      ro = 0; go = 1; bo = 2;
    } else if (fmt === 'argb') {
      ro = 1; go = 2; bo = 3;
    } else if (fmt === 'abgr') {
      ro = 3; go = 2; bo = 1;
    } else if (Platform.OS !== 'android') {
      ro = 0; go = 1; bo = 2;
    }

    const plane = INPUT_SIZE * INPUT_SIZE;
    const input = new Float32Array(3 * plane);
    for (let i = 0; i < plane; i++) {
      const src = i * 4;
      input[i] = data[src + ro] / 255;
      input[plane + i] = data[src + go] / 255;
      input[2 * plane + i] = data[src + bo] / 255;
    }

    const tensor = new Tensor('float32', input, [1, 3, INPUT_SIZE, INPUT_SIZE]);
    const results: any = await session.run({ images: tensor });
    const output = ((results as any)?.output0?.data ??
      (Object.values(results ?? {})[0] as any)?.data) as Float32Array | undefined;
    if (!output || output.length < 6) return [];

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
    console.warn('[YOLO] acne detection failed, continuing without boxes:', e);
    return [];
  }
}
