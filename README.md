# MiTax — Jamaica Edition

A desktop Electron app to import financial statements into [LunchMoney.app](https://lunchmoney.app), with Jamaica S04 tax return support.

---

## Installing a Release (pre-built)

Download the latest installer from the **[Releases](../../releases)** page:

| Platform | File | Notes |
|---|---|---|
| Windows | `MiTax-Setup-x.x.x.exe` | Run installer, launch from Start Menu |
| macOS | `MiTax-x.x.x.dmg` | Drag to Applications |
| Linux | `MiTax-x.x.x.AppImage` | `chmod +x` then run |

The app **checks for updates automatically** at startup and shows a banner when a new version is available. You can also trigger a manual check from the topbar at any time.

### First-launch security prompts (unsigned builds)

Current releases are **not code-signed**, so the OS shows a one-time warning the first time you run the app. This is expected — bypass it once and it won't ask again:

- **Windows** — Microsoft Defender SmartScreen shows *"Windows protected your PC."* Click **More info → Run anyway**.
- **macOS** — Gatekeeper says the app *"cannot be opened because the developer cannot be verified."* **Right-click (or Control-click) the app → Open → Open**. (Double-clicking won't offer the bypass.)
- **Linux** — no prompt; just `chmod +x` the AppImage and run.

### Auto-update support by platform

| Platform | Auto-update | Notes |
|---|---|---|
| Windows | ✅ Works | Update integrity is verified by the SHA-512 checksum in `latest.yml` over HTTPS. |
| Linux (AppImage) | ✅ Works | Same checksum verification. |
| macOS | ❌ **Not functional on unsigned builds** | Apple's updater (Squirrel.Mac) requires a valid signature, so on macOS you must **download each new release manually** from the Releases page. |

Signing (which removes the prompts above and enables macOS auto-update) requires paid certificates — an **Apple Developer Program** membership (~$99/yr) for macOS and a Windows code-signing certificate. The release workflow is already wired to sign automatically once those certificates are added as repo secrets (see `.github/workflows/release.yml`); until then, builds ship unsigned.

---

## Publishing an Update

When you're ready to release a new version:

### 1. Bump the version
Edit `package.json` → change `"version"` to the new number (e.g. `"1.2.0"`).

### 2. Commit and tag
```bash
git add package.json
git commit -m "chore: bump version to 1.2.0"
git tag v1.2.0
git push origin main --tags
```

### 3. GitHub Actions builds it automatically
Pushing a tag starting with `v` triggers `.github/workflows/release.yml`, which:
- Builds Windows (.exe), macOS (.dmg), and Linux (.AppImage) installers
- Creates a public GitHub Release and uploads all three installers

### 4. Users get notified
Within 5 seconds of launching the app, existing users see an **update available** banner with a one-click **"Download Now"** → **"Restart & Install"** flow.

---

## One-time GitHub setup (first release only)

1. Push the code to a **GitHub repository**
2. Confirm the `build.publish` owner/repo in `package.json` points at your release repo (currently `Bertitude/MiTax`)
3. Go to your repo → **Settings → Actions → General** → enable "Read and write permissions" for `GITHUB_TOKEN`
4. Tag a release (e.g. `v1.3.0`) and push — the build workflow will run

No extra secrets or code-signing certificates are required for basic builds. Code signing (to remove Windows "Unknown Publisher" warnings) can be added later via `WIN_CSC_LINK` secrets.

---

## Features

- **Drag & Drop** PDF/CSV statement importing
- **Auto-detects** institution: NCB, Scotiabank JA, JMMB, JN Bank, UNFCU, Wise, PayPal, Stripe, and generic fallback
- **Uploads** directly to your LunchMoney account via API
- **CSV export** in LunchMoney-compatible format
- **Coverage Tracker** — visual month-by-month grid per account, highlights missing months
- **Upload History** — full log of all imported statements
- **S04 Tax Return** — calculates Jamaica self-employed income tax (income tax, NIS, NHT, Education Tax)

---

## Quick Start

### 1. Install Node.js
Download from https://nodejs.org (v22 or later — required by better-sqlite3 13 / Electron 45 / pdfjs-dist 6)

### 2. Install dependencies
```bash
cd MiTax
npm install
```

### 3. Run the app
```bash
npm start
```

---

## Getting Your LunchMoney API Key

1. Log in at https://app.lunchmoney.app
2. Go to **Settings → Developers**
3. Click **Request Access Token**
4. Paste the token into the app under **Settings**

---

## Supported Institutions

| Institution | Type | Notes |
|---|---|---|
| NCB Jamaica | Bank | Chequing, savings, credit card |
| Scotiabank Jamaica | Bank | Chequing, savings, credit card |
| JMMB | Bank / Securities | Savings, investments, loans |
| JN Bank | Bank | Savings (JNLive e-statements) |
| UNFCU | Credit Union | Multi-account statements |
| Wise | International | Multi-currency |
| PayPal | International | USD statements |
| Stripe | International | Payout statements |
| Generic | Any | Fallback parser for unknown formats |

---

## S04 Tax Return

The S04 module calculates estimated Jamaica self-employed income tax (including reconciliation with single, multiple, or overlapping P24 employment records) using current TAJ rates:

- **Income Tax**: 25% on statutory income above the personal threshold up to $6M; 30% on statutory income above $6M
- **NIS**: 6% self-employed on net self-employed income up to the shared $5M annual insurable ceiling (P24 employment income consumes the ceiling first at the 3% employee rate, max $150,000; overlapping-employer overpayments are flagged for separate MLSS/TAJ refund)
- **NHT**: 3% self-employed on net self-employed income (no ceiling; P24 employment income is excluded as it is remitted via PAYE)
- **Education Tax**: 2.25% on post-NIS self-employed statutory income (no ceiling)
- **Allowable Business Expenses**: Actual wholly-and-exclusively incurred business expenses only (no standard deduction)
- **Personal Threshold**: Per-year TAJ values in `src/tax/s04.js` covering 2023–2026 and provisional 2027 ($1,978,212 weighted, pending TAJ's official April 2027 Technical Advisory)
- **P24 Reconciliation**: Supports optional Approved Pension / Superannuation deductions, PAYE credit and refundable overpayment calculation, and overlapping-employer warnings

> ⚠ This is an estimate only. Consult TAJ or a qualified accountant for official filing.

---

## File Structure

```
MiTax/
├── main.js              # Electron main process (IPC handlers)
├── preload.js           # Secure IPC bridge (contextBridge)
├── package.json
├── renderer/
│   ├── index.html       # UI
│   ├── app.js           # UI logic
│   └── styles.css       # Dark theme styles
├── test/                # node:test unit tests + fixtures
└── src/
    ├── parsers/
    │   ├── index.js     # Parser dispatcher + CSV + output validation
    │   ├── ncb.js  scotiabank.js  jmmb.js  jn.js  unfcu.js
    │   ├── wise.js  paypal.js  stripe.js  generic.js
    │   └── utils.js     # Shared date/sign helpers
    ├── pdf/extract.js   # pdfjs-dist text/coordinate extraction
    ├── lunchmoney.js    # LunchMoney API client
    ├── db.js            # Shared SQLite singleton (WAL, busy_timeout, FK, secure_delete)
    ├── lm-accounts.js   # Encrypted multi-account store (safeStorage)
    ├── tracker.js       # SQLite upload tracker
    ├── date-utils.js    # Timezone-safe date helpers
    ├── reconcile.js     # Statement ↔ LM reconciliation
    ├── filings.js  p24.js  payee-detect.js  payee-matcher.js  updater.js
    └── tax/
        └── s04.js       # Jamaica S04 tax calculator
```

---

## Adding a New Bank Parser

1. Create `src/parsers/yourbank.js`
2. Export a `parse(text, filePath)` function returning `{ institution, accountType, accountName, currency, period, transactions }`
3. Add a detection pattern in `src/parsers/index.js` under `INSTITUTION_PATTERNS`

---

## Data Storage

The app stores its SQLite database in your OS user data folder:
- **macOS**: `~/Library/Application Support/MiTax/` (dev: `.../mitax/`)
- **Windows**: `%APPDATA%\MiTax\` (dev: `%APPDATA%\mitax\`)
- **Linux**: `~/.config/MiTax/` (dev: `~/.config/mitax/`)
