import { Platform } from 'react-native';
import { loadImage } from 'react-native-nitro-image';

/**
 * On-device photo analysis ("skin lab") using raw pixels from the captured
 * photo. This is the Edge-AI layer of the skin exam:
 *
 *  - capture quality gate (brightness / sharpness) so bad lighting does not
 *    silently produce a bogus report,
 *  - skin tone sampled from jawline/cheek pixels (nearest palette tone),
 *  - undertone from CIE Lab b* (warm / cool / neutral),
 *  - redness from Lab a* in the cheek patches,
 *  - oiliness from specular-highlight fraction in the T-zone,
 *  - pigmentation from dark-outlier fraction vs the face median luminance,
 *  - dryness from fine texture roughness in the cheek patches.
 *
 * All values are photo-based ESTIMATES (not clinical measurements like
 * TEWL/Corneometer readings) and are labelled as such in the UI.
 */

export interface SkinLabMetrics {
  brightness: number; // mean luminance 0-255 (center face region)
  quality: 'good' | 'too-dark' | 'too-bright' | 'low-sharpness';
  qualityWarning: string | null;
  toneHex: string;
  undertone: 'warm' | 'cool' | 'neutral';
  redness: number; // 0-100 estimate based on Lab a*
  oiliness: number; // 0-100 estimate based on specular highlights
  dryness: number; // 0-100 estimate based on fine texture
  pigmentation: number; // 0-100 estimate based on dark outliers
  sampleRgb: { r: number; g: number; b: number };
}

const TONE_PALETTE = [
  '#F8D5C0', '#E8B89D', '#D4956B', '#BF7A4A', '#A65D30',
  '#8B4513', '#6B3410', '#4A2208', '#3A1A06', '#2A1004',
];

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const n = parseInt(hex.slice(1), 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function nearestTone(r: number, g: number, b: number): string {
  let best = TONE_PALETTE[0];
  let bestDist = Infinity;
  for (const hex of TONE_PALETTE) {
    const c = hexToRgb(hex);
    const d = (r - c.r) ** 2 + (g - c.g) ** 2 + (b - c.b) ** 2;
    if (d < bestDist) {
      bestDist = d;
      best = hex;
    }
  }
  return best;
}

/** sRGB (0-255) -> CIE Lab (D65). */
function rgbToLab(r0: number, g0: number, b0: number): [number, number, number] {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const r = lin(r0);
  const g = lin(g0);
  const b = lin(b0);
  let x = r * 0.4124 + g * 0.3576 + b * 0.1805;
  let y = r * 0.2126 + g * 0.7152 + b * 0.0722;
  let z = r * 0.0193 + g * 0.1192 + b * 0.9505;
  x /= 0.95047;
  z /= 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function clamp100(v: number): number {
  return Math.max(0, Math.min(100, Math.round(v)));
}

interface RegionPixel {
  r: number;
  g: number;
  b: number;
}

export async function analyzeSkinPixels(imageUri: string): Promise<SkinLabMetrics | null> {
  try {
    const filePath = imageUri.startsWith('file://') ? imageUri.slice('file://'.length) : imageUri;
    const loaded = await loadImage({ filePath });
    const small = loaded.resize(160, 160);
    const raw = await small.toRawPixelDataAsync();
    const data = new Uint8Array(raw.buffer);
    const { width: w, height: h } = raw;
    const fmt = String(raw.pixelFormat || '').toLowerCase();
    // Byte offsets for R,G,B channels (Android ARGB_8888 reads back as BGRA).
    let ro = 2;
    let go = 1;
    let bo = 0;
    if (fmt === 'rgba' || fmt === 'rgb') {
      ro = 0; go = 1; bo = 2;
    } else if (fmt === 'argb') {
      ro = 1; go = 2; bo = 3;
    } else if (fmt === 'abgr') {
      ro = 3; go = 2; bo = 1;
    } else if (fmt === 'bgra' || fmt === 'bgr') {
      ro = 2; go = 1; bo = 0;
    } else if (Platform.OS !== 'android') {
      ro = 0; go = 1; bo = 2;
    }

    const px = (x: number, y: number): RegionPixel => {
      const i = (y * w + x) * 4;
      return { r: data[i + ro], g: data[i + go], b: data[i + bo] };
    };
    const lum = (p: RegionPixel) => 0.2126 * p.r + 0.7152 * p.g + 0.0722 * p.b;
    const inRegion = (x: number, y: number, rx: [number, number], ry: [number, number]) =>
      x >= rx[0] * w && x <= rx[1] * w && y >= ry[0] * h && y <= ry[1] * h;

    const centerLums: number[] = [];
    const cheekA: number[] = [];
    const cheekB: number[] = [];
    const toneSamples: RegionPixel[] = [];
    let tzoneBright = 0;
    let tzoneCount = 0;
    let faceDark = 0;
    let faceCount = 0;
    let gradSum = 0;
    let gradCount = 0;

    for (let y = 0; y < h; y += 2) {
      for (let x = 0; x < w; x += 2) {
        const p = px(x, y);
        const l = lum(p);
        const isCheek =
          inRegion(x, y, [0.26, 0.44], [0.44, 0.62]) || inRegion(x, y, [0.56, 0.74], [0.44, 0.62]);
        const isFace = inRegion(x, y, [0.25, 0.75], [0.18, 0.82]);
        const isTzone = inRegion(x, y, [0.44, 0.56], [0.22, 0.62]);
        const isToneZone =
          inRegion(x, y, [0.38, 0.62], [0.66, 0.78]) ||
          inRegion(x, y, [0.3, 0.42], [0.48, 0.58]) ||
          inRegion(x, y, [0.58, 0.7], [0.48, 0.58]);

        if (isFace) {
          centerLums.push(l);
          faceCount++;
        }
        if (isCheek) {
          const [, a, b] = rgbToLab(p.r, p.g, p.b);
          cheekA.push(a);
          cheekB.push(b);
          if (x + 2 < w) {
            gradSum += Math.abs(lum(px(x + 2, y)) - l);
            gradCount++;
          }
        }
        if (isTzone) {
          tzoneCount++;
          const sat = Math.max(p.r, p.g, p.b) - Math.min(p.r, p.g, p.b);
          if (l > 228 && sat < 45) tzoneBright++;
        }
        if (isToneZone) toneSamples.push(p);
      }
    }
    if (faceCount === 0 || toneSamples.length === 0) return null;

    const brightness = centerLums.reduce((s, v) => s + v, 0) / centerLums.length;
    const medianLum = median(centerLums);
    // Second pass for dark outliers (pigmentation proxy).
    for (let y = 0; y < h; y += 2) {
      for (let x = 0; x < w; x += 2) {
        if (inRegion(x, y, [0.25, 0.75], [0.18, 0.82]) && lum(px(x, y)) < medianLum * 0.6) {
          faceDark++;
        }
      }
    }

    const sampleRgb = {
      r: Math.round(median(toneSamples.map((p) => p.r))),
      g: Math.round(median(toneSamples.map((p) => p.g))),
      b: Math.round(median(toneSamples.map((p) => p.b))),
    };
    const medA = median(cheekA);
    const medB = median(cheekB.length ? toneSamples.map((p) => rgbToLab(p.r, p.g, p.b)[2]) : cheekB);
    const gradMean = gradCount ? gradSum / gradCount : 0;

    let quality: SkinLabMetrics['quality'] = 'good';
    let qualityWarning: string | null = null;
    if (brightness < 55) {
      quality = 'too-dark';
      qualityWarning = 'Photo is too dark — retake in brighter, even light for an accurate analysis.';
    } else if (brightness > 225) {
      quality = 'too-bright';
      qualityWarning = 'Photo is overexposed — avoid direct flash or strong light facing you.';
    } else if (gradMean < 2.2) {
      quality = 'low-sharpness';
      qualityWarning = 'Photo looks soft/blurry — hold steady and retake for sharper detail.';
    }

    return {
      brightness: Math.round(brightness),
      quality,
      qualityWarning,
      toneHex: nearestTone(sampleRgb.r, sampleRgb.g, sampleRgb.b),
      undertone: medB > 12 ? 'warm' : medB < 2 ? 'cool' : 'neutral',
      // Lab a* for skin typically sits ~5 (calm) to ~25 (very red).
      redness: clamp100(((medA - 6) / 18) * 100),
      oiliness: clamp100((tzoneCount ? tzoneBright / tzoneCount : 0) * 350),
      dryness: clamp100((gradMean / 14) * 100),
      pigmentation: clamp100((faceCount ? faceDark / faceCount : 0) * 500),
      sampleRgb,
    };
  } catch {
    return null;
  }
}
