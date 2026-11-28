// All Firebase wiring: App Check, Auth, Firestore, Remote Config and the three
// Firebase AI Logic model instances, one per inference mode.

import { initializeApp } from 'firebase/app';
import { initializeAppCheck, ReCaptchaEnterpriseProvider, ReCaptchaV3Provider } from 'firebase/app-check';
import { getAuth, onAuthStateChanged, signInAnonymously, type User } from 'firebase/auth';
import {
  addDoc,
  collection,
  getDocs,
  getFirestore,
  limit,
  orderBy,
  query,
  serverTimestamp,
  where,
} from 'firebase/firestore';
import { fetchAndActivate, getRemoteConfig, getString } from 'firebase/remote-config';
import { getAI, getGenerativeModel, GoogleAIBackend, InferenceMode, type GenerativeModel, type Part } from 'firebase/ai';
import { ANALYSIS_SCHEMA, CLOUD_SCHEMA, parseAnalysis, type Analysis, type ImageInput, type Source } from './analyze';
import { clampPattern, type Pattern } from './playbook';
import { firebaseConfig } from './firebase-config';

// App Check is required by Firebase AI Logic. Local development uses the debug provider;
// the token lives in .env.development.local (dev server only, never committed or built).
// Each env var is referenced directly so Vite inlines only the ones a build needs.
if (import.meta.env.DEV || import.meta.env.VITE_APPCHECK_DEBUG === 'true') {
  (self as unknown as { FIREBASE_APPCHECK_DEBUG_TOKEN: boolean | string }).FIREBASE_APPCHECK_DEBUG_TOKEN =
    import.meta.env.VITE_APPCHECK_DEBUG_TOKEN || true;
}

export const app = initializeApp(firebaseConfig);

const enterpriseKey = import.meta.env.VITE_RECAPTCHA_ENTERPRISE_KEY as string | undefined;
const v3Key = (import.meta.env.VITE_RECAPTCHA_V3_KEY as string | undefined) || 'debug-only';
initializeAppCheck(app, {
  provider: enterpriseKey ? new ReCaptchaEnterpriseProvider(enterpriseKey) : new ReCaptchaV3Provider(v3Key),
  isTokenAutoRefreshEnabled: true,
});

const auth = getAuth(app);
const db = getFirestore(app);

// Remote Config lets us switch the cloud model or tune routing without shipping a new build.
const remoteConfig = getRemoteConfig(app);
remoteConfig.settings.minimumFetchIntervalMillis = 60 * 60 * 1000;
remoteConfig.defaultConfig = {
  cloud_model: 'gemini-3.5-flash-lite',
};

const ai = getAI(app, { backend: new GoogleAIBackend() });

const DEVICE_CREATE_OPTIONS = {
  expectedInputs: [{ type: 'text' as const, languages: ['en'] }, { type: 'image' as const }],
  expectedOutputs: [{ type: 'text' as const, languages: ['en'] }],
};

// 1. Private check: raw message, ONLY on this device. If Nano is missing it throws, and we
//    never silently fall back to the cloud with unredacted data.
const deviceModel = getGenerativeModel(ai, {
  mode: InferenceMode.ONLY_ON_DEVICE,
  onDeviceParams: {
    createOptions: DEVICE_CREATE_OPTIONS,
    promptOptions: { responseConstraint: ANALYSIS_SCHEMA },
  },
});

let cloudModelName = 'gemini-3.5-flash-lite';
let cloudModel: GenerativeModel = makeCloudModel(cloudModelName);

// 2. Second opinion: redacted text only, ALWAYS in the cloud, after the user agrees.
function makeCloudModel(model: string): GenerativeModel {
  return getGenerativeModel(ai, {
    mode: InferenceMode.ONLY_IN_CLOUD,
    inCloudParams: {
      model,
      generationConfig: { responseMimeType: 'application/json', responseJsonSchema: CLOUD_SCHEMA, temperature: 0.2 },
    },
  });
}

// 3. Family warning: no personal data in the input, so it can run anywhere.
//    PREFER_ON_DEVICE uses Nano when present and lets the SDK fall back to the cloud otherwise.
const familyModel = getGenerativeModel(ai, {
  mode: InferenceMode.PREFER_ON_DEVICE,
  onDeviceParams: { createOptions: { expectedInputs: [{ type: 'text', languages: ['en'] }], expectedOutputs: [{ type: 'text', languages: ['en'] }] } },
});

export async function initRemoteConfig(): Promise<string> {
  try {
    await fetchAndActivate(remoteConfig);
  } catch {
    // Offline or blocked: defaults apply.
  }
  const name = getString(remoteConfig, 'cloud_model') || cloudModelName;
  if (name !== cloudModelName) {
    cloudModelName = name;
    cloudModel = makeCloudModel(name);
  }
  return cloudModelName;
}

export function getCloudModelName(): string {
  return cloudModelName;
}

export type DeviceStatus = 'available' | 'downloadable' | 'downloading' | 'unavailable' | 'unsupported';

interface ChromeLanguageModel {
  availability(options?: object): Promise<string>;
}

/** Reads Chrome's Prompt API status for the UI badge. Inference itself always goes through Firebase AI Logic. */
export async function getDeviceStatus(): Promise<DeviceStatus> {
  const lm = (globalThis as unknown as { LanguageModel?: ChromeLanguageModel }).LanguageModel;
  if (!lm) return 'unsupported';
  try {
    const s = await lm.availability(DEVICE_CREATE_OPTIONS);
    return (['available', 'downloadable', 'downloading', 'unavailable'].includes(s) ? s : 'unavailable') as DeviceStatus;
  } catch {
    return 'unavailable';
  }
}

/** Must be called from a click (Chrome needs user activation to start the download). */
export function startDeviceModel(onProgress: (fraction: number) => void): Promise<void> {
  return deviceModel.initializeDeviceModel(onProgress);
}

function parts(prompt: string, image?: ImageInput): Array<string | Part> {
  const list: Array<string | Part> = [prompt];
  if (image) list.push({ type: 'inlineData', inlineData: { data: image.base64, mimeType: image.mimeType } });
  return list;
}

export async function runOnDevice(prompt: string, playbook: Pattern[], image?: ImageInput): Promise<{ analysis: Analysis; source: Source }> {
  const result = await deviceModel.generateContent(parts(prompt, image));
  return { analysis: parseAnalysis(result.response.text(), playbook), source: (result.response.inferenceSource as Source) ?? 'on_device' };
}

export async function runInCloud(prompt: string, playbook: Pattern[], image?: ImageInput): Promise<{ analysis: Analysis; source: Source }> {
  const result = await withRetry(() => cloudModel.generateContent(parts(prompt, image)));
  return { analysis: parseAnalysis(result.response.text(), playbook), source: (result.response.inferenceSource as Source) ?? 'in_cloud' };
}

export async function writeFamilyWarning(analysis: Analysis): Promise<{ text: string; source: Source }> {
  const prompt = `Write a short WhatsApp message (max 60 words) warning my family about a scam I just received.
Scam type: ${analysis.scamType}. Warning signs: ${analysis.redFlags.join('; ')}.
Use simple, calm English. Say what to do if they get the same message. No personal details, no links, no phone numbers, no emojis.`;
  const result = await withRetry(() => familyModel.generateContent(prompt));
  return { text: result.response.text().trim(), source: (result.response.inferenceSource as Source) ?? 'in_cloud' };
}

async function withRetry<T>(fn: () => Promise<T>, tries = 3): Promise<T> {
  let lastError: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e) {
      lastError = e;
      const msg = String((e as Error)?.message ?? e);
      if (!/503|429|overloaded|unavailable|fetch/i.test(msg)) throw e;
      await new Promise((r) => setTimeout(r, 800 * 2 ** i));
    }
  }
  throw lastError;
}

// ---------- Community playbook (Firestore) ----------

let currentUser: User | null = null;
const userReady = new Promise<User | null>((resolve) => {
  onAuthStateChanged(auth, (u) => {
    currentUser = u;
    if (u) resolve(u);
  });
  signInAnonymously(auth).catch(() => resolve(null));
});

/** Patterns a reviewer has approved. Unreviewed submissions never reach anyone's prompt. */
export async function loadCommunityPatterns(): Promise<Pattern[]> {
  try {
    const q = query(collection(db, 'patterns'), where('approved', '==', true), orderBy('createdAt', 'desc'), limit(10));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => clampPattern({ ...(d.data() as Partial<Pattern>), id: `community-${d.id}` }, 'community'))
      .filter((p): p is Pattern => p !== null);
  } catch {
    return [];
  }
}

export async function submitPattern(p: Pattern): Promise<void> {
  const user = currentUser ?? (await userReady);
  if (!user) throw new Error('Could not sign in to share the pattern.');
  await addDoc(collection(db, 'patterns'), {
    name: p.name,
    signals: p.signals,
    advice: p.advice,
    approved: false,
    uid: user.uid,
    createdAt: serverTimestamp(),
  });
}
