import { NativeModules, Platform } from 'react-native';

export interface DepthAvailability {
  arcoreSupported: boolean;
  depthSupported: boolean;
  rawDepthSupported: boolean;
  provider: 'arcore-depth' | 'arcore-raw-depth' | 'landmark-z';
  error?: string;
}

const FALLBACK: DepthAvailability = {
  arcoreSupported: false,
  depthSupported: false,
  rawDepthSupported: false,
  provider: 'landmark-z',
};

export async function getDepthAvailability(): Promise<DepthAvailability> {
  if (Platform.OS !== 'android') {
    return { ...FALLBACK, provider: 'landmark-z' };
  }
  try {
    const mod = (NativeModules as any).DepthApi;
    if (!mod || typeof mod.getAvailability !== 'function') {
      return FALLBACK;
    }
    const res = await mod.getAvailability();
    return {
      arcoreSupported: Boolean(res?.arcoreSupported),
      depthSupported: Boolean(res?.depthSupported),
      rawDepthSupported: Boolean(res?.rawDepthSupported),
      provider:
        res?.provider === 'arcore-depth' || res?.provider === 'arcore-raw-depth'
          ? res.provider
          : 'landmark-z',
      error: typeof res?.error === 'string' ? res.error : undefined,
    };
  } catch (e: any) {
    return { ...FALLBACK, error: e?.message || String(e) };
  }
}
