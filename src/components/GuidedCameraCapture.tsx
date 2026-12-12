import { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, Pressable, StyleSheet, ActivityIndicator } from 'react-native';
import { Camera, useCameraPermission, usePhotoOutput, usePreviewOutput, CommonResolutions } from 'react-native-vision-camera';
import { RefreshCw } from 'lucide-react-native';
import { colors } from '../constants/theme';

interface GuidedCameraCaptureProps {
  /** Called with a file:// uri of the captured photo. */
  onCaptured: (uri: string) => void;
  /** Instruction banner shown over the camera preview. */
  instruction: string;
}

/**
 * Manual-shutter camera for clinic modes (dermoscope clip-on lens on the
 * back camera, or a Wood's lamp UV photo in a dark room).
 */
export default function GuidedCameraCapture({ onCaptured, instruction }: GuidedCameraCaptureProps) {
  const { hasPermission, requestPermission } = useCameraPermission();
  const askedPermissionRef = useRef(false);
  const [facing, setFacing] = useState<'back' | 'front'>('back');
  const deviceForFacing = useCameraDeviceSafe(facing);
  const deviceForOther = useCameraDeviceSafe(facing === 'back' ? 'front' : 'back');
  const device = deviceForFacing ?? deviceForOther;
  const previewOutput = usePreviewOutput();
  const photoOutput = usePhotoOutput({
    targetResolution: CommonResolutions.FHD_4_3,
    qualityPrioritization: 'balanced',
    quality: 0.9,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!hasPermission && !askedPermissionRef.current) {
      askedPermissionRef.current = true;
      requestPermission();
    }
  }, [hasPermission, requestPermission]);

  const capture = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const photo = await photoOutput.capturePhoto({ enableShutterSound: false }, {});
      const path = await photo.saveToTemporaryFileAsync();
      photo.dispose();
      onCaptured(path.startsWith('file://') ? path : `file://${path}`);
    } catch (e: any) {
      setError(e?.message ?? 'Capture failed. Please try again.');
    } finally {
      setBusy(false);
    }
  }, [busy, photoOutput, onCaptured]);

  if (!hasPermission) {
    return (
      <View style={s.centerBox}>
        <Text style={s.centerText}>Camera permission is required for clinic photos.</Text>
        <Pressable style={s.btn} onPress={requestPermission}>
          <Text style={s.btnText}>Grant Camera Permission</Text>
        </Pressable>
      </View>
    );
  }

  if (!device) {
    return (
      <View style={s.centerBox}>
        <ActivityIndicator size="large" color={colors.primary} />
        <Text style={s.centerText}>Starting camera...</Text>
      </View>
    );
  }

  return (
    <View style={s.flex}>
      <Camera
        style={StyleSheet.absoluteFill}
        device={device}
        isActive={true}
        outputs={[previewOutput, photoOutput]}
        onError={(e) => setError(e.message)}
      />
      <View style={s.instructionBanner}>
        <Text style={s.instructionText}>{instruction}</Text>
      </View>
      {error && (
        <View style={s.errorBanner}>
          <Text style={s.errorText}>{error}</Text>
        </View>
      )}
      <View style={s.bottomBar}>
        <Pressable
          style={s.flipBtn}
          onPress={() => setFacing((f) => (f === 'back' ? 'front' : 'back'))}
        >
          <RefreshCw size={20} color="#fff" />
        </Pressable>
        <Pressable style={[s.shutter, busy && s.shutterBusy]} onPress={capture} disabled={busy}>
          {busy ? <ActivityIndicator color={colors.primary} /> : null}
        </Pressable>
        <View style={s.flipBtn} />
      </View>
    </View>
  );
}

// Tiny local wrapper so both hook calls are unconditional (rules of hooks).
import { useCameraDevice } from 'react-native-vision-camera';
function useCameraDeviceSafe(position: 'back' | 'front') {
  return useCameraDevice(position);
}

const s = StyleSheet.create({
  flex: { flex: 1, backgroundColor: '#000' },
  centerBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    backgroundColor: colors.background,
    gap: 16,
    minHeight: 320,
  },
  centerText: { color: colors.text, fontSize: 15, textAlign: 'center' },
  btn: { backgroundColor: colors.primary, paddingVertical: 12, paddingHorizontal: 24, borderRadius: 999 },
  btnText: { color: '#fff', fontWeight: '700', fontSize: 14 },
  instructionBanner: {
    position: 'absolute',
    top: 16,
    left: 16,
    right: 16,
    backgroundColor: 'rgba(0,0,0,0.65)',
    borderRadius: 12,
    padding: 12,
  },
  instructionText: { color: '#fff', fontSize: 13, lineHeight: 18, textAlign: 'center' },
  errorBanner: {
    position: 'absolute',
    top: 96,
    left: 16,
    right: 16,
    backgroundColor: 'rgba(120,20,20,0.9)',
    borderRadius: 12,
    padding: 12,
  },
  errorText: { color: '#fff', fontSize: 13, textAlign: 'center' },
  bottomBar: {
    position: 'absolute',
    bottom: 28,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
  },
  flipBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(0,0,0,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  shutter: {
    width: 72,
    height: 72,
    borderRadius: 36,
    borderWidth: 5,
    borderColor: '#fff',
    backgroundColor: 'rgba(255,255,255,0.25)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  shutterBusy: { opacity: 0.6 },
});
