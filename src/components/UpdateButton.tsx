import { useState, useCallback, useEffect } from 'react';
import { View, Text, Pressable, StyleSheet, ActivityIndicator } from 'react-native';
import { RefreshCw, Download, CheckCircle2, AlertCircle, Rocket } from 'lucide-react-native';
import { colors } from '../constants/theme';
import {
  checkForUpdate,
  downloadAndApplyUpdate,
  restartApp,
  type OtaManifest,
} from '../services/otaUpdate';

type UiState =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'up-to-date' }
  | { kind: 'available'; manifest: OtaManifest }
  | { kind: 'requires-native' }
  | { kind: 'downloading'; fraction: number }
  | { kind: 'ready' }
  | { kind: 'error'; message: string };

export default function UpdateButton() {
  const [state, setState] = useState<UiState>({ kind: 'idle' });

  // Auto-check on mount: if an update is waiting, highlight it immediately
  // so the user never has to hunt for the button.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const result = await checkForUpdate();
      if (cancelled) return;
      if (result.status === 'available') {
        setState({ kind: 'available', manifest: result.manifest });
      } else if (result.status === 'requires-native-update') {
        setState({ kind: 'requires-native' });
      } else if (result.status === 'up-to-date') {
        setState({ kind: 'up-to-date' });
      }
      // Network errors stay idle silently (manual tap still works).
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handlePress = useCallback(async () => {
    if (state.kind === 'ready') {
      restartApp();
      return;
    }
    if (state.kind === 'downloading' || state.kind === 'checking') return;

    if (state.kind === 'available') {
      setState({ kind: 'downloading', fraction: 0 });
      try {
        await downloadAndApplyUpdate(state.manifest, (fraction) =>
          setState({ kind: 'downloading', fraction }),
        );
        setState({ kind: 'ready' });
      } catch (e: any) {
        setState({ kind: 'error', message: e?.message ?? 'Download failed' });
      }
      return;
    }

    setState({ kind: 'checking' });
    const result = await checkForUpdate();
    switch (result.status) {
      case 'up-to-date':
        setState({ kind: 'up-to-date' });
        break;
      case 'available':
        setState({ kind: 'available', manifest: result.manifest });
        break;
      case 'requires-native-update':
        setState({ kind: 'requires-native' });
        break;
      default:
        setState({ kind: 'error', message: result.message });
    }
  }, [state]);

  const busy = state.kind === 'checking' || state.kind === 'downloading';

  let icon = <RefreshCw size={18} color={colors.primary} />;
  let title = 'Check for Updates';
  let subtitle = 'Download app improvements without reinstalling';

  if (state.kind === 'checking') {
    icon = <ActivityIndicator size="small" color={colors.primary} />;
    title = 'Checking for updates...';
    subtitle = 'Contacting update server';
  } else if (state.kind === 'up-to-date') {
    icon = <CheckCircle2 size={18} color={colors.success} />;
    title = 'You are up to date';
    subtitle = 'No newer version available';
  } else if (state.kind === 'available') {
    icon = <Download size={18} color={colors.primary} />;
    title = `Update available (${state.manifest.version})`;
    subtitle = 'Tap to download the small update only';
  } else if (state.kind === 'downloading') {
    icon = <ActivityIndicator size="small" color={colors.primary} />;
    title = `Downloading update... ${Math.round(state.fraction * 100)}%`;
    subtitle = 'Only the changed files are downloaded';
  } else if (state.kind === 'ready') {
    icon = <Rocket size={18} color={colors.success} />;
    title = 'Update ready';
    subtitle = 'Tap to restart and apply it';
  } else if (state.kind === 'requires-native') {
    icon = <AlertCircle size={18} color={colors.warning} />;
    title = 'Full app update required';
    subtitle = 'This update needs a new APK install';
  } else if (state.kind === 'error') {
    icon = <AlertCircle size={18} color={colors.error} />;
    title = 'Update check failed';
    subtitle = state.message;
  }

  return (
    <Pressable
      style={[s.card, state.kind === 'ready' && s.cardReady]}
      onPress={handlePress}
      disabled={busy}
    >
      <View style={s.iconWrap}>{icon}</View>
      <View style={s.textWrap}>
        <Text style={s.title}>{title}</Text>
        <Text style={s.subtitle} numberOfLines={1}>
          {subtitle}
        </Text>
      </View>
      {state.kind === 'downloading' && (
        <View style={s.progressTrack}>
          <View style={[s.progressFill, { width: `${Math.round(state.fraction * 100)}%` }]} />
        </View>
      )}
    </Pressable>
  );
}

const s = StyleSheet.create({
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: 16,
    padding: 16,
    marginBottom: 16,
    borderWidth: 1,
    borderColor: colors.border,
  },
  cardReady: { borderColor: colors.success },
  iconWrap: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  textWrap: { flex: 1 },
  title: { fontSize: 15, fontWeight: '700', color: colors.text },
  subtitle: { fontSize: 13, color: colors.textLight, marginTop: 2 },
  progressTrack: {
    position: 'absolute',
    bottom: 0,
    left: 16,
    right: 16,
    height: 3,
    borderRadius: 2,
    backgroundColor: colors.border,
    overflow: 'hidden',
  },
  progressFill: { height: '100%', backgroundColor: colors.primary },
});
