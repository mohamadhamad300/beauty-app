/**
 * Pure image preprocessing for the face landmark model.
 * Kept free of React Native imports so it can be validated in Node.
 */

export interface RawImage {
  /** Packed 4-byte pixels (BGRA on Android, RGBA on iOS). */
  data: Uint8Array;
  width: number;
  height: number;
  pixelFormat?: string;
  /** Bytes per row in `data` (defaults to `width * 4`). */
  bytesPerRow?: number;
}

export interface Roi {
  /** Normalized center. */
  cx: number;
  cy: number;
  /** Square side as a fraction of the long image edge. */
  side: number;
}

export const INPUT = 192;

export function channelOffsets(fmt: string): { r: number; g: number; b: number } {
  if (fmt === 'rgba' || fmt === 'rgbx') return { r: 0, g: 1, b: 2 };
  if (fmt === 'argb') return { r: 1, g: 2, b: 3 };
  if (fmt === 'abgr') return { r: 3, g: 2, b: 1 };
  if (fmt === 'xrgb') return { r: 1, g: 2, b: 3 };
  if (fmt === 'bgrx') return { r: 2, g: 1, b: 0 };
  if (fmt === 'xbgr') return { r: 3, g: 2, b: 1 };
  return { r: 2, g: 1, b: 0 }; // bgra (Android default)
}

/** Bilinear-resize an ROI of the raw image to 192x192 RGB floats in [0,1]. */
export function buildInput(raw: RawImage, roi: Roi): Float32Array {
  const long = Math.max(raw.width, raw.height);
  const sidePx = Math.max(32, roi.side * long);
  const x1 = roi.cx * raw.width - sidePx / 2;
  const y1 = roi.cy * raw.height - sidePx / 2;
  const { r: ro, g: go, b: bo } = channelOffsets(String(raw.pixelFormat || '').toLowerCase());
  const rowBytes = raw.bytesPerRow ?? raw.width * 4;
  const out = new Float32Array(INPUT * INPUT * 3);
  const step = sidePx / INPUT;
  for (let oy = 0; oy < INPUT; oy++) {
    const sy = y1 + (oy + 0.5) * step - 0.5;
    for (let ox = 0; ox < INPUT; ox++) {
      const sx = x1 + (ox + 0.5) * step - 0.5;
      const dst = (oy * INPUT + ox) * 3;
      if (sx < 0 || sy < 0 || sx >= raw.width - 1 || sy >= raw.height - 1) {
        continue; // zero padding outside the image
      }
      const ix = Math.floor(sx);
      const iy = Math.floor(sy);
      const fx = sx - ix;
      const fy = sy - iy;
      const i00 = iy * rowBytes + ix * 4;
      const i10 = i00 + 4;
      const i01 = i00 + rowBytes;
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
