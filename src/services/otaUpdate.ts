import RNFS from 'react-native-fs';
import { unzip } from 'react-native-zip-archive';
import Restart from 'react-native-restart';

/**
 * Over-the-air (OTA) JS-only updates, hosted for free on GitHub Releases.
 *
 * The app checks the rolling `ota-latest` GitHub release for a manifest.
 * If a newer JS bundle exists (and it does not require a newer native
 * build), the small update.zip is downloaded, verified by SHA-256 and
 * swapped in. The native side (MainApplication.kt) loads the downloaded
 * bundle on the next launch, with a crash-loop guard that falls back to
 * the embedded bundle if the new one cannot start the app 3 times.
 */

const RELEASE_BASE =
  'https://github.com/mohamadhamad300/beauty-app/releases/download/ota-latest';
const MANIFEST_URL = `${RELEASE_BASE}/manifest.json`;
const UPDATE_ZIP_URL = `${RELEASE_BASE}/update.zip`;

/** Must match versionCode in android/app/build.gradle (integer). */
export const NATIVE_VERSION = 1;

export const OTA_DIR = `${RNFS.ExternalDirectoryPath}/ota`;
const TMP_DIR = `${RNFS.ExternalDirectoryPath}/ota-tmp`;
const META_FILE = `${OTA_DIR}/ota-meta.json`;
const BUNDLE_FILE = `${OTA_DIR}/index.android.bundle`;
const LAUNCH_COUNTER_FILE = `${OTA_DIR}/launch_count.txt`;

export interface OtaManifest {
  version: string;
  nativeVersion: number;
  bundleSha256: string;
  createdAt?: string;
  notes?: string;
}

export type UpdateCheckResult =
  | { status: 'up-to-date'; manifest: OtaManifest }
  | { status: 'available'; manifest: OtaManifest }
  | { status: 'requires-native-update'; manifest: OtaManifest }
  | { status: 'error'; message: string };

async function fetchManifest(): Promise<OtaManifest> {
  const res = await fetch(`${MANIFEST_URL}?t=${Date.now()}`);
  if (!res.ok) {
    throw new Error(`Server returned ${res.status}`);
  }
  return (await res.json()) as OtaManifest;
}

async function getInstalledVersion(): Promise<string | null> {
  try {
    if (await RNFS.exists(META_FILE)) {
      const meta = JSON.parse(await RNFS.readFile(META_FILE, 'utf8'));
      return typeof meta.version === 'string' ? meta.version : null;
    }
  } catch {}
  return null;
}

export async function checkForUpdate(): Promise<UpdateCheckResult> {
  try {
    const manifest = await fetchManifest();
    if (manifest.nativeVersion > NATIVE_VERSION) {
      return { status: 'requires-native-update', manifest };
    }
    const installed = await getInstalledVersion();
    if (installed === manifest.version) {
      return { status: 'up-to-date', manifest };
    }
    return { status: 'available', manifest };
  } catch (e: any) {
    return { status: 'error', message: e?.message ?? 'Network error' };
  }
}

export async function downloadAndApplyUpdate(
  manifest: OtaManifest,
  onProgress?: (fraction: number) => void,
): Promise<void> {
  // Clean slate for the temp area.
  if (await RNFS.exists(TMP_DIR)) {
    await RNFS.unlink(TMP_DIR);
  }
  await RNFS.mkdir(TMP_DIR);

  const zipPath = `${TMP_DIR}/update.zip`;
  const download = RNFS.downloadFile({
    fromUrl: UPDATE_ZIP_URL,
    toFile: zipPath,
    progressDivider: 1,
    begin: () => {},
    progress: (res) => {
      if (res.contentLength > 0 && onProgress) {
        onProgress(res.bytesWritten / res.contentLength);
      }
    },
  });
  const result = await download.promise;
  if (result.statusCode !== 200) {
    throw new Error(`Download failed (${result.statusCode})`);
  }

  await unzip(zipPath, TMP_DIR);

  const extractedBundle = `${TMP_DIR}/index.android.bundle`;
  if (!(await RNFS.exists(extractedBundle))) {
    throw new Error('Update package is missing the JS bundle');
  }

  const sha = (await RNFS.hash(extractedBundle, 'sha256')).toLowerCase();
  if (sha !== manifest.bundleSha256.toLowerCase()) {
    throw new Error('Update verification failed (checksum mismatch)');
  }

  // Swap in the verified bundle + assets.
  if (await RNFS.exists(OTA_DIR)) {
    await RNFS.unlink(OTA_DIR);
  }
  await RNFS.mkdir(OTA_DIR);
  await RNFS.moveFile(extractedBundle, BUNDLE_FILE);
  const extractedAssets = `${TMP_DIR}/assets`;
  if (await RNFS.exists(extractedAssets)) {
    await RNFS.moveFile(extractedAssets, `${OTA_DIR}/assets`);
  }
  await RNFS.writeFile(
    META_FILE,
    JSON.stringify({
      version: manifest.version,
      bundleSha256: manifest.bundleSha256,
      appliedAt: new Date().toISOString(),
    }),
    'utf8',
  );

  // Leave no launch-counter behind: the next start counts from zero.
  try {
    await RNFS.unlink(LAUNCH_COUNTER_FILE);
  } catch {}

  await RNFS.unlink(TMP_DIR);
}

export function restartApp(): void {
  Restart.restart();
}

/**
 * Called by the native side's guard: after the app mounts successfully we
 * clear the launch counter so a bad bundle is detected and rolled back by
 * MainApplication.kt if it crashes repeatedly.
 */
export async function markLaunchSuccess(): Promise<void> {
  try {
    if (await RNFS.exists(LAUNCH_COUNTER_FILE)) {
      await RNFS.unlink(LAUNCH_COUNTER_FILE);
    }
  } catch {}
}
