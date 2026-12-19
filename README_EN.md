<div align="center">
  <img src="icon-plan-a-512.png" width="108" height="108" alt="MirrorStation Logo" />
  <h1>MirrorStation · 镜站</h1>
  <p><strong>All-in-One Android Manager for AI API Relay Stations · Auto Check-In Ledger · Home Widgets · Mobile AI Workstation</strong></p>
  <p><a href="README.md">简体中文</a> | <strong>English</strong></p>

  <p>
    <img src="https://img.shields.io/badge/Version-v4.1.10-4338ca?style=flat-square" alt="Version" />
    <img src="https://img.shields.io/badge/Platform-Android%207.0%2B%20(API%2024--34)-10b981?style=flat-square" alt="Android" />
    <img src="https://img.shields.io/badge/Build-Zero%20Gradle%20%7C%20Native%20aapt2%20%2B%20d8-2563eb?style=flat-square" alt="Build" />
    <img src="https://img.shields.io/badge/Security-Android%20Keystore%20AES--256--GCM-f59e0b?style=flat-square" alt="Security" />
  </p>
</div>

---

## ✨ Overview

**MirrorStation (镜站)** is a lightweight, privacy-first Android application for managing multiple AI API relay stations alongside a built-in mobile AI workstation.

Without needing a desktop or external dependencies, you can monitor balances, connectivity, and available models across New API, Veloera, Sub2API, VoAPI, and generic relay stations—complete with background automated check-ins, an interactive earnings ledger, isolated multi-account sessions, adaptive home screen widgets, and a cross-station AI assistant with isolated local workspaces.

---

## 🚀 Key Features

### 1. Multi-Station Monitoring & Multi-Account Isolation
* **Broad Station Compatibility**: Supports standard tokens, API-key-only setups, and in-app web login compatible with Cloudflare Turnstile, GitHub / LinuxDo / Google OAuth, and Telegram authorization.
* **Strict Per-Account Isolation**: Each sub-account on the same station maintains its own isolated Cookie and LocalStorage snapshot to prevent session clobbering.
* **Station Notes & Quick Tags**: Add inline remarks and one-tap tags (`+赠送`, `+充值`, `+活动`, `+公益`, `+限速`) directly beneath the balance hero card and view them on the main station list.
* **Per-Station Network & Headers**: Configure custom JSON request headers and per-station proxy routing (System / Direct / HTTP / SOCKS5).

### 2. Automated Check-In & Interactive Earnings Ledger
* **Per-Station Check-In Hard Switch**: Disable check-ins on any station that doesn't support them from the detail page, custom check-in hub, edit form, or organize mode—cleanly skipping batch check-ins, trigger diagnostics, background schedules, and widget counters.
* **Visual Button Picker & Auto-Learning**: Tap check-in buttons directly inside the in-app WebView, record up to 4-step menu paths with spatial/semantic anchors, and automatically learn direct check-in APIs. Supports re-login check-ins, visit-to-claim stations, and challenge verification flows.
* **Earnings Ledger & Trend Chart**: Automatically logs every check-in reward with animated 7-day and 30-day interactive SVG bar charts (tap any bar to inspect daily earnings).

### 3. Batch Operations & Client Config Export
* **One-Tap Batch Utilities**: Run batch check-ins, connectivity checks, latency benchmarks, concurrent model fetching and per-model verification, automated re-login for expired accounts, and passive/batch API key capture.
* **Instant Client Config Export**: Generate and copy ready-to-use configurations for **Claude Code**, **Codex CLI**, **curl**, and **Generic JSON**.

### 4. Native Background Scheduling & Home Screen Widgets
* **Runs Even When Swiped Away**: Uses Android's native `JobScheduler` and `AlarmManager` for daily scheduled check-ins and 30-minute silent refreshes, with notification summaries, session-expiry alerts, and low-balance warnings.
* **Adaptive Home Widgets**: Automatically adapts to widget height (2–6 station rows), displaying total balance, check-in progress, alerts, and one-tap Refresh / Check-In buttons.

### 5. Built-In Cross-Station AI Assistant & Mobile Workstation
* **Cross-Station Model Routing**: Aggregates models across all configured stations with smart auto-routing (Budget / Balanced / Flagship), fallback chain failover, side-by-side dual-model PK comparison, AI image generation, and a sketch/annotation canvas.
* **Zero-Key Web Search & Universal Attachments**: Built-in web search (plus optional Tavily acceleration), webpage reader, and image search; natively handles images (with automatic tall-screenshot slicing), PDFs, Word (`.docx`), Excel (`.xlsx`), PowerPoint (`.pptx`), ZIP archives, and arbitrary binary files.
* **Isolated Workspaces & Continuous Mode**: Create multiple isolated workspaces with scoped chat history and cross-session memory, mount device directories via SAF, import/export ZIP projects, connect to GitHub / Gitee / GitLab / Gitea, roll back file edits via automatic pre-write snapshots, run code in a built-in sandbox, keep long-running reasoning tasks alive with a foreground service, and optionally enable native Shell (with Termux PATH auto-injection) or Root tools.

### 6. Security, Encrypted Backup & Customization
* **Hardware-Backed Encryption**: API keys, credentials, and sensitive sessions are encrypted via Android Keystore (`AES-256-GCM`); includes biometric/device-credential App Lock (Launch / Sensitive Actions).
* **Encrypted Backup & WebDAV Sync**: Export backups locally or sync automatically over WebDAV using `PBKDF2-SHA256 + AES-256-GCM` passphrase encryption.
* **Refined UI & Diagnostics**: Light / Dark / System themes, 3-tier spring motion settings, haptic feedback, real-time DPI & font-size scaling, redacted diagnostic logs, and verified in-app GitHub Release updates.

---

## 🛠️ Architecture

Built with **zero Gradle and zero heavy AndroidX dependencies** using a pure native Android SDK + WebView hybrid pipeline for minimal APK size and fast builds:

| Path / File | Responsibility |
| :--- | :--- |
| `design-final.html` | Single-file frontend (UI, state management, spring motion system, operations & AI workstation) |
| `native-patch/src/.../MainActivity.java` | Main host activity, JS-Native bridge, per-account cookie isolation, App Lock & updater |
| `native-patch/src/.../LoginActivity.java` | In-app login, visual button picker, automated check-in runner & key capture WebView |
| `native-patch/src/.../MirrorNativeKit.java` | Keystore vault, WebDAV sync, proxy routing, background sync scheduler & redacted logs |
| `native-patch/src/.../WorkspaceKit.java` | Streaming SSE, web/image search, Office/PDF parsing, workspace files/snapshots, Git connectors & Shell |
| `native-patch/src/.../MirrorWidgetProvider.java` | Native Android home screen widget rendering & broadcast actions |
| `native-patch/src/.../ContinuousTaskService.java` | Foreground keep-alive service for continuous autonomous reasoning tasks |
| `build-native-apk.sh` | Zero-Gradle native CLI build script (`aapt2` + `javac` + `d8` + `zipalign` + `apksigner`) |
| `.github/workflows/build-apk.yml` | GitHub Actions workflow for automated APK builds, signing, and Releases |

---

## 📦 Build & Installation

### Option 1: Prebuilt APK (Recommended)
Download the latest `jingzhan-v<version>-rust-web-mobile.apk` from **[Releases](../../releases)**. Subsequent updates can be verified (SHA-256 + signature check) and installed directly inside the app via **Tools → Check for Updates**.

### Option 2: GitHub Actions
1. Fork this repository.
2. Configure your own signing secrets under `Settings → Secrets and variables → Actions`: all four of `KEYSTORE_BASE64`, `KEYSTORE_PASS`, `KEY_ALIAS`, and `KEY_PASS` are required (a partial set fails the build). Never publish builds signed with someone else's keystore.
3. Pushing changes or triggering the workflow manually under the **Actions** tab only produces a build artifact; a Release is published only when you push a `v*` tag (e.g. `v4.0.98`, which must match the manifest versionName).

### Option 3: Local Native Build (Zero Gradle)
Requirements: JDK 17, bash, Android SDK (`platforms;android-34` & `build-tools;34.0.0`, pinned — the script errors with install hints if missing), and `zip`.

```bash
chmod +x build-native-apk.sh
./build-native-apk.sh
```

Or pass a custom keystore and output path (passwords via environment only, never argv):

```bash
KEYSTORE_PASS=<store_pass> KEY_PASS=<key_pass> ./build-native-apk.sh <keystore_path> <key_alias> <output_apk>
```

---

## 🔒 Privacy & Disclaimer

* **Local-First by Design**: All station URLs, API keys, credentials, and chat logs stay encrypted on your device (or your own WebDAV server). There is no third-party telemetry or tracking.
* **Notice**: MirrorStation is intended as a personal API management and developer productivity tool. Please comply with the terms of service of your API providers, safeguard your credentials and backup passphrases, and enable advanced Shell / Root options only when you fully understand the security implications.

## 📄 License

This project is open-sourced under the MIT License. See [LICENSE](LICENSE) for details.
