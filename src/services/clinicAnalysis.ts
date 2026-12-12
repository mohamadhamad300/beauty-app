import RNFS from 'react-native-fs';
import { GEMINI_API_KEY } from '../config';

/**
 * Clinic-grade photo analysis helpers (dermoscopy + Wood's lamp photos).
 *
 * IMPORTANT SAFETY BOUNDARY: these analyze photos taken with external
 * hardware (a clip-on dermatoscope lens, or a 365nm UV flashlight in a dark
 * room). The phone itself cannot emit polarized/UV light or take lab
 * samples, so results are a screening aid that always escalates suspicious
 * findings to a real dermatologist. Never a diagnosis.
 */

const GEMINI_API =
  'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent';

export interface DermoscopyAnalysis {
  asymmetry: string;
  border: string;
  colors: string;
  diameterMmEstimate: string;
  evolvingFeatures: string;
  riskLevel: 'low' | 'needs-review' | 'prompt-review';
  summary: string;
  referralRecommended: boolean;
}

export interface WoodLampAnalysis {
  dominantColors: string[];
  interpretations: string[];
  summary: string;
  referralRecommended: boolean;
}

async function uriToBase64(uri: string): Promise<string> {
  const path = uri.startsWith('file://') ? uri.slice('file://'.length) : uri;
  return RNFS.readFile(path, 'base64');
}

async function analyzePhotoWithPrompt(
  imageUri: string,
  prompt: string,
): Promise<any> {
  if (!GEMINI_API_KEY) {
    throw new Error(
      'Gemini API key is not configured. Add it to src/config.ts (GEMINI_API_KEY) to enable clinic photo analysis.',
    );
  }
  const base64 = await uriToBase64(imageUri);
  const response = await fetch(`${GEMINI_API}?key=${GEMINI_API_KEY}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            { text: prompt },
            { inline_data: { mime_type: 'image/jpeg', data: base64 } },
          ],
        },
      ],
      generationConfig: { temperature: 0.2, maxOutputTokens: 1024 },
    }),
  });
  if (!response.ok) {
    throw new Error(`Gemini request failed (${response.status})`);
  }
  const data = await response.json();
  const text: string =
    data?.candidates?.[0]?.content?.parts?.map((p: any) => p.text ?? '').join('') ?? '';
  const jsonMatch = text.match(/\{[\s\S]*\}/);
  if (!jsonMatch) {
    throw new Error('Could not parse the analysis result. Please retake the photo.');
  }
  return JSON.parse(jsonMatch[0]);
}

const DERMOSCOPY_PROMPT = `You are a dermatology screening assistant analysing a dermoscopic photo of a skin lesion (taken with a clip-on dermatoscope lens). You are NOT making a diagnosis. Return ONLY a valid JSON object (no markdown) with this shape:
{
  "asymmetry": "description of symmetry of shape and color distribution",
  "border": "description of edge regularity",
  "colors": "number and types of colors seen (tan/brown/black/red/white/blue...)",
  "diameterMmEstimate": "estimated diameter in mm if a scale is visible, otherwise unknown",
  "evolvingFeatures": "any features suggesting change or concern",
  "riskLevel": "low" | "needs-review" | "prompt-review",
  "summary": "plain-language summary for the user",
  "referralRecommended": true/false
}
Rules: apply the ABCDE rule (Asymmetry, Border irregularity, Color variation, Diameter > 6mm, Evolution). If ANY ABCDE feature is present, set riskLevel to "needs-review" or "prompt-review" and referralRecommended to true. Never state a definite diagnosis (never say "this is melanoma" or "this is benign"). Always recommend professional dermatoscope examination by a dermatologist for pigmented lesions.`;

const WOODLAMP_PROMPT = `You are a dermatology screening assistant analysing a Wood's lamp (UVA 365nm, dark room) fluorescence photo of facial skin. You are NOT making a diagnosis. Return ONLY a valid JSON object (no markdown) with this shape:
{
  "dominantColors": ["list of fluorescence colors seen, e.g. blue-white, yellow-orange, green-yellow"],
  "interpretations": ["per-color plain-language interpretation"],
  "summary": "plain-language summary for the user",
  "referralRecommended": true/false
}
Reference fluorescence guide: healthy skin = faint uniform blue; dryness/dead-cell buildup = violet/pale white patches; sebum/acne = light yellow-orange fluorescence; fungal/bacterial infection = yellow-green to coral glow; depigmentation (vitiligo) = bright blue-white sharply demarcated areas; melasma depth shows by enhancement. If infection-like fluorescence, sharply demarcated depigmentation, or anything unusual is present, set referralRecommended to true. Never state a definite diagnosis.`;

export async function analyzeDermoscopyPhoto(
  imageUri: string,
): Promise<DermoscopyAnalysis> {
  return (await analyzePhotoWithPrompt(imageUri, DERMOSCOPY_PROMPT)) as DermoscopyAnalysis;
}

export async function analyzeWoodLampPhoto(
  imageUri: string,
): Promise<WoodLampAnalysis> {
  return (await analyzePhotoWithPrompt(imageUri, WOODLAMP_PROMPT)) as WoodLampAnalysis;
}
