# Changelog

All notable changes to **Plumbob Vault** are documented in this file.

Versioning convention:
- **`0.<phase>.0`** — Major development phases (full feature milestones).
- **`0.<phase>.<fix>`** — Targeted fixes and refinements to the current phase.

---

## [0.7.4] - 2026-12-02

### Added
- **Persistent Window Size, Position & Maximized State (`main.ts`, `db.ts`):**
  - Remembers your normal window bounds, display coordinates (with multi-monitor visibility validation if a monitor is disconnected), and maximized state across restarts.
- **App-Wide Back / Forward Navigation Chained with In-App Browser History (`App.tsx`, `BrowserPane.tsx`, `main.ts`, `preload.ts`, `normalize.ts`):**
  - Hardware Mouse4/Mouse5 buttons, Windows `WM_APPCOMMAND`, macOS trackpad swipes, and `Alt+Left`/`Alt+Right` now navigate across the entire Plumbob Vault app (`Mod Library`, `Tracked Updates`, `In-App Browser`, `Profiles & 50/50`, `Health & Tools`).
  - When opening a mod in the **In-App Browser**, **Back** steps backward through pages opened during that browser visit (skipping auto-download redirects) and then seamlessly returns to your previous app tab (e.g. **Tracked Updates**) once it hits the entry page.
- **First-Class Mod The Sims (`modthesims.info`) Support (`adapters.ts`, `normalize.ts`, `db.ts`, `TrackModModal.tsx`, `UpdatesView.tsx`):**
  - Added dedicated `modthesims` site detection, platform pill/filter, and HTML/browser parser stripping the `ModTheSims - ` title prefix, extracting the real creator username (never `Mod The Sims`), reading `Updated:`/`Uploaded:` dates (including day-first formats like `10th Aug 2025`), and extracting per-file download rows.
- **Live `Untracked Files` Count Badge in Sidebar Quick Views (`Sidebar.tsx`):**
  - Displays the live untracked file count and matching icon on **Untracked Files** so you can watch it drop as you match mods.
- **Untracked-Only Local File Picker & 1-Click Bulk Add in `TrackModModal` (`TrackModModal.tsx`):**
  - Filters the local **"+ Add Files"** picker to untracked files by default, adds an opt-in **`Show already-matched (N)`** toggle with clear `Matched: <Mod Name>` badges and `+ Reassign` buttons, and adds a 1-click **`+ Add all N matching`** action when searching.

### Fixed
- **False "Update Available" on Backfilled CurseForge Mods & Persistent "Mark Up to Date" (`normalize.ts`, `adapters.ts`, `db.ts`, `updater.ts`, `App.tsx`):**
  - Disabled the silent-hotfix file-date fallback for immutable CurseForge uploads when versions match (and added MurmurHash2 fingerprint short-circuiting against `latestFile.fileFingerprint`), stopping backfilled CC (e.g. 2022 files uploaded to CurseForge in 2024) from constantly flagging updates.
  - Persisted `acknowledgedRemoteUpdatedAt` on **Mark Up to Date** and Plumbob Vault installs so acknowledged uploads stay **Up to Date** across future **Check All** runs until a genuinely newer upload is published.
- **Auto-Sync Visited Tracked Mod Pages & Preserve Session Browser Checks on "Check All" (`BrowserPane.tsx`, `App.tsx`, `adapters.ts`, `main.ts`):**
  - Automatically syncs any tracked mod(s) whose source page finishes loading cleanly inside the visible In-App Browser (no extra **Read Version from Page** click required).
  - Reuses session-cached browser inspections during **Check All Updates** whenever background HTTP GET returns `HTTP 401/403/429/503` (e.g. LoversLab Cloudflare) instead of overwriting freshly verified mods back to `Check in Browser`.
- **`wicked.cc` Multi-File Downloads, Alphanumeric Versions (`LL.4.0`), & Release-Date Priority (`adapters.ts`):**
  - Extracts downloadable archive filenames on `wicked.cc` into `remoteFiles` (enabling the multi-file picker and **Target Download Filename Pattern** on multi-zip pages like `SI7_FemaleStripClubNeon_MERGED.zip`).
  - Matches alphanumeric-prefixed versions (`Current Version: LL.4.0`), prefers explicit versions and archive/title dates (`2025-12-19`) over generic page-edit `Updated:` timestamps, and parses plain-text `Updated: YYYY-MM-DD` fallbacks.
- **Generic Creator Website Version Detection & Library-Version Filtering (`adapters.ts`):**
  - Strips `<script>`, `<style>`, and HTML comments before version/date matching in `parseGenericHtml` (preventing phantom library versions like jQuery/Bootstrap `v3.5.0` from being scraped).
  - Detects custom creator release headings (`Public Release 2026.6.0` on `deaderpool-mccc.com`), archive links, and visible `Updated:` dates while ignoring Sims 4 game patch numbers (`1.130.60.1030`).
- **Full HTML Entity Decoding in Scraped Metadata (`adapters.ts`):**
  - Added `decodeHtmlEntities()` supporting named entities plus all decimal (`&#039;`, `&#8217;`), hex (`&#x27;`), and double-encoded entities so titles like `Nisa's Wicked Perversions` display cleanly.
- **Session-Cache Auto-Fill & CurseForge Empty-Search UX in `TrackModModal` (`TrackModModal.tsx`):**
  - Hydrating a cached URL now fills `Mod Name`, `Source Platform`, and untouched folder-guessed `Author` fields immediately from memory without overwriting manual edits.
  - Cleared stale CurseForge `"No mods found"` banners as soon as you edit the search input so it no longer appears to fail live on every keystroke.

---

## [0.7.3] - 2026-12-02

### Added
- **Automatic Pre-Upgrade SQLite Database Backups (`db.ts`):**
  - Automatically copies `plumbob-vault.sqlite` into `db-backups/plumbob-vault-v<old>-to-v<new>-<timestamp>.sqlite` before running schema migrations whenever the Plumbob Vault version changes, keeping the 5 most recent backups automatically.
- **Creator ReadMe & Instruction Viewer in Update Preview (`archive.ts`, `updater.ts`, `UpdatePreviewModal.tsx`, `main.ts`):**
  - Extracts creator ReadMe / instruction files (`.txt`, `.md`, `.pdf`, `.rtf`, `.docx`) from downloaded archives without installing them into `Mods/`.
  - Urgent instruction files (e.g. `ONLY_ONE_Package_PLEASEREAD.txt`) auto-expand in a prominent reference panel inside **Update Preview**, routine notes stay collapsed, and any file (including `.pdf`/`.rtf`) can be opened externally from staging with one click.
- **In-Archive Mutually Exclusive Flavor Conflict Detection & 1-Click Variant Switcher (`updater.ts`, `UpdatePreviewModal.tsx`):**
  - Detects when multiple `.package` files inside the same downloaded archive override the same Sims 4 DBPF resources (such as mutually exclusive flavor variants like `ExclusiveTraits` vs. `InclusiveTraits`).
  - Highlights conflicting variants with a warning banner and 1-click **`Keep only <variant> ON`** buttons that set sibling flavors to `.packageOFF` so Plumbob Vault automatically remembers your preferred variant on future updates.
- **Collapsible Destination Folder Inspector & Optional Leftover Cleanup (`UpdatePreviewModal.tsx`, `updater.ts`):**
  - Shows a collapsible **`Other Existing Files in Mods/<folder>/`** drawer inside **Update Preview** with inline search, surfacing possibly-related untracked leftovers at the top while clearly labeling files tracked by sibling mods so shared creator folders stay safe.
  - Supports marking leftover files for rollback-safe removal (backed up into `.plumbob-vault-backup/` and restored cleanly via **1-Click Rollback**).
- **Rendered Markdown Release Notes in App Update Modal (`AppUpdateModal.tsx`):**
  - Renders Gitea release notes with clean headings, nested bullet lists, **bold** callouts, `inline code` pills, clickable external links, and preserves lowercase `v0.7.x` version casing in the header.

### Fixed
- **Live Replace / Keep Disabled (`*OFF`) Detection for Existing Untracked Files & Auto-Folder Matching (`UpdatePreviewModal.tsx`, `updater.ts`):**
  - New-mod archive installs automatically detect if incoming filenames already exist in a `Mods/` subfolder (e.g. an existing creator folder) and default to safe **Shared Folder (Manifest)** mode.
  - Dynamically flags matching untracked files on disk as **`Replace`** or **`Kept OFF`** (including when switching target folders), preserves existing `.packageOFF` / `.ts4scriptOFF` disabled states, and creates rollback backups before overwriting any untracked file.
- **Global Multi-Pass DBPF Matcher with Filename Token Tie-Breaking (`updater.ts`):**
  - Upgraded the update matcher to run global Pass 1 (exact path) → Pass 2 (canonical filename) → Pass 3 (global DBPF TGI resource overlap + revision-normalized filename token similarity tie-breaker) so alphabetically earlier flavor variants (like `ExclusiveTraits`) can no longer steal the match from a closer-named installed variant (like `InclusiveTraits` → `InclusiveTraits2`).
- **Hardware Mouse Buttons 4 & 5 Inside Embedded In-App Browser (`webview-preload.ts`, `main.ts`, `BrowserPane.tsx`, `build-electron.mjs`, `electron-builder.yml`):**
  - Added a locked-down guest `<webview>` preload (exposing zero Node/Electron APIs to web pages) that captures hardware Mouse4 (Back) and Mouse5 (Forward) clicks directly inside the browser viewport on Windows/macOS/Linux.
- **CurseForge & LoversLab Back-Button Re-Download Loop (`normalize.ts`, `main.ts`, `BrowserPane.tsx`):**
  - Routed In-App Browser Back/Forward navigation (toolbar buttons and Mouse4/Mouse5) through a smart history navigator that skips transient download countdown/action entries (`/download/<fileId>`, `curseforge://`, `?do=download`) and suppresses phantom protocol re-triggers during Back/Forward transitions.
- **CurseForge `/files` & `/download` Metadata Cleanup (`adapters.ts`, `normalize.ts`, `updater.ts`, `UpdatePreviewModal.tsx`):**
  - Strips `/download/<id>` and `/files/<id>` subpaths from saved CurseForge Source URLs, ignores placeholder headings like `"Downloading..."`, extracts the CurseForge `UPLOADER` creator cleanly, and stops prefilling the archive filename stem as `Author`.
- **Date-Versioned Mods Stuck on "Update Available" After Fresh Download (`normalize.ts`, `UpdatePreviewModal.tsx`):**
  - Treats date-only remote versions (e.g. a Patreon post edited on Jul 21 without renaming an older Mar 21 zip) as **Up to Date** when the mod's on-disk files are strictly newer than the remote upload date, and defaults **Version Label** to the newer remote date when applying updates.

---

## [0.7.2] - 2026-11-30

### Added
- **Auto-Check Tracked Mod Updates on Launch (`App.tsx`, `SettingsModal.tsx`, `db.ts`):**
  - Quietly runs a background update check for tracked mods once per vault right after startup scanning completes (toggleable under **Settings → Automatically check tracked mods for updates on launch**, enabled by default).
- **On-Disk Date vs. Remote Upload Date Comparison Across All Sites (`normalize.ts`, `adapters.ts`, `db.ts`, `UpdatesView.tsx`):**
  - Compares each tracked mod's newest on-disk file modification date (`localMtimeMs`) against the website's file upload date across LoversLab (including per-file `?do=download` dates like `June 14` / `September 29`), Patreon, CurseForge, `wicked.cc`, and GitHub.
  - Prevents false "Update Available" flags when `Installed Version` is unset on freshly downloaded files, catches silent creator hotfixes/re-uploads (>48h newer than local files), and displays **`On disk`** vs. **`Uploaded`** dates right on **Tracked Updates** cards.
- **Mouse Back & Forward Button Navigation in In-App Browser (`main.ts`, `preload.ts`, `BrowserPane.tsx`):**
  - Wired hardware mouse Back/Forward thumb buttons (Windows `WM_APPCOMMAND` + `mouseup` buttons 3/4) and macOS trackpad horizontal swipes to navigate history inside the In-App Browser.
- **Session-Scoped URL Metadata Cache (`adapters.ts`, `main.ts`, `preload.ts`, `TrackModModal.tsx`):**
  - Caches scraped page metadata (including LoversLab/Patreon multi-file download lists) for the duration of the app session and across In-App Browser inspections so linking multiple mods from one page hydrates automatically with zero re-scraping.
  - Added a **`Re-fetch`** button in **Assign / Fix Match** whenever cached session metadata is active, and deduplicated shared-URL fetches during **Check All Updates**.
- **Collapsible Already-Assigned Downloads in Assign / Fix Match (`TrackModModal.tsx`):**
  - Hides multi-file downloads already assigned to sibling tracked mods on the same page behind a collapsible **`Show N already-assigned download(s)`** toggle (still expandable & selectable if a file inside a zip was missed earlier).
- **Enhanced Patreon Multi-File & Paywall Detection (`adapters.ts`):**
  - Improved Patreon SSR JSON + live DOM attachment extraction (per-file `created_at`/`updated_at` timestamps + `post-attachment-link` selectors) and added clear paywall feedback when a creator post is locked for non-members.

---

## [0.7.1] - 2026-11-28

### Added
- **Automated Gitea Actions CI & Release Workflows (`.gitea/workflows/release.yml`, `.gitea/workflows/ci.yml`, `scripts/publish-gitea-release.mjs`):**
  - Added `.gitea/workflows/release.yml` to run typecheck, unit tests, production bundle build, and Windows x64 NSIS Installer + Portable `.exe` packaging right on a Linux/Unraid Docker Gitea-Runner using `electronuserland/builder:22-wine` (no Windows VM required).
  - Triggered automatically when pushing a version tag (`v*`) or manually via **Run workflow** in Gitea Actions.
  - Added zero-dependency `scripts/publish-gitea-release.mjs` to extract the matching version's notes from `CHANGELOG.md`, generate/merge `SHA256SUMS.txt`, and create/update the Gitea Release idempotently.
  - Added `.gitea/workflows/ci.yml` to run `typecheck`, `vitest`, and `build` on pushes to `main` and pull requests.
- **Built-In Plumbob Vault App Update Checker for All Builds (`app-updater.ts`, `AppUpdateModal.tsx`, `SettingsModal.tsx`, `Sidebar.tsx`, `main.ts`, `preload.ts`):**
  - Checks Gitea Releases (`https://git.trevorstocks.ca/FaroeGames/plumbob-vault` by default) quietly on startup and on demand from **Settings → Plumbob Vault App Updates**.
  - Works across **all versions and build flavors** (Windows Installer, Windows Portable, macOS Apple Silicon, macOS Intel, and development builds), automatically matching the right installer/DMG asset while also listing every asset in the release.
  - Supports both public repos (zero config) and private Gitea repos (via an optional masked Personal Access Token in Settings, sent strictly to the configured Gitea origin).
  - Streams downloads directly into your `Downloads` folder with live progress, automatic **SHA-256 checksum verification** against `SHA256SUMS.txt`, 1-click **Run Installer & Quit** / **Open DMG** / **Show in Downloads**, and **Skip Version** persistence.

---

## [0.7.0] - 2026-11-28

### Added
- **Standalone Desktop Packaging for Windows & macOS (`electron-builder.yml`, `package.json`):**
  - Configured `electron-builder` to package **Plumbob Vault** for Windows x64 as both an **NSIS Installer** (`Plumbob-Vault-Setup-0.7.0.exe`, custom install folder + Desktop & Start Menu shortcuts) and a standalone **Portable `.exe`** (`Plumbob-Vault-Portable-0.7.0.exe`).
  - Added full **macOS build configuration** (`dmg` + `zip` targets for both Apple Silicon `arm64` and Intel `x64`, `public.app-category.utilities`, Apple HIG Dock icon) ready to build on a macOS host via `npm run dist:mac`.
  - Added packaging scripts: `npm run dist:win`, `npm run dist:win:dir`, `npm run dist:mac`, and `npm run icons:build`.
  - Trimmed unused `sql.js` asm/debug/browser bundles, `lucide-react` source files, and non-target OS `7zip-bin` binaries from `app.asar`.
- **Custom Plumbob Vault App Icon & Branding (`build/`, `public/icon.png`, `scripts/generate-icons.mjs`, `Sidebar.tsx`, `index.html`):**
  - Added transparent-background custom app icons: multi-resolution Windows `build/icon.ico` (16–256px), macOS `build/icon.icns` (`ic07`–`ic10` with Apple HIG 84% safe area), `build/icon.png` (512px), and `public/icon.png` (256px).
  - Wired the custom icon into Electron's `BrowserWindow`, the sidebar header, and the HTML favicon.

### Changed
- **ASAR Unpacked Runtime & Cross-Platform Lifecycle Hardening (`archive.ts`, `db.ts`, `worker-runner.ts`, `main.ts`, `ensure-electron.mjs`):**
  - Updated `7zip-bin` (`7za`), `node-unrar-js` (`unrar.wasm`), `sql.js` (`sql-wasm.wasm`), and `dist-electron/scan-worker.cjs` loaders to resolve cleanly from `app.asar.unpacked` in packaged builds.
  - Moved SQLite `db.close()` from `window-all-closed` to `app.on('before-quit')` so macOS Dock reactivation works safely without reopening a closed database.
  - Updated `scripts/ensure-electron.mjs` to check `node_modules/electron/dist/version` against `electron/package.json` and handle Windows, macOS, and Linux Electron binaries automatically.
- **Security & Runtime Upgrades (`package.json`, `main.ts`):**
  - Upgraded `adm-zip` to `^0.6.1` (0 production runtime vulnerabilities via `npm audit --omit=dev`), `electron` to `^45.5.0` (updating the smoke-test `console-message` handler to Electron 45's event-object signature), and `vitest` to `^5.1.2`.

---

## [0.6.4] - 2026-11-28

### Added
- **Automatic Page Requirements Check (`adapters.ts`, `normalize.ts`, `UpdatePreviewModal.tsx`):**
  - Parses `Requirements:` / `Requires:` / `Dependencies:` links from LoversLab, Patreon, and `wicked.cc` mod pages (e.g., `Lot51 core library`, `AWE Pornography Career`, `WickedWhims`).
  - Checks detected requirements live against your installed `Mods/` folder inside the **Update Preview Modal**, showing **`Installed`**, **`Disabled (*OFF)`**, or **`Not detected`** (with a 1-click link to open missing requirements in the In-App Browser).
- **Zero-Overlap Wrong-Target Safety Guard & Per-Row `Keep File` Button (`UpdatePreviewModal.tsx`, `updater.ts`):**
  - When an update preview matches `0` existing files and would delete old files (e.g., an addon/submod accidentally targeted at a Core mod), displays a prominent **Possible Wrong Target Mod** warning banner with a 1-click **`Install as Separate New Mod`** button.
  - Added a **`Keep File`** toggle on every **`Remove Old`** row so you can protect any existing file from deletion right inside the preview.

### Fixed
- **Stale Browser Download Target Across Different Mod Pages (`main.ts`):**
  - If you open one mod page in the In-App Browser (setting the target dropdown) and then navigate to a different mod page on the same platform (e.g., *AWE Core* → *AWE Escort Career* on LoversLab), downloads no longer hijack the previous mod's update target.

---

## [0.6.3] - 2026-11-28

### Added
- **Multi-File Shared Page Tracking (LoversLab, Patreon, GitHub):**
  - Multiple tracked mods can now share the exact same mod page URL (for example, `AWE-Core 1.2.1.zip` and `AWE-ActorAndProducerCareers 3.2.0.zip` on the same LoversLab page) while tracking and checking their own individual download files.
  - Added optional **Target Download Filename Pattern** (`sourceFilePattern`) in **Assign / Fix Match** (`TrackModModal`) with clickable quick-fill chips for detected download files and a `File: <pattern>` badge on **Tracked Updates** cards.
  - Background checks for multi-file / shared-URL LoversLab mods also inspect `?do=download` via the signed-in `persist:mod-browser` session, while **Read Version from Page** updates every sibling tracked mod on the same page in one click once the file list is visible (and refuses to overwrite a pattern-matched mod with the wrong version if the file list isn't open yet).
  - Smart In-App Browser `will-download` auto-routing matches each downloaded archive against `sourceFilePattern` and owned local filenames so clicking **Download** on either zip targets the right tracked mod automatically.

---

## [0.6.2] - 2026-11-28

### Fixed
- **LoversLab (IPS Downloads) version detection (`adapters.ts`):**
  - Prioritizes authoritative Invision Community version sources — `<h1 class="ipsType_pageTitle"> .ipsType_light` badge, `"What's New in Version X.Y.Z"` heading, and bare semvers directly in the `<h1>` title (e.g., `3.2.0`) — before ever scanning body descriptions (preventing requirement/dependency version strings like `1.5.0` from overriding the mod's real version).
  - When inspecting multi-file download lists (e.g., `AWE-Core 1.2.1.zip` alongside `AWE-ActorAndProducerCareers 3.2.0.zip`), compares extracted semvers and prefers the highest version instead of stopping at the first file.
- **Numeric dotted semver comparison (`normalize.ts`):**
  - `isVersionDifferent` now compares pure dotted semvers (`3.2.0` vs `1.5.0` / `1.2.1` or `2.4` vs `2.10`) numerically so older core/dependency versions never falsely flag an update.
- **Signed-in session cookies for background update checks (`main.ts` & `adapters.ts`):**
  - Routes background HTML update checks and URL probes through Electron's persistent `persist:mod-browser` session (`session.fetch`) so active LoversLab, `wicked.cc`, and Patreon sign-in cookies and fresh Cloudflare clearance are reused cleanly (still falling back to **Check in Browser** whenever Cloudflare requires a fresh interactive check).

---

## [0.6.1] - 2026-11-28

### Added
- **CurseForge "Install" (`curseforge://`) Interception in In-App Browser:**
  - Intercepts CurseForge's orange **Install** (`curseforge://install?addonId=...&fileId=...`) buttons inside the In-App Browser (cancelling the Windows external app dialog).
  - When a CurseForge API key is configured and the creator allows 3rd-party API distribution, downloads the mod/file directly via the official CurseForge Core API (verifying it is a *The Sims 4* mod) and opens Plumbob Vault's **Update Preview Modal** with metadata and `sourceExternalId` pre-filled.
  - When a creator has opted out of 3rd-party API downloads (or no API key is configured), respects the opt-out and automatically navigates to the official CurseForge web download page (`/download/<fileId>`) so the normal browser download starts immediately.

### Fixed
- **Script Depth Guard 1-Click Fix (`health.ts` & `scan-worker.ts`):**
  - Moving deeply nested `.ts4script` (and paired `.package`) files now moves them straight up into their **existing top-level folder** (`Mods/<TopFolder>/...`) instead of creating a brand-new root folder named after the deepest subfolder, while keeping `tracked_mods` paths synced and pruning empty subfolders.

---

## [0.6.0] - 2026-11-28 — Phase 6: Power Workflows & Troubleshooting

### Added
- **Mod Profiles (Loadouts):**
  - New **Profiles & 50/50** tab in the sidebar (`ProfilesTroubleshootView`).
  - Save named snapshots of your active vs. disabled (`*OFF`) mod files, update snapshots in place, and switch loadouts in one click using fast batched disk toggling + single-transaction SQLite updates.
  - Added quick presets: **Patch Day: Disable All Scripts**, **Enable All**, and **Disable All (Vanilla Test)**.
  - Vault-isolated per `Mods/` folder (Sandbox vs. Live profiles stay cleanly separated) and automatically protected while a 50/50 session is active.
- **Guided 50/50 Broken Mod Troubleshooter:**
  - Interactive binary-search wizard with selectable scope (**All Enabled Mods**, **Script Mods Only**, **Packages Only**, or **Specific Subfolder**).
  - Snapshots all pre-existing `*OFF` files as a protected baseline before disabling half of your active suspects per round.
  - Persistent SQLite session across app restarts and game launches, searchable Active/Parked half previews, **Undo Round**, **Cancel & Restore All**, and **Restore All Other Mods (Keep Culprit OFF)** once isolated.
- **In-App File Mover & Folder Organizer:**
  - New **Move Files Modal** accessible from the Mod Library bulk bar, individual file rows, and the Sidebar folder tree.
  - Preserves `.packageOFF` / `.ts4scriptOFF` disabled states, validates against `Resource.cfg` depth limits with live `.ts4script` warnings, prevents collisions/path traversal before touching disk, keeps `tracked_mods` manifests & ownership modes accurate, and optionally prunes empty source folders.
- **Authenticated Browser Update Queue:**
  - **Browser Queue (N)** launcher in **Tracked Updates** (plus **Queue in Browser** for hand-picked bulk selections) to step sequentially through Patreon, LoversLab, `wicked.cc`, and Browser-Only CurseForge mods.
  - Compact queue bar in the **In-App Browser** with **Prev / Next Mod / Finish Queue** controls and an optional **Auto-Read** toggle that inspects versions automatically as each page loads.
- **Conflict Explorer Upgrades:**
  - **Load Order Winner** indicator on real DBPF overrides showing which `.package` loads last alphabetically in *The Sims 4* (`Z` beats `A`).
  - **Mark Expected / Dismiss** button on conflict cards plus an **Expected / Dismissed** tab with per-item **Restore** and **Restore All** controls (persisted per vault in SQLite).
- **Running Changelog:**
  - Added `CHANGELOG.md` tracking all releases from `v0.1.0` onward.

---

## [0.5.4] - 2026-11-28

### Added
- **First-class Patreon support:** Dedicated orange **Patreon** platform badge, Updates filter pill, In-App Browser quick-bookmark, and automatic startup migration upgrading existing `patreon.com` `Custom URL` entries.
- **Patreon attachment & changelog date detection:** New `parsePatreonHtml` adapter and upgraded `BROWSER_PAGE_INSPECT_SCRIPT` (expanded to 80,000 chars) that extract dates/versions from bottom **Attachments** (`.zip`/`.rar`/`.7z`/`.package`/`.ts4script`), heading-style `UPDATES:` / `CHANGELOG:` blocks, and `edited_at` while ignoring commenter `<time>` timestamps.
- **Chronological date-version comparison:** Normalizes `08_17_2024`, `03_21_2026`, `03/21/2026`, `2026-03-21`, and `March 21, 2026` to `YYYY-MM-DD` so equivalent dates match cleanly and older timestamps never falsely flag updates.

---

## [0.5.3] - 2026-11-28

### Fixed
- **Deleted / taken-down CurseForge re-uploads:** Filtered out unavailable CurseForge entries (`status !== 4`, `isAvailable === false`, missing from `/v1/mods`, or zero live files) during `Match CurseForge` scans.
- **404 match diagnostics:** Flagged existing tracked CurseForge matches that were later deleted/taken down cleanly during **Check CF API & Direct Permissions** and individual update checks.

---

## [0.5.2] - 2026-11-28

### Added
- **Payload-aware DBPF Conflict Scanner:** Hashes actual decompressed DBPF resource bytes to separate **Real Overrides** (different data fighting over the same TGI) from **Harmless Shared Resources** (identical bytes across creator packs), with smart Sims 4 hints (Default Replacements vs. WickedWhims Body Selector, All-in-One overlaps).
- **Conflict Explorer UI:** Added **Real Overrides / Harmless Shared / All** tabs, search bar, resource-type & Cross-Mod vs. Same-Folder filters, and **Show 50 More / Show All** pagination (removed hard 100-item display limit).
- **Tracked Updates cleanup tools:** Added **Missing Files (0)** amber badge + filter + 1-click **Clean Up N Missing**, bulk selection bar with **Mark Up to Date** and **Remove Matches**, and consistent CurseForge filename fallbacks.

---

## [0.5.1] - 2026-11-28

### Added
- **Unified app versioning (`src/shared/version.ts`):** Single source of truth from `package.json` surfaced in the Sidebar, Setup Wizard, Settings modal, and API user-agent headers.

### Fixed
- **CurseForge Tray / Sim CC-bundle false matches:** Filtered out CurseForge Sim/Lot/Room/Pet Tray uploads and `(tray files).zip` archives during `Match CurseForge` and latest-file selection so bundled third-party CC no longer misattributes Mods/ files.

---

## [0.1.0 - 0.5.0] - Core Vault, In-App Browser, CurseForge & Scale Milestones

- **Phase 1-2 (Core Vault & Atomic Update Engine):** Standard `.packageOFF` / `.ts4scriptOFF` toggling, live disk `*OFF` snapshotting across updates (exact path → canonical name → DBPF TGI fingerprint), 4-mode folder placement, smart wrapper flattening (`.zip`, `.rar`, `.7z`, single files), external CC dependency mismatch detection, and 1-click rollback backups.
- **Phase 3 (Persistent In-App Browser & Shield):** Dedicated `persist:mod-browser` session for `wicked.cc`, LoversLab, and CurseForge with multi-layer Ghostery EasyList + adult popunder/redirect blocking (Cloudflare Turnstile / hCaptcha / reCAPTCHA allowlisted) and automatic `will-download` interception.
- **Phase 4 (CurseForge Integration & Assign/Fix Match):** Background MurmurHash2 fingerprint matcher (`Match CurseForge`), 1-click Direct API updates with creator opt-out detection & API Key Test diagnostics, live CurseForge search, URL metadata prober, and per-file unlinking/re-matching.
- **Phase 5 (Scale, Organization & Health Tools):** Non-blocking Node Worker scans, vault-isolated SQLite (Live ↔ Sandbox 1-click switching with read-only dry-run previews), DBPF 2.1 auto-categories & lazy thumbnails (`localthumbcache.package` fallback), virtualized List/Grid with column sorting, Script Depth Guard, SHA-256 Duplicate Finder, DBPF Conflict Scanner, Empty Folder Cleaner, and Recycle-Bin-safe Game Cache Cleaner.
