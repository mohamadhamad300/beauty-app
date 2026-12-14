import { useMemo } from 'react';
import { Canvas, Path } from '@shopify/react-native-skia';
import type { Pt } from '../services/face/landmarks';
import { FACE_MESH_TESSELATION } from '../services/face/meshConnections';

interface Props {
  landmarks: Pt[];
  width: number;
  height: number;
  /** 0..1 opacity-like intensity for the wireframe */
  alpha?: number;
}

/**
 * Draws the FaceMesh tessellation as a 3D polygon mesh wireframe.
 * Each connection becomes a line segment; when landmark z is available the
 * mesh reflects the 3D surface (z is carried through fusion/smoothing).
 */
export default function FaceMeshOverlay({ landmarks, width, height, alpha = 0.35 }: Props) {
  const path = useMemo(() => {
    if (!landmarks || landmarks.length === 0) return '';
    let d = '';
    for (let i = 0; i < FACE_MESH_TESSELATION.length; i++) {
      const [a, b] = FACE_MESH_TESSELATION[i];
      const pa = landmarks[a];
      const pb = landmarks[b];
      if (!pa || !pb) continue;
      d += `M ${pa.x * width} ${pa.y * height} L ${pb.x * width} ${pb.y * height} `;
    }
    return d;
  }, [landmarks, width, height]);

  if (!path) return null;

  const stroke = `rgba(0, 255, 180, ${alpha})`;
  return (
    <Canvas style={{ position: 'absolute', left: 0, top: 0, width, height }} pointerEvents="none">
      <Path path={path} color={stroke} style="stroke" strokeWidth={0.6} />
    </Canvas>
  );
}
