/**
 * On-device face landmarks (MediaPipe face_landmark.tflite, 192x192)
 * running through react-native-fast-tflite. No image leaves the phone.
 *
 * Strategy: the landmark model only needs a rough square ROI around the
 * face. We do a coarse grid search on the first frame, then refine by
 * re-cropping around the detected face oval and keep the last ROI for
 * tracking on subsequent frames (2 inferences instead of 18).
 */
import RNFS from 'react-native-fs';
import { loadTensorflowModel, type TfliteModel } from 'react-native-fast-tflite';
import { coarseRois, nextRoi, type Pt, type Roi } from './face/landmarks';

const MODEL_ASSET = 'face_landmark.tflite';
const MODEL_DEST = `${RNFS.DocumentDirectoryPath}/face_landmark.tflite`;
const INPUT = 192;
const NUM_LANDMARKS = 468;
/** Presence is a raw logit; the true face scores well above this. */
const PRESENCE_MIN = 3;

export interface RawImage {
  /** Packed 4-byte pixels (BGRA on Android, RGBA on iOS). */
  data: Uint8Array;
  width: number;
  height: number;
  pixelFormat?: string;
}

export interface FaceLandmarks {
  landmarks: Pt[];
  presence: number;
}

let modelPromise: Promise<TfliteModel> | null = null;
let tracked: Roi | null = null;

async function getModel(): Promise<TfliteModel> {
  if (!modelPromise) {
    modelPromise = (async () => {
      if (!(await RNFS.exists(MODEL_DEST))) {
        const base64 = await RNFS.readFileAssets(MODEL_ASSET, 'base64');
        await RNFS.writeFile(MODEL_DEST, base64, 'base64');
      }
      return loadTensorflowModel({ url: `file://${MODEL_DEST}` }, []);
    })();
  }
  return modelPromise;
}

function channelOffsets(fmt: string): { r: number; g: number; b: number } {
  if (fmt === 'rgba' || fmt === 'rgb') return { r: 0, g: 1, b: 2 };
  if (fmt === 'argb') return { r: 1, g: 2, b: 3 };
  if (fmt === 'abgr') return { r: 3, g: 2, b: 1 };
  return { r: 2, g: 1, b: 0 }; // bgra (Android default)
}

function buildInput(raw: RawImage, roi: Roi): Float32Array {
  const long = Math.max(raw.width, raw.height);
  const sidePx = Math.max(32, roi.side * long);
  const x1 = roi.cx * raw.width - sidePx / 2;
  const y1 = roi.cy * raw.height - sidePx / 2;
  const { r: ro, g: go, b: bo } = channelOffsets(String(raw.pixelFormat || '').toLowerCase());
  const out = new Float32Array(INPUT * INPUT * 3);
  const step = sidePx / INPUT;
  for (let oy = 0; oy < INPUT; oy++) {
    const sy = y1 + (oy + 0.5) * step - 0.5;
    for (let ox = 0; ox < INPUT; ox++) {
      const sx = x1 + (ox + 0.5) * step - 0.5;
      const dst = (oy * INPUT + ox) * 3;
      if (sx < 0 || sy < 0 || sx >= raw.width - 1 || sy >= raw.height - 1) {
        // zero padding outside the image (matches training preprocessing)
        continue;
      }
      const ix = Math.floor(sx);
      const iy = Math.floor(sy);
      const fx = sx - ix;
      const fy = sy - iy;
      const i00 = (iy * raw.width + ix) * 4;
      const i10 = i00 + 4;
      const i01 = i00 + raw.width * 4;
      const i11 = i01 + 4;
      for (let c = 0; c < 3; c++) {
        const off = c === 0 ? ro : c === 1 ? go : bo;
        const top = raw.data[i00 + off] * (1 - fx) + raw.data[i10 + off] * fx;
        const bot = raw.data[i01 + off] * (1 - fx) + raw.data[i11 + off] * fx;
        out[dst + c] = (top * (1 - fy) + bot * fy) / 255;
      }
    }
  }
  return out;
}

async function runRoi(model: TfliteModel, raw: RawImage, roi: Roi): Promise<FaceLandmarks | null> {
  const input = buildInput(raw, roi);
  const outputs = await model.run([input.buffer as ArrayBuffer]);
  let lm: Float32Array | null = null;
  let presence = 0;
  for (const o of outputs) {
    const arr = new Float32Array(o);
    if (arr.length === NUM_LANDMARKS * 3) lm = arr;
    else if (arr.length === 1) presence = arr[0];
  }
  if (!lm) return null;

  const long = Math.max(raw.width, raw.height);
  const sidePx = Math.max(32, roi.side * long);
  const x1 = roi.cx * raw.width - sidePx / 2;
  const y1 = roi.cy * raw.height - sidePx / 2;
  const landmarks: Pt[] = [];
  for (let i = 0; i < NUM_LANDMARKS; i++) {
    // Model outputs are in pixels of the 192x192 input.
    landmarks.push({
      x: (x1 + (lm[i * 3] / INPUT) * sidePx) / raw.width,
      y: (y1 + (lm[i * 3 + 1] / INPUT) * sidePx) / raw.height,
    });
  }
  return { landmarks, presence };
}

async function refine(model: TfliteModel, raw: RawImage, start: FaceLandmarks): Promise<FaceLandmarks | null> {
  let cur = start;
  for (let i = 0; i < 2; i++) {
    const roi = nextRoi(cur.landmarks, raw.width, raw.height);
    const r = await runRoi(model, raw, roi);
    if (!r || r.presence < PRESENCE_MIN) break;
    cur = r;
  }
  return cur;
}

/** Detect face landmarks in a raw RGBA/BGRA image. Returns null when no face. */
export async function detectFace(raw: RawImage): Promise<FaceLandmarks | null> {
  const model = await getModel();

  if (tracked) {
    const r = await runRoi(model, raw, tracked);
    if (r && r.presence >= PRESENCE_MIN) {
      const refined = await refine(model, raw, r);
      if (refined) {
        tracked = nextRoi(refined.landmarks, raw.width, raw.height);
        return refined;
      }
    }
    tracked = null;
  }

  let best: FaceLandmarks | null = null;
  for (const roi of coarseRois()) {
    const r = await runRoi(model, raw, roi);
    if (r && (!best || r.presence > best.presence)) {
      best = r;
    }
    if (best && best.presence > 20) {
      break; // confident enough, skip the rest of the grid
    }
  }
  if (!best || best.presence < PRESENCE_MIN) {
    return null;
  }
  const refined = await refine(model, raw, best);
  if (!refined) {
    return null;
  }
  tracked = nextRoi(refined.landmarks, raw.width, raw.height);
  return refined;
}

/** Forget the tracked face (e.g. when the camera session stops). */
export function resetFaceTracking(): void {
  tracked = null;
}
