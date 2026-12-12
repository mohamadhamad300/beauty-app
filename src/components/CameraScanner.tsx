import { useRef, useEffect, useState, useCallback } from 'react';
import { View, Text, Pressable, StyleSheet, ActivityIndicator, Dimensions } from 'react-native';
import { Camera, useCameraDevice, useCameraPermission, usePhotoOutput, usePreviewOutput, CommonResolutions } from 'react-native-vision-camera';
import { RefreshCw, Camera as CameraIcon } from 'lucide-react-native';
import { colors } from '../constants/theme';

const { width: W, height: H } = Dimensions.get('window');

interface CameraScannerProps {
  onFrameCaptured?: (uri: string) => void;
  scanning?: boolean;
}

export default function CameraScanner({ onFrameCaptured, scanning }: CameraScannerProps) {
  const { hasPermission, requestPermission } = useCameraPermission();
  const [facing, setFacing] = useState<'front' | 'back'>('front');
  const device = useCameraDevice(facing);
  const previewOutput = usePreviewOutput();
  const photoOutput = usePhotoOutput({
    targetResolution: CommonResolutions.FHD_4_3,
    qualityPrioritization: 'balanced',
    quality: 0.85,
  });
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [mountKey, setMountKey] = useState(0);
  const capturedRef = useRef(false);
  const askedPermissionRef = useRef(false);

  // Ask for camera permission automatically when the scanner opens.
  useEffect(() => {
    if (!hasPermission && !askedPermissionRef.current) {
      askedPermissionRef.current = true;
      requestPermission();
    }
  }, [hasPermission, requestPermission]);

  const capture = useCallback(async () => {
    if (!onFrameCaptured) return;
    for (let i = 0; i < 5; i++) {
      try {
        const photo = await photoOutput.capturePhoto({ enableShutterSound: false }, {});
        const path = await photo.saveToTemporaryFileAsync();
        photo.dispose();
        if (path) {
          onFrameCaptured(path.startsWith('file://') ? path : `file://${path}`);
          return;
        }
      } catch {}
      await new Promise(r => setTimeout(r, 200));
    }
  }, [onFrameCaptured, photoOutput]);

  useEffect(() => {
    if (scanning && !capturedRef.current && device && hasPermission) {
      capturedRef.current = true;
      const timer = setTimeout(capture, 1500);
      return () => clearTimeout(timer);
    }
    if (!scanning) capturedRef.current = false;
  }, [scanning, device, hasPermission, capture]);

  const retry = useCallback(() => {
    setCameraError(null);
    setMountKey(k => k + 1);
  }, []);

  const toggleFacing = useCallback(() => {
    setFacing(f => (f === 'front' ? 'back' : 'front'));
    setMountKey(k => k + 1);
  }, []);

  if (cameraError) {
    return (
      <View style={[s.flex, s.center]}>
        <CameraIcon size={48} color={colors.textMuted} />
        <Text style={s.errorTitle}>Camera Unavailable</Text>
        <Text style={s.errorDesc}>{cameraError}</Text>
        <View style={{ flexDirection: 'row', gap: 12, marginTop: 8 }}>
          <Pressable style={s.btn} onPress={toggleFacing}>
            <RefreshCw size={16} color="#fff" />
            <Text style={s.btnText}> Switch Camera</Text>
          </Pressable>
          <Pressable style={s.btn} onPress={retry}>
            <Text style={s.btnText}>Retry</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  if (!hasPermission) {
    return (
      <View style={[s.flex, s.center]}>
        <Text style={s.permissionTitle}>Camera Access Needed</Text>
        <Text style={s.permissionDesc}>Allow camera access to scan your skin.</Text>
        <Pressable style={s.btn} onPress={requestPermission}>
          <Text style={s.btnText}>Grant Permission</Text>
        </Pressable>
      </View>
    );
  }

  if (!device) {
    return (
      <View style={[s.flex, s.center]}>
        <ActivityIndicator size="large" color={colors.primary} />
        <Text style={s.loadingText}>Starting camera...</Text>
      </View>
    );
  }

  return (
    <View style={s.flex}>
      <Camera
        key={mountKey}
        style={{ width: W, height: H }}
        device={device}
        isActive={true}
        outputs={[previewOutput, photoOutput]}
        onError={(e) => setCameraError(e.message)}
      />
      <Pressable style={s.flipBtn} onPress={toggleFacing}>
        <RefreshCw size={20} color="#fff" />
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  flex: { flex: 1 },
  center: { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.background, paddingHorizontal: 32 },
  permissionTitle: { fontSize: 20, fontWeight: '700', color: colors.text, textAlign: 'center', marginBottom: 12 },
  permissionDesc: { fontSize: 14, color: colors.textLight, textAlign: 'center', lineHeight: 20, marginBottom: 24 },
  errorTitle: { fontSize: 18, fontWeight: '700', marginTop: 16, marginBottom: 8, color: '#E87A7A' },
  errorDesc: { fontSize: 13, color: colors.textLight, textAlign: 'center', lineHeight: 20, marginBottom: 24 },
  loadingText: { color: colors.textLight, fontSize: 15, marginTop: 16 },
  btn: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.primary, paddingVertical: 12, paddingHorizontal: 24, borderRadius: 999 },
  btnText: { color: '#fff', fontSize: 14, fontWeight: '600' },
  flipBtn: { position: 'absolute', bottom: 100, right: 24, width: 44, height: 44, borderRadius: 22, backgroundColor: 'rgba(0,0,0,0.4)', alignItems: 'center', justifyContent: 'center' },
});
