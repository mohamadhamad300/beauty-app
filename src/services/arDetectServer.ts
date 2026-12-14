import RNFS from 'react-native-fs';
import type { Pt } from './face/landmarks';

/**
 * Face landmark detection over HTTP POST.
 *
 * The AR screen sends the upright JPEG frame (the same image it displays) as
 * base64 JSON to the dev server's `/api/ar/detect`, which runs the same
 * face_landmark model on the PC and returns 468 normalized landmarks.
 */
export interface ServerSourceInfo {
  face: boolean;
  presence: number;
  runs: number;
  ms: number;
  error?: string;
}

export interface ServerFusionInfo {
  method?: string;
  distance?: number;
  sources?: number;
}

export interface ServerDetectOutcome {
  face: { landmarks: Pt[]; presence: number } | null;
  bestPresence: number;
  runs: number;
  ms: number;
  sources?: { t1?: ServerSourceInfo; t3?: ServerSourceInfo };
  fusion?: ServerFusionInfo;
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
  landmarks?: [number, number, number?][];
  sources?: { t1?: ServerSourceInfo; t3?: ServerSourceInfo };
  fusion?: ServerFusionInfo;
}

function parseSource(raw: ServerSourceInfo | undefined): ServerSourceInfo | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  return {
    face: Boolean(raw.face),
    presence: Number(raw.presence) || 0,
    runs: Number(raw.runs) || 0,
    ms: Number(raw.ms) || 0,
    error: typeof raw.error === 'string' ? raw.error : undefined,
  };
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
    const sources = {
      t1: parseSource(data.sources?.t1),
      t3: parseSource(data.sources?.t3),
    };
    if (!data.face || !Array.isArray(data.landmarks)) {
      return { face: null, bestPresence: presence, runs, ms, sources, fusion: data.fusion };
    }
    const landmarks: Pt[] = data.landmarks.map((p) => ({ x: p[0], y: p[1], z: p[2] ?? 0 }));
    return {
      face: { landmarks, presence },
      bestPresence: presence,
      runs,
      ms,
      sources,
      fusion: data.fusion,
    };
  } finally {
    clearTimeout(timer);
  }
}
