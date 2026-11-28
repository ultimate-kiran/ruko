// The scam playbook: short descriptions of scam patterns that the on-device model
// reads with every check. It starts with a built-in seed, grows when the cloud model
// spots a pattern it does not know (saved on this device), and can be shared with
// everyone through Firestore after review.

export interface Pattern {
  id: string;
  name: string;
  signals: string[];
  advice: string;
  source: 'built-in' | 'learned' | 'community';
}

export const SEED_PATTERNS: Pattern[] = [
  {
    id: 'digital-arrest',
    name: 'Digital arrest',
    signals: ['claims to be police, CBI, customs or a court', 'says you are under arrest on a video call', 'demands money to "clear your name"', 'tells you not to tell family'],
    advice: 'Police never arrest anyone over video or ask for money. Hang up and call 1930.',
    source: 'built-in',
  },
  {
    id: 'kyc-update',
    name: 'KYC or account block',
    signals: ['says your bank account, SIM or card will be blocked today', 'asks you to update KYC through a link', 'link domain is not the bank\'s own'],
    advice: 'Banks do not ask for KYC through SMS links. Open the bank\'s own app instead.',
    source: 'built-in',
  },
  {
    id: 'upi-collect',
    name: 'Receive money with your PIN',
    signals: ['says you have received money or a refund', 'asks you to enter your UPI PIN to receive it', 'sends a collect request or QR code'],
    advice: 'You never need a PIN to receive money. A PIN only ever sends money out.',
    source: 'built-in',
  },
  {
    id: 'otp-share',
    name: 'OTP request',
    signals: ['asks you to read out or forward an OTP', 'claims to be from the bank, delivery or support team'],
    advice: 'Never share an OTP with anyone, including people who say they are from your bank.',
    source: 'built-in',
  },
  {
    id: 'electricity',
    name: 'Electricity disconnection',
    signals: ['says power will be cut tonight', 'gives a personal mobile number to call', 'asks for a small payment or an app install'],
    advice: 'Check your bill in the official electricity board app or website, not via the number in the SMS.',
    source: 'built-in',
  },
  {
    id: 'task-job',
    name: 'Part-time task job',
    signals: ['offers money for liking videos or rating hotels', 'pays a small amount first', 'then asks you to "invest" to unlock bigger tasks'],
    advice: 'Real jobs never ask you to pay to earn. Stop and do not deposit more.',
    source: 'built-in',
  },
  {
    id: 'parcel',
    name: 'Parcel or customs fee',
    signals: ['says a parcel in your name has drugs or is held at customs', 'asks for a fee or to "verify" your ID'],
    advice: 'Courier companies do not call about illegal parcels. Hang up.',
    source: 'built-in',
  },
  {
    id: 'family-emergency',
    name: 'Family member in trouble',
    signals: ['new number claims to be a relative or friend', 'urgent request for money', 'cannot talk on the phone right now'],
    advice: 'Call the person on their known number before sending anything.',
    source: 'built-in',
  },
  {
    id: 'investment',
    name: 'Guaranteed returns',
    signals: ['promises high or guaranteed returns', 'WhatsApp or Telegram "stock tips" group', 'asks you to install a trading app from a link'],
    advice: 'Nobody can guarantee returns. Only use SEBI-registered brokers.',
    source: 'built-in',
  },
  {
    id: 'remote-access',
    name: 'Screen-sharing app',
    signals: ['asks you to install AnyDesk, TeamViewer or a "support" APK', 'promises to fix a refund or account issue'],
    advice: 'Never install apps a stranger asks for. They can see and control your phone.',
    source: 'built-in',
  },
];

const LEARNED_KEY = 'ruko.learnedPatterns';

export function clampPattern(p: Partial<Pattern>, source: Pattern['source']): Pattern | null {
  const name = String(p.name ?? '').trim().slice(0, 80);
  const advice = String(p.advice ?? '').trim().slice(0, 240);
  const signals = (Array.isArray(p.signals) ? p.signals : [])
    .map((s) => String(s).trim().slice(0, 120))
    .filter(Boolean)
    .slice(0, 6);
  if (!name || signals.length === 0) return null;
  const id = p.id ?? `${source}-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  return { id, name, signals, advice, source };
}

export function loadLearned(): Pattern[] {
  try {
    const raw = localStorage.getItem(LEARNED_KEY);
    const list = raw ? (JSON.parse(raw) as Partial<Pattern>[]) : [];
    return list.map((p) => clampPattern(p, 'learned')).filter((p): p is Pattern => p !== null);
  } catch {
    return [];
  }
}

export function saveLearned(pattern: Pattern): Pattern[] {
  const list = loadLearned().filter((p) => p.id !== pattern.id && p.name.toLowerCase() !== pattern.name.toLowerCase());
  list.unshift({ ...pattern, source: 'learned' });
  const trimmed = list.slice(0, 15);
  try {
    localStorage.setItem(LEARNED_KEY, JSON.stringify(trimmed));
  } catch {
    // Storage may be unavailable (private window). The pattern still applies for this session.
  }
  return trimmed;
}

/** Compact text for the model prompt. Kept short to fit Gemini Nano's context window. */
export function formatPlaybook(patterns: Pattern[]): string {
  return patterns
    .map((p, i) => `${i + 1}. ${p.name}: ${p.signals.join('; ')}.`)
    .join('\n');
}
