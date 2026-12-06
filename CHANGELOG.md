# Changelog

All notable changes to **Plumbob Vault** are documented in this file.

Versioning convention:
- **`0.<phase>.0`** — Major development phases (full feature milestones).
- **`0.<phase>.<fix>`** — Targeted fixes and refinements to the current phase.

---

## [0.8.2] - 2026-12-05

### Added
- **Sim Skeleton Rig (`_RIG`) Conflict Scanner & Context-Aware Incompatibility Advisories:**
  - Upgraded the Health conflict scanner to inspect Sims 4 Sim Skeleton Rig (`_RIG`) resources so conflicting custom animation skeletons (animated hair, tongues, wings, or head rig overrides) are flagged automatically with plain-English distortion warnings.
  - Added a **Known Mod Incompatibilities & Rig Advisories** panel in **Health & Tools** (with 1-click **Disable (`*OFF`)**, **Recycle Bin**, and **Dismiss** controls) plus pre-install inline warnings inside **Install Mod from Archive** — context-gated so warnings only appear when the conflicting mods are both active.
- **Optional Bundled Config & Tray File Handling in Archives:**
  - When a downloaded mod archive bundles optional configuration files (such as `.cfg` / `.ini` / `.json` files or MC Command Center custom definition configs) or bundled `Tray/` files alongside `.package` / `.ts4script` files, **Install / Update Preview** now shows an opt-in companion panel (skipped by default) with **Inspect**, **Safe JSON Merge** (preserving your existing config entries), **Copy / Backup & Replace**, and full 1-click **Rollback** support.
- **Persistent Multi-Page `Compare Page` Cache & Polite `Scan All`:**
  - Every **Compare Page** scan and multi-page merge is now saved automatically per creator in your local vault database — clicking a creator's catalog link again, switching between creators, or restarting Plumbob Vault never wipes your merged pages, and newly installed mods automatically re-evaluate from **Missing** to **Tracked**.
  - Added a **`Saved Compare`** quick-restore pill on creator cards in **Creators Directory**, a confirmation guard before resetting multi-page scans, and a polite **`Scan All`** auto-stepper with a live **Stop** button for paginated creator catalogs.
- **Public Release Readiness — GitHub Integration, Creator-Friendly Ad Shield & Community Database:**
  - Switched the built-in **App Update Checker** and in-app issue links to **GitHub Releases**, removing private-server defaults from Settings.
  - Replaced the single Ad Blocker toggle with a transparent 3-mode **Ad & Popup Shield** (**Popup & Malicious Redirect Shield** as the creator-friendly default allowing standard display ads, **Full Ad & Tracker Shield** opt-in honoring the open **Creator Opt-Out Registry** + personal Allowed Sites list, or **Off**).
  - Added a GitHub-hosted **Community Database** (bundled offline and synced quietly via ETag caching) providing 1-click **Community Match** for popular mods hosted outside CurseForge, cross-platform creator aliases, category hints, compatibility advisories, and privacy-safe GitHub submission templates.
  - Clarified zero-key CurseForge support across Settings and polished the **First-Run Welcome Wizard** and public `README.md`.

### Fixed
- **Reliable `Next Page & Merge →` Auto-Merging & Custom-Site Creator Names:**
  - Fixed a navigation timing race where **`Next Page & Merge →`** could fire before the next page committed; it now waits cleanly until the browser has actually moved to the next page and finished loading.
  - Added support for button-based pagination (such as modern React, Vue, and Next.js single-page creator catalogs) so **`Next Page & Merge →`** and **`Scan All`** step through multi-page catalogs even when pages don't use traditional `<a href>` next links.
  - Taught **Compare Page** on custom creator websites to skip generic section headings (like `"Downloads"` or `"Mods"`) and extract the real creator/site name from site metadata or domain name.
- **LoversLab `Compare Page` Tooltip Cleanup:**
  - Stripped `"More information about \"...\""` tooltip wrappers from thumbnail-first LoversLab catalog links and prioritized clean visible card headings so titles display and match accurately.
- **Sim File Share Mod Title Detection:**
  - Fixed a filter typo that allowed Sim File Share's generic `"Filehosting for Simmers"` slogan to appear as the mod title instead of reading the file's actual heading or archive filename.

---

## [0.8.1] - 2026-12-05

### Added
- **Pre-Launch Sims 4 Patch Detection:**
  - **Patch Day Assistant** now checks your installed Sims 4 game directory in addition to `GameVersion.txt`, detecting newly downloaded EA App / Steam patches **before** you launch the game and showing both the installed and last-launched versions so you can safely disable `.ts4script` mods first.
- **CurseForge Relations Required Dependencies:**
  - Automatically reads required mod libraries declared on a mod's CurseForge **Relations** tab (even when not mentioned in the description text), surfacing missing libraries during **Install Mod from Archive** and persisting them automatically for **Dependencies & Meshes**.
- **Persistent Diagnostic Reports Across Tabs & Restarts:**
  - **Full Health Scan**, **Dependencies & Meshes**, **Tray CC Inspector**, and **Crash Analyzer** now automatically save their latest results per vault and restore them across tab switches and app restarts, with a **Last scanned** timestamp next to each manual scan button.
- **Multi-Link Creator Collections & 1-Click Author Merge:**
  - Save multiple labeled Catalog / Collection links per creator in **Creators Directory** (e.g., Patreon, LoversLab, wicked.cc, CurseForge, or personal sites) with 1-click platform pills right on each creator card and full Vault Backup/Restore support.
  - Added 1-click **Rename / Merge Author** in **Creators Directory** to consolidate duplicate creator spellings into one card (carrying over tracked mods, saved catalog links, and ignored items automatically).
- **Patreon-Smart & Multi-Page `Compare Page`:**
  - Added multi-page catalog merging (**`Next Page & Merge →`**, **`+ Merge Page`**, and **`Re-Compare`**) inside the In-App Browser's **Compare Page** drawer for paginated creator catalogs.
  - Added Patreon `/collections` hub detection with a 1-click **`Open All Posts (/posts)`** shortcut, clickable collection cards to open & merge only the collections you want, and a **`Hide Locked`** filter for patron-only posts.
- **In-App Browser Link Hover Bar & External Browser Shortcut:**
  - Added a Chrome-style bottom-left hover URL preview pill whenever hovering over links, a 1-click **Open in System Browser** toolbar button, a cleaner desktop browser identity for sign-in compatibility, and a helpful passkey sign-in tip on passkey prompt screens.

### Fixed
- **Tray CC Inspector Real Names, Metadata, Thumbnails & Unified Grouping:**
  - Unified companion Tray files across Sims 4 filename prefixes so each Household, Lot, and Room appears as a single complete card instead of split `"Tray Item (unknown)"` entries, skipping standalone orphan thumbnail files.
  - Upgraded `.trayitem` decoding for modern Sims 4 versions to show real item names, creators, **Uses Custom Content** badges, Household Sim names/counts/funds, Lot dimensions/price/beds/baths, and real embedded Gallery preview thumbnails.
- **Cleaner Mod Dependency Detection & 1-Click Removal:**
  - Hardened HTML requirement scraping to strip hidden scripts/metadata, require structured headings for plain-text lists, and reject sentence fragments or EA pack prose; existing saved dependencies are automatically cleaned on startup, and every row in **Dependencies & Meshes** now has a 1-click **Remove** button.
- **Complete Official-Author CurseForge Lookup (Zero Unrelated Translators):**
  - **Check CF** in **Creators Directory** now resolves the creator's official CurseForge author ID and paginates through all their releases (with inline **All / Missing / In Vault** pills and quick filter search) instead of capping at 12 results or showing unrelated third-party translation uploads.
- **CurseForge Download Page Hydration & Script Depth Safety:**
  - Downloading a new mod via CurseForge's `/download/` countdown page (including from the floating bottom banner) now strips `"Download "` from the title, hydrates the real mod title, version label, CurseForge project ID, and required libraries automatically, and keeps multi-file `.ts4script` installs at safe depth 1 when targeting an existing author folder.
- **Stale `Compare Page` Drawer & `wicked.cc` Author Extraction:**
  - Automatically clears the previous creator's **Compare Page** drawer when opening a new creator or mod from outside the browser, fixed `wicked.cc` author-page mod card extraction while excluding pagination links, and added a universal `<main>` card fallback for custom creator sites.

---

## [0.8.0] - 2026-12-05

### Added
- **Creators Directory, Metadata-Driven Sidebar Authors Filter & Collapsible Sidebar Sections:**
  - Added a dedicated **Authors** filter section in the sidebar (completely separate from **Folders**) that pulls directly from tracked mod creator metadata across all folders, with live file counts and quick author search.
  - Upgraded the sidebar with collapsible sections (**Quick Views**, **Categories**, **Authors**, **Folders** — remembered across restarts), clearer section dividers, vertical accent bars, and subtle child guide rails so headers stand out cleanly from items underneath.
  - Added the **Creators Directory** view to browse and search every mod creator across all platforms, save optional Catalog / Collection URLs per creator, and check CurseForge creator releases.
  - Added a **Compare Page** scanner inside the **In-App Browser** that compares any open creator collection or profile page against your vault — separating **Missing** releases (with Open / Ignore actions), **On Disk (Untracked)** files (with 1-click Link), and **Installed & Tracked** mods (handling HD/SD quality variants cleanly).
- **Tray / Household & Lot CC Inspector:**
  - Added a **Tray CC Inspector** tab in **Health & Tools** that reads saved Households, Lots, and Rooms from your Sims 4 `Tray/` folder and cross-references exact custom content `.package` files used in `Mods/`, flagging any disabled (`*OFF`) CC with 1-click re-enable.
- **Mod Dependency & Missing Parent Mesh Checker:**
  - Added a **Dependencies & Meshes** tab in **Health & Tools** that checks creator-listed and user-edited mod dependencies (automatically persisted during update checks) and scans CAS & Build/Buy recolor `.package` files for missing or disabled (`*OFF`) custom parent meshes while skipping base-game EA meshes.
- **Sims 4 Patch Day Assistant:**
  - Automatically watches `GameVersion.txt` for new Sims 4 game patches and displays a **Patch Day Banner** (plus an always-available card in **Health & Tools**) with 1-click **Disable All Script Mods** (saving a Mod Profile snapshot first), **Check All Updates**, and **Clear Game Cache** actions.
- **`LastException` & `LastUIException` Crash Analyzer:**
  - Added a **Crash Analyzer** tab in **Health & Tools** that scans Sims 4 exception logs and BetterExceptions reports, matches Python stack frames and tuning IDs against your installed `.ts4script` and `.package` files, and provides 1-click **Disable (`*OFF`)**, **Open Page**, and **Move to Recycle Bin** actions.
- **Auto-Organize Loose Files into Author Folders (Preview-First):**
  - Added an **Auto-Organize** tool in **Mod Library** and **Health & Tools** that groups loose tracked files by creator, automatically matches existing author folders, clearly flags brand-new folders as opt-in with editable names, enforces `.ts4script` depth-1 limits, and preserves `*OFF` disabled states.
  - Added an optional inline **"Also move loose root file(s) into author folder"** toggle inside **Assign Update Match** for tidying loose root files as you link them.
- **Fresh Start Wizard & 1-Click Lossless Snapshot Restore:**
  - Added a **Fresh Start & Backups** tab in **Health & Tools** with a preview-first checklist and exact sizes for `saves/`, detected saved mod preference/config files inside `Mods/` (strictly protecting `Resource.cfg`, `.package`, and `.ts4script` files), plus optional `Tray/`, `Options.ini`, `Screenshots/`, and caches.
  - Always creates and verifies a timestamped backup snapshot before clearing anything, and supports **1-Click Restore** of any saved playthrough (automatically backing up your current state first so switching is 100% lossless).
- **Shareable Mod Lists & Portable Vault Backup / Restore:**
  - Export your tracked mod links as `.pvlist.json`, Markdown, or HTML (links only — never redistributing creator files) and import a friend's `.pvlist.json` to compare installed vs. missing mods.
  - Export and restore full local Plumbob Vault metadata backups (`.pvbackup.json` covering tracked mods, category overrides, Mod Profiles, and Creators Directory collections) with an automatic pre-restore database backup.

### Fixed
- **Tracked Updates Sidebar Badge & Check All Toast Consistency:**
  - Fixed a bug where the automatic startup update check counted snoozed/ignored locked Patreon mods in the **Tracked Updates** sidebar pill (causing a mismatch until rescanning) and ensured In-App Browser auto-sync and Check All toasts always match the actionable updates shown in **Tracked Updates**.

---

## [0.7.10] - 2026-12-04

### Fixed
- **The Sims Resource Download Linking, Titles & Creator Parsing:**
  - Unified The Sims Resource URLs by item ID so downloads coming from TSR's countdown page stay linked to the tracked mod and open directly into **Update Preview** instead of prompting as a brand-new install.
  - Ignored TSR `"Thank you for downloading!"` countdown headings and hidden `"JavaScript is disabled"` `<noscript>` headings, hydrating the real mod title, creator, and date from the item page you just viewed.
  - Skipped top-navigation policy links (such as `"Creator Terms of Use"`) when detecting TSR creators and prioritized item-level publish/update dates over unrelated footer banners.
- **International & Year-First Date Detection on Creator Websites:**
  - Added support for year-first month-name dates (such as `2023, January 27th`), common French/German/Spanish/Portuguese month names, `YYYY年MM月DD日` dates, and `"Updated the:"` / `"Uploaded the:"` / `"Mis à jour"` labels across both background checks and the In-App Browser.
- **Space-Delimited `published <date>` Labels & Dynamic `Last-Modified` Filtering:**
  - Recognized `published <date>` and `uploaded <date>` lines without requiring a colon on custom creator and CC index pages.
  - Ignored dynamic HTTP `Last-Modified` headers stamped with the current request time so dynamic websites no longer falsely report today's date as a new update, while preserving genuine static page `Last-Modified` checks.

---

## [0.7.9] - 2026-12-04

### Added
- **First-Class The Sims Resource (`thesimsresource.com`) Support:**
  - Added dedicated **The Sims Resource** site detection, badge, dropdown option, and **Tracked Updates** filter pill (automatically upgrading existing links).
  - Extracts the real creator name (instead of `"The Sims Resource"`), clean item title, `Published` / `Updated` dates, and required packs/meshes, while skipping temporary download countdown pages when stepping Back in the In-App Browser.
- **Relocate Mod Folder (Preserve Nested Subfolders):**
  - Added a **Preserve nested subfolder structure** mode in **Move Files** (enabled automatically when moving multi-subfolder mods or folders) and a 1-click **Move Folder** button on **Tracked Updates** cards so you can shift an entire nested mod tree to a new location without flattening subfolders or losing `*OFF` disabled states.
- **1-Click "Reinstall" from Last Archive & Cleanable In-App Download Cache:**
  - Remembers each tracked mod's last installed archive so a 1-click **Reinstall** button re-opens **Update Preview** directly from disk (letting you adjust target folder, flattening, or optional variants without re-downloading).
  - New In-App Browser downloads now save in readable date-and-name subfolders instead of opaque IDs, and **Health & Tools** now includes a **Cached In-App Downloads** card showing cache size with 1-click Recycle-Bin cleanup.
- **1-Click Depth Fix Inside Update Preview:**
  - Added a **1-Click Fix: Flatten to `Mods/<folder>`** button right inside **Update Preview**'s depth-warning banner (with reversible **Undo Flatten**) to move deeply nested `.ts4script` add-ons and their paired `.package` files up to depth 1 before applying.
- **Instant Depth Warnings in Health & Tools:**
  - **Health & Tools** now shows live **Script & Package Subfolder Depth Guard** warnings and their **1-Click Fix** button immediately upon opening — no need to wait for a full duplicate/conflict Health Scan first.
- **Generic Static Creator Page Multi-File & Update Detection:**
  - Custom creator pages that host multiple downloads behind image or icon links (`<a href="...zip">` / `.package`) now surface clickable **Target Download Filename Pattern** chips and fall back to the page's HTTP `Last-Modified` date when no visible date tag is present, so you can link the content pack page itself instead of direct file URLs.

### Fixed
- **Smarter `.ts4script` Shared Helper Classification:**
  - Automatically classifies identical shared creator utility modules and harmless public-release shims bundled across unrelated script mods as **Shared Helper (Harmless)** while continuing to flag real mutually exclusive script variants and duplicate script copies.
- **Colon-Prefixed Sub-Mod Requirements & Typo Tolerance:**
  - Strips sub-mod labels (e.g. `Sub-Mod Add-On: Required Mod`) and trailing punctuation when checking page requirements, deduplicates repeated dependencies cleanly, and tolerates minor 1-letter typos on longer mod names.
- **Multi-File Pattern Matching & Winner-Based Assignment:**
  - Tightened **Target Download Filename Pattern** matching so shorter base patterns never greedily claim sibling variants (such as `_Group_` or `_Special_` files) and switched **Assign / Fix Match** to winner-takes-all resolution so sibling mods never steal the currently-edited mod's own file.
- **LoversLab Slash-Date Versions, Plain-Text Dates & Related-File Isolation:**
  - Preserves slash-delimited and 2-digit-year date versions (such as `8/2/26`) in LoversLab headings and compares them chronologically against on-disk dates.
  - Parses plain-text `Updated` / `Published` / `Submitted` dates from the LoversLab sidebar for version-less mods, excludes `"Other files from author"` carousels and comments from file detection, and guards single-file direct-download redirects cleanly.
- **`wicked.cc` Instruction-Bullet Filtering:**
  - Stopped `wicked.cc` and page scanners from picking up install-instruction bullets (such as `unzip mod.package`) as extra download files alongside real download cards.
- **Empty Warning Banner in Update Preview:**
  - Fixed an empty amber banner remaining visible in **Update Preview** after resolving a subfolder depth warning by changing the target folder.
- **Release Packaging Notice:**
  - Silenced a harmless implicit-publish deprecation notice during automated Windows release builds.

---

## [0.7.8] - 2026-12-04

### Fixed
- **Packaged App Library Scan Failure (`Cannot find module 'adm-zip'`):**
  - Fixed a packaging issue introduced in `v0.7.7` where the unpacked background scanner worker could not resolve the `.ts4script` archive reader inside installed builds, causing startup library scans to fail and show an empty view (existing library data and mods remained completely untouched).
  - Made the background scan worker fully self-contained with an automated build-time check, added an automatic in-process fallback if a background worker ever fails during startup, and fixed the `.ts4script` conflict badge label in **Health & Tools**.

---

## [0.7.7] - 2026-12-04

### Added
- **Patreon "Ignore Until Subscribed" Snooze (Tracked Updates & Browser Queue):**
  - Added **Ignore Until Subscribed** controls for locked Patreon posts — available per mod card, as a bulk selection action, as a 1-click **Ignore All Locked** shortcut, and directly inside the **Browser Queue** bar (automatically advancing to the next mod).
  - Snoozed paywalled mods are excluded from the **Tracked Updates** badge count, **Updates Available** filter, and **Browser Queue**, while remaining accessible anytime under the new **Sub Required** filter pill.
  - Background checks continue monitoring snoozed posts and automatically un-ignore them as soon as they unlock or become public.
- **`.ts4script` Python Module Conflict Detection in Health & Tools:**
  - Expanded the **Conflict Scanner** in **Health & Tools** to inspect active `.ts4script` archives for colliding Python modules, catching mutually exclusive script variants or accidental duplicate versions running together.
  - Separates harmless identical shared helper libraries from real script module overrides, complete with **Load Order Winner**, **1-Click Disable (`*OFF`)**, and **Mark Expected** support.
- **Target Download File Badge & 1-Click Copy in Browser Queue:**
  - The **In-App Browser Queue** bar now shows a **`Target:`** filename badge with a 1-click **Copy** button whenever a queued mod has a **Target Download Filename Pattern** or shares a source page with multiple mods.
- **Automatic & Future-Proof Sims 4 Pack / Kit Detection:**
  - Quietly scans your configured *The Sims 4* install folder on app launch (toggleable in **Settings** under **Owned Sims 4 Packs**) and merges newly installed packs automatically without overwriting manual selections.
  - Self-discovers installed Kits and future Expansion, Game, or Stuff Packs directly from EA's installed pack metadata — listing them under **Kits & Other Detected Packs** in **Settings** and matching them automatically in **Update Preview's Requirements Check**.

### Fixed
- **In-App Browser Download Links & Mirror Popups (WeTransfer, MediaFire, etc.):**
  - Fixed an issue where `target="_blank"` download links on Patreon and MediaFire folders were silently ignored before the built-in popup handler or Ad Shield could process them.
  - Added trusted support for common creator mirrors (including WeTransfer, Workupload, ShareMods, 1Fichier, Sendspace, Files.fm, and Tumblr redirect links), smoothed MediaFire folder downloads, and added safe handoff handling for scripted two-step download links.
- **Keep Tracked Mod Linked on MediaFire & Sim File Share Folder Drilldowns:**
  - Opening an individual file page from inside a tracked MediaFire or Sim File Share `/folder/` page now stays attached to the matching tracked mod (routing shared folders to the right sibling mod by filename) so downloads open directly into **Update Preview**.
- **Sim File Share Direct-Link Update Detection & Tumblr Post Dates:**
  - Added zero-download header inspection for Sim File Share direct download links so exact filenames and upload dates are detected cleanly without triggering binary-page warnings.
  - Improved Tumblr post date extraction so modern Tumblr creator blogs report publish and update dates reliably.
- **Preserve Trailing Set / Volume Numbers in Target Filename Patterns:**
  - Clicking a detected download chip in **Assign / Fix Match** now keeps trailing pack or volume numbers (such as `_01`, `_02`, `_03`) intact while still stripping trailing version tags and dates.
- **Eliminate Phantom Extra Filenames from Post Text & Truncated Suffixes:**
  - Prevented page scanners from treating filenames mentioned in install instructions or truncated filename suffixes as separate downloadable files whenever structured download attachments are already detected on the page.
- **Automated Test Suite Reliability:**
  - Tuned CI worker concurrency and timeouts so automated build and release pipelines run reliably in parallel.

---

## [0.7.6] - 2026-12-03

### Fixed
- **Main-Process Shutdown Error When Quitting from the App Updater:**
  - Fixed an `"Uncaught Exception: undefined: undefined"` popup that could appear when clicking **Run Installer & Quit** (or quitting programmatically via `Cmd+Q` / system quit), caused by the database closing before the main window finished saving its final window position.
  - Moved database shutdown to run strictly after all windows have closed and guarded late shutdown writes so exiting the app is always clean and silent.

---

## [0.7.5] - 2026-12-03

### Added
- **First-Class Sim File Share (`simfileshare.net`) Support:**
  - Added dedicated **Sim File Share** site detection, badge, and **Tracked Updates** filter pill (automatically upgrading existing Sim File Share matches).
  - Automatically converts direct-download links (`?dl` and `/downloads/<id>`) into the clean file info page so **Open in Browser** opens the page cleanly instead of immediately re-downloading the file.
  - Parses Sim File Share single-file pages and shared `/folder/` listings for filenames, creator (`Shared by`), and `Uploaded` / `Updated` dates, while guarding against accidentally scraping direct binary downloads.
  - Improved Tumblr post author and publish/update date detection for creator blogs that link out to mirrors.
- **First-Class MediaFire (`mediafire.com`) Folder & File Support:**
  - Added dedicated **MediaFire** site detection, badge, and **Tracked Updates** filter pill (automatically upgrading existing MediaFire matches).
  - Reads MediaFire shared folders and single files via MediaFire's public metadata endpoints to pull real folder/file titles, per-file download lists (feeding right into **Target Download Filename Pattern**), and upload dates instead of falling back to `"MediaFire"`.
- **Owned Sims 4 Packs Auto-Detection & Base Game Recognition:**
  - **Update Preview's Requirements Check** now recognizes *The Sims 4* Base Game requirements (`TS4 Base Game`, `Base Game Compatible`, `BGC`) automatically as installed.
  - Added an **Owned Sims 4 Packs** panel in **Settings** with 1-click **Auto-Detect Packs** (scans standard EA App, Origin, Steam, or custom game install folders for installed `EP` / `GP` / `SP` pack folders) plus a collapsible manual checklist so pack requirements show clearly as **Owned** vs. **Pack not owned**.
- **Patreon Subscription-Required Indicator on Tracked Updates:**
  - Expanded Patreon paywall detection (including `"Upgrade to unlock"` / `"Upgrade your membership"` for signed-in free-tier accounts) and persisted lock status per tracked mod.
  - Displays an amber **Subscription Required** lock badge and clear note on **Tracked Updates** cards whenever a Patreon post requires a paid membership (and clears it automatically once unlocked).
- **`Mods/ (Root)` Loose Files Filter in Sidebar:**
  - Renamed **Author Subfolders** to **Folders** and added a **`Mods/ (Root)`** entry at the top whenever loose mod files sit directly inside `Mods/`, filtering **Mod Library** strictly to loose root files.

### Fixed
- **Smart Shared-Parent `Install Subfolder` for Multi-Subfolder Matches:**
  - When matching files spanning multiple sibling subfolders (e.g. `Creator/CAS/` and `Creator/Objects/`), **Assign / Fix Match** now automatically selects their shared parent folder (`Creator`) instead of the first file's nested folder, auto-widens as you add files, and warns with a 1-click **Use shared parent** button if any matched file sits outside the target subfolder.
- **Explicit Release Dates vs. Bare Edition Tags on `wicked.cc`:**
  - Prefers explicit release dates (e.g. `[2026-09-29]`) over bare single-number edition tags (like `V7`) when both appear together, while still prioritizing multi-segment versions (`v10.2`) and explicit version labels (`Current Version: ...`).
  - Improved underscore-delimited `YYYY-MM-DD` date extraction in filenames and handled date-vs-tag version scheme mismatches via upload timestamps so freshly updated mods no longer falsely show **Update Available**.

---

## [0.7.4] - 2026-12-02

### Added
- **Persistent Window Size, Position & Maximized State:**
  - Remembers your normal window size, screen coordinates (validating visibility if a monitor is disconnected), and maximized state across restarts.
- **App-Wide Back / Forward Navigation Chained with In-App Browser History:**
  - Hardware Mouse4/Mouse5 buttons, Windows app-command keys, macOS trackpad swipes, and `Alt+Left` / `Alt+Right` now navigate across the entire app (`Mod Library`, `Tracked Updates`, `In-App Browser`, `Profiles & 50/50`, `Health & Tools`).
  - Inside the **In-App Browser**, **Back** steps through pages opened during that visit (skipping auto-download redirects) and then returns seamlessly to your previous app tab.
- **First-Class Mod The Sims (`modthesims.info`) Support:**
  - Added dedicated **Mod The Sims** site detection, badge/filter, clean title parsing, real creator extraction, `Updated` / `Uploaded` date parsing (including day-first dates like `10th Aug 2025`), and per-file download rows.
- **Live `Untracked Files` Count Badge in Sidebar:**
  - Displays the live count of unmatched files on **Untracked Files** so you can watch it drop as you organize your library.
- **Untracked-Only Local File Picker & 1-Click Bulk Add:**
  - Filters the **"+ Add Files"** picker in **Assign / Fix Match** to untracked files by default, adds an opt-in **Show already-matched** toggle with matched-mod badges and `+ Reassign` buttons, and adds a 1-click **+ Add all matching** button when searching.

### Fixed
- **False "Update Available" on Backfilled CurseForge Mods & Persistent "Mark Up to Date":**
  - Stopped backfilled CurseForge uploads (older files uploaded to CurseForge at a later date) from repeatedly flagging updates when versions or file fingerprints already match.
  - Remembered acknowledged remote upload timestamps when you click **Mark Up to Date** or install through Plumbob Vault so mods stay **Up to Date** across future **Check All** runs until a newer upload appears.
- **Auto-Sync Visited Tracked Mod Pages & Preserve Session Checks on "Check All":**
  - Automatically syncs tracked mods whenever their source page finishes loading cleanly in the **In-App Browser** (no extra **Read Version from Page** click required).
  - Reuses verified in-session browser checks during **Check All** whenever background requests encounter Cloudflare/login walls instead of resetting verified mods back to **Check in Browser**.
- **`wicked.cc` Multi-File Downloads, Alphanumeric Versions & Release-Date Priority:**
  - Extracts individual downloadable archive names on multi-zip `wicked.cc` pages so **Target Download Filename Pattern** works per file.
  - Recognizes alphanumeric version labels and prefers explicit release versions/dates over generic page-edit timestamps.
- **Custom Creator Website Version Detection & Script-Tag Filtering:**
  - Ignores `<script>`, `<style>`, and HTML comments when scanning generic creator sites so embedded web-library versions are never mistaken for mod versions.
  - Detects custom release headings (such as year-based dotted releases like `2026.6.0`), archive links, and visible `Updated:` dates while ignoring Sims 4 game patch numbers.
- **Full HTML Entity Decoding in Scraped Metadata:**
  - Decodes named, numeric, hexadecimal, and double-encoded HTML entities so apostrophes and punctuation in mod titles display cleanly.
- **Session-Cache Auto-Fill & CurseForge Empty-Search UX:**
  - Hydrating a cached URL immediately fills `Mod Name`, `Source Platform`, and untouched `Author` fields without overwriting manual edits.
  - Clears stale CurseForge `"No mods found"` banners as soon as you edit the search box.

---

## [0.7.3] - 2026-12-02

### Added
- **Automatic Pre-Upgrade Database Backups:**
  - Automatically backs up your Plumbob Vault database whenever the app updates to a new version (keeping the 5 most recent upgrade backups automatically).
- **Creator ReadMe & Instruction Viewer in Update Preview:**
  - Reads creator ReadMe and instruction files (`.txt`, `.md`, `.pdf`, `.rtf`, `.docx`) from downloaded archives without ever copying them into `Mods/`.
  - Urgent instruction files auto-expand inside **Update Preview**, routine notes stay collapsed, and any file can be opened externally from staging with one click.
- **In-Archive Mutually Exclusive Variant Detection & 1-Click Switcher:**
  - Detects when multiple `.package` files inside the same downloaded archive override the same game resources (such as mutually exclusive mod flavors).
  - Displays a clear warning banner with 1-click **Keep only `<variant>` ON** buttons that disable sibling variants as `.packageOFF` so your preference persists on future updates.
- **Collapsible Destination Folder Inspector & Optional Leftover Cleanup:**
  - Shows a collapsible **Other Existing Files** drawer inside **Update Preview** with inline search, surfacing possibly-related untracked leftovers while clearly labeling files owned by sibling mods.
  - Lets you mark leftover files for rollback-safe removal (backed up and restorable with **1-Click Rollback**).
- **Rendered Markdown Release Notes in App Update Modal:**
  - Renders release notes with clean headings, nested bullet lists, bold callouts, inline code badges, and clickable links.

### Fixed
- **Live Replace / Keep Disabled (`*OFF`) Detection for Untracked Files & Auto-Folder Matching:**
  - New-mod archive installs automatically detect if incoming files already exist in a `Mods/` subfolder and default to safe **Shared Folder (Manifest)** mode.
  - Dynamically flags matching untracked files on disk as **Replace** or **Kept OFF**, preserves existing `.packageOFF` / `.ts4scriptOFF` disabled states, and creates rollback backups before overwriting.
- **Global Multi-Pass Resource Matcher with Filename Tie-Breaking:**
  - Upgraded the update matcher to resolve exact paths, canonical filenames, and internal DBPF resource overlaps globally with filename similarity tie-breaking so sibling mod flavors never steal each other's match.
- **Hardware Mouse Buttons 4 & 5 Inside the In-App Browser:**
  - Added direct Mouse4 (Back) and Mouse5 (Forward) support inside the embedded browser viewport on Windows, macOS, and Linux.
- **CurseForge & LoversLab Back-Button Re-Download Loop:**
  - Smart browser history navigation skips transient download-trigger pages and suppresses phantom protocol re-triggers when stepping backward or forward.
- **CurseForge `/files` & `/download` Metadata Cleanup:**
  - Strips temporary download subpaths from saved CurseForge URLs, ignores placeholder headings like `"Downloading..."`, and extracts the real CurseForge uploader name cleanly.
- **Date-Versioned Mods Stuck on "Update Available" After Fresh Download:**
  - Recognizes date-only remote versions as **Up to Date** when your on-disk files are newer than the remote upload date, and pre-fills the newer remote date when applying updates.

---

## [0.7.2] - 2026-11-30

### Added
- **Auto-Check Tracked Mod Updates on Launch:**
  - Quietly checks tracked mods for updates once per vault right after startup scanning completes (toggleable in **Settings**, enabled by default).
- **On-Disk Date vs. Remote Upload Date Comparison Across All Sites:**
  - Compares each tracked mod's newest on-disk modified date against remote upload dates across LoversLab (including per-file dates), Patreon, CurseForge, `wicked.cc`, and GitHub.
  - Prevents false updates when `Installed Version` is unset on freshly downloaded files, catches silent hotfix re-uploads, and displays **On disk** vs. **Uploaded** dates on **Tracked Updates** cards.
- **Mouse Back & Forward Button Navigation in In-App Browser:**
  - Wired hardware mouse thumb buttons and macOS trackpad swipes to navigate browser history.
- **Session-Scoped URL Metadata Cache:**
  - Caches scraped page metadata and multi-file lists for the session so matching multiple mods from the same page hydrates instantly without re-scraping, with a **Re-fetch** button when needed.
- **Collapsible Already-Assigned Downloads in Assign / Fix Match:**
  - Collapses downloads already assigned to sibling tracked mods behind a **Show already-assigned download(s)** toggle while keeping unassigned downloads front and center.
- **Enhanced Patreon Multi-File & Paywall Detection:**
  - Improved Patreon attachment and timestamp extraction and added clear paywall feedback when a post is locked for non-members.

---

## [0.7.1] - 2026-11-28

### Added
- **Automated CI & Release Packaging Workflows:**
  - Automated typecheck, unit tests, production builds, and Windows x64 Installer + Portable release publishing with automatic `SHA256SUMS.txt` checksum generation.
- **Built-In Plumbob Vault App Update Checker for All Builds:**
  - Checks for new Plumbob Vault releases quietly on startup and on demand from **Settings → Plumbob Vault App Updates**.
  - Supports Windows Installer, Windows Portable, and macOS builds, streams downloads with live progress, verifies SHA-256 checksums automatically, and supports 1-click installer launch and **Skip Version**.

---

## [0.7.0] - 2026-11-28

### Added
- **Standalone Desktop Packaging for Windows & macOS:**
  - Added Windows x64 **NSIS Installer** and **Portable `.exe`** builds plus full **macOS** (`arm64` & `x64`) packaging configuration.
- **Custom Plumbob Vault App Icon & Branding:**
  - Added high-resolution custom Plumbob Vault icons across Windows, macOS, the in-app sidebar, and taskbar/Dock.

### Changed
- **Packaged Runtime & Cross-Platform Hardening:**
  - Ensured archive extractors (`.zip`, `.rar`, `.7z`), database engine, and background scanner worker load reliably inside packaged builds, and refined macOS Dock reopen lifecycle handling.
- **Security & Runtime Upgrades:**
  - Upgraded core desktop and archive runtime dependencies with zero production security vulnerabilities.

---

## [0.6.4] - 2026-11-28

### Added
- **Automatic Page Requirements Check:**
  - Parses `Requirements` / `Dependencies` lists from LoversLab, Patreon, and `wicked.cc` mod pages and checks them live against your `Mods/` folder inside **Update Preview**, showing **Installed**, **Disabled (`*OFF`)**, or **Not detected** with 1-click links to open missing requirements.
- **Zero-Overlap Wrong-Target Safety Guard & Per-Row `Keep File` Button:**
  - Displays a prominent **Possible Wrong Target Mod** warning with a 1-click **Install as Separate New Mod** button whenever an update archive matches 0 existing files and would delete old ones, plus per-row **Keep File** toggles.

### Fixed
- **Stale Browser Download Target Across Different Mod Pages:**
  - Navigating from one mod page to another on the same platform now clears the previous target mod so downloads never accidentally overwrite the wrong mod.

---

## [0.6.3] - 2026-11-28

### Added
- **Multi-File Shared Page Tracking (LoversLab, Patreon, GitHub):**
  - Multiple tracked mods can share the same source page URL (such as a Core archive and separate Addon archives hosted on one page) while tracking their own individual downloads via **Target Download Filename Pattern** and smart download auto-routing.

---

## [0.6.2] - 2026-11-28

### Fixed
- **LoversLab Version Detection & Numeric Semver Comparison:**
  - Prioritizes authoritative page-header version badges and `"What's New in Version"` headings over body description numbers, compares multi-part versions numerically (`3.2.0` vs. `1.5.0`), and reuses signed-in browser session cookies cleanly for background update checks.

---

## [0.6.1] - 2026-11-28

### Added
- **CurseForge "Install" Protocol Interception in In-App Browser:**
  - Intercepts CurseForge's orange **Install** button inside the In-App Browser: downloads directly via your optional CurseForge API key when the creator allows 3rd-party distribution, or respectfully opens the official CurseForge web download page when a creator opts out.

### Fixed
- **Script Depth Guard 1-Click Fix:**
  - Moves deeply nested `.ts4script` (and paired `.package`) files straight up into their existing top-level folder (`Mods/<Folder>/`) while keeping tracked manifests synced and cleaning empty folders.

---

## [0.6.0] - 2026-11-28 — Phase 6: Power Workflows & Troubleshooting

### Added
- **Mod Profiles (Loadouts):**
  - Save named snapshots of active vs. disabled (`*OFF`) mod states, switch loadouts in one click, and apply quick presets (**Patch Day: Disable All Scripts**, **Enable All**, **Disable All**) cleanly isolated per vault.
- **Guided 50/50 Broken Mod Troubleshooter:**
  - Interactive binary-search wizard with selectable scope, protected `*OFF` baselines, persistent sessions across game launches, **Undo Round**, and **Restore All Other Mods (Keep Culprit OFF)**.
- **In-App File Mover & Folder Organizer:**
  - Move selected files or entire folders inside `Mods/` while preserving `.packageOFF` / `.ts4scriptOFF` states, enforcing `Resource.cfg` depth limits, updating tracked manifests, and optionally pruning empty folders.
- **Authenticated Browser Update Queue:**
  - Step sequentially through Patreon, LoversLab, `wicked.cc`, and Browser-Only CurseForge mods inside the **In-App Browser** with **Prev / Next / Finish** controls and optional **Auto-Read**.
- **Conflict Explorer Upgrades:**
  - Added **Load Order Winner** indicators (`Z` beats `A`) and persistent **Mark Expected / Dismiss** controls with restore options.

---

## [0.5.4] - 2026-11-28

### Added
- **First-Class Patreon Support:** Dedicated orange **Patreon** badge, filter pill, In-App Browser bookmark, attachment & changelog date parsing, and chronological date-version comparison.

---

## [0.5.3] - 2026-11-28

### Fixed
- **Deleted / Unavailable CurseForge Listings:** Filtered unavailable or removed CurseForge uploads out of auto-matching and flagged taken-down matches clearly during update checks.

---

## [0.5.2] - 2026-11-28

### Added
- **Payload-Aware Conflict Scanner & Tracked Updates Cleanup:** Separated **Real Overrides** from **Harmless Shared Resources** by hashing decompressed resource payloads, added **Conflict Explorer** tabs/filters/pagination, and added **Missing Files (0)** cleanup and bulk actions in **Tracked Updates**.

---

## [0.5.1] - 2026-11-28

### Added
- **Unified App Versioning:** Single version source surfaced consistently across the sidebar, setup wizard, settings, and release updates.

### Fixed
- **CurseForge Tray / Sim Bundle False Matches:** Filtered out Tray-only uploads so bundled third-party CC no longer misattributes `Mods/` files.

---

## [0.1.0 - 0.5.0] - Core Vault, In-App Browser, CurseForge & Scale Milestones

- **Phase 1–2 (Core Vault & Atomic Update Engine):** Standard `.packageOFF` / `.ts4scriptOFF` toggling, preserved disabled states across updates (exact path → canonical filename → internal DBPF fingerprint), 4-mode folder placement, smart wrapper flattening (`.zip`, `.rar`, `.7z`, single files), external CC mismatch detection, and 1-click rollback backups.
- **Phase 3 (Persistent In-App Browser & Shield):** Dedicated signed-in browser session for `wicked.cc`, LoversLab, and CurseForge with built-in ad & popunder blocking (keeping CAPTCHA/Cloudflare checks intact) and automatic download interception.
- **Phase 4 (CurseForge Integration & Assign/Fix Match):** Fast MurmurHash2 fingerprint matching, 1-click Direct API updates respecting creator opt-outs, live CurseForge search, URL metadata prober, and per-file unlinking/re-matching.
- **Phase 5 (Scale, Organization & Health Tools):** Non-blocking background folder scanning, Live ↔ Sandbox vault switching with read-only dry-run previews, automatic categories & lazy thumbnails, virtualized List/Grid views, Script Depth Guard, Duplicate Finder, Conflict Scanner, Empty Folder Cleaner, and Recycle-Bin-safe Game Cache Cleaner.
