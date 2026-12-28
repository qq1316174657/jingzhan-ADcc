<div align="center">
  <img src="./icon-plan-a-512.png" width="110" height="110" alt="MirrorStation Logo" />
  <h1>MirrorStation · 镜站</h1>
  <p><strong>An All-in-One Android Client for AI API Relay Management, Automated Check-In, and On-Device Rust Multi-Protocol Aggregation Gateway</strong></p>
  <p><a href="./README.md">简体中文</a> | <strong>English</strong></p>

  <p>
    <img src="https://img.shields.io/badge/Version-v4.2.0-0071e3?style=flat-square" alt="Version" />
    <img src="https://img.shields.io/badge/Core-Rust%20%2B%20JNI-orange?style=flat-square&logo=rust" alt="Rust Core" />
    <img src="https://img.shields.io/badge/Platform-Android%207.0%2B%20(API%2024--34)-3DDC84?style=flat-square&logo=android" alt="Android" />
    <img src="https://img.shields.io/badge/Storage-SQLite%20WAL%20%2B%20Keystore-003B57?style=flat-square&logo=sqlite" alt="SQLite" />
    <img src="https://img.shields.io/badge/License-MIT-brightgreen?style=flat-square" alt="MIT License" />
  </p>
</div>

---

## Overview

**MirrorStation (镜站)** is a privacy-first Android client built for heavy users of AI API relay and mirror stations.

Designed with a **zero-Gradle, zero-AndroidX** hybrid stack — **Rust Core + Android Native + 100% Offline WebView + SQLite WAL** — it unifies multi-station balance and model monitoring, full-pipeline automated check-ins with silent re-login, an on-device local/LAN multi-protocol aggregation gateway, an exception diagnostics center, and native home screen widgets in one standalone mobile app.

---

## Key Features

### 1. Multi-Station Operations & Multi-Currency Ledger
- **Broad Family Support & Multi-Account Isolation**: Native adapters for New API, Veloera, Sub2API, VoAPI, generic relays, and keyless local engines (Ollama / vLLM / LM Studio). Sub-accounts on the same origin maintain isolated Cookie and WebStorage snapshots with cross-account collision guards.
- **Native-Currency Accounting & Spend Forecast**: Tracks USD, CNY, EUR, HKD, Points, Tokens, and Request Packs strictly in their original currencies without guessing exchange rates. Computes 7-day average daily spend, estimated runway, and net check-in vs. spend change while explicitly separating subscription cycles and key-limited quotas.
- **Smart Alerts & Customizable Views**: Toggleable spend-spike warnings (>= 2.5x 7-day daily average) and 3-day subscription expiry alerts; station starring, custom groups/tags, cross-station search, 3 UI density levels (Compact / Standard / Detailed), and customizable overview/tool tiles.
- **One-Tap Batch Utilities & Config Export**: Run batch connectivity probes, latency benchmarks, concurrent model discovery and per-model verification, automatic API key capture, and one-tap config export for **Claude Code**, **Codex CLI**, **curl**, and generic JSON.

### 2. Automated Check-In Engine, Silent Re-Login & StationPack
- **Dual-Track Concurrent Check-In**: Origin-disjoint API track + offscreen page track running in parallel; supports built-in family APIs, custom HTTP templates, visual multi-step menu/button picking, visit/first-login rewards, and silent GitHub / Linux.do / password re-login check-ins.
- **Anti-Double-Submit Guard & External Sync**: Station-day submit guards expire automatically across midnight, and unconfirmed submissions enforce read-only verification before any retry. Supports per-station explicit timezones (`tzOffsetMin`), cross-midnight check-in windows, and external check-in sync via a least-privilege Chrome userscript (`checkinAckKey`) or Android Share / `jingzhan://` deep links.
- **Declarative StationPack Hot-Adapters**: Pull community check-in templates online with 3-version safe rollback. Every StationPack request passes Rust hop-by-hop domain allowlist checks and native credential injection — raw secrets never enter plugin scope.
- **Background Silent Execution**: Combines the Rust background engine (`bg_engine`) with Android `JobScheduler` and `AlarmManager` for scheduled daily check-ins, 30-minute silent balance refreshes, adaptive widget updates, and summary notifications even when the app is swiped away.

### 3. On-Device Rust Local & LAN Aggregation Gateway
- **Multi-Protocol Passthrough & Translation**: Exposes OpenAI `/v1/chat/completions`, `/v1/responses`, Anthropic `/v1/messages`, native Gemini endpoints, Embeddings, and Image Generation/Edits (`/v1/images/generations`, `/v1/images/edits`). Supports bidirectional OpenAI <-> Anthropic translation (including SSE streaming) and optional non-streaming auto-continue on length truncation.
- **`auto/` Smart Routing & Per-Model Policies**: Strictly excludes deleted models and isolates image models from the text `auto/` pool. Configure exact or wildcard (`claude-*`) per-model policies (**Priority / Cost with unknown-price-not-free / Latency / Stability / Expiry-first**), session affinity, pre-TTFB failover, and model-family-scoped compatibility self-healing.
- **Per-Client Sub-Keys & Budget Controls**: Issue revocable per-client API keys with model allowlists, scoped `/v1/models` filtering, RAII concurrent request/token reservation, rollback on failure, anti-free-stream disconnect settlement, and restart-persistent usage tracking.
- **LAN Security & Observability**: Optional self-signed LAN TLS (new certs dynamically embed current private LAN IP SANs while existing valid certs are never silently rotated to protect pinned clients), offline route candidate inspector, and redacted real-time forwarding logs (TTFT, total latency, token usage, failover trail, client name, and active policy).

### 4. Exception Center, Health Archive & Performance Profiling
- **Unified Exception Handling Center**: Classifies and deduplicates persistent incidents across 5 categories (**Login / Network / Verification / Low Balance / Check-In**). Safe batch recovery only refreshes network failures and runs read-only checks on unconfirmed check-ins — never auto-relogging or double-submitting.
- **Measured Health Archive & Jank Recorder**: Displays 7-day availability and average latency, 30-day check-in rate, anonymized 30-day login faults, and gateway success rate from real retained samples (explicitly marking missing or low samples). Includes an opt-in 30-second performance recorder capturing Android window frame P95, main-thread long tasks, and active batch jobs with one-tap redacted export.

### 5. Security Foundation, Native Polish & Community Sharing
- **Hardware-Backed Security & Offline Storage**: 100% of app HTTP traffic routes through Rust `reqwest + rustls` with `SafeDnsResolver` (IPv4/IPv6 SSRF protection, Fake-IP proxy compatible). Credentials are encrypted via Android Keystore (`AES-256-GCM`) with biometric/device App Lock (wiping in-memory keys on lock). All 268 JS-Native bridge methods use default-deny `BridgeRegistry`. A 12-table SQLite WAL engine provides downgrade read-only protection, atomic temp-file writes, and local/WebDAV `AES-256-GCM` encrypted backups.
- **Liquid Glass UI & Native Integration**: Liquid Glass aesthetics, OKLCH dynamic palettes, and GPU-composited `0.5x` spring motion (`transform`/`opacity` only); light/dark adaptive home screen widgets, App Shortcuts, SHA-256 + signature-verified in-app updates, and a built-in community station/activity directory.

---

## Architecture

For full technical details, see [`RUST_WEB_ARCH.md`](./RUST_WEB_ARCH.md), [`PRODUCT.md`](./PRODUCT.md), and [`DESIGN.md`](./DESIGN.md).

```text
┌──────────────────────────────────────────────────────────────────┐
│                  Offline Web UI Layer (web/)                     │
│  Modular JS + TS Core + 8 CSS Layers (Liquid Glass & OKLCH)      │
│  100% Offline Single-File Bundle (design-final.html, Zero CDN)   │
├──────────────────────────────────────────────────────────────────┤
│              Android Native Layer (native-patch/)                │
│  Zero Gradle / Zero AndroidX · 18 Java Classes · 268 Bridge APIs │
│  SQLite WAL (12 Tables) · Keystore AES-256-GCM · App Widget      │
│  JobScheduler / AlarmManager · Offscreen WebView · App Updater   │
├───────────────────────────── JNI ────────────────────────────────┤
│                 Rust Core Layer (rust-core/)                     │
│  14 Modules · 0 unwrap/expect in Prod · catch_unwind FFI Safety  │
│  gateway · bg_engine · http/sse · protocol · stationpack         │
│  webdav · crypto/security · zip_ops                              │
└──────────────────────────────────────────────────────────────────┘
```

---

## Directory Structure

```text
.
├── rust-core/             # Rust core library (gateway, bg_engine, HTTP/SSE, protocol, StationPack, WebDAV, crypto, JNI)
├── native-patch/          # Android native source & resources (host Activity, SQLite engine, offscreen runners, widgets, updater)
├── web/                   # Modular frontend source (core modules, TS Core, Liquid Glass styles, regression test suite)
├── station-packs/         # Declarative StationPack community index & hot-adapter configs
├── cloudbase/             # Community sharing backend (11 CloudBase functions + full test suite)
├── scripts/               # Web bundler, UI audit, Rust build-stamp checker, bridge registry check & 9-step prebuild gate
├── .github/workflows/     # GitHub Actions CI for automated tests, Rust cross-compilation, and APK packaging
├── build-rust-web-apk.sh  # Atomic Rust Core + Web full APK build script
├── build-native-apk.sh    # Native layer APK build script
├── RUST_WEB_ARCH.md       # Full-stack Rust + Web + SQLite architecture docs
├── PRODUCT.md             # Product scope & engineering constraints
└── DESIGN.md              # Visual & motion design specification
```

---

## Download & Installation

Download the latest `jingzhan-v<version>-rust-web-mobile.apk` from **[Releases](../../releases)**. Subsequent updates can be verified (SHA-256 + signing certificate consistency) and installed in-place via **Tools -> Check for Updates** without losing local encrypted data.

---

## Build & Verification

### Option 1: GitHub Actions (Recommended)
The repository includes `.github/workflows/build-rust-web-apk.yml`. Push changes or trigger `workflow_dispatch` to run the full CI gate (Rust tests, TypeScript check, UI audit, Java `aapt2`/`javac`, Web & CloudBase tests), cross-compile `libmirror_core.so`, and produce a signed APK.

### Option 2: Local Build
> Prerequisites: JDK 17, Android SDK/NDK (API 34 + NDK r26), Rust + `cargo-ndk`, Node.js 20+, and Python 3.10+.

```bash
# 1. Run Rust core unit tests
cargo test --locked --manifest-path rust-core/Cargo.toml

# 2. Run frontend typecheck, bundle assembly, and regression suite
cd web && npm ci --no-audit --no-fund && npm run typecheck && npm test && cd ..
python3 scripts/build-web.py

# 3. Run the 9-step prebuild verification gate
./scripts/prebuild-verify.sh --strict-version

# 4. Atomically rebuild Rust .so and package a signed APK (e.g., arm64-v8a)
RUST_ABIS="arm64-v8a" ANDROID_MIN_API="24" ./build-rust-web-apk.sh signing/release.keystore <KEY_ALIAS>
```

> **Note**: Whenever `rust-core/` changes, keep the default `SKIP_RUST_BUILD=0` so `libmirror_core.so` and `.rust-build-stamp` are rebuilt atomically.

---

## Documentation

- [Rust + Web + SQLite Architecture (`RUST_WEB_ARCH.md`)](./RUST_WEB_ARCH.md)
- [Product Specification (`PRODUCT.md`)](./PRODUCT.md)
- [Design System (`DESIGN.md`)](./DESIGN.md)
- [简体中文文档 (`README.md`)](./README.md)

## License

Released under the [MIT License](./LICENSE).
