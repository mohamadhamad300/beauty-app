/**
 * Pure landmark helpers shared by the on-device face pipeline.
 * Index tables are the standard MediaPipe FaceMesh groups.
 */

export interface Pt {
  x: number;
  y: number;
  z?: number;
}

export const FACE_OVAL = [
  10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379,
  378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127,
  162, 21, 54, 103, 67, 109,
];

export const LIPS_INNER = [78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308, 324, 318, 402, 317, 14, 87, 178, 88, 95];
export const LIPS_OUTER = [61, 146, 91, 181, 184, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185];
export const LEFT_EYE = [33, 133, 155, 154, 153, 145, 144, 163, 7, 173, 157, 158, 159, 160, 161, 246];
export const RIGHT_EYE = [362, 263, 387, 386, 385, 373, 374, 380, 381, 382, 383, 384, 385, 386, 466, 388];
export const NOSE_HULL = [
  168, 6, 197, 195, 5, 4, 1, 2, 98, 129, 49, 48, 64, 115, 220, 45,
  275, 440, 344, 278, 439, 279, 294, 327, 358, 326,
];
export const NOSE_SIDE_L = [168, 6, 197, 195, 5, 4];
export const NOSE_SIDE_R = [168, 2, 326, 327, 294, 278];
export const BLUSH_L = [50, 117, 118, 119, 120, 121, 123, 50];
export const BLUSH_R = [280, 425, 426, 427, 428, 429, 430, 280];

export type RegionKey = 'lips' | 'eyes' | 'nose' | 'face' | 'blush';

export function pick(landmarks: Pt[], indices: number[]): Pt[] {
  return indices.filter((i) => i < landmarks.length).map((i) => landmarks[i]);
}

export interface OvalBounds {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** Face-oval bounding box in image-normalized coordinates. */
export function ovalBounds(landmarks: Pt[]): OvalBounds {
  const pts = pick(landmarks, FACE_OVAL);
  let x1 = 1, y1 = 1, x2 = 0, y2 = 0;
  for (const p of pts) {
    x1 = Math.min(x1, p.x);
    y1 = Math.min(y1, p.y);
    x2 = Math.max(x2, p.x);
    y2 = Math.max(y2, p.y);
  }
  return { x1, y1, x2, y2 };
}

export interface Roi {
  /** Normalized center. */
  cx: number;
  cy: number;
  /** Square side as a fraction of the long image edge. */
  side: number;
}

/**
 * Next ROI from a landmark result: centered on the face oval with the
 * side sized so the oval fills ~62% of the crop (1.6x).
 */
export function nextRoi(landmarks: Pt[], imgW: number, imgH: number): Roi {
  const b = ovalBounds(landmarks);
  const ow = (b.x2 - b.x1) * imgW;
  const oh = (b.y2 - b.y1) * imgH;
  const long = Math.max(imgW, imgH);
  return {
    cx: (b.x1 + b.x2) / 2,
    cy: (b.y1 + b.y2) / 2,
    side: Math.min(1, Math.max(0.15, (Math.max(ow, oh) * 1.6) / long)),
  };
}

/**
 * Coarse search grid used when no previous face is tracked.
 * Ordered by likelihood for a selfie so the early exit hits fast.
 */
export function coarseRois(): Roi[] {
  const rois: Roi[] = [];
  const seen = new Set<string>();
  const add = (cx: number, cy: number, side: number) => {
    const key = `${cx}|${cy}|${side}`;
    if (!seen.has(key)) {
      seen.add(key);
      rois.push({ cx, cy, side });
    }
  };
  add(0.5, 0.35, 0.45);
  add(0.5, 0.35, 0.6);
  for (const side of [0.4, 0.6]) {
    for (const cx of [0.3, 0.5, 0.7]) {
      for (const cy of [0.15, 0.3, 0.45, 0.6]) {
        add(cx, cy, side);
      }
    }
  }
  return rois;
}
