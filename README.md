<div align="center">
  <img src="public/icon.png" alt="Plumbob Vault Icon" width="96" height="96" />
  <h1>Plumbob Vault</h1>
  <p>
    <strong>A free, open-source, rollback-first desktop mod &amp; CC manager for <em>The Sims 4</em>.</strong><br />
    Preserves your disabled <code>.packageOFF</code> / <code>.ts4scriptOFF</code> files across updates, respects mod creators, and turns Patch Day into a calm 5-minute checklist.
  </p>
  <p>
    <a href="https://github.com/plumbob-vault/plumbob-vault/releases/latest"><strong>Download Latest Release</strong></a> ·
    <a href="./CHANGELOG.md">Changelog</a> ·
    <a href="https://github.com/plumbob-vault/plumbob-vault/issues/new/choose">Report Bug / Request Feature</a> ·
    <a href="./community-db/">Community Database</a>
  </p>
</div>

---

## Why Plumbob Vault?

- **Zero Lock-In (`*OFF` Standard):** Uses standard `.packageOFF` and `.ts4scriptOFF` filenames right in your real `Mods/` folder — fully compatible with File Explorer and every other Sims 4 tool.
- **Disabled Files Stay Disabled Across Updates:** Even when creators rename files between versions or you toggled a package outside the app, Plumbob Vault snapshots live on-disk `*OFF` states and matches incoming files by path, normalized filename, and internal DBPF resource fingerprints so your disabled variants stay OFF.
- **Rollback-First Safety:** Every mod install or update creates a timestamped snapshot in `.plumbob-vault-backup/` with **1-Click Rollback**. Deletions always move safely to your OS Recycle Bin.
- **Creator-Respectful by Design:** Defaults to a **Popup & Malicious Redirect Shield** that supports creator display ads, honors CurseForge creator distribution opt-outs (`allowModDistribution === false`), never embeds third-party API secrets, never redistributes creator files, and never bypasses paywalls or anti-bot checks.
- **Built for Massive `Mods/` Folders:** Non-blocking background worker thread handles 2,000+ packages smoothly with virtualized list & thumbnail grid views and isolated per-folder SQLite vaults.

---

## Screenshots

| Mod Library & Author/Category Sidebar | Atomic Update Preview & `*OFF` Preservation |
| :---: | :---: |
| ![Mod Library](docs/screenshots/01-mod-library.png) | ![Update Preview](docs/screenshots/02-update-preview.png) |

| Creators Directory & Multi-Page Compare Page | Tray / Household & Lot CC Inspector |
| :---: | :---: |
| ![Creators & Compare](docs/screenshots/03-creators-compare.png) | ![Tray CC Inspector](docs/screenshots/04-tray-inspector.png) |

| Patch Day Assistant, Health & Rig Conflicts | Mod Profiles & 50/50 Broken Mod Troubleshooter |
| :---: | :---: |
| ![Health & Patch Day](docs/screenshots/05-health-patch-day.png) | ![Profiles & 50/50](docs/screenshots/06-profiles-5050.png) |

---

## Key Features

### Mod Library & Organization
- **Virtualized List & Thumbnail Grid Views:** Instant search, multi-select bulk actions, lazy DBPF 2.1 thumbnail extraction (with `localthumbcache.package` fallback), automatic DBPF categorization, and custom column sorting.
- **Separate `Authors` & `Folders` Filters:** Collapsible sidebar sections (**Quick Views**, **Categories**, **Authors**, **Folders**) pull creators from mod metadata independently of how your folders are nested on disk.
- **In-App File Mover & Preview-First Auto-Organize:** Relocate files or group loose files into `Mods/<Author>/` folders while syncing tracked manifests, enforcing `.ts4script` depth-1 rules, preserving `*OFF` states, and pruning empty folders.

### Atomic Updates & Safe Archive Handling
- **3-Tier Update Matcher:** Matches incoming `.zip`, `.rar`, `.7z`, `.package`, and `.ts4script` files across updates via exact path → version-stripped canonical filename → internal DBPF TGI resource fingerprints.
- **4 Folder Placement Modes:** Dedicated Folder, Shared Existing Folder (manifest-only — never touches sibling mods), Subfolder inside Existing Folder, or Custom Path, plus automatic wrapper-folder flattening.
- **Creator ReadMe Viewer & Optional Companion Files:** Displays bundled ReadMe instructions without copying them into `Mods/`, detects mutually exclusive variants inside archives, and surfaces optional bundled config files (`.cfg`, `.ini`, or `.json` with **Safe JSON Merge** and rollback backups) and bundled `Tray/` files as safe opt-ins.
- **Requirements & Owned Packs Awareness:** Auto-detects installed Sims 4 Expansion/Game/Stuff Packs & Kits and checks both creator-listed requirements and official CurseForge **Relations** required libraries during install.

### Multi-Site Update Tracking, Creators Directory & In-App Browser
- **CurseForge Without Needing an API Key:** Browsing, download interception, `*OFF` preservation, and Browser Queue checks all work out of the box with **zero API key**; power users can optionally add a free personal CurseForge key for background MurmurHash2 auto-matching, 1-click direct updates (where creator-permitted), and full paginated creator lookups.
- **Multi-Platform Tracking:** Works across CurseForge, Patreon (including paywall/early-access detection and snooze-until-subscribed), LoversLab, `wicked.cc`, The Sims Resource (TSR), Mod The Sims, Sim File Share, MediaFire, GitHub, Itch.io, and personal creator sites.
- **Creators Directory & Persistent Multi-Page `Compare Page`:** Save multiple catalog/collection URLs per creator, merge duplicate author spellings in one click, and scan creator pages (including Patreon `/collections` hubs, `Hide Locked` filtering, multi-page **`Next Page & Merge →`**, and polite **`Scan All`**) with every merged comparison safely persisted in SQLite.
- **Persistent In-App Browser:** Keeps logins & age-gate sessions across restarts, intercepts downloads straight into Update Preview, shows a bottom-left link hover URL preview bar, offers a 1-click **Open in System Browser** button, and runs a 3-mode **Ad & Popup Shield** (**Popup & Redirect Shield** default, **Full Ad Shield** opt-in with Creator Allowlist, or **Off**).

### Patch Day Assistant, Diagnostics & Recovery Tools
- **Pre-Launch Sims 4 Patch Detection:** Reads your installed Sims 4 version (`Default.ini` / `installerdata.xml` / `Info.plist`) alongside `GameVersion.txt` so Patch Day Assistant warns you **before** you even launch the game — with 1-click **Disable All Scripts (Safe Backup Profile)**, **Check All Updates**, and **Clear Game Cache**.
- **Mod Health & Conflict Diagnostics (Persisted Across Restarts):**
  - **Script & Package Depth Guard** (`Resource.cfg` parsing + `.ts4script` max depth 1 with 1-click fix).
  - **Sim Skeleton Rig (`_RIG` / `0x8EAF13DE`) Conflict Scanner & Context-Aware Incompatibility Advisories** (flags conflicting Sim rigs, known rig/tongue/script clashes only when relevant mods are active, and mutual exclusions).
  - **SHA-256 Duplicate Finder** & payload-aware **DBPF + `.ts4script` Conflict Scanner** (distinguishing real overrides from harmless shared creator helpers, showing Sims 4 load-order winners, and supporting Dismiss/Restore).
  - **Dependencies & Missing Parent Mesh Checker** (verifies required libraries and scans CAS/Build-Buy recolors for missing or `*OFF` custom parent meshes while skipping EA base-game meshes).
  - **`LastException` & `LastUIException` Crash Analyzer** (parses Sims 4 and BetterExceptions traces to pinpoint implicated mods with 1-click Disable/Recycle Bin).
  - **Tray / Household & Lot CC Inspector** (displays real Household, Lot & Room names, creators, Sim counts/funds, Lot dimensions/beds/baths, **Uses Custom Content** badges, and exact `.package` CC used in `Mods/`).
- **Mod Profiles & 50/50 Troubleshooter:** Save & switch named loadouts in one click, or run a guided 50/50 binary search with Undo and full baseline restoration.
- **Fresh Start Wizard, Shareable Mod Lists & Vault Backups:** Lossless timestamped playthrough backups (`saves/`, mod preferences, `Tray/`, `Options.ini`, `Screenshots/`, caches) with 1-click Restore, plus link-only `.pvlist.json` / Markdown / HTML mod list sharing and full `.pvbackup.json` metadata backups.

---

## Community Database & Creator Ad Allowlist

Plumbob Vault includes an open, versioned **Community Database** in [`community-db/`](./community-db/) synced quietly from GitHub with `ETag` caching (and bundled offline so everything works without internet):

- **`mods.json`** — Public metadata index (names, authors, official URLs, filename patterns — never mod files) for 1-click **Community Match** of essential mods hosted outside CurseForge (MCCC, XML Injector, Lot 51 Core Library, UI Cheats Extension, TwistedMexi mods, etc.).
- **`creator-aliases.json`** — Cross-platform creator handle aliases.
- **`categories.json`** — High-confidence category hints for ambiguous mod packages.
- **`compat-rules.json`** — Context-aware known incompatibility & Sim rig advisories.
- **`creator-allowlist.json`** — Creator-hosted and community Sims 4 sites where standard display ads are allowed by default even in Full Ad Shield mode.

Mod creators and players can submit additions anytime via [GitHub Issues](https://github.com/plumbob-vault/plumbob-vault/issues/new/choose) (using the **Creator Ad-Shield Allowlist Request** or **Community Database Submission** templates).

---

## Download & Installation

Download the latest build from **[GitHub Releases](https://github.com/plumbob-vault/plumbob-vault/releases/latest)**:

- **Windows Installer:** `Plumbob-Vault-Setup-<version>.exe` (custom install directory, Start Menu & Desktop shortcuts)
- **Windows Portable:** `Plumbob-Vault-Portable-<version>.exe` (standalone single executable)
- **macOS:** `Plumbob-Vault-<version>-arm64.dmg` (Apple Silicon) or `Plumbob-Vault-<version>-x64.dmg` (Intel)

> **Unsigned Build Notice:** Until builds are code-signed, Windows SmartScreen may show *"Windows protected your PC"* (**More info → Run anyway**) and macOS Gatekeeper may require **Right-click → Open**. Every release includes `SHA256SUMS.txt` verified automatically by the built-in GitHub **App Update Checker** (**Settings → Plumbob Vault App Updates**).

### Safe First-Run Sandbox
On first launch (or anytime in **Settings → Generate Fresh Sandbox**), Plumbob Vault can generate an isolated practice `Sandbox_Mods/` folder + sample update `.zip` archives so you can safely test toggling, updates, and 1-click rollbacks before connecting your real `Documents/Electronic Arts/The Sims 4/Mods` folder.

---

## Developing & Building from Source

> On Windows PowerShell, use `npm.cmd` if execution policy restricts `npm.ps1`.

```powershell
# Install dependencies (and Electron binary if needed)
npm.cmd install
npm.cmd run setup:electron

# Development mode (Vite hot reload + Electron)
npm.cmd run dev

# Type-check, run automated tests, and build production bundles
npm.cmd run typecheck
npm.cmd test
npm.cmd run build

# Build Windows Installer + Portable .exe into release/
npm.cmd run dist:win
```

On macOS (`arm64` / `x64`):

```bash
npm install
npm run setup:electron
npm run dist:mac
```

See [CHANGELOG.md](./CHANGELOG.md) for the full release history.
