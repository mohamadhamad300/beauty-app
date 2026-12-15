import { useMemo } from 'react';
import { Canvas, Path, BlurMask } from '@shopify/react-native-skia';
import {
  pick, FACE_OVAL, LIPS_OUTER, LIPS_INNER, LEFT_EYE, RIGHT_EYE,
  NOSE_HULL, NOSE_SIDE_L, NOSE_SIDE_R, BLUSH_L, BLUSH_R,
  type Pt, type RegionKey,
} from '../services/face/landmarks';

interface Props {
  landmarks: Pt[];
  width: number;
  height: number;
  regions: Record<RegionKey, boolean>;
}

function poly(points: Pt[], w: number, h: number, close = true): string {
  if (points.length === 0) return '';
  let d = `M ${points[0].x * w} ${points[0].y * h}`;
  for (let i = 1; i < points.length; i++) {
    d += ` L ${points[i].x * w} ${points[i].y * h}`;
  }
  return close ? `${d} Z` : d;
}

/**
 * Makeup overlay drawn with Skia on top of a captured frame.
 * Landmarks are normalized 0-1, so they scale to any preview size.
 */
export default function MakeupOverlay({ landmarks, width, height, regions }: Props) {
  const paths = useMemo(
    () => ({
      face: poly(pick(landmarks, FACE_OVAL), width, height),
      lips: poly(pick(landmarks, LIPS_OUTER.concat(LIPS_INNER)), width, height),
      eyeL: poly(pick(landmarks, LEFT_EYE), width, height),
      eyeR: poly(pick(landmarks, RIGHT_EYE), width, height),
      nose: poly(pick(landmarks, NOSE_HULL), width, height),
      noseL: poly(pick(landmarks, NOSE_SIDE_L), width, height, false),
      noseR: poly(pick(landmarks, NOSE_SIDE_R), width, height, false),
      blushL: poly(pick(landmarks, BLUSH_L), width, height),
      blushR: poly(pick(landmarks, BLUSH_R), width, height),
    }),
    [landmarks, width, height],
  );

  return (
    <Canvas style={{ position: 'absolute', left: 0, top: 0, width, height }} pointerEvents="none">
      {regions.face ? (
        <Path path={paths.face} color="rgba(231,190,166,0.30)">
          <BlurMask blur={12} style="normal" />
        </Path>
      ) : null}
      {regions.eyes ? (
        <>
          <Path path={paths.eyeL} color="rgba(150,80,170,0.35)" />
          <Path path={paths.eyeR} color="rgba(150,80,170,0.35)" />
        </>
      ) : null}
      {regions.lips ? (
        <>
          <Path path={paths.lips} color="rgba(190,40,70,0.40)" />
          <Path path={paths.lips} color="rgba(255,80,120,0.95)" style="stroke" strokeWidth={2} />
        </>
      ) : null}
      {regions.nose ? (
        <>
          <Path path={paths.nose} color="rgba(255,240,225,0.18)">
            <BlurMask blur={8} style="normal" />
          </Path>
          <Path path={paths.nose} color="rgba(80,220,255,0.9)" style="stroke" strokeWidth={1.8} />
          <Path path={paths.noseL} color="rgba(80,220,255,0.9)" style="stroke" strokeWidth={2} />
          <Path path={paths.noseR} color="rgba(80,220,255,0.9)" style="stroke" strokeWidth={2} />
        </>
      ) : null}
      {regions.blush ? (
        <>
          <Path path={paths.blushL} color="rgba(220,120,150,0.25)">
            <BlurMask blur={10} style="normal" />
          </Path>
          <Path path={paths.blushR} color="rgba(220,120,150,0.25)">
            <BlurMask blur={10} style="normal" />
          </Path>
        </>
      ) : null}
    </Canvas>
  );
}
