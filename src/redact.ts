// Deterministic, on-device redaction. Runs before anything is sent to the cloud,
// so the cloud model only ever sees the shape of a scam, never the victim's data.

export type RedactionKind =
  | 'LINK_PATH'
  | 'EMAIL'
  | 'UPI_ID'
  | 'CARD'
  | 'ID_NUMBER'
  | 'BANK_CODE'
  | 'PHONE'
  | 'OTP'
  | 'ACCOUNT';

export interface RedactionResult {
  text: string;
  counts: Partial<Record<RedactionKind, number>>;
  total: number;
}

interface Rule {
  kind: RedactionKind;
  pattern: RegExp;
  replace: (match: string, ...groups: string[]) => string;
}

const tag = (kind: RedactionKind) => `[${kind}]`;

// Order matters: links and emails first so their digits are not caught by number rules.
const RULES: Rule[] = [
  {
    // Keep the domain (it is the most useful scam signal), drop path and query (tokens, IDs).
    kind: 'LINK_PATH',
    pattern: /\b((?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?)(\/[^\s]*)/gi,
    replace: (_m, host: string) => `${host}/${tag('LINK_PATH')}`,
  },
  {
    kind: 'EMAIL',
    pattern: /\b[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\b/gi,
    replace: () => tag('EMAIL'),
  },
  {
    // UPI handles look like name@okaxis: an @ with no dot-domain after it.
    kind: 'UPI_ID',
    pattern: /\b[a-z0-9._-]{2,}@[a-z]{2,}\b(?!\.)/gi,
    replace: () => tag('UPI_ID'),
  },
  {
    kind: 'CARD',
    pattern: /\b(?:\d[ -]?){12,18}\d\b/g,
    replace: (m) => (luhnValid(m.replace(/\D/g, '')) ? tag('CARD') : m),
  },
  {
    // Aadhaar (4-4-4) and PAN.
    kind: 'ID_NUMBER',
    pattern: /\b\d{4}[ -]\d{4}[ -]\d{4}\b|\b[A-Z]{5}\d{4}[A-Z]\b/g,
    replace: () => tag('ID_NUMBER'),
  },
  {
    kind: 'BANK_CODE',
    pattern: /\b[A-Z]{4}0[A-Z0-9]{6}\b/g,
    replace: () => tag('BANK_CODE'),
  },
  {
    kind: 'PHONE',
    pattern: /(?:\+\d{1,3}[ -]?)?\b[6-9]\d{4}[ -]?\d{5}\b|\+\d{1,3}[ -]?\d{2,4}[ -]?\d{3,4}[ -]?\d{3,4}\b/g,
    replace: () => tag('PHONE'),
  },
  {
    // Codes of 4-8 digits that sit near an OTP-like word, in either order.
    kind: 'OTP',
    pattern: /\b(otp|code|pin|passcode|password|verification)(\D{0,20}?)(\d{4,8})\b|\b(\d{4,8})(\D{0,20}?)(?=\b(?:is your )?(?:otp|code|pin)\b)/gi,
    replace: (m, word?: string, gap?: string, _code?: string, code2?: string, gap2?: string) => {
      if (word !== undefined) return `${word}${gap ?? ''}${tag('OTP')}`;
      if (code2 !== undefined) return `${tag('OTP')}${gap2 ?? ''}`;
      return m;
    },
  },
  {
    kind: 'ACCOUNT',
    pattern: /\b\d{9,18}\b/g,
    replace: () => tag('ACCOUNT'),
  },
];

export function luhnValid(digits: string): boolean {
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

export function redact(input: string): RedactionResult {
  let text = input;
  const counts: Partial<Record<RedactionKind, number>> = {};
  for (const rule of RULES) {
    text = text.replace(rule.pattern, (...args: unknown[]) => {
      const match = args[0] as string;
      const groups = args.slice(1, -2).map((g) => g as string);
      const out = rule.replace(match, ...groups);
      if (out !== match) counts[rule.kind] = (counts[rule.kind] ?? 0) + 1;
      return out;
    });
  }
  const total = Object.values(counts).reduce((a, b) => a + (b ?? 0), 0);
  return { text, counts, total };
}
