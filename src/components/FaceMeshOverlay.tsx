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
 * When landmark z is available, segments are bucketed by depth so nearer
 * areas look brighter (simple depth cue / Depth-API-ready visualization).
 */
export default function FaceMeshOverlay({ landmarks, width, height, alpha = 0.35 }: Props) {
  const paths = useMemo(() => {
    if (!landmarks || landmarks.length === 0) return [] as string[];
    const buckets: string[] = ['', '', '', ''];
    // z: more negative = closer in MediaPipe. Normalize per frame.
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < landmarks.length; i++) {
      const z = landmarks[i].z ?? 0;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    const range = maxZ - minZ || 1;
    for (let i = 0; i < FACE_MESH_TESSELATION.length; i++) {
      const [a, b] = FACE_MESH_TESSELATION[i];
      const pa = landmarks[a];
      const pb = landmarks[b];
      if (!pa || !pb) continue;
      const z = ((pa.z ?? 0) + (pb.z ?? 0)) / 2;
      // near (smaller z) -> bucket 0 (brightest)
      const t = (z - minZ) / range;
      const bucket = Math.max(0, Math.min(3, Math.floor(t * 4)));
      buckets[bucket] += `M ${pa.x * width} ${pa.y * height} L ${pb.x * width} ${pb.y * height} `;
    }
    return buckets;
  }, [landmarks, width, height]);

  if (!paths.length) return null;

  const colors = [
    `rgba(0, 255, 200, ${alpha})`,
    `rgba(0, 220, 170, ${alpha * 0.8})`,
    `rgba(0, 170, 140, ${alpha * 0.6})`,
    `rgba(0, 120, 110, ${alpha * 0.45})`,
  ];

  return (
    <Canvas style={{ position: 'absolute', left: 0, top: 0, width, height }} pointerEvents="none">
      {paths.map((p, i) =>
        p ? <Path key={i} path={p} color={colors[i]} style="stroke" strokeWidth={0.7} /> : null,
      )}
    </Canvas>
  );
}
