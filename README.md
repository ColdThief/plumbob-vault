# Plumbob Vault

An ad-free desktop vault for managing *The Sims 4* mods & custom content, built with Electron, React, TypeScript, Vite, Tailwind CSS, and SQLite (`sql.js`).

## Key Features

- **Standard `.packageOFF` / `.ts4scriptOFF` Toggling**
  - Recognizes existing `*OFF` files immediately and keeps full compatibility with File Explorer and other tools.
  - Per-file, bulk, folder-level, and whole-mod toggling.
- **Atomic Update Engine That Keeps Disabled Items Disabled**
  - Live on-disk `*OFF` snapshot before every update (even if toggled outside the app).
  - 3-tier file matching across updates: exact relative path → normalized version-stripped filename → internal DBPF TGI resource fingerprint.
  - 4-mode folder placement (**New Dedicated Folder**, **Existing Shared Folder (manifest-only)**, **Subfolder inside Existing Folder**, **Custom Subfolder Path**) with external CC/dependency detection.
  - Smart wrapper-folder flattening for `.zip`, `.rar`, `.7z`, and single `.package`/`.ts4script` files.
  - Pre-update rollback snapshots with **1-Click Rollback**.
- **CurseForge Integration & Multi-Site Update Matching**
  - Background MurmurHash2 fingerprint auto-matcher (`Match CurseForge`) supporting both standalone packages and extracted `.zip` archives.
  - 1-click **Direct Update** via CurseForge Core API (with automatic **Direct API** vs. **Browser Only** creator opt-out detection and built-in **Test Key** diagnostics).
  - **Assign / Fix Match** workflow to fix wrong matches, unlink individual files, search CurseForge by name, fetch metadata from any URL, or link an open **In-App Browser** page (`wicked.cc`, LoversLab, Patreon, Itch.io, GitHub, etc.) to local mods.
- **Persistent In-App Browser with Built-In Ad & Popup Shield**
  - Dedicated `persist:mod-browser` Electron session so **LoversLab** sign-ins, **`wicked.cc`** 18+ consents, and **CurseForge** sessions persist across restarts.
  - Multi-layer ad & popunder blocker (built-in rules + Ghostery EasyList/Tracking + strict popup/redirect guard) with Cloudflare Turnstile / hCaptcha / reCAPTCHA allowlisted.
  - Automatic download interception (`will-download`) straight into the **Update Preview Modal**.
- **Built for Large `Mods/` Folders**
  - Non-blocking Node Worker thread for scans, health checks, dry-run folder previews, and streaming CurseForge hashing.
  - Isolated per-folder SQLite vaults (1-click Live ↔ Sandbox switching with read-only dry-run previews).
  - Virtualized List & Thumbnail Grid views with lazy DBPF 2.1 thumbnail extraction (`localthumbcache.package` fallback), DBPF auto-categories, and custom column sorting.
- **Mod Profiles, 50/50 Troubleshooter & File Mover (Phase 6)**
  - **Mod Profiles (Loadouts):** Save and switch named enabled/`*OFF` presets in one click (plus Patch Day **Disable All Scripts** / **Vanilla Test** presets).
  - **50/50 Broken Mod Troubleshooter:** Guided binary-search wizard that snapshots your baseline `*OFF` files, splits suspects per round, supports Undo, and restores all other mods while keeping the culprit disabled.
  - **In-App File Mover:** Move files and folders inside `Mods/` while syncing `tracked_mods` manifests, checking `.ts4script` depth limits, preserving `*OFF` states, and pruning empty folders.
  - **Authenticated Browser Update Queue:** Step through Patreon, LoversLab, `wicked.cc`, and Browser-Only CurseForge pages sequentially inside the In-App Browser with optional Auto-Read version detection.
- **Mod Health & Cache Tools**
  - **Script Depth Guard** (`Resource.cfg` parsing + `.ts4script` max depth 1 with 1-click fix).
  - **SHA-256 Duplicate Finder**, payload-aware **DBPF TGI Conflict Scanner** (with Sims 4 **Load Order Winner** indicators and **Mark Expected / Dismiss** overrides), **Empty Folder Cleaner**, and allowlisted **Safe Game Cache Cleaner** (always moves files to Recycle Bin).

See [CHANGELOG.md](./CHANGELOG.md) for full release notes.

## Running Plumbob Vault

> On Windows PowerShell, use `npm.cmd` if execution policy blocks `npm.ps1`.

```powershell
# Install dependencies (and Electron binary if needed)
npm.cmd install
npm.cmd run setup:electron

# Production build + launch desktop app
npm.cmd start

# Launch already-built app immediately
node scripts/launch-electron.mjs

# Development mode (Vite hot reload + Electron)
npm.cmd run dev

# Run automated tests & TypeScript type-check
npm.cmd run typecheck
npm.cmd test
```

## Building Desktop Installers (Windows & macOS)

Packaging is configured via [`electron-builder.yml`](./electron-builder.yml) with custom icons in [`build/`](./build/).

### Windows (`x64` Installer + Portable `.exe`)

```powershell
# Build NSIS installer + Portable .exe into release/
npm.cmd run dist:win

# Fast unpacked directory build into release/win-unpacked/
npm.cmd run dist:win:dir

# Regenerate build/icon.{png,ico,icns} and public/icon.png from build/icon-raw.jpg
npm.cmd run icons:build
```

Outputs in `release/` (gitignored):
- `Plumbob-Vault-Setup-<version>.exe` — NSIS installer (custom install folder, Desktop & Start Menu shortcuts)
- `Plumbob-Vault-Portable-<version>.exe` — standalone portable executable
- `win-unpacked/Plumbob Vault.exe` — unpacked desktop build

### macOS (`arm64` Apple Silicon + `x64` Intel `.dmg` & `.zip`)

macOS builds must run on a Mac host (or macOS CI runner) because `.dmg` creation requires macOS tools:

```bash
npm install
npm run setup:electron
npm run dist:mac
```

Outputs in `release/`: `Plumbob-Vault-<version>-arm64.dmg`, `Plumbob-Vault-<version>-x64.dmg`, and matching `.zip` archives.

> **Note:** Unsigned local builds may trigger Windows SmartScreen ("More info → Run anyway") or macOS Gatekeeper (right-click → Open) until signed with a code-signing certificate.

### Automated Builds on Gitea Actions (Unraid `Gitea-Runner`)

Two workflows are included in [`.gitea/workflows/`](./.gitea/workflows/):
- **`ci.yml`** — runs `typecheck`, `vitest`, and `build` on pushes to `main` and pull requests.
- **`release.yml`** — runs on any `v*` tag push (e.g. `v0.7.1`) or manually from **Actions → Release Build & Publish → Run workflow**. It runs inside `electronuserland/builder:22-wine` on your existing Linux/Unraid Docker Gitea-Runner (no Windows VM needed), builds both `Plumbob-Vault-Setup-<version>.exe` and `Plumbob-Vault-Portable-<version>.exe`, generates `SHA256SUMS.txt`, extracts the matching release notes from `CHANGELOG.md`, and publishes them straight to **Gitea Releases**.

If your Gitea instance restricts the default Actions token from creating releases, add a Personal Access Token (with `write:repository` permission) as a repository secret named `RELEASE_TOKEN` in Gitea (**Repository Settings → Actions → Secrets**). If your Gitea domain sits behind Cloudflare (100 MB upload limit), you can also set `GITEA_INTERNAL_URL` (e.g. `http://<unraid-ip>:3000`) in **Repository Settings → Actions → Variables** so the Unraid runner uploads release assets directly over your LAN.

Plumbob Vault also includes a built-in **App Update Checker** (**Settings → Plumbob Vault App Updates**) that checks your Gitea Releases across all build types (Windows Installer, Windows Portable, and macOS), verifies `SHA256SUMS.txt` automatically, and lets you download and run updates in one click.

## Safe First-Run Sandbox

On first launch (or anytime via **Settings → Generate Fresh Sandbox**), Plumbob Vault can generate an isolated `Sandbox_Mods/` folder plus `SampleUpdateArchives/` so you can safely test `.packageOFF` preservation, updates, and 1-click rollbacks before connecting your real `Documents/Electronic Arts/The Sims 4/Mods` folder.
