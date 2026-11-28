import './style.css';
import {
  buildCloudPrompt,
  buildDevicePrompt,
  prepareCloudPayload,
  shouldOfferSecondOpinion,
  type Analysis,
  type CheckInput,
  type ImageInput,
  type Receipt,
  type Source,
} from './analyze';
import {
  getCloudModelName,
  getDeviceStatus,
  initRemoteConfig,
  loadCommunityPatterns,
  runInCloud,
  runOnDevice,
  startDeviceModel,
  submitPattern,
  writeFamilyWarning,
  type DeviceStatus,
} from './firebase';
import { fileToImageInput } from './image';
import { SEED_PATTERNS, clampPattern, loadLearned, saveLearned, type Pattern } from './playbook';
import { SAMPLES } from './samples';

// ---------- tiny DOM helper (all model output goes through textContent, never innerHTML) ----------

type Child = Node | string | null | undefined | false;
function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<Record<string, string | boolean | EventListener>> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'class') node.className = String(v);
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) node.append(c);
  return node;
}

// ---------- state ----------

const state = {
  device: 'unsupported' as DeviceStatus,
  downloadPct: 0,
  community: [] as Pattern[],
  learned: loadLearned(),
  image: null as { input: ImageInput; previewUrl: string } | null,
  busy: false,
};

const playbook = (): Pattern[] => [...SEED_PATTERNS, ...state.learned, ...state.community];
const deviceReady = () => state.device === 'available';

// ---------- layout ----------

const app = document.getElementById('app')!;

const deviceBadge = h('span', { class: 'pill' });
const cloudBadge = h('span', { class: 'pill pill-cloud' }, 'Cloud: …');
const enableBtn = h('button', { class: 'btn btn-small', type: 'button' }, 'Download on-device model');

const textarea = h('textarea', {
  id: 'msg',
  rows: '6',
  placeholder: 'Paste the SMS, WhatsApp or email message you received…',
  'aria-label': 'Message to check',
});
const fileInput = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', hidden: true, 'aria-label': 'Screenshot' });
const imagePreview = h('div', { class: 'image-preview', hidden: true });
const checkBtn = h('button', { class: 'btn btn-primary', type: 'button' }, 'Check privately');
const routeNote = h('p', { class: 'route-note' });
const results = h('div', { class: 'results', 'aria-live': 'polite' });
const playbookList = h('ul', { class: 'playbook' });
const playbookCount = h('span', { class: 'muted' });

app.append(
  h(
    'header',
    { class: 'top' },
    h('div', { class: 'brand' }, h('img', { src: '/favicon.svg', alt: '', width: '36', height: '36' }), h('div', {}, h('h1', {}, 'Ruko'), h('p', { class: 'tagline' }, 'Stop before you pay.'))),
    h('div', { class: 'status' }, deviceBadge, cloudBadge),
  ),
  h(
    'main',
    {},
    h(
      'section',
      { class: 'card' },
      h('h2', {}, 'Got a message that feels off?'),
      h('p', { class: 'muted' }, 'Ruko reads it on your own device with Gemini Nano. Your OTPs, account numbers and contacts never leave your phone unless you choose a cloud second opinion, and then only after they are masked.'),
      textarea,
      h(
        'div',
        { class: 'row' },
        h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => fileInput.click() }, 'Add screenshot'),
        fileInput,
        h('span', { class: 'muted small' }, 'or try:'),
        ...SAMPLES.map((s) =>
          h('button', { class: 'chip', type: 'button', onclick: () => { textarea.value = s.text; clearImage(); textarea.focus(); } }, s.label),
        ),
      ),
      imagePreview,
      h('div', { class: 'row row-end' }, routeNote, checkBtn),
      h('div', { class: 'enable-row' }, enableBtn),
    ),
    results,
    h(
      'section',
      { class: 'card' },
      h('details', {}, h('summary', {}, h('strong', {}, 'Scam playbook '), playbookCount), h('p', { class: 'muted small' }, 'Gemini Nano reads these patterns with every check. The cloud adds new ones it spots; shared patterns are reviewed before anyone else gets them.'), playbookList),
    ),
  ),
  h(
    'footer',
    {},
    h('p', {}, 'Lost money to a scam? In India call ', h('strong', {}, '1930'), ' or report at cybercrime.gov.in.'),
    h('p', { class: 'muted small' }, 'Ruko gives guidance, not legal or financial advice. Built with Firebase AI Logic.'),
  ),
);

// ---------- status ----------

function renderStatus() {
  const labels: Record<DeviceStatus, string> = {
    available: 'On-device: ready',
    downloadable: 'On-device: not downloaded',
    downloading: `On-device: downloading ${state.downloadPct}%`,
    unavailable: 'On-device: not supported here',
    unsupported: 'On-device: needs desktop Chrome',
  };
  deviceBadge.textContent = labels[state.device];
  deviceBadge.className = `pill ${deviceReady() ? 'pill-ok' : state.device === 'downloading' ? 'pill-wait' : 'pill-off'}`;
  enableBtn.hidden = !(state.device === 'downloadable');
  cloudBadge.textContent = `Cloud: ${getCloudModelName()}`;
  checkBtn.textContent = deviceReady() ? 'Check privately' : 'Check (masked, in cloud)';
  routeNote.textContent = deviceReady()
    ? 'Runs on this device. Nothing is sent.'
    : `${deviceNotReadyText()} Ruko masks personal data and asks you before anything is sent.`;
  checkBtn.disabled = state.busy;
}

function deviceNotReadyText(): string {
  if (state.device === 'downloading') return 'The on-device model is still downloading, so for now';
  if (state.device === 'downloadable') return 'The on-device model is not downloaded yet, so for now';
  return 'This browser has no on-device model, so';
}

async function refreshDevice() {
  state.device = await getDeviceStatus();
  renderStatus();
}

enableBtn.addEventListener('click', async () => {
  state.device = 'downloading';
  renderStatus();
  try {
    await startDeviceModel((f) => {
      state.downloadPct = Math.round(f * 100);
      renderStatus();
    });
  } catch {
    // The status refresh below reports the real state.
  }
  await refreshDevice();
});

// ---------- playbook ----------

function renderPlaybook() {
  const list = playbook();
  playbookCount.textContent = `(${list.length} patterns: ${SEED_PATTERNS.length} built-in, ${state.learned.length} learned, ${state.community.length} community)`;
  playbookList.replaceChildren(
    ...list.map((p) =>
      h('li', {}, h('span', { class: `tag tag-${p.source}` }, p.source === 'learned' ? 'learned here' : p.source), h('strong', {}, p.name), h('span', { class: 'muted' }, ` — ${p.signals.join('; ')}`)),
    ),
  );
}

// ---------- image ----------

fileInput.addEventListener('change', async () => {
  const file = fileInput.files?.[0];
  if (!file) return;
  try {
    state.image = await fileToImageInput(file);
    imagePreview.replaceChildren(
      h('img', { src: state.image.previewUrl, alt: 'Screenshot to check' }),
      h('button', { class: 'btn btn-small btn-ghost', type: 'button', onclick: clearImage }, 'Remove'),
    );
    imagePreview.hidden = false;
  } catch {
    showError('Could not read that image. Try a PNG or JPEG screenshot.');
  }
  fileInput.value = '';
});

function clearImage() {
  state.image = null;
  imagePreview.hidden = true;
  imagePreview.replaceChildren();
}

// ---------- checking ----------

function currentInput(): CheckInput | null {
  const text = textarea.value.trim().slice(0, 4000);
  if (!text && !state.image) return null;
  return { text, image: state.image?.input };
}

checkBtn.addEventListener('click', async () => {
  const input = currentInput();
  if (!input) {
    textarea.focus();
    return;
  }
  if (deviceReady()) await checkOnDevice(input);
  else showConsent(input, null);
});

async function checkOnDevice(input: CheckInput) {
  setBusy(true, 'Reading it on your device with Gemini Nano… (can take 10–30 seconds on a laptop; nothing is sent)');
  const t0 = performance.now();
  try {
    const list = playbook();
    const { analysis, source } = await runOnDevice(buildDevicePrompt(input.text, list, Boolean(input.image)), list, input.image);
    showResult(input, analysis, source, performance.now() - t0, null);
  } catch (e) {
    // On-device failed (model evicted, unsupported input…). Never fall back silently with raw data.
    await refreshDevice();
    showConsent(input, `The on-device model could not run (${shortError(e)}).`);
  } finally {
    setBusy(false);
  }
}

async function checkInCloud(input: CheckInput, receipt: Receipt) {
  setBusy(true, 'Asking the cloud with masked data…');
  const t0 = performance.now();
  try {
    const list = playbook();
    const { analysis, source } = await runInCloud(buildCloudPrompt(receipt.sentText, list, receipt.imageSent), list, receipt.imageSent ? input.image : undefined);
    showResult(input, analysis, source, performance.now() - t0, receipt);
  } catch (e) {
    showError(`The cloud check failed: ${shortError(e)}. Check your connection and try again.`);
  } finally {
    setBusy(false);
  }
}

// ---------- consent + receipt (shown BEFORE anything leaves the device) ----------

function receiptView(r: Receipt): HTMLElement {
  const chips = Object.entries(r.redaction.counts).map(([k, n]) => h('span', { class: 'chip chip-static' }, `${n} × ${k}`));
  return h(
    'div',
    { class: 'receipt' },
    h('p', { class: 'small' }, h('strong', {}, 'Exactly what will be sent'), ` to ${r.model}:`),
    h('pre', {}, r.sentText || '(no text)'),
    h('div', { class: 'row' }, chips.length ? h('span', { class: 'small muted' }, 'Masked on this device:') : h('span', { class: 'small muted' }, 'Nothing needed masking.'), ...chips),
    r.imageSent ? h('p', { class: 'warn small' }, 'Your screenshot will be sent as it is. Crop out names and numbers first, or paste the text instead.') : null,
  );
}

function showConsent(input: CheckInput, reason: string | null) {
  const receipt = prepareCloudPayload(input, getCloudModelName());
  results.replaceChildren(
    h(
      'section',
      { class: 'card consent' },
      h('h2', {}, 'Ask the cloud?'),
      h('p', { class: 'muted' }, reason ?? `${deviceNotReadyText()} this check needs the cloud.`),
      receiptView(receipt),
      h(
        'div',
        { class: 'row row-end' },
        h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => results.replaceChildren() }, 'Cancel'),
        h('button', { class: 'btn btn-primary', type: 'button', onclick: () => checkInCloud(input, receipt) }, 'Send masked version'),
      ),
    ),
  );
}

// ---------- results ----------

const VERDICT_TEXT = { scam: 'Scam', suspicious: 'Be careful', safe: 'Looks safe' } as const;

function showResult(input: CheckInput, a: Analysis, source: Source, ms: number, receipt: Receipt | null) {
  const where =
    source === 'on_device'
      ? h('span', { class: 'pill pill-ok' }, `Checked on this device in ${(ms / 1000).toFixed(1)}s · nothing sent`)
      : h('span', { class: 'pill pill-cloud' }, `Checked in the cloud in ${(ms / 1000).toFixed(1)}s · masked data only`);

  const card = h(
    'section',
    { class: `card result result-${a.verdict}` },
    h('div', { class: 'verdict-row' }, h('div', { class: 'verdict' }, VERDICT_TEXT[a.verdict]), h('div', { class: 'risk' }, h('span', {}, `${a.risk}`), h('small', {}, '/100 risk'))),
    h('div', { class: 'meter' }, h('div', { class: 'meter-fill', style: `width:${a.risk}%` })),
    h('p', {}, h('strong', {}, 'Type: '), a.scamType, h('span', { class: 'muted small' }, ` · confidence ${a.confidence}`)),
    a.redFlags.length ? h('div', {}, h('h3', {}, 'Warning signs'), h('ul', {}, ...a.redFlags.map((f) => h('li', {}, f)))) : null,
    a.whatToDo.length ? h('div', {}, h('h3', {}, 'What to do'), h('ol', {}, ...a.whatToDo.map((f) => h('li', {}, f)))) : null,
    h('div', { class: 'row' }, where),
  );

  const extras: HTMLElement[] = [];

  if (receipt) extras.push(h('details', { class: 'card' }, h('summary', {}, 'Receipt: what left your device'), receiptView(receipt)));

  if (source === 'on_device' && shouldOfferSecondOpinion(a)) {
    extras.push(
      h(
        'section',
        { class: 'card' },
        h('h3', {}, 'Not sure? Get a cloud second opinion'),
        h('p', { class: 'muted small' }, 'Gemini in the cloud knows more scam patterns. You will see the masked message before it is sent.'),
        h('button', { class: 'btn', type: 'button', onclick: () => showConsent(input, 'The on-device check was not confident.') }, 'Review and send masked version'),
      ),
    );
  } else if (source === 'on_device') {
    extras.push(
      h(
        'div',
        { class: 'row' },
        h('button', { class: 'btn btn-small btn-ghost', type: 'button', onclick: () => showConsent(input, 'You asked for a cloud second opinion. It can also teach this device new scam patterns.') }, 'Ask the cloud too (masked)'),
      ),
    );
  }

  if (a.newPattern && source === 'in_cloud') {
    const p = clampPattern(a.newPattern, 'learned');
    const known = p && playbook().some((x) => x.name.toLowerCase() === p.name.toLowerCase());
    if (p && !known) {
      state.learned = saveLearned(p);
      renderPlaybook();
      const shareBtn = h('button', { class: 'btn btn-small', type: 'button' }, 'Share with everyone (reviewed first)');
      shareBtn.addEventListener('click', async () => {
        shareBtn.disabled = true;
        try {
          await submitPattern(p);
          shareBtn.textContent = 'Sent for review. Thank you!';
        } catch (e) {
          shareBtn.disabled = false;
          shareBtn.textContent = `Could not share: ${shortError(e)}`;
        }
      });
      extras.push(
        h(
          'section',
          { class: 'card learned' },
          h('h3', {}, 'New pattern learned'),
          h('p', {}, h('strong', {}, p.name), ` — ${p.signals.join('; ')}`),
          h('p', { class: 'muted small' }, 'Added to this device\'s playbook, so Gemini Nano will spot it offline next time.'),
          shareBtn,
        ),
      );
    }
  }

  if (a.verdict !== 'safe') {
    const out = h('div', { class: 'family-out', hidden: true });
    const btn = h('button', { class: 'btn btn-small', type: 'button' }, 'Write a warning for my family');
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = 'Writing…';
      try {
        const { text, source: src } = await writeFamilyWarning(a);
        const copy = h('button', { class: 'btn btn-small btn-ghost', type: 'button' }, 'Copy');
        copy.addEventListener('click', async () => {
          try {
            await navigator.clipboard.writeText(text);
            copy.textContent = 'Copied';
          } catch {
            copy.textContent = 'Select the text to copy';
          }
        });
        out.replaceChildren(h('p', {}, text), h('div', { class: 'row' }, copy, h('span', { class: 'pill ' + (src === 'on_device' ? 'pill-ok' : 'pill-cloud') }, src === 'on_device' ? 'Written on this device' : 'Written in the cloud (no personal data in the request)')));
        out.hidden = false;
        btn.hidden = true;
      } catch (e) {
        btn.disabled = false;
        btn.textContent = `Try again (${shortError(e)})`;
      }
    });
    extras.push(h('section', { class: 'card' }, h('h3', {}, 'Warn your family'), h('p', { class: 'muted small' }, 'Scammers often try the same script on parents and grandparents.'), btn, out));
  }

  results.replaceChildren(card, ...extras);
  card.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function showError(msg: string) {
  results.replaceChildren(h('section', { class: 'card error', role: 'alert' }, h('p', {}, msg)));
}

function setBusy(busy: boolean, label?: string) {
  state.busy = busy;
  if (busy && label) results.replaceChildren(h('section', { class: 'card loading' }, h('div', { class: 'spinner', 'aria-hidden': 'true' }), h('p', {}, label)));
  renderStatus();
}

function shortError(e: unknown): string {
  const msg = String((e as Error)?.message ?? e);
  return msg.replace(/^Firebase(Error)?:?\s*/i, '').slice(0, 120);
}

// ---------- boot ----------

renderStatus();
renderPlaybook();
void refreshDevice();
// Keep the badge honest while Chrome downloads the model in the background.
setInterval(() => {
  if (state.device === 'downloading' || state.device === 'downloadable') void refreshDevice();
}, 15000);
void initRemoteConfig().then(renderStatus);
void loadCommunityPatterns().then((list) => {
  state.community = list;
  renderPlaybook();
});
