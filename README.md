# Ruko — stop before you pay

**Ruko** ("stop" in Hindi) checks a suspicious SMS, WhatsApp message or screenshot and tells you, in plain words, whether it is a scam and what to do next.

It reads the message **on your own device** with Gemini Nano through **Firebase AI Logic hybrid inference**. A scam message is full of the victim's own data (OTPs, account numbers, UPI IDs, phone numbers), so Ruko never sends the raw message anywhere. When the device is unsure, or has no on-device model, Ruko masks personal data first, shows you **exactly** what would be sent, and only then asks Gemini in the cloud.

**Live demo: https://ruko-scam-shield.web.app** (desktop Chrome with Gemini Nano runs checks on-device; any other browser uses the masked cloud path)

Built for [#BuildHybridAI 2026](https://firebasehybridaihackathon.devpost.com/) · Web (Chrome) · Apache-2.0

## Who it is for

People in India who receive "digital arrest" calls, fake KYC links, "enter your PIN to receive a refund" requests and part-time task-job scams, and the family members who usually get asked "is this real?". The design target is a parent who pastes a message and needs a calm, clear answer in seconds, offline if need be, without handing their bank details to yet another service.

## How it uses Firebase AI Logic

Ruko uses **three model instances, one per inference mode**, chosen by what the data contains ([`src/firebase.ts`](src/firebase.ts)):

| Feature | Inference mode | Why |
|---|---|---|
| **Private check** of the raw message or screenshot | `ONLY_ON_DEVICE` | The input contains personal data. If Nano is missing it fails instead of silently uploading. |
| **Cloud second opinion** | `ONLY_IN_CLOUD` | Runs only on the masked text, only after the user approves the receipt. Uses a bigger Gemini model that knows more scam patterns. |
| **Family warning** message | `PREFER_ON_DEVICE` | The input is just the scam type and warning signs (no personal data), so the SDK may use Nano or fall back to the cloud freely. |

Every result shows where it ran, using the SDK's `inferenceSource` ("Checked on this device · nothing sent" or "Checked in the cloud · masked data only").

### The cloud teaches, the device runs

Gemini Nano reads a compact **scam playbook** with every check ([`src/playbook.ts`](src/playbook.ts)). When the cloud second opinion spots a tactic the playbook does not cover, it returns a generic description of it (no personal data). Ruko adds that pattern to **this device's** playbook, so next time Nano catches it offline. Users can also share a pattern with everyone; shared patterns are stored in Firestore unapproved and reach other devices only after review, so nobody can inject instructions into other people's prompts.

```mermaid
flowchart LR
  M[Message or screenshot] --> D{Gemini Nano on device?}
  D -- yes --> N[Private check, ONLY_ON_DEVICE]
  N -- confident --> R[Verdict + what to do]
  N -- unsure --> X[Mask personal data on device]
  D -- no --> X
  X --> C[User reviews receipt]
  C -- approves --> G[Gemini in cloud, ONLY_IN_CLOUD]
  G --> R
  G -- new tactic --> P[Playbook on this device]
  P --> N
  P -- share --> F[(Firestore, reviewed)]
  F --> P
```

### Other Firebase products

- **App Check** (required by AI Logic): reCAPTCHA provider in production, debug provider for local development.
- **Remote Config**: `cloud_model` picks the cloud Gemini model without a new release.
- **Authentication**: anonymous sign-in, so pattern submissions are tied to a user ID for abuse control.
- **Firestore**: the community playbook, protected by [security rules](firestore.rules) that only allow creating unapproved, size-limited patterns.
- **Hosting**: the live demo.

## Privacy by design

- **Masking runs on the device, in code, not by a model** ([`src/redact.ts`](src/redact.ts)): OTPs, phone numbers, UPI IDs, emails, card numbers (Luhn-checked), Aadhaar, PAN, IFSC, account numbers and link paths. Link **domains** are kept because they are the strongest scam signal.
- **Receipt before sending**: the exact text that will leave the device is shown, with counts of what was masked. Screenshots cannot be masked, so Ruko warns before sending one.
- **No silent fallback** for private data: the private check uses `ONLY_ON_DEVICE`.
- Model output is rendered with `textContent` only, and the prompts fence the message and playbook as data.

## Run it locally

Requirements: Node 20+, desktop Chrome 139+ for on-device inference.

1. **Enable the on-device model in Chrome.** In `chrome://flags`, enable **Prompt API** and **Prompt API Multimodal Input** (and **Gemma 4 for Built-in AI** if your Chrome has it), then relaunch.
2. **Create a Firebase project**, then in the console open **AI Services > AI Logic > Get started** and choose the **Gemini Developer API**. Register a web app. Enable **Anonymous** sign-in under Authentication and create a Firestore database.
3. Copy `.env.example` to `.env.local` and fill in your web app config.
4. Install and run:

   ```bash
   npm install
   npm run dev
   ```

5. Open the printed URL in Chrome, copy the **App Check debug token** from the browser console, and add it under **App Check > Apps > Manage debug tokens**. To keep the same token across restarts, put it in `.env.development.local` as `VITE_APPCHECK_DEBUG_TOKEN` (git-ignored, used only by the dev server). For a hosted build, register a reCAPTCHA Enterprise (Fraud Defense) key in App Check and set `VITE_RECAPTCHA_ENTERPRISE_KEY`.
6. Click **Download on-device model** once (Chrome needs a click to start the download).

Tests: `npm test` (masking, output parsing, routing and prompt budget).

Deploy: `npm run deploy` (builds, then deploys Hosting and Firestore rules with the Firebase CLI).

## What was built during the hackathon

Everything in this repository was written during the submission period (November 2026). No pre-existing code was reused apart from the open-source libraries in `package.json`. Built with help from Claude Code as an AI coding assistant.

## Limitations

- On-device inference needs desktop Chrome with Gemini Nano downloaded; other browsers use the masked cloud path.
- Masking is pattern-based. It does not remove personal names; the receipt lets users see and cancel.
- Ruko gives guidance, not legal or financial advice. Anyone who has lost money should call **1930** or report at cybercrime.gov.in.

## License

[Apache License 2.0](LICENSE)
