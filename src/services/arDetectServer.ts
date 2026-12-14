import RNFS from 'react-native-fs';
import type { Pt } from './face/landmarks';

/**
 * Face landmark detection over HTTP POST.
 *
 * The AR screen sends the upright JPEG frame (the same image it displays) as
 * base64 JSON to the dev server's `/api/ar/detect`, which runs the same
 * face_landmark model on the PC and returns 468 normalized landmarks.
 */
export interface ServerDetectOutcome {
  face: { landmarks: Pt[]; presence: number } | null;
  bestPresence: number;
  runs: number;
  ms: number;
}

const URL_FILE = `${RNFS.DocumentDirectoryPath}/ar_server_url.txt`;

/** Default LAN address of the dev server (editable in the AR screen). */
export const DEFAULT_AR_SERVER_URL = 'http://192.168.1.110:8720';

export async function loadArServerUrl(): Promise<string> {
  try {
    if (await RNFS.exists(URL_FILE)) {
      const saved = (await RNFS.readFile(URL_FILE, 'utf8')).trim();
      if (saved) return saved;
    }
  } catch {
    // ignore
  }
  return DEFAULT_AR_SERVER_URL;
}

export async function saveArServerUrl(url: string): Promise<void> {
  try {
    await RNFS.writeFile(URL_FILE, url.trim(), 'utf8');
  } catch {
    // ignore
  }
}

interface ServerResponse {
  ok?: boolean;
  error?: string;
  face?: boolean;
  presence?: number;
  runs?: number;
  landmarks?: [number, number][];
}

export async function detectFaceViaServer(
  jpegPath: string,
  serverUrl: string,
): Promise<ServerDetectOutcome> {
  const t0 = Date.now();
  const base64 = await RNFS.readFile(jpegPath, 'base64');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(`${serverUrl.replace(/\/+$/, '')}/api/ar/detect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image: base64 }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as ServerResponse;
    const ms = Date.now() - t0;
    if (!data.ok) throw new Error(data.error || 'server error');
    const presence = Number(data.presence) || 0;
    const runs = Number(data.runs) || 0;
    if (!data.face || !Array.isArray(data.landmarks)) {
      return { face: null, bestPresence: presence, runs, ms };
    }
    const landmarks: Pt[] = data.landmarks.map((p) => ({ x: p[0], y: p[1] }));
    return {
      face: { landmarks, presence },
      bestPresence: presence,
      runs,
      ms,
    };
  } finally {
    clearTimeout(timer);
  }
}
