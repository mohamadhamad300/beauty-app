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
import { nextRoi, coarseRois, type Pt, type Roi } from './face/landmarks';
import { buildInput, INPUT, type RawImage } from './face/preprocess';

const MODEL_ASSET = 'face_landmark.tflite';
const MODEL_DEST = `${RNFS.DocumentDirectoryPath}/face_landmark.tflite`;
const NUM_LANDMARKS = 468;
/** Presence is a raw logit; the true face scores well above this. */
const PRESENCE_MIN = 3;

export interface FaceLandmarks {
  landmarks: Pt[];
  presence: number;
}

export interface FaceDetectOutcome {
  face: FaceLandmarks | null;
  /** Highest presence logit seen this frame (diagnostics). */
  bestPresence: number;
  /** ROI side of that best run. */
  bestSide: number;
  /** Number of model inferences this frame. */
  runs: number;
}

let modelPromise: Promise<TfliteModel> | null = null;
let tracked: Roi | null = null;

async function getModel(): Promise<TfliteModel> {
  if (!modelPromise) {
    modelPromise = (async () => {
      if (!(await RNFS.exists(MODEL_DEST))) {
        let base64: string;
        try {
          base64 = await RNFS.readFileAssets(MODEL_ASSET, 'base64');
        } catch {
          throw new Error(
            'face_landmark.tflite غير موجود في هذه النسخة من التطبيق — ثبّت أحدث APK من صفحة التطوير (تحديث JS وحده لا يكفي)',
          );
        }
        await RNFS.writeFile(MODEL_DEST, base64, 'base64');
      }
      return loadTensorflowModel({ url: `file://${MODEL_DEST}` }, []);
    })().catch((e) => {
      modelPromise = null; // allow a retry instead of caching the failure
      throw e;
    });
  }
  return modelPromise;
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

/** Detect face landmarks in a raw RGBA/BGRA image. Returns null face when none. */
export async function detectFace(raw: RawImage): Promise<FaceDetectOutcome> {
  const model = await getModel();
  let runs = 0;
  let bestPresence = -Infinity;
  let bestSide = 0;

  const track = async (roi: Roi): Promise<FaceLandmarks | null> => {
    runs += 1;
    const r = await runRoi(model, raw, roi);
    if (r && r.presence > bestPresence) {
      bestPresence = r.presence;
      bestSide = roi.side;
    }
    return r;
  };

  if (tracked) {
    const r = await track(tracked);
    if (r && r.presence >= PRESENCE_MIN) {
      const refined = await refine(model, raw, r);
      if (refined) {
        tracked = nextRoi(refined.landmarks, raw.width, raw.height);
        return { face: refined, bestPresence, bestSide, runs };
      }
    }
    tracked = null;
  }

  let best: FaceLandmarks | null = null;
  for (const roi of coarseRois()) {
    const r = await track(roi);
    if (r && (!best || r.presence > best.presence)) {
      best = r;
    }
    if (best && best.presence > 20) {
      break; // confident enough, skip the rest of the grid
    }
  }
  if (!best || best.presence < PRESENCE_MIN) {
    return { face: null, bestPresence, bestSide, runs };
  }
  const refined = await refine(model, raw, best);
  if (!refined) {
    return { face: null, bestPresence, bestSide, runs };
  }
  tracked = nextRoi(refined.landmarks, raw.width, raw.height);
  return { face: refined, bestPresence, bestSide, runs };
}

/** Forget the tracked face (e.g. when the camera session stops). */
export function resetFaceTracking(): void {
  tracked = null;
}
