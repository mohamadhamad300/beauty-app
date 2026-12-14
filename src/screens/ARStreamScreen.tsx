import { useState, useRef, useCallback, useEffect } from 'react';
import {
  View, Text, StyleSheet, Pressable, Image, Dimensions, ScrollView,
} from 'react-native';
import {
  Camera, useCameraDevice, useCameraPermission, usePhotoOutput, CommonResolutions,
  type Photo,
} from 'react-native-vision-camera';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { loadImage, type Image as NitroImage } from 'react-native-nitro-image';
import RNFS from 'react-native-fs';
import { colors } from '../constants/theme';
import { detectFace, resetFaceTracking, type FaceLandmarks } from '../services/faceMesh';
import MakeupOverlay from '../components/MakeupOverlay';
import type { RegionKey } from '../services/face/landmarks';

const { width: SCREEN_W } = Dimensions.get('window');
const CAM_H = SCREEN_W * 4 / 3;
const CAPTURE_INTERVAL = 600;
/** Long edge used for on-device analysis (raw pixels are read from this). */
const PREVIEW_MAX = 720;

const REGION_OPTIONS: { key: RegionKey; label: string }[] = [
  { key: 'lips', label: 'شفايف' },
  { key: 'eyes', label: 'عيون' },
  { key: 'nose', label: 'أنف' },
  { key: 'face', label: 'وجه' },
  { key: 'blush', label: 'بلاش' },
];

interface CapturedFrame {
  uri: string;
  width: number;
  height: number;
}

/**
 * Clockwise degrees needed to make the raw pixels upright for each
 * VisionCamera orientation. `right` means the pixel data is rotated +90°
 * relative to the desired orientation, so it needs a 270° correction.
 */
const ORIENTATION_DEGREES: Record<string, number> = {
  right: 270,
  left: 90,
  down: 180,
  up: 0,
};

/**
 * Returns an upright image for a captured photo.
 *
 * `photo.toImageAsync()` applies EXIF orientation and mirroring natively
 * (physical pixel rotation), so the raw buffer we read later is upright.
 * Reading the saved JPEG directly is NOT safe: nitro-image decodes it
 * without applying EXIF, which leaves portrait selfies rotated 90° and
 * makes the face-landmark model fail. The manual path is only a fallback.
 */
async function photoToUprightImage(photo: Photo): Promise<NitroImage> {
  try {
    return await photo.toImageAsync();
  } catch {
    const path = await photo.saveToTemporaryFileAsync();
    const decoded = await loadImage({ filePath: path });
    let out = decoded;
    const deg = ORIENTATION_DEGREES[String(photo.orientation)] ?? 0;
    if (deg) {
      out = decoded.rotate(deg);
      decoded.dispose();
    }
    if (photo.isMirrored) {
      const mirrored = out.mirrorHorizontally();
      out.dispose();
      out = mirrored;
    }
    return out;
  }
}

/**
 * AR running fully on the phone: the front camera captures a photo every
 * 600ms, face landmarks are detected on-device (TFLite via fast-tflite) and
 * the makeup overlay is drawn with Skia. Nothing is sent to a server.
 */
export default function ARStreamScreen() {
  const insets = useSafeAreaInsets();
  const { hasPermission, requestPermission } = useCameraPermission();
  const askedPermissionRef = useRef(false);

  useEffect(() => {
    if (!hasPermission && !askedPermissionRef.current) {
      askedPermissionRef.current = true;
      requestPermission();
    }
  }, [hasPermission, requestPermission]);

  const device = useCameraDevice('front');
  const photoOutput = usePhotoOutput({
    targetResolution: CommonResolutions.HD_4_3,
    qualityPrioritization: 'speed',
    quality: 0.3,
  });

  const [running, setRunning] = useState(false);
  const [face, setFace] = useState<FaceLandmarks | null>(null);
  const [captured, setCaptured] = useState<CapturedFrame | null>(null);
  const [perf, setPerf] = useState('');
  const [debug, setDebug] = useState('');
  const [frames, setFrames] = useState(0);
  const [camError, setCamError] = useState<string | null>(null);
  const [regions, setRegions] = useState<Record<RegionKey, boolean>>({
    lips: true, eyes: true, nose: true, face: true, blush: true,
  });
  const runningRef = useRef(false);
  const busyRef = useRef(false);
  const lastDisplayPathRef = useRef<string | null>(null);

  const captureOne = useCallback(async () => {
    if (!runningRef.current || busyRef.current) return;
    busyRef.current = true;
    try {
      const photo = await photoOutput.capturePhoto({ enableShutterSound: false }, {});
      const orientation = String(photo.orientation);
      let upright: NitroImage;
      try {
        upright = await photoToUprightImage(photo);
      } finally {
        photo.dispose();
      }
      const long = Math.max(upright.width, upright.height);
      const scale = long > PREVIEW_MAX ? PREVIEW_MAX / long : 1;
      const img = scale < 1
        ? upright.resize(Math.round(upright.width * scale), Math.round(upright.height * scale))
        : upright;
      if (img !== upright) upright.dispose();
      const raw = await img.toRawPixelDataAsync();
      const rowBytes = raw.buffer.byteLength / raw.height;
      const t0 = Date.now();
      const outcome = await detectFace({
        data: new Uint8Array(raw.buffer),
        width: raw.width,
        height: raw.height,
        pixelFormat: String(raw.pixelFormat),
        bytesPerRow: Number.isInteger(rowBytes) && rowBytes >= raw.width * 4 ? rowBytes : undefined,
      });
      const dt = Date.now() - t0;
      const displayPath = await img.saveToTemporaryFileAsync('jpg', 65);
      img.dispose();
      setFace(outcome.face);
      setPerf(`${dt} ms · ${outcome.face ? 'وجه مكتشف' : 'لا وجه'}`);
      setDebug(
        `presence ${outcome.bestPresence === -Infinity ? 'n/a' : outcome.bestPresence.toFixed(1)}` +
        ` · runs ${outcome.runs} · side ${outcome.bestSide ? outcome.bestSide.toFixed(2) : '-'}` +
        ` · ${raw.width}x${raw.height} ${String(raw.pixelFormat)} · ${orientation}`,
      );
      setCaptured({ uri: `file://${displayPath}`, width: raw.width, height: raw.height });
      const prevDisplay = lastDisplayPathRef.current;
      lastDisplayPathRef.current = displayPath;
      if (prevDisplay) RNFS.unlink(prevDisplay).catch(() => {});
      setFrames((f) => f + 1);
      setCamError(null);
    } catch (e: any) {
      if (runningRef.current) setCamError(`Capture error: ${e.message}`);
    } finally {
      busyRef.current = false;
    }
  }, [photoOutput]);

  const loop = useCallback(async () => {
    if (!runningRef.current) return;
    await captureOne();
    if (runningRef.current) setTimeout(loop, CAPTURE_INTERVAL);
  }, [captureOne]);

  const start = useCallback(() => {
    setCamError(null);
    setFrames(0);
    resetFaceTracking();
    runningRef.current = true;
    setRunning(true);
    loop();
  }, [loop]);

  const stop = useCallback(() => {
    runningRef.current = false;
    setRunning(false);
  }, []);

  useEffect(() => () => {
    runningRef.current = false;
  }, []);

  if (!hasPermission) {
    return (
      <View style={[s.container, { paddingTop: insets.top }]}>
        <Text style={s.msg}>Camera access required</Text>
        <Pressable style={s.permBtn} onPress={requestPermission}>
          <Text style={s.permBtnText}>Grant Permission</Text>
        </Pressable>
      </View>
    );
  }

  if (!device) {
    return (
      <View style={[s.container, { paddingTop: insets.top }]}>
        <Text style={s.msg}>No front camera</Text>
      </View>
    );
  }

  const cardW = SCREEN_W - 24;
  const cardH = captured ? (cardW * captured.height) / captured.width : 0;

  return (
    <View style={[s.container, { paddingTop: insets.top }]}>
      <View style={s.header}>
        <Text style={s.title}>AR على الجهاز</Text>
        <Text style={s.subtitle}>بدون سيرفر · MediaPipe + Skia</Text>
      </View>

      <View style={s.camWrap}>
        <Camera
          style={{ width: SCREEN_W, height: CAM_H }}
          device={device}
          isActive={true}
          outputs={[photoOutput]}
          onError={(e) => setCamError(e.message)}
        />
      </View>

      <ScrollView contentContainerStyle={s.scroll}>
        <View style={s.regionsRow}>
          {REGION_OPTIONS.map((r) => (
            <Pressable
              key={r.key}
              onPress={() => setRegions((prev) => ({ ...prev, [r.key]: !prev[r.key] }))}
              style={[s.chip, regions[r.key] && s.chipOn]}>
              <Text style={[s.chipText, regions[r.key] && s.chipTextOn]}>{r.label}</Text>
            </Pressable>
          ))}
        </View>

        {!running ? (
          <Pressable style={s.startBtn} onPress={start}>
            <Text style={s.startBtnText}>ابدأ AR</Text>
          </Pressable>
        ) : (
          <Pressable style={[s.startBtn, s.stopBtn]} onPress={stop}>
            <Text style={s.startBtnText}>إيقاف</Text>
          </Pressable>
        )}

        <Text style={s.stats}>
          {running ? `إطارات: ${frames}` : 'متوقف'}
          {perf ? ` · ${perf}` : ''}
        </Text>
        {debug ? <Text style={s.debug}>{debug}</Text> : null}

        {camError ? (
          <View style={s.errorBox}>
            <Text style={s.errorText}>{camError}</Text>
          </View>
        ) : null}

        {captured ? (
          <View style={[s.resultCard, { width: cardW, height: cardH }]}>
            <Image source={{ uri: captured.uri }} style={StyleSheet.absoluteFill} resizeMode="cover" />
            {face ? (
              <MakeupOverlay
                landmarks={face.landmarks}
                width={cardW}
                height={cardH}
                regions={regions}
              />
            ) : null}
          </View>
        ) : (
          <Text style={s.hint}>اضغط «ابدأ AR» وسيظهر هنا الإطار المعالج بالمكياج.</Text>
        )}
      </ScrollView>
    </View>
  );
}

const s = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#1a1a1a' },
  header: {
    paddingHorizontal: 16, paddingVertical: 10, backgroundColor: '#222',
  },
  title: { color: '#fff', fontSize: 18, fontWeight: '700' },
  subtitle: { color: '#888', fontSize: 12, marginTop: 2 },
  camWrap: { width: SCREEN_W, height: CAM_H * 0.55, overflow: 'hidden' },
  scroll: { padding: 12, paddingBottom: 32, gap: 12, alignItems: 'center' },
  regionsRow: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8 },
  chip: {
    paddingVertical: 8, paddingHorizontal: 14, borderRadius: 20,
    backgroundColor: '#2c2c2c', borderWidth: 1, borderColor: '#444',
  },
  chipOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText: { color: '#aaa', fontSize: 14, fontWeight: '600' },
  chipTextOn: { color: '#fff' },
  startBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    backgroundColor: colors.primary, paddingVertical: 14, paddingHorizontal: 36,
    borderRadius: 14, gap: 10,
  },
  stopBtn: { backgroundColor: '#D32F2F' },
  startBtnText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  stats: { color: '#999', fontSize: 13 },
  debug: { color: '#666', fontSize: 11, textAlign: 'center' },
  hint: { color: '#777', fontSize: 13, textAlign: 'center', marginTop: 8 },
  resultCard: { borderRadius: 12, overflow: 'hidden', backgroundColor: '#000' },
  errorBox: { backgroundColor: '#3a1a1a', padding: 10, borderRadius: 8, alignSelf: 'stretch' },
  errorText: { color: '#F44336', fontSize: 13 },
  msg: { color: '#fff', fontSize: 16, textAlign: 'center', marginTop: 40 },
  permBtn: { backgroundColor: colors.primary, paddingVertical: 14, paddingHorizontal: 32, borderRadius: 12, marginTop: 20, alignSelf: 'center' },
  permBtnText: { color: '#fff', fontSize: 16, fontWeight: '700' },
});
