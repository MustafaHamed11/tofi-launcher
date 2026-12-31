# TOFI Launcher

<p align="center"><img src="assets/icon.png" width="120" alt="TOFI Launcher logo"></p>

**Identity:** purple gradient (violet `#7c3aed` → magenta `#c026d3`), white **T** mark with a play-triangle cutout, soft Neumorphism surfaces in light and dark.

A **Neumorphism** desktop game launcher for **any Windows PC** — gaming rigs, mid-range desktops, budget builds and laptops with integrated graphics alike.

On launch it automatically scans **your** PC: it reads your real specs (CPU, GPU, VRAM, RAM, storage, display resolution & refresh rate, Windows version), finds your installed games, and for every game generates **recommended graphics settings tailored to your hardware** — whatever that hardware is. Everything shown comes from the PC it runs on.

![Version](https://img.shields.io/badge/version-1.6.0-7c3aed) ![Platform](https://img.shields.io/badge/platform-Windows-0078d4) ![Electron](https://img.shields.io/badge/Electron-33-47848f) ![Style](https://img.shields.io/badge/style-Neumorphism-e0e5ec) ![License](https://img.shields.io/badge/license-MIT-green)

## ⬇️ Download

Grab the latest Windows build from **[Releases](https://github.com/MustafaHamed11/tofi-launcher/releases)** — unzip and double-click **`TOFI Launcher.exe`**. No installer, no account. (The exe is not code-signed yet, so Windows SmartScreen may warn once: **More info → Run anyway**.)

## 📸 Screenshots

| Library (portrait banners + playtime) | Optimize PC |
|---|---|
| ![Library](docs/screenshots/tofi-v16-library.png) | ![Optimize PC](docs/screenshots/tofi-v15-optimize-light.png) |

| Dark mode | My PC (auto-scanned specs) |
|---|---|
| ![Dark mode](docs/screenshots/tofi-dark.png) | ![My PC](docs/screenshots/tofi-mypc.png) |

## ✨ Features

- **My PC panel** — specs scanned from your PC on launch + Rescan button. Works with NVIDIA (GTX 10/16, RTX 20/30/40/50), AMD (RX 500/5000/6000/7000/9000), Intel Arc, and integrated graphics (Iris Xe, UHD, Radeon iGPU, shared memory).
- **Automatic game scan** — runs automatically on first launch when the library is empty, and anytime via "Scan for games": Steam (library folders + manifests, local cover cache), Epic Games, GOG, Xbox folders and common install folders (`C:\Games`, `D:\Games`, …) plus your own scan folders.
- **Manual add** — browse to any `.exe`, set a custom name and cover image. Edit/remove anytime.
- **Real game banners** — every card banner fills the portrait banner area edge-to-edge (`object-fit:cover`, centered, 2:3): Steam portrait art (`library_600x900`) first; if only wide header/capsule art exists it center-crops to fill the portrait area. Chain: local Steam librarycache → Steam CDN by appid (captured for every Steam game, backfilled for old libraries, known-title map for Epic/manual) → capsule → exe icon centered on the purple gradient → purple initials. Detail drawer uses the wide header banner, cover-fit.
- **Library** — neumorphic game cards, search, filter by platform/genre, sort by name / recently played / playtime, favorites, last played, and a **⏱ playtime chip** on every card (hours played in the launcher). **Deleted/uninstalled games disappear automatically** — library files are validated on launch and on every scan (Steam manifest included); a game on a disconnected external drive is kept with a **Drive offline** badge and Play disabled instead of being deleted. Removing a game manually adds it to a **Removed games** list in Settings so scans never re-add it (restore anytime). Starts empty until your PC is scanned.
- **Launch & tracking** — launch games directly; the launcher detects when a game closes and updates playtime. Running games get a RUNNING badge.
- **Recommended graphics settings (main feature)** — per game, your scanned specs are compared with known minimum/recommended requirements:
  - 3 presets: **Performance / Balanced / Quality**, best fit for your PC clearly marked with a reason referencing your detected hardware
  - Resolution, textures, shadows, effects, anti-aliasing, ray tracing (only where capable), **DLSS on RTX / FSR on AMD & GTX / XeSS on Intel**, FPS cap matched to your refresh rate (60–240Hz+), V-Sync advice, expected FPS range
  - Handles 720p / 1080p / 1440p / 4K and low-VRAM/shared-memory systems
- **Apply to config file** — for supported games, the chosen preset is written to the game's official config file (ini/xml) **only after a timestamped backup**, with **Restore backup**. Game binaries are never modified. Unsupported games get a copyable settings checklist instead. Applying is blocked with a warning while the game is running.
- **🚀 Optimize PC** — free up your PC before gaming, all from a real scan of your machine:
  - **🚀 Auto Optimize** — one click (Optimize page or Library header) **throttles safe background apps only** (Windows Efficiency Mode/EcoQoS + BelowNormal priority, priority-only fallback reported honestly) and shows a status pill; **Stop** restores everything. Throttled apps are **not frozen or disabled** — they stay responsive, and clicking one opens it instantly and restores full speed (lightweight pid-only foreground watcher, 1s poll, only while something is throttled/held).
  - **Background apps** list (grouped by app, RAM + approx. CPU%) categorized **Safe to pause** (OneDrive, Spotify, Discord, Teams, updaters, Adobe/Office helpers…), **Caution** (browsers, GPU/audio driver helpers, game stores, Widgets/shell-adjacent, unknown apps) and **🔒 Protected** (Windows Search/Start/taskbar/shell, security, drivers-critical, the launcher, the running game — can never be selected or touched, re-checked in the main process).
  - **Pause (hold)** is the explicit stronger manual option: freezes apps in place via `NtSuspendProcess` — zero CPU, nothing closed or lost; **click a held app to wake it**, or **Restore**. Already-held apps are never suspended twice (no stacked suspend counts), and resume drains the suspend count in a loop so apps always come back. **Close** asks apps to quit gracefully (never force-kill). Everything held/throttled is restored when TOFI closes, when a game ends, or on Stop; leftovers from a previous session are offered for restore on next launch (PID+name verified).
  - **Temp & cache cleanup** — scan sizes first (nothing deleted on scan), then clean selected: user temp, Windows temp, DirectX/GPU shader cache, thumbnail cache; Windows Update cache and Recycle Bin are **off by default**. Contents only, locked/in-use files skipped and reported honestly. Documents/Downloads/personal files are never touched. No admin elevation — inaccessible items are skipped.
  - **Quick wins** — Windows Game Mode toggle and High Performance power plan (previous plan saved, one click restores it). Safe and reversible only.
  - **🚀 Optimize & Play** in every game: throttles your selected safe apps (Efficiency Mode, nothing frozen; + optional temp/shader quick-clean), launches the game, and **auto-restores everything when the game closes**.
- **Purple Neumorphism design** — TOFI purple identity (violet→magenta gradients, purple Play buttons/playtime chips/covers), soft UI, soft dual shadows, inset pressed states, hover lift / press animations, light (`#e0e5ec`) and dark (`#2a2d34`) modes.
- **Offline & private** — library/settings stored locally in a JSON file. No account, no telemetry.

## 🚀 Run it

This is a desktop app — it scans your real PC, so it must run as the app (opening the HTML in a browser only shows a message asking you to open **TOFI Launcher.exe**).

From source, requires [Node.js](https://nodejs.org) 18+:

```bash
npm install
npm start
```

## 📦 Build a Windows installer / portable exe

```bash
npm run dist
```

Outputs an NSIS installer + portable `.exe` in `dist/` (electron-builder). Building the Windows target is best done on Windows.

## 🧪 Tests

```bash
npm test
```

Covers the recommendation engine (RTX/GTX/AMD/Intel/iGPU, 720p–4K), the Steam VDF/ACF + INI/XML config parsers, and Optimize PC safety logic (protected-process categorization, PID sanitization, temp-category whitelist).

## 🗂 Project structure

```
main.js            Electron main: specs scan (PowerShell CIM), game scanning, launching, config apply
preload.js         Secure IPC bridge
renderer/          Neumorphism UI (index.html, styles.css, app.js)
src/engine.js      GPU tier table, games requirements DB, presets & scoring (universal)
src/parsers.js     Steam KeyValues, INI, generic config key replacement
src/optimize.js    Optimize PC: categorization, throttle/pause scripts, wake logic, temp whitelist
src/banners.js     Banner art derivation + cover-fill fallback chain
src/library.js     Deleted-game pruning, offline-drive guard, removed-games ignore list
tests/test.js      Node unit tests
```

## ⚠️ Honest limits

- Auto-config apply supports games whose config format/keys are known (e.g. GTA V, RDR2, Hogwarts Legacy, Fortnite, Witcher 3). Other games use the copyable checklist — by design, the launcher never guesses at unknown config files.
- Cover art: Steam local cache, Steam CDN (needs internet), exe icon, your custom image, or a generated purple cover — in that order.
- Expected FPS is an estimate from GPU tier vs game demand at your resolution, not a benchmark.
- Xbox/Microsoft Store games in protected `WindowsApps` folders may not launch directly; add them manually if needed.
- Optimize PC: Auto Optimize throttles (Efficiency Mode + BelowNormal priority) rather than freezing, so apps stay responsive; manual Pause uses the Windows `NtSuspendProcess` API — a held app is frozen until resumed/woken by click. The launcher restores everything held/throttled on Stop, game exit and normal quit; if it is force-killed while apps are held, relaunching offers a verified restore (or use Task Manager's "Resume"). `C:\Windows\Temp` and the Windows Update cache may need admin — without it those files are skipped and reported, never forced. CPU% is an approx. 1-second measurement. Shader-cache cleaning makes games rebuild shaders on next launch (brief stutter possible).

## 🛡 How Optimize works (and safety)

- **Auto Optimize never freezes or disables anything.** It puts clearly optional background apps (Spotify, Discord, OneDrive, updaters…) into Windows **Efficiency Mode (EcoQoS)** with BelowNormal priority. They stay responsive, and **clicking one wakes it instantly** at full speed.
- **System processes are protected and can never be touched** — Windows Search, Start menu, taskbar/shell, security, audio/display-critical services, TOFI itself and the running game are locked out in the UI and re-checked in the main process before any action.
- **Manual Pause (freeze)** is the explicit stronger option (`NtSuspendProcess`); held apps wake on click or Restore, suspend counts are drained in a loop so apps always come back, and everything held/throttled is restored on Stop, game exit, and app quit.
- **Temp cleanup** only touches a whitelist of temp/cache folders, shows sizes first, deletes contents only after confirmation, and skips locked files. Personal files are never touched and no admin elevation is requested.

## 🔒 Privacy

- Everything is **local**: library, playtime and settings live in `%APPDATA%\TOFI Launcher` on your PC.
- **No accounts, no telemetry, no analytics.** The only network use is optional game banner art from Steam's CDN when local art is missing; offline, banners fall back to local cache / exe icon / generated covers.

## 🧰 Tech stack

- **Electron 33** (main + preload IPC bridge, context isolation) · vanilla HTML/CSS/JS renderer (Neumorphism, light/dark)
- **Node.js** main process: PowerShell CIM for specs, registry/manifest parsing for Steam/Epic/GOG/Xbox, `NtSuspendProcess`/EcoQoS via PowerShell P/Invoke for Optimize
- Pure, unit-tested modules in `src/` (recommendation engine, parsers, banners, library pruning, optimize safety)

## 🤝 Contributing

Issues and pull requests are welcome. Please keep the safety rules intact: protected system processes must never become pausable, Auto Optimize must never freeze apps, and game binaries must never be modified (official config files only, always with backup). Run `npm test` before submitting.

## 👥 Contributors

Built by **Mostafa Mohamed Mostafa Hamed** ([@MustafaHamed11](https://github.com/MustafaHamed11)) with **WOLF**, his Muse AI pair-programming assistant. See [CONTRIBUTORS.md](CONTRIBUTORS.md).

## 📄 License

[MIT](LICENSE) © 2026 Mostafa Hamed
