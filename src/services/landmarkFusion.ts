/**
 * Landmark fusion + temporal smoothing.
 *
 * Two independent detectors run on every frame:
 *  - server: TFLite face_landmark + MediaPipe FaceMesh (fused on the PC)
 *  - device: the same TFLite model running locally (fast-tflite)
 *
 * When both agree, their landmarks are averaged (weighted by confidence).
 * When they disagree, the more confident result wins. A short EMA pass
 * removes jitter while the head moves.
 */
import type { Pt } from './face/landmarks';
import type { FaceLandmarks } from './faceMesh';

/** Mean landmark distance (normalized 0..1) under which results agree. */
export const AGREE_DISTANCE = 0.035;

export interface FusedFace {
  landmarks: Pt[];
  presence: number;
  /** Number of detectors that contributed (1 or 2). */
  sources: number;
  /** Mean distance between inputs; -1 when only one detector ran. */
  distance: number;
}

function confidence(presence: number): number {
  if (!Number.isFinite(presence)) return 0;
  return Math.max(0, Math.min(1, presence / 30));
}

/** Mean Euclidean distance between two landmark lists (normalized coords). */
export function landmarkDistance(a: Pt[], b: Pt[]): number {
  const n = Math.min(a.length, b.length);
  if (n === 0) return Number.POSITIVE_INFINITY;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const dx = a[i].x - b[i].x;
    const dy = a[i].y - b[i].y;
    sum += Math.hypot(dx, dy);
  }
  return sum / n;
}

export function fuseFaces(
  server: FaceLandmarks | null,
  device: FaceLandmarks | null,
): FusedFace | null {
  if (!server && !device) return null;

  if (!server) {
    return {
      landmarks: device!.landmarks,
      presence: device!.presence,
      sources: 1,
      distance: -1,
    };
  }

  if (!device) {
    return {
      landmarks: server.landmarks,
      presence: server.presence,
      sources: 1,
      distance: -1,
    };
  }

  // Different point counts mean the detectors disagree on topology; keep
  // the server (primary) result rather than blending mismatched indices.
  if (server.landmarks.length !== device.landmarks.length) {
    return {
      landmarks: server.landmarks,
      presence: server.presence,
      sources: 1,
      distance: -1,
    };
  }

  const distance = landmarkDistance(server.landmarks, device.landmarks);
  const serverScore = confidence(server.presence);
  const deviceScore = confidence(device.presence);

  if (distance <= AGREE_DISTANCE) {
    // Both saw the same face: weighted average, primary detector slightly
    // heavier. Weights stay in [0.35, 0.65] so neither side dominates.
    const serverWeight = Math.max(
      0.35,
      Math.min(0.65, 0.5 + 0.3 * (serverScore - deviceScore)),
    );
    const deviceWeight = 1 - serverWeight;
    const landmarks = server.landmarks.map((p, i) => {
      const q = device.landmarks[i];
      return {
        x: p.x * serverWeight + q.x * deviceWeight,
        y: p.y * serverWeight + q.y * deviceWeight,
        z: (p.z ?? 0) * serverWeight + (q.z ?? 0) * deviceWeight,
      };
    });
    return {
      landmarks,
      presence: Math.max(server.presence, device.presence),
      sources: 2,
      distance,
    };
  }

  // Disagreement: trust the more confident detector, server wins ties.
  return serverScore >= deviceScore
    ? {
        landmarks: server.landmarks,
        presence: server.presence,
        sources: 1,
        distance,
      }
    : {
        landmarks: device.landmarks,
        presence: device.presence,
        sources: 1,
        distance,
      };
}

/** Exponential moving average over landmark positions. */
export class LandmarkSmoother {
  private prev: Pt[] | null = null;

  reset(): void {
    this.prev = null;
  }

  smooth(next: Pt[], alpha = 0.4): Pt[] {
    if (!this.prev || this.prev.length !== next.length) {
      this.prev = next;
      return next;
    }
    const prev = this.prev;
    const out = next.map((p, i) => ({
      x: prev[i].x + alpha * (p.x - prev[i].x),
      y: prev[i].y + alpha * (p.y - prev[i].y),
      z: (prev[i].z ?? 0) + alpha * ((p.z ?? 0) - (prev[i].z ?? 0)),
    }));
    this.prev = out;
    return out;
  }
}
