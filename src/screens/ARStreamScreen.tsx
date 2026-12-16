import { useState, useRef, useCallback, useEffect } from 'react';
import {
  View, Text, StyleSheet, Pressable, Image, Dimensions, ScrollView, TextInput,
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
import {
  detectFaceViaServer, loadArServerUrl, saveArServerUrl, DEFAULT_AR_SERVER_URL,
} from '../services/arDetectServer';
import { fuseFaces, LandmarkSmoother } from '../services/landmarkFusion';
import { detectAcneLesions } from '../services/yoloAcne';
import { getDepthAvailability } from '../services/depthApi';
import type { LesionBox } from '../types';
import MakeupOverlay from '../components/MakeupOverlay';
import FaceMeshOverlay from '../components/FaceMeshOverlay';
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

function formatPresence(value: number | undefined): string {
  return value === undefined || !Number.isFinite(value) ? '-' : value.toFixed(1);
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
  const [showMesh, setShowMesh] = useState(true);
  const [regions, setRegions] = useState<Record<RegionKey, boolean>>({
    lips: true, eyes: true, nose: true, face: true, blush: true,
  });
  const runningRef = useRef(false);
  const busyRef = useRef(false);
  const lastDisplayPathRef = useRef<string | null>(null);
  const smootherRef = useRef(new LandmarkSmoother());
  const lastFaceRef = useRef<FaceLandmarks | null>(null);
  const holdRef = useRef(0);
  const frameCountRef = useRef(0);
  const acneBusyRef = useRef(false);
  const lastAcneAtRef = useRef(0);
  const [serverUrl, setServerUrl] = useState(DEFAULT_AR_SERVER_URL);
  const [serverNote, setServerNote] = useState('');
  const [acneCount, setAcneCount] = useState<number | null>(null);
  const [acneNote, setAcneNote] = useState('');
  const [depthNote, setDepthNote] = useState('Depth: landmark-z');

  useEffect(() => {
    loadArServerUrl().then(setServerUrl).catch(() => {});
    getDepthAvailability()
      .then((d) => {
        const label =
          d.provider === 'arcore-depth' ? 'Depth API: ARCore depth' :
          d.provider === 'arcore-raw-depth' ? 'Depth API: ARCore raw depth' :
          'Depth: landmark-z (fallback)';
        setDepthNote(label);
      })
      .catch(() => setDepthNote('Depth: landmark-z (fallback)'));
  }, []);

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
      const displayPath = await img.saveToTemporaryFileAsync('jpg', 65);
      img.dispose();

      frameCountRef.current += 1;
      const frameN = frameCountRef.current;
      const nowMs = Date.now();
      if (!acneBusyRef.current && (frameN === 1 || frameN % 6 === 0 || nowMs - lastAcneAtRef.current > 5000)) {
        acneBusyRef.current = true;
        lastAcneAtRef.current = nowMs;
        const acneUri = `file://${displayPath}`;
        detectAcneLesions(acneUri)
          .then((boxes) => {
            if (!runningRef.current) return;
            setAcneCount(boxes.length);
            setAcneNote(boxes.length > 0 ? `فحص البشرة أثناء الحركة: ${boxes.length} موضع` : 'فحص البشرة أثناء الحركة: لا مواضع واضحة');
          })
          .catch(() => {
            if (!runningRef.current) return;
            setAcneNote('فحص البشرة غير متاح على هذا الجهاز');
          })
          .finally(() => {
            acneBusyRef.current = false;
          });
      }

      const frameStart = Date.now();
      const url = serverUrl.trim();

      // All detectors run on the same upright frame, in parallel:
      //  - device: TFLite face_landmark locally (T2)
      //  - server: TFLite+ROI (T1) and MediaPipe FaceMesh (T3), fused on the PC
      const deviceStart = Date.now();
      const devicePromise = detectFace({
        data: new Uint8Array(raw.buffer),
        width: raw.width,
        height: raw.height,
        pixelFormat: String(raw.pixelFormat),
        bytesPerRow: Number.isInteger(rowBytes) && rowBytes >= raw.width * 4 ? rowBytes : undefined,
      }).then((result) => ({ result, ms: Date.now() - deviceStart }));

      const serverPromise = url
        ? detectFaceViaServer(displayPath, url)
        : Promise.resolve(null);

      const [deviceSettled, serverSettled] = await Promise.allSettled([
        devicePromise, serverPromise,
      ] as const);

      const deviceOutcome = deviceSettled.status === 'fulfilled' ? deviceSettled.value.result : null;
      const deviceMs = deviceSettled.status === 'fulfilled' ? deviceSettled.value.ms : 0;
      const serverOutcome = serverSettled.status === 'fulfilled' ? serverSettled.value : null;

      let note = '';
      if (serverSettled.status === 'rejected') {
        const reason = serverSettled.reason as { message?: string } | undefined;
        note = `السيرفر غير متاح (${reason?.message || String(serverSettled.reason)})`;
      } else if (serverOutcome && !serverOutcome.face) {
        note = `السيرفر لم يجد وجهاً (presence ${formatPresence(serverOutcome.bestPresence)})`;
      }
      if (deviceSettled.status === 'rejected') {
        const reason = deviceSettled.reason as { message?: string } | undefined;
        const msg = `الجهاز: ${reason?.message || String(deviceSettled.reason)}`;
        note = note ? `${note} · ${msg}` : msg;
      }

      const fused = fuseFaces(serverOutcome?.face ?? null, deviceOutcome?.face ?? null);
      let nextFace: FaceLandmarks | null = null;
      let held = false;
      if (fused) {
        holdRef.current = 0;
        nextFace = {
          landmarks: smootherRef.current.smooth(fused.landmarks),
          presence: fused.presence,
        };
      } else if (lastFaceRef.current && holdRef.current < 2) {
        holdRef.current += 1;
        held = true;
        nextFace = lastFaceRef.current;
      } else {
        holdRef.current = 0;
        smootherRef.current.reset();
      }
      lastFaceRef.current = nextFace;
      setFace(nextFace);

      const t1 = serverOutcome?.sources?.t1;
      const t3 = serverOutcome?.sources?.t3;
      const sourceLabel = fused
        ? (fused.sources === 2 ? 'T1+T2+T3' : serverOutcome?.face ? 'T1+T3(server)' : 'T2(device)')
        : held ? 'hold' : 'none';
      const totalMs = Date.now() - frameStart;
      setPerf(`${sourceLabel} · ${totalMs} ms · ${nextFace ? 'وجه مكتشف' : 'لا وجه'}`);
      setDebug(
        `src ${sourceLabel}` +
        ` · T1 ${t1 ? `${t1.face ? '✓' : '✗'} ${formatPresence(t1.presence)} ${t1.ms}ms` : '-'}` +
        ` · T2 ${deviceOutcome ? `${deviceOutcome.face ? '✓' : '✗'} ${formatPresence(deviceOutcome.bestPresence)} ${deviceMs}ms` : '-'}` +
        ` · T3 ${t3 ? `${t3.face ? '✓' : '✗'} ${formatPresence(t3.presence)} ${t3.ms}ms` : '-'}` +
        (fused && fused.distance >= 0 ? ` · Δ ${fused.distance.toFixed(3)}` : '') +
        ` · ${raw.width}x${raw.height} ${String(raw.pixelFormat)} · ${orientation}`,
      );
      setServerNote(note);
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
  }, [photoOutput, serverUrl]);

  const loop = useCallback(async () => {
    if (!runningRef.current) return;
    await captureOne();
    if (runningRef.current) setTimeout(loop, CAPTURE_INTERVAL);
  }, [captureOne]);

  const start = useCallback(() => {
    setCamError(null);
    setFrames(0);
    resetFaceTracking();
    smootherRef.current.reset();
    lastFaceRef.current = null;
    holdRef.current = 0;
    frameCountRef.current = 0;
    acneBusyRef.current = false;
    lastAcneAtRef.current = 0;
    setAcneCount(null);
    setAcneNote('');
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
        <Text style={s.title}>بث كاميرا الموبايل</Text>
        <Text style={s.subtitle}>إلى العارض على الكمبيوتر · MediaPipe + TFLite</Text>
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
        {!running ? (
          <Pressable style={[s.startBtn, s.startBtnWide]} onPress={start}>
            <Text style={s.startBtnText}>ابدأ الكاميرا</Text>
          </Pressable>
        ) : (
          <Pressable style={[s.startBtn, s.startBtnWide, s.stopBtn]} onPress={stop}>
            <Text style={s.startBtnText}>إيقاف البث</Text>
          </Pressable>
        )}
        <Text style={s.startHint}>
          {running
            ? 'الكاميرا تبث الآن إلى الكمبيوتر — اضغط زر Phone cam في العارض'
            : 'اضغط الزر لبث كاميرا الموبايل إلى العارض على الكمبيوتر'}
        </Text>

        <View style={s.serverRow}>
          <Text style={s.serverLabel}>سيرفر الكشف (POST)</Text>
          <TextInput
            style={s.serverInput}
            value={serverUrl}
            onChangeText={setServerUrl}
            onEndEditing={() => { saveArServerUrl(serverUrl).catch(() => {}); }}
            onBlur={() => { saveArServerUrl(serverUrl).catch(() => {}); }}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            placeholder={DEFAULT_AR_SERVER_URL}
            placeholderTextColor="#666"
          />
        </View>
        {serverNote ? <Text style={s.serverNote}>{serverNote}</Text> : null}
        {acneNote ? <Text style={s.acneNote}>{acneNote}</Text> : null}
        <Text style={s.depthNote}>{depthNote}</Text>
        <Text style={s.legend}>أحمر: الشفايف · أزرق: الأنف (تحديد الشبكة العصبية/المعالم على الفيديو)</Text>
        <View style={s.regionsRow}>
          {REGION_OPTIONS.map((r) => (
            <Pressable
              key={r.key}
              onPress={() => setRegions((prev) => ({ ...prev, [r.key]: !prev[r.key] }))}
              style={[s.chip, regions[r.key] && s.chipOn]}>
              <Text style={[s.chipText, regions[r.key] && s.chipTextOn]}>{r.label}</Text>
            </Pressable>
          ))}
          <Pressable
            onPress={() => setShowMesh((v) => !v)}
            style={[s.chip, showMesh && s.chipOn]}>
            <Text style={[s.chipText, showMesh && s.chipTextOn]}>شبكة 3D</Text>
          </Pressable>
        </View>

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
            {face && showMesh ? (
              <FaceMeshOverlay
                landmarks={face.landmarks}
                width={cardW}
                height={cardH}
                alpha={0.28}
              />
            ) : null}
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
          <Text style={s.hint}>اضغط «ابدأ الكاميرا» وسيظهر هنا الإطار المعالج بالمكياج.</Text>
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
  serverRow: { alignSelf: 'stretch' },
  serverLabel: { color: '#999', fontSize: 12, marginBottom: 4, textAlign: 'right' },
  serverInput: {
    backgroundColor: '#222', borderWidth: 1, borderColor: '#444', borderRadius: 8,
    color: '#fff', paddingHorizontal: 10, paddingVertical: 8, fontSize: 13,
    textAlign: 'left', writingDirection: 'ltr',
  },
  serverNote: { color: '#FF9800', fontSize: 12, textAlign: 'center', alignSelf: 'stretch' },
  acneNote: { color: '#80CBC4', fontSize: 12, textAlign: 'center', alignSelf: 'stretch' },
  depthNote: { color: '#90CAF9', fontSize: 11, textAlign: 'center', alignSelf: 'stretch' },
  legend: { color: '#B0BEC5', fontSize: 11, textAlign: 'center', alignSelf: 'stretch' },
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
  startBtnWide: { alignSelf: 'stretch', marginTop: 2 },
  startHint: { color: '#B0BEC5', fontSize: 12, textAlign: 'center', alignSelf: 'stretch' },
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
