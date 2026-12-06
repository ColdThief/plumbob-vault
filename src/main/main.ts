import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  screen,
  session,
  shell,
  webContents,
} from 'electron';
import type {
  AdBlockerStatus,
  ApplyUpdateInput,
  AppReleaseAsset,
  AppSettings,
  AppUpdateDownloadProgress,
  AutoOrganizeApplyInput,
  BrowserCatalogExtract,
  BrowserCatalogItem,
  BrowserNoticeEvent,
  BrowserPageMetadata,
  CreatorCatalogLink,
  CurseForgeMatchCandidate,
  DownloadCacheReport,
  DownloadEvent,
  FreshStartRunOptions,
  ModCategory,
  MoveFilesOptions,
  PortableModList,
  ScanProgressEvent,
  SourceSite,
  TrackModInput,
  TrackedModRecord,
  TroubleshootScope,
  VaultBackupBundle,
} from '../shared/types';
import { AppDatabase } from './db';
import {
  applyProfileOnDisk,
  applyQuickPresetOnDisk,
  finishTroubleshootSessionOnDisk,
  moveFilesToFolderOnDisk,
  recordTroubleshootOutcomeOnDisk,
  saveProfileFromCurrentState,
  startTroubleshootSessionOnDisk,
  undoTroubleshootStepOnDisk,
} from './phase6';
import { BrowserAdBlocker } from './adblocker';
import { detectInstalledSims4Packs } from './packs';
import {
  toggleFolderDisabledOnDisk,
  toggleModFileOnDisk,
  toggleTrackedModDisabledOnDisk,
} from './scanner';
import { generateSandboxEnvironment } from './sandbox';
import { UpdateEngine } from './updater';
import { cleanEmptyFoldersOnDisk, fixDepthIssueOnDisk } from './health';
import {
  previewModsFolderAsync,
  runHealthScanAsync,
  scanModsDirectoryAsync,
} from './worker-runner';
import { cleanGameCache, inspectGameCache, resolveGameDataDir } from './cache-cleaner';
import {
  applyCurseForgeMatches,
  downloadCurseForgeByProtocolIds,
  downloadCurseForgeLatestUpdate,
  matchInstalledModsOnCurseForge,
  parseCurseForgeInstallUrl,
  searchCurseForgeMods,
  searchCurseForgeModsByAuthor,
  testCurseForgeApiConnection,
} from './curseforge-matcher';
import {
  applyBrowserMetadataToMatchingMods,
  BROWSER_CATALOG_EXTRACT_SCRIPT,
  BROWSER_CLICK_NEXT_PAGE_SCRIPT,
  BROWSER_PAGE_INSPECT_SCRIPT,
  cacheBrowserPageMetadata,
  checkTrackedModUpdate,
  clearSessionUrlCache,
  getCachedBrowserPageMeta,
  getCachedUrlProbe,
  probeModSourceUrl,
  syncBrowserPageMetadataByUrl,
} from './adapters';
import {
  acknowledgeGamePatchVersion,
  applyAutoOrganizeByAuthor,
  inspectFreshStart,
  inspectGamePatchStatus,
  listFreshStartSnapshots,
  planAutoOrganizeByAuthor,
  restoreFreshStartSnapshot,
  runFreshStartWizard,
  runPatchDayDisableScripts,
  scanExceptionLogs,
  trashExceptionLogOnDisk,
} from './phase8-tools';
import {
  buildPortableModList,
  buildVaultBackupBundle,
  compareCreatorCatalogItems,
  compareImportedModList,
  detectCatalogPlatform,
  formatPortableModListHtml,
  formatPortableModListMarkdown,
  inspectTrayItems,
  restoreVaultBackupBundle,
  runDependencyAndMeshCheck,
} from './phase8-analyzers';
import {
  canonicalSourceUrlKey,
  detectSourceSite,
  doesPageMetaMatchArchive,
  findSmartHistoryTargetIndex,
  normalizeModSourceUrl,
  parseModFileName,
  pickBestTrackedModForDownload,
} from '../shared/normalize';
import { ThumbnailService } from './thumbnails';
import { checkForAppUpdates, downloadAppUpdateAsset } from './app-updater';
import {
  buildCommunitySubmissionIssueUrl,
  communityDb,
  PUBLIC_GITHUB_ISSUES_URL,
  PUBLIC_GITHUB_REPO_URL,
} from './community-db';
import type {
  AdShieldMode,
  CommunityModMatchHint,
  PatreonCollectionLink,
} from '../shared/types';

const BROWSER_PARTITION = 'persist:mod-browser';

let mainWindow: BrowserWindow | null = null;
let db: AppDatabase;
let updater: UpdateEngine;
let thumbnails: ThumbnailService;
let adBlocker: BrowserAdBlocker;
let activeBrowserTrackedModId: number | null = null;
let adBlockEmitTimer: NodeJS.Timeout | null = null;
const recentHistoryNavAtByWc = new Map<number, number>();
const lastGuestMouseNavAtByWc = new Map<number, number>();
let lastMainNavCommandAt = 0;
let windowBoundsSaveTimer: NodeJS.Timeout | null = null;

function dispatchMainNavCommand(direction: 'back' | 'forward'): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const now = Date.now();
  if (now - lastMainNavCommandAt < 220) return;
  lastMainNavCommandAt = now;
  mainWindow.webContents.send('browser:nav-command', direction);
}

function resolveWebviewPreloadPath(): string | null {
  const toUnpacked = (p: string) => p.replace(/app\.asar([\\/])/i, 'app.asar.unpacked$1');
  const rawCandidates = [
    path.join(__dirname, 'webview-preload.cjs'),
    path.join(process.cwd(), 'dist-electron', 'webview-preload.cjs'),
  ];
  for (const c of rawCandidates.flatMap((x) => [toUnpacked(x), x])) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

/**
 * Smart Back/Forward navigation for the In-App Browser <webview>:
 * Automatically skips transient auto-download pages (CurseForge `/download/<id>`,
 * LoversLab `?do=download`, `curseforge://`) so clicking Back never loops & re-downloads.
 */
function smartNavigateWebContents(
  wc: Electron.WebContents | null | undefined,
  direction: 'back' | 'forward',
  dedupeWindowMs = 0,
  minIndex = 0
): boolean {
  if (!wc || wc.isDestroyed()) return false;
  const now = Date.now();
  if (dedupeWindowMs > 0) {
    const prev = lastGuestMouseNavAtByWc.get(wc.id) ?? 0;
    if (now - prev < dedupeWindowMs) return false;
  }
  const nav = wc.navigationHistory;
  const entries = nav.getAllEntries();
  const activeIndex = nav.getActiveIndex();
  const targetIdx = findSmartHistoryTargetIndex(entries, activeIndex, direction, minIndex);
  if (targetIdx === null) return false;
  lastGuestMouseNavAtByWc.set(wc.id, now);
  recentHistoryNavAtByWc.set(wc.id, now);
  nav.goToIndex(targetIdx);
  return true;
}

function requireModsDir(): string {
  const modsDir = db.getSettings().modsDir;
  if (!modsDir) {
    throw new Error('No Sims 4 Mods folder is configured yet.');
  }
  return modsDir;
}

function sendDownloadEvent(evt: DownloadEvent): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('download:event', evt);
  }
}

function sendBrowserNotice(message: string, tone: BrowserNoticeEvent['tone'] = 'info'): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('browser:notice', { message, tone } satisfies BrowserNoticeEvent);
  }
}

function sendScanProgress(evt: ScanProgressEvent): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('scan:progress', evt);
  }
}

function sendAppUpdateProgress(evt: AppUpdateDownloadProgress): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('appUpdate:progress', evt);
  }
}

function sendAdBlockerStatus(status: AdBlockerStatus, immediate = false): void {
  const emit = (payload: AdBlockerStatus) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('browser:adblock-status', payload);
    }
  };
  if (immediate) {
    if (adBlockEmitTimer) {
      clearTimeout(adBlockEmitTimer);
      adBlockEmitTimer = null;
    }
    emit(status);
    return;
  }
  if (!adBlockEmitTimer) {
    adBlockEmitTimer = setTimeout(() => {
      adBlockEmitTimer = null;
      emit(adBlocker.getStatus());
    }, 150);
  }
}

function buildReadableDownloadSubdir(safeName: string, id: string): string {
  const dateStamp = new Date().toISOString().slice(0, 10);
  const shortId = id.replace(/-/g, '').slice(0, 8);
  const stem = safeName
    .replace(/\.(zip|rar|7z|package|ts4script)(OFF)?$/i, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  return stem ? `${dateStamp}_${shortId}_${stem}` : `${dateStamp}_${shortId}`;
}

function inspectDownloadCacheDir(downloadsRoot: string): DownloadCacheReport {
  if (!fs.existsSync(downloadsRoot)) {
    return { downloadsDir: downloadsRoot, folderCount: 0, fileCount: 0, totalBytes: 0 };
  }
  let folderCount = 0;
  let fileCount = 0;
  let totalBytes = 0;

  const walkSize = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walkSize(full);
      } else if (entry.isFile()) {
        fileCount += 1;
        try {
          totalBytes += fs.statSync(full).size;
        } catch {
          // ignore
        }
      }
    }
  };

  let topEntries: fs.Dirent[];
  try {
    topEntries = fs.readdirSync(downloadsRoot, { withFileTypes: true });
  } catch {
    return { downloadsDir: downloadsRoot, folderCount: 0, fileCount: 0, totalBytes: 0 };
  }
  for (const entry of topEntries) {
    const full = path.join(downloadsRoot, entry.name);
    if (entry.isDirectory()) {
      folderCount += 1;
      walkSize(full);
    } else if (entry.isFile()) {
      fileCount += 1;
      try {
        totalBytes += fs.statSync(full).size;
      } catch {
        // ignore
      }
    }
  }
  return { downloadsDir: downloadsRoot, folderCount, fileCount, totalBytes };
}

function setupBrowserSession(): void {
  const modSession = session.fromPartition(BROWSER_PARTITION);
  // Strip Electron & app tokens so Google, Patreon, and Blogger treat the In-App Browser like standard desktop Chrome
  const cleanChromeUa = modSession
    .getUserAgent()
    .replace(/\s*plumbob-vault\/[^\s]+/gi, '')
    .replace(/\s*Electron\/[^\s]+/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (cleanChromeUa) {
    modSession.setUserAgent(cleanChromeUa);
  }
  const downloadsRoot = path.join(app.getPath('userData'), 'intercepted-downloads');
  fs.mkdirSync(downloadsRoot, { recursive: true });

  modSession.on('will-download', (_event, item, wc) => {
    const rawName = item.getFilename() || `download-${Date.now()}.zip`;
    const safeName = rawName.replace(/[<>:"/\\|?*]+/g, '_');
    const id = crypto.randomUUID();
    // Isolate each download in a readable, date-sorted subfolder so the file keeps its exact
    // original filename while staying easy to recognize in Explorer.
    const itemDir = path.join(downloadsRoot, buildReadableDownloadSubdir(safeName, id));
    fs.mkdirSync(itemDir, { recursive: true });
    const savePath = path.join(itemDir, safeName);
    const sourcePageUrl = normalizeModSourceUrl(wc.getURL());
    const urlChain = item.getURLChain();
    const downloadOriginUrl = normalizeModSourceUrl(urlChain[0] || item.getURL());

    // Resolve target tracked mod:
    // - If the user navigated to a DIFFERENT mod page on the same platform (e.g. from AWE Core
    //   to AWE Escort Career on LoversLab), clear the stale activeBrowserTrackedModId so the
    //   download doesn't accidentally overwrite the previous mod!
    // - If 2+ tracked mods share this exact page URL (e.g. AWE-Core + AWE-Careers on the same
    //   LoversLab/Patreon page), match the downloaded filename against their sourceFilePattern
    //   and owned filenames so each file routes to its own tracked mod!
    // - Otherwise prefer explicit dropdown selection or single-URL safe match.
    let linkedTrackedModId = activeBrowserTrackedModId;
    let folderDrilldownMod: TrackedModRecord | null = null;
    if (linkedTrackedModId != null && sourcePageUrl) {
      const activeMod = db.getTrackedMod(linkedTrackedModId);
      if (activeMod?.sourceUrl) {
        const activeSite = detectSourceSite(activeMod.sourceUrl);
        const pageSite = detectSourceSite(sourcePageUrl);
        const isFolderToFileDrilldown =
          (activeSite === 'mediafire' &&
            /\/folder\//i.test(activeMod.sourceUrl) &&
            /\/(?:file|file_premium|download)\//i.test(sourcePageUrl)) ||
          (activeSite === 'simfileshare' &&
            /\/folder\//i.test(activeMod.sourceUrl) &&
            /\/downloads?\//i.test(sourcePageUrl));
        if (isFolderToFileDrilldown) {
          folderDrilldownMod = activeMod;
        } else if (
          activeSite !== 'generic' &&
          pageSite === activeSite &&
          canonicalSourceUrlKey(activeMod.sourceUrl) !== canonicalSourceUrlKey(sourcePageUrl)
        ) {
          linkedTrackedModId = null;
        }
      }
    }
    if (folderDrilldownMod?.sourceUrl) {
      // If 2+ tracked mods share that same MediaFire/SFS folder URL, route each file to its matching mod
      const folderKey = canonicalSourceUrlKey(folderDrilldownMod.sourceUrl);
      const folderMatches = db
        .listTrackedMods()
        .filter((m) => m.sourceUrl && canonicalSourceUrlKey(m.sourceUrl) === folderKey);
      if (folderMatches.length >= 2) {
        const bestId = pickBestTrackedModForDownload(
          safeName,
          folderMatches.map((m) => ({
            id: m.id,
            name: m.name,
            sourceFilePattern: m.sourceFilePattern,
            ownedFileNames: db.listFilesForTrackedMod(m.id).map((f) => f.fileName),
          }))
        );
        if (bestId != null) {
          linkedTrackedModId = bestId;
        }
      }
    }
    if (sourcePageUrl) {
      const pageKey = canonicalSourceUrlKey(sourcePageUrl);
      const urlMatches = db
        .listTrackedMods()
        .filter((m) => m.sourceUrl && canonicalSourceUrlKey(m.sourceUrl) === pageKey);

      if (urlMatches.length >= 2) {
        const bestId = pickBestTrackedModForDownload(
          safeName,
          urlMatches.map((m) => ({
            id: m.id,
            name: m.name,
            sourceFilePattern: m.sourceFilePattern,
            ownedFileNames: db.listFilesForTrackedMod(m.id).map((f) => f.fileName),
          }))
        );
        if (bestId != null) {
          linkedTrackedModId = bestId;
        }
      } else if (linkedTrackedModId == null && urlMatches.length === 1) {
        const candidate = urlMatches[0];
        const parsedDirect = parseModFileName(safeName);
        if (parsedDirect) {
          const existingFiles = db.listFilesForTrackedMod(candidate.id);
          const hasMatch = existingFiles.some(
            (f) =>
              f.fileType === parsedDirect.fileType &&
              f.canonicalName === parsedDirect.canonicalName
          );
          if (hasMatch) {
            linkedTrackedModId = candidate.id;
          }
        } else {
          const matchCheck = doesPageMetaMatchArchive({
            archiveFileName: safeName,
            pageTitle: candidate.name,
            pageAuthor: candidate.author,
            pageUrl: candidate.sourceUrl,
            downloadUrl: downloadOriginUrl,
          });
          if (matchCheck.matches) {
            linkedTrackedModId = candidate.id;
          }
        }
      }
    }

    // Snapshot open page title/author/version in the background so new installs
    // automatically prefill clean metadata in the Install Preview modal.
    const pageMetaPromise: Promise<BrowserPageMetadata | null> = !wc.isDestroyed()
      ? Promise.race([
          wc
            .executeJavaScript(BROWSER_PAGE_INSPECT_SCRIPT, true)
            .then((m) => m as BrowserPageMetadata)
            .catch(() => null),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
        ])
      : Promise.resolve(null);

    item.setSavePath(savePath);

    sendDownloadEvent({
      id,
      fileName: rawName,
      url: item.getURL(),
      downloadOriginUrl,
      sourcePageUrl,
      receivedBytes: item.getReceivedBytes(),
      totalBytes: item.getTotalBytes(),
      state: 'progressing',
      savePath,
      linkedTrackedModId,
    });

    item.on('updated', (_evt, state) => {
      sendDownloadEvent({
        id,
        fileName: rawName,
        url: item.getURL(),
        downloadOriginUrl,
        sourcePageUrl,
        receivedBytes: item.getReceivedBytes(),
        totalBytes: item.getTotalBytes(),
        state: state === 'interrupted' ? 'interrupted' : 'progressing',
        savePath,
        linkedTrackedModId,
      });
    });

    item.once('done', async (_evt, state) => {
      let pageMeta = await pageMetaPromise;
      let resolvedSourcePageUrl = sourcePageUrl;
      // When TSR downloads from /downloads/download/itemId/<id> ("Thank you for downloading!"),
      // hydrate the real title, artist, date, and full URL from the cached item details page
      // (or fetch the clean item details page if not yet cached).
      if (
        state === 'completed' &&
        sourcePageUrl &&
        detectSourceSite(sourcePageUrl) === 'tsr' &&
        (!pageMeta?.title || !pageMeta?.author)
      ) {
        const cached = getCachedBrowserPageMeta(sourcePageUrl);
        if (cached && (cached.title || cached.author)) {
          pageMeta = {
            ...cached,
            title: cached.title || pageMeta?.title || null,
            author: cached.author || pageMeta?.author || null,
            version: cached.version || pageMeta?.version || null,
            updatedAt: cached.updatedAt || pageMeta?.updatedAt || null,
          };
          if (cached.url) resolvedSourcePageUrl = cached.url;
        } else {
          try {
            const sessionFetch = modSession.fetch.bind(modSession) as typeof fetch;
            const probed = await probeModSourceUrl(sourcePageUrl, '', sessionFetch, sessionFetch);
            if (probed.ok && (probed.title || probed.author)) {
              pageMeta = {
                url: probed.canonicalUrl,
                site: 'tsr',
                title: probed.title,
                author: probed.author,
                version: probed.version,
                updatedAt: probed.updatedAt,
                isAuthOrChallengePage: false,
              };
              resolvedSourcePageUrl = probed.canonicalUrl;
            }
          } catch {
            // non-fatal; keep whatever metadata was available
          }
        }
      }

      // When CurseForge downloads from a /download/<fileId> countdown page ("Download <Mod Name>"),
      // hydrate clean title (no "Download " prefix), author, version, numeric CF mod ID, and
      // official Relations -> Required Dependencies via cached page metadata or the CurseForge API!
      if (state === 'completed' && sourcePageUrl && detectSourceSite(sourcePageUrl) === 'curseforge') {
        const cfApiKey = db.getSettings().curseforgeApiKey || '';
        const cached = getCachedBrowserPageMeta(sourcePageUrl);
        if (cached) {
          pageMeta = {
            ...(pageMeta ?? {
              url: sourcePageUrl,
              site: 'curseforge' as const,
              title: null,
              author: null,
              version: null,
              updatedAt: null,
              isAuthOrChallengePage: false,
            }),
            title: cached.title || pageMeta?.title || null,
            author: cached.author || pageMeta?.author || null,
            version: cached.version || pageMeta?.version || null,
            updatedAt: cached.updatedAt || pageMeta?.updatedAt || null,
            sourceExternalId: cached.sourceExternalId || pageMeta?.sourceExternalId || null,
            requirements: cached.requirements?.length ? cached.requirements : pageMeta?.requirements,
          };
          if (cached.url) resolvedSourcePageUrl = cached.url;
        }
        if (
          cfApiKey.trim() &&
          (!pageMeta?.sourceExternalId ||
            !pageMeta?.version ||
            !pageMeta?.requirements?.length ||
            /^download\s+/i.test(pageMeta?.title ?? ''))
        ) {
          try {
            const sessionFetch = modSession.fetch.bind(modSession) as typeof fetch;
            const probed = await probeModSourceUrl(sourcePageUrl, cfApiKey, fetch, sessionFetch);
            if (probed.ok) {
              pageMeta = {
                url: probed.canonicalUrl,
                site: 'curseforge',
                title: probed.title || pageMeta?.title || null,
                author: probed.author || pageMeta?.author || null,
                version: probed.version || pageMeta?.version || null,
                updatedAt: probed.updatedAt || pageMeta?.updatedAt || null,
                sourceExternalId: probed.sourceExternalId || pageMeta?.sourceExternalId || null,
                requirements: probed.requirements?.length ? probed.requirements : pageMeta?.requirements,
                isAuthOrChallengePage: false,
              };
              resolvedSourcePageUrl = probed.canonicalUrl;
            }
          } catch {
            // non-fatal
          }
        }
        if (pageMeta?.title) {
          pageMeta.title = pageMeta.title.replace(/^download\s+/i, '').trim() || pageMeta.title;
        }
      }
      sendDownloadEvent({
        id,
        fileName: rawName,
        url: item.getURL(),
        downloadOriginUrl,
        sourcePageUrl: resolvedSourcePageUrl,
        receivedBytes: item.getReceivedBytes(),
        totalBytes: item.getTotalBytes(),
        state:
          state === 'completed'
            ? 'completed'
            : state === 'cancelled'
              ? 'cancelled'
              : 'interrupted',
        savePath: state === 'completed' ? savePath : undefined,
        linkedTrackedModId,
        pageMeta,
      });
    });
  });

  // Intercept CurseForge "Install" (curseforge://install?addonId=...&fileId=...) buttons
  // inside the In-App Browser — uses official CurseForge Core API when creator allows it,
  // or opens the official CurseForge web download page when creator opted out.
  const recentCfProtocolHits = new Map<string, number>();
  const handleCurseForgeProtocolUrl = (
    rawUrl: string,
    wc?: Electron.WebContents | null
  ): boolean => {
    const parsed = parseCurseForgeInstallUrl(rawUrl);
    if (!parsed) return false;

    // Ignore phantom curseforge:// protocol triggers fired automatically during Back/Forward navigation
    if (wc && Date.now() - (recentHistoryNavAtByWc.get(wc.id) ?? 0) < 2200) {
      return true;
    }

    const dedupeKey = `${parsed.addonId}:${parsed.fileId ?? 'latest'}`;
    const nowMs = Date.now();
    if (nowMs - (recentCfProtocolHits.get(dedupeKey) ?? 0) < 2500) {
      return true;
    }
    recentCfProtocolHits.set(dedupeKey, nowMs);

    const sourcePageUrl = wc && !wc.isDestroyed() ? wc.getURL() : '';
    const apiKey = db.getSettings().curseforgeApiKey.trim();

    sendBrowserNotice(
      apiKey
        ? `Intercepted CurseForge "Install" (mod #${parsed.addonId}) — fetching via CurseForge API...`
        : 'Intercepted CurseForge "Install" — opening official CurseForge web download...',
      'info'
    );

    void (async () => {
      try {
        const res = await downloadCurseForgeByProtocolIds(
          db,
          downloadsRoot,
          apiKey,
          parsed.addonId,
          parsed.fileId,
          sourcePageUrl
        );

        if (res.status === 'downloaded' && res.savePath && res.fileName) {
          const dlId = crypto.randomUUID();
          const sizeBytes = fs.existsSync(res.savePath) ? fs.statSync(res.savePath).size : 0;
          sendDownloadEvent({
            id: dlId,
            fileName: res.fileName,
            url: rawUrl,
            downloadOriginUrl: '',
            sourcePageUrl: res.websiteUrl || sourcePageUrl,
            receivedBytes: sizeBytes,
            totalBytes: sizeBytes,
            state: 'completed',
            savePath: res.savePath,
            linkedTrackedModId: res.matchedTrackedModId,
            pageMeta: {
              url: res.websiteUrl || sourcePageUrl,
              site: 'curseforge',
              title: res.modName ?? null,
              author: res.author ?? null,
              version: res.version ?? null,
              updatedAt: res.updatedAt ?? null,
              sourceExternalId: String(res.addonId),
              isAuthOrChallengePage: false,
            },
          });
          return;
        }

        if (res.status === 'open_web_download') {
          sendBrowserNotice(res.message, 'info');
          if (res.webDownloadUrl && wc && !wc.isDestroyed()) {
            void wc.loadURL(res.webDownloadUrl).catch(() => {});
          }
          return;
        }

        sendBrowserNotice(res.message, 'error');
      } catch (err) {
        sendBrowserNotice(
          `Could not process CurseForge "Install": ${err instanceof Error ? err.message : String(err)}`,
          'error'
        );
      }
    })();

    return true;
  };

  // Network-level Ad & Popunder Blocker (built-in adult-ad rules + Ghostery EasyList/Tracking)
  modSession.webRequest.onBeforeRequest((details, callback) => {
    if (/^(?:curseforge|cf):\/\//i.test(details.url)) {
      const wc =
        typeof details.webContentsId === 'number'
          ? webContents.fromId(details.webContentsId)
          : null;
      if (handleCurseForgeProtocolUrl(details.url, wc)) {
        callback({ cancel: true });
        return;
      }
    }
    let sourceUrl = details.referrer || '';
    if (!sourceUrl && typeof details.webContentsId === 'number') {
      const wc = webContents.fromId(details.webContentsId);
      if (wc && !wc.isDestroyed()) {
        sourceUrl = wc.getURL();
      }
    }
    const decision = adBlocker.shouldBlockRequest({
      url: details.url,
      sourceUrl,
      resourceType: details.resourceType,
    });
    if (decision.block) {
      if (decision.redirectUrl) {
        callback({ redirectURL: decision.redirectUrl });
      } else {
        callback({ cancel: true });
      }
      return;
    }
    callback({});
  });

  // Strict Popup, Redirect, and Cosmetic Ad Shield for the embedded <webview>:
  // - Never allows ad/popunder scripts to hijack the current page or address bar.
  // - Only opens trusted same-site / mod-mirror target="_blank" links inline.
  // - Unknown cross-origin popups are blocked by default with a 1-click "Open Anyway" banner.
  app.on('web-contents-created', (_event, contents) => {
    if (contents.getType() === 'webview') {
      contents.setWindowOpenHandler(({ url }) => {
        if (handleCurseForgeProtocolUrl(url, contents)) {
          return { action: 'deny' };
        }
        const currentUrl = contents.getURL();
        // Support two-step JS popups (e.g. MediaFire folder Download calling window.open('', '_blank')
        // and then assigning win.location = 'https://www.mediafire.com/file/...') cleanly via a hidden
        // auto-closing handoff window that still enforces Ad Shield on the final target URL.
        const isBlankHandoff = !url || url === 'about:blank';
        if (
          isBlankHandoff &&
          (!adBlocker.isEnabled() || adBlocker.isTrustedDestination(currentUrl))
        ) {
          return {
            action: 'allow',
            overrideBrowserWindowOptions: {
              show: false,
              width: 1,
              height: 1,
              skipTaskbar: true,
              webPreferences: {
                partition: BROWSER_PARTITION,
                nodeIntegration: false,
                contextIsolation: true,
              },
            },
          };
        }
        const decision = adBlocker.evaluatePopup(url, currentUrl);
        if (decision.action === 'allow') {
          void contents.loadURL(url);
        }
        return { action: 'deny' };
      });

      contents.on('did-create-window', (childWin) => {
        const parentUrl = contents.getURL();
        let settled = false;
        const cleanup = () => {
          if (settled) return;
          settled = true;
          clearTimeout(killTimer);
          if (!childWin.isDestroyed()) {
            childWin.destroy();
          }
        };
        const killTimer = setTimeout(cleanup, 3000);
        const routeTarget = (targetUrl: string) => {
          if (!targetUrl || targetUrl === 'about:blank' || settled) return;
          const decision = adBlocker.evaluatePopup(targetUrl, parentUrl);
          cleanup();
          if (decision.action === 'allow' && !contents.isDestroyed()) {
            void contents.loadURL(targetUrl);
          }
        };
        childWin.webContents.on('will-navigate', (navEvt, nextUrl) => {
          navEvt.preventDefault();
          routeTarget(nextUrl);
        });
        childWin.webContents.on('will-redirect', (navEvt, nextUrl) => {
          navEvt.preventDefault();
          routeTarget(nextUrl);
        });
        childWin.webContents.on('did-navigate', (_e, nextUrl) => {
          routeTarget(nextUrl);
        });
      });

      contents.on('will-navigate', (navEvent, url) => {
        if (handleCurseForgeProtocolUrl(url, contents)) {
          navEvent.preventDefault();
          return;
        }
        const decision = adBlocker.shouldBlockNavigation(url, contents.getURL());
        if (decision.block) {
          navEvent.preventDefault();
        }
      });

      contents.on('will-redirect', (navEvent, url) => {
        if (handleCurseForgeProtocolUrl(url, contents)) {
          navEvent.preventDefault();
          return;
        }
        const decision = adBlocker.shouldBlockNavigation(url, contents.getURL());
        if (decision.block) {
          navEvent.preventDefault();
        }
      });

      contents.on('dom-ready', () => {
        if (contents.isDestroyed() || !adBlocker.isEnabled()) return;
        const css = adBlocker.getCosmeticCssForPage(contents.getURL());
        if (css) {
          void contents.insertCSS(css).catch(() => {});
        }
      });
    }
  });
}

function registerIpcHandlers(): void {
  // -------------------- Settings & Setup --------------------
  ipcMain.handle('settings:get', () => db.getSettings());

  ipcMain.handle('settings:update', (_e, partial: Partial<AppSettings>) => {
    const updated = db.updateSettings(partial);
    if (adBlocker) {
      if (partial.adShieldMode !== undefined) {
        adBlocker.setMode(partial.adShieldMode);
      } else if (partial.adBlockerEnabled !== undefined) {
        adBlocker.setEnabled(partial.adBlockerEnabled);
      }
      if (partial.adShieldUserAllowlist !== undefined) {
        adBlocker.setUserAllowlistHosts(updated.adShieldUserAllowlist ?? []);
      }
    }
    return updated;
  });

  ipcMain.handle('settings:detect-default-mods', () => {
    const docs = path.join(os.homedir(), 'Documents');
    const gameDataDir = path.join(docs, 'Electronic Arts', 'The Sims 4');
    const modsDir = path.join(gameDataDir, 'Mods');
    return {
      modsDir: fs.existsSync(modsDir) ? modsDir : null,
      gameDataDir: fs.existsSync(gameDataDir) ? gameDataDir : null,
    };
  });

  ipcMain.handle('settings:pick-game-install-folder', async () => {
    const res = await dialog.showOpenDialog({
      title: 'Select The Sims 4 Game Install Folder (contains EP01, GP01, SP01 folders)',
      properties: ['openDirectory'],
    });
    return res.canceled || res.filePaths.length === 0 ? null : res.filePaths[0];
  });

  ipcMain.handle('settings:detect-owned-packs', (_e, customInstallDir?: string | null) => {
    const targetDir =
      customInstallDir !== undefined ? customInstallDir : db.getSettings().gameInstallDir;
    return detectInstalledSims4Packs(targetDir);
  });

  ipcMain.handle('dialog:pick-dir', async (_e, title?: string) => {
    const res = await dialog.showOpenDialog({
      title: title || 'Select Folder',
      properties: ['openDirectory', 'createDirectory'],
    });
    return res.canceled || res.filePaths.length === 0 ? null : res.filePaths[0];
  });

  ipcMain.handle('dialog:pick-archive', async () => {
    const res = await dialog.showOpenDialog({
      title: 'Select Mod Archive or Package File',
      properties: ['openFile'],
      filters: [
        {
          name: 'Sims 4 Mod Archives & Files',
          extensions: ['zip', 'rar', '7z', 'package', 'ts4script'],
        },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
    return res.canceled || res.filePaths.length === 0 ? null : res.filePaths[0];
  });

  ipcMain.handle('sandbox:create', (_e, customDir?: string) => {
    const baseDir = customDir || path.join(app.getPath('userData'), 'sandbox');
    return generateSandboxEnvironment(baseDir, db);
  });

  // -------------------- Scanning & Library --------------------
  ipcMain.handle('mods:scan', () =>
    scanModsDirectoryAsync(db, requireModsDir(), sendScanProgress)
  );

  ipcMain.handle('mods:preview-folder', (_e, targetDir: string) =>
    previewModsFolderAsync(targetDir, sendScanProgress)
  );

  ipcMain.handle('mods:toggle-file', (_e, fileId: number, disable?: boolean) =>
    toggleModFileOnDisk(db, requireModsDir(), fileId, disable)
  );

  ipcMain.handle('mods:toggle-files', (_e, fileIds: number[], disable: boolean) => {
    const modsDir = requireModsDir();
    return fileIds.map((id) => toggleModFileOnDisk(db, modsDir, id, disable));
  });

  ipcMain.handle('mods:toggle-tracked-mod', (_e, trackedModId: number, disable: boolean) => {
    toggleTrackedModDisabledOnDisk(db, requireModsDir(), trackedModId, disable);
    return db.getTrackedMod(trackedModId)!;
  });

  ipcMain.handle('mods:toggle-folder', (_e, folderRelPath: string, disable: boolean) =>
    toggleFolderDisabledOnDisk(db, requireModsDir(), folderRelPath, disable)
  );

  ipcMain.handle('mods:trash-files', async (_e, fileIds: number[]) => {
    const modsDir = requireModsDir();
    let count = 0;
    for (const id of fileIds) {
      const file = db.getModFile(id);
      if (!file) continue;
      const abs = path.join(modsDir, file.relPath);
      if (fs.existsSync(abs)) {
        await shell.trashItem(abs);
      }
      db.deleteModFileRecord(id);
      count += 1;
    }
    return count;
  });

  ipcMain.handle('mods:set-category', (_e, fileIds: number[], category: ModCategory | null) =>
    db.setFilesCategoryOverride(fileIds, category)
  );

  ipcMain.handle('mods:open-in-explorer', async (_e, relPath?: string) => {
    const modsDir = requireModsDir();
    if (!relPath) {
      await shell.openPath(modsDir);
      return;
    }
    const target = path.join(modsDir, relPath);
    if (fs.existsSync(target) && fs.statSync(target).isFile()) {
      shell.showItemInFolder(target);
    } else if (fs.existsSync(target)) {
      await shell.openPath(target);
    } else {
      await shell.openPath(modsDir);
    }
  });

  ipcMain.handle('mods:get-thumbnail', (_e, fileId: number) => {
    const settings = db.getSettings();
    if (!settings.modsDir) return null;
    return thumbnails.getThumbnailDataUrl(settings.modsDir, settings.gameDataDir, fileId);
  });

  // -------------------- Tracked Mods & Updates --------------------
  ipcMain.handle('tracked:list', () => db.listTrackedMods());

  ipcMain.handle('tracked:create', (_e, input: TrackModInput) => db.createTrackedMod(input));

  ipcMain.handle(
    'tracked:update-meta',
    (
      _e,
      id: number,
      patch: Partial<Omit<TrackedModRecord, 'id' | 'filesCount' | 'disabledFilesCount'>>
    ) => db.updateTrackedMod(id, patch)
  );

  ipcMain.handle('tracked:delete', (_e, id: number) => db.deleteTrackedMod(id));

  ipcMain.handle('tracked:attach-files', (_e, trackedModId: number, fileIds: number[]) =>
    db.attachFilesToTrackedMod(trackedModId, fileIds)
  );

  ipcMain.handle('tracked:unassign-files', (_e, fileIds: number[]) =>
    db.unassignFilesFromTrackedMod(fileIds)
  );

  const getBrowserSessionFetch = (): typeof fetch => {
    const modSession = session.fromPartition(BROWSER_PARTITION);
    return ((input: string | URL | Request, init?: RequestInit) => {
      const targetUrl =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      return modSession.fetch(targetUrl, {
        ...init,
        credentials: 'include',
      });
    }) as typeof fetch;
  };

  ipcMain.handle('updates:check-one', (_e, trackedModId: number) =>
    checkTrackedModUpdate(db, trackedModId, getBrowserSessionFetch())
  );

  ipcMain.handle('updates:check-all', async () => {
    const mods = db.listTrackedMods();
    const sessionFetch = getBrowserSessionFetch();
    const batchMetaCache = new Map<string, BrowserPageMetadata>();
    const results = [];
    for (const m of mods) {
      results.push(await checkTrackedModUpdate(db, m.id, sessionFetch, batchMetaCache));
    }
    return results;
  });

  ipcMain.handle('updates:probe-url', (_e, url: string, forceRefresh = false) =>
    probeModSourceUrl(
      url,
      db.getSettings().curseforgeApiKey,
      globalThis.fetch,
      getBrowserSessionFetch(),
      forceRefresh
    )
  );

  ipcMain.handle('updates:get-cached-url', (_e, url: string) => getCachedUrlProbe(url));

  ipcMain.handle('curseforge:match-installed', async () => {
    const settings = db.getSettings();
    return matchInstalledModsOnCurseForge(
      db,
      requireModsDir(),
      settings.curseforgeApiKey,
      sendScanProgress
    );
  });

  ipcMain.handle(
    'curseforge:apply-matches',
    (_e, matches: CurseForgeMatchCandidate[]) => applyCurseForgeMatches(db, matches)
  );

  ipcMain.handle('curseforge:search', (_e, query: string) =>
    searchCurseForgeMods(query, db.getSettings().curseforgeApiKey)
  );

  ipcMain.handle('curseforge:download-update', async (_e, trackedModId: number) => {
    const settings = db.getSettings();
    const downloadsRoot = path.join(app.getPath('userData'), 'intercepted-downloads');
    fs.mkdirSync(downloadsRoot, { recursive: true });
    return downloadCurseForgeLatestUpdate(
      db,
      trackedModId,
      downloadsRoot,
      settings.curseforgeApiKey
    );
  });

  ipcMain.handle('curseforge:test-api-key', async (_e, apiKeyOverride?: string) => {
    const key =
      apiKeyOverride !== undefined ? apiKeyOverride : db.getSettings().curseforgeApiKey;
    return testCurseForgeApiConnection(db, key);
  });

  ipcMain.handle(
    'updates:apply-browser-check',
    (_e, trackedModId: number, meta: BrowserPageMetadata) =>
      applyBrowserMetadataToMatchingMods(db, trackedModId, meta)
  );

  ipcMain.handle(
    'updates:sync-browser-meta',
    (_e, meta: BrowserPageMetadata) => syncBrowserPageMetadataByUrl(db, meta)
  );

  ipcMain.handle(
    'updates:prepare-preview',
    (_e, archivePath: string, trackedModId: number | null, targetRelDir?: string) =>
      updater.preparePreview(requireModsDir(), archivePath, trackedModId, targetRelDir)
  );

  ipcMain.handle('updates:apply', (_e, input: ApplyUpdateInput) =>
    updater.applyPreview(requireModsDir(), input)
  );

  ipcMain.handle('updates:discard-preview', (_e, previewId: string) =>
    updater.discardPreview(previewId)
  );

  ipcMain.handle('updates:open-staged-file', async (_e, stagedAbsPath: string) => {
    const stagingRoot = path.resolve(path.join(os.tmpdir(), 'plumbob-vault-staging'));
    const resolved = path.resolve(stagedAbsPath || '');
    if (resolved.startsWith(stagingRoot + path.sep) && fs.existsSync(resolved)) {
      await shell.openPath(resolved);
    }
  });

  ipcMain.handle('updates:history', () => db.listUpdateHistory());

  ipcMain.handle('updates:rollback', (_e, historyId: number) =>
    updater.rollbackHistory(requireModsDir(), historyId)
  );

  // -------------------- In-App Browser Controls --------------------
  ipcMain.handle('browser:get-webview-preload-url', () => {
    const p = resolveWebviewPreloadPath();
    return p ? pathToFileURL(p).href : null;
  });

  ipcMain.handle('browser:get-history-index', (_e, webContentsId: number) => {
    const wc = webContents.fromId(webContentsId);
    if (!wc || wc.isDestroyed()) return 0;
    return wc.navigationHistory.getActiveIndex();
  });

  ipcMain.handle('browser:go-back', (_e, webContentsId: number, minIndex = 0) => {
    const wc = webContents.fromId(webContentsId);
    return smartNavigateWebContents(wc, 'back', 0, minIndex);
  });

  ipcMain.handle('browser:go-forward', (_e, webContentsId: number) => {
    const wc = webContents.fromId(webContentsId);
    return smartNavigateWebContents(wc, 'forward');
  });

  ipcMain.on('browser:guest-nav', (_event, direction: 'back' | 'forward') => {
    if (direction !== 'back' && direction !== 'forward') return;
    dispatchMainNavCommand(direction);
  });

  ipcMain.handle('browser:set-active-mod', (_e, trackedModId: number | null) => {
    activeBrowserTrackedModId = trackedModId;
  });

  ipcMain.handle('browser:inspect-page', async (_e, webContentsId: number) => {
    const wc = webContents.fromId(webContentsId);
    if (!wc || wc.isDestroyed()) {
      throw new Error('In-app browser tab is not ready yet.');
    }
    const meta = (await wc.executeJavaScript(
      BROWSER_PAGE_INSPECT_SCRIPT,
      true
    )) as BrowserPageMetadata;
    if (meta && !meta.isAuthOrChallengePage) {
      cacheBrowserPageMetadata(meta);
    }
    return meta;
  });

  ipcMain.handle('browser:clear-session', async () => {
    const modSession = session.fromPartition(BROWSER_PARTITION);
    await modSession.clearStorageData();
    clearSessionUrlCache();
  });

  ipcMain.handle('browser:adblock-status', () => adBlocker.getStatus());

  ipcMain.handle('browser:adblock-set-enabled', (_e, enabled: boolean) => {
    const updated = db.updateSettings({ adBlockerEnabled: enabled });
    return adBlocker.setMode(updated.adShieldMode ?? (enabled ? 'popups_only' : 'off'));
  });

  ipcMain.handle('browser:adblock-set-mode', (_e, mode: AdShieldMode) => {
    db.updateSettings({ adShieldMode: mode });
    return adBlocker.setMode(mode);
  });

  ipcMain.handle('browser:adblock-set-allowlist', (_e, hosts: string[]) => {
    const updated = db.updateSettings({ adShieldUserAllowlist: hosts });
    return adBlocker.setUserAllowlistHosts(updated.adShieldUserAllowlist ?? []);
  });

  ipcMain.handle('browser:adblock-allow-popup-host', (_e, url: string) => {
    adBlocker.allowHostForSession(url);
  });

  ipcMain.handle('browser:adblock-dismiss-popup', () => {
    adBlocker.dismissLastBlockedPopup();
  });

  // -------------------- Health Tools --------------------
  ipcMain.handle('health:scan', async () => {
    const report = await runHealthScanAsync(db, requireModsDir(), sendScanProgress);
    db.saveCachedReport('health', report);
    return report;
  });

  ipcMain.handle('health:fix-depth', (_e, fileId: number) =>
    fixDepthIssueOnDisk(db, requireModsDir(), fileId)
  );

  ipcMain.handle('health:clean-empty-folders', () => cleanEmptyFoldersOnDisk(requireModsDir()));

  ipcMain.handle('health:inspect-cache', () => {
    const settings = db.getSettings();
    const gameDataDir = resolveGameDataDir(settings.gameDataDir, settings.modsDir);
    return inspectGameCache(gameDataDir);
  });

  ipcMain.handle(
    'health:clean-cache',
    (_e, options: { includeExceptionLogs: boolean }) => {
      const settings = db.getSettings();
      const gameDataDir = resolveGameDataDir(settings.gameDataDir, settings.modsDir);
      return cleanGameCache(gameDataDir, options, (absPath) => shell.trashItem(absPath));
    }
  );

  ipcMain.handle('downloads:inspect-cache', () => {
    const downloadsRoot = path.join(app.getPath('userData'), 'intercepted-downloads');
    return inspectDownloadCacheDir(downloadsRoot);
  });

  ipcMain.handle('downloads:clear-cache', async () => {
    const downloadsRoot = path.join(app.getPath('userData'), 'intercepted-downloads');
    const before = inspectDownloadCacheDir(downloadsRoot);
    let removedFolders = 0;
    if (fs.existsSync(downloadsRoot)) {
      for (const entry of fs.readdirSync(downloadsRoot, { withFileTypes: true })) {
        const target = path.join(downloadsRoot, entry.name);
        try {
          await shell.trashItem(target);
          removedFolders += 1;
        } catch {
          // ignore locked entry
        }
      }
    }
    const report = inspectDownloadCacheDir(downloadsRoot);
    return {
      removedFolders,
      freedBytes: Math.max(0, before.totalBytes - report.totalBytes),
      report,
    };
  });

  ipcMain.handle('health:list-dismissed-conflicts', () => db.listDismissedConflicts());

  ipcMain.handle('health:dismiss-conflict', (_e, resourceKey: string, note?: string) =>
    db.dismissConflict(resourceKey, note)
  );

  ipcMain.handle('health:restore-dismissed-conflict', (_e, resourceKey: string) =>
    db.restoreDismissedConflict(resourceKey)
  );

  ipcMain.handle('health:clear-dismissed-conflicts', () => db.clearDismissedConflicts());

  ipcMain.handle('health:list-dismissed-advisories', () => db.listDismissedAdvisories());

  ipcMain.handle('health:dismiss-advisory', (_e, advisoryId: string) =>
    db.dismissAdvisory(advisoryId)
  );

  ipcMain.handle('health:restore-dismissed-advisory', (_e, advisoryId: string) =>
    db.restoreDismissedAdvisory(advisoryId)
  );

  // -------------------- Phase 6: File Mover, Profiles & 50/50 Troubleshooter --------------------
  ipcMain.handle(
    'mods:move-to-folder',
    (_e, fileIds: number[], targetFolderRelPath: string, options: boolean | MoveFilesOptions = true) =>
      moveFilesToFolderOnDisk(
        db,
        requireModsDir(),
        fileIds,
        targetFolderRelPath,
        options
      )
  );

  ipcMain.handle('profiles:list', () => db.listProfiles());

  ipcMain.handle(
    'profiles:save',
    (_e, input: { name: string; description?: string; overwriteId?: number | null }) =>
      saveProfileFromCurrentState(db, input)
  );

  ipcMain.handle('profiles:apply', (_e, profileId: number) =>
    applyProfileOnDisk(db, requireModsDir(), profileId)
  );

  ipcMain.handle('profiles:delete', (_e, profileId: number) => db.deleteProfile(profileId));

  ipcMain.handle(
    'profiles:quick-preset',
    (_e, preset: 'enable_all' | 'disable_all' | 'disable_scripts_only') =>
      applyQuickPresetOnDisk(db, requireModsDir(), preset)
  );

  ipcMain.handle('troubleshoot:get-active', () => db.getActiveTroubleshootSession());

  ipcMain.handle(
    'troubleshoot:start',
    (_e, input: { scope: TroubleshootScope; folderRelPath?: string }) =>
      startTroubleshootSessionOnDisk(db, requireModsDir(), input)
  );

  ipcMain.handle('troubleshoot:record', (_e, outcome: 'broken' | 'fixed') =>
    recordTroubleshootOutcomeOnDisk(db, requireModsDir(), outcome)
  );

  ipcMain.handle('troubleshoot:undo', () => undoTroubleshootStepOnDisk(db, requireModsDir()));

  ipcMain.handle(
    'troubleshoot:finish',
    (_e, mode: 'restore_all' | 'keep_culprit_off') =>
      finishTroubleshootSessionOnDisk(db, requireModsDir(), mode)
  );

  // App self-update checker (Gitea Releases — works for all platforms & build flavors)
  ipcMain.handle(
    'appUpdate:check',
    (_e, overrides?: { repoUrl?: string; token?: string }) => {
      const settings = db.getSettings();
      return checkForAppUpdates({
        repoUrl: overrides?.repoUrl !== undefined ? overrides.repoUrl : settings.appUpdateRepoUrl,
        token: overrides?.token !== undefined ? overrides.token : settings.appUpdateToken,
        isPackaged: app.isPackaged,
      });
    }
  );

  ipcMain.handle('appUpdate:download', (_e, asset: AppReleaseAsset) => {
    const settings = db.getSettings();
    return downloadAppUpdateAsset(asset, {
      targetDir: app.getPath('downloads'),
      repoUrl: settings.appUpdateRepoUrl,
      token: settings.appUpdateToken,
      onProgress: (evt) => sendAppUpdateProgress(evt),
    });
  });

  ipcMain.handle(
    'appUpdate:install',
    async (_e, input: { savedPath: string; quitApp: boolean }) => {
      const downloadsDir = path.resolve(app.getPath('downloads'));
      const resolved = path.resolve(input.savedPath || '');
      if (
        !resolved.startsWith(downloadsDir + path.sep) ||
        !fs.existsSync(resolved)
      ) {
        return { ok: false, error: 'Downloaded update file was not found in Downloads.' };
      }
      const openErr = await shell.openPath(resolved);
      if (openErr) {
        return { ok: false, error: openErr };
      }
      if (input.quitApp) {
        setTimeout(() => {
          app.quit();
        }, 650);
      }
      return { ok: true };
    }
  );

  ipcMain.handle('appUpdate:reveal', (_e, savedPath: string) => {
    const resolved = path.resolve(savedPath || '');
    if (fs.existsSync(resolved)) {
      shell.showItemInFolder(resolved);
    }
  });

  ipcMain.handle('shell:open-external', async (_e, rawUrl: string) => {
    try {
      const u = new URL(rawUrl);
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        await shell.openExternal(u.toString());
      }
    } catch {
      // ignore invalid URLs
    }
  });

  // ==================== Phase 8 IPC Handlers ====================

  const getActiveGameDataDir = (): string | null => {
    const s = db.getSettings();
    return resolveGameDataDir(s.gameDataDir, s.modsDir);
  };

  // 1. Creators Directory & Collection Comparator
  ipcMain.handle('creators:list-collections', () => db.listCreatorCollections());

  ipcMain.handle(
    'creators:save-collection',
    (
      _e,
      input: {
        authorName: string;
        catalogUrl?: string;
        catalogUrls?: CreatorCatalogLink[];
        platform?: SourceSite;
        notes?: string;
        ignoredItems?: string[];
      }
    ) =>
      db.upsertCreatorCollection({
        authorName: input.authorName,
        catalogUrl: input.catalogUrl,
        catalogUrls: input.catalogUrls,
        platform: input.platform ?? (input.catalogUrl ? detectCatalogPlatform(input.catalogUrl) : undefined),
        notes: input.notes,
        ignoredItems: input.ignoredItems,
      })
  );

  ipcMain.handle('creators:delete-collection', (_e, authorKey: string) => {
    db.deleteCreatorCollection(authorKey);
  });

  ipcMain.handle(
    'creators:rename-author',
    (_e, fromAuthorName: string, toAuthorName: string) =>
      db.renameOrMergeAuthor(fromAuthorName, toAuthorName)
  );

  ipcMain.handle(
    'creators:search-cf-author',
    (_e, input: { authorName: string; knownCfModIds?: string[] }) =>
      searchCurseForgeModsByAuthor(input, db.getSettings().curseforgeApiKey)
  );

  ipcMain.handle(
    'creators:toggle-ignored',
    (_e, authorName: string, itemKey: string, ignored: boolean) =>
      db.toggleCreatorIgnoredItem(authorName, itemKey, ignored)
  );

  ipcMain.handle(
    'browser:inspect-catalog',
    async (_e, wcId: number): Promise<BrowserCatalogExtract> => {
      const target = webContents.fromId(wcId);
      if (!target || target.isDestroyed()) {
        throw new Error('Browser tab is not ready yet.');
      }
      const res = (await target.executeJavaScript(
        BROWSER_CATALOG_EXTRACT_SCRIPT,
        true
      )) as BrowserCatalogExtract;
      return res;
    }
  );

  ipcMain.handle('browser:click-next-page', async (_e, wcId: number): Promise<boolean> => {
    const target = webContents.fromId(wcId);
    if (!target || target.isDestroyed()) return false;
    try {
      return Boolean(await target.executeJavaScript(BROWSER_CLICK_NEXT_PAGE_SCRIPT, true));
    } catch {
      return false;
    }
  });

  ipcMain.handle(
    'creators:compare-catalog',
    (
      _e,
      input: {
        authorName: string;
        pageUrl: string;
        items: BrowserCatalogItem[];
      }
    ) => compareCreatorCatalogItems(db, input)
  );

  // 2. Sims 4 Patch Day Assistant
  ipcMain.handle('patch:inspect', () => inspectGamePatchStatus(db, getActiveGameDataDir()));

  ipcMain.handle('patch:acknowledge', (_e, version: string) =>
    acknowledgeGamePatchVersion(db, getActiveGameDataDir(), version)
  );

  ipcMain.handle('patch:disable-scripts', (_e, gameVersion?: string | null) =>
    runPatchDayDisableScripts(db, requireModsDir(), gameVersion)
  );

  // 3. LastException / LastUIException Crash Analyzer
  ipcMain.handle('exceptions:scan', () => {
    const res = scanExceptionLogs(db, requireModsDir(), getActiveGameDataDir());
    db.saveCachedReport('exceptions', res);
    return res;
  });

  ipcMain.handle('exceptions:trash', (_e, absPath: string) =>
    trashExceptionLogOnDisk(getActiveGameDataDir(), absPath, (target) => shell.trashItem(target))
  );

  // 4. Dependency & Missing Mesh Checker
  ipcMain.handle('health:check-dependencies', () => {
    const rep = runDependencyAndMeshCheck(db, requireModsDir());
    db.saveCachedReport('dependencies', rep);
    return rep;
  });

  ipcMain.handle(
    'health:remove-dependency',
    (_e, trackedModId: number, dependencyName: string) => {
      db.removeTrackedModDependency(trackedModId, dependencyName);
    }
  );

  // 5. Tray / Household & Lot CC Inspector
  ipcMain.handle('tray:inspect', () => {
    const rep = inspectTrayItems(db, requireModsDir(), getActiveGameDataDir());
    db.saveCachedReport('tray', rep);
    return rep;
  });

  // v0.8.1: Hydrate cached per-vault diagnostic reports across tabs & restarts
  ipcMain.handle('reports:get-cached', () => db.getAllCachedReports());

  // v0.8.2: Persistent per-creator Compare Page catalog cache
  ipcMain.handle('creators:list-catalog-caches', () => db.listCreatorCatalogCaches());

  ipcMain.handle('creators:get-catalog-cache', (_e, authorKeyOrName: string) =>
    db.getCreatorCatalogCache(authorKeyOrName)
  );

  ipcMain.handle(
    'creators:save-catalog-cache',
    (
      _e,
      input: {
        authorName: string;
        originUrl: string;
        items: BrowserCatalogItem[];
        pagesScanned: number;
        nextPageUrl?: string | null;
        patreonPostsUrl?: string | null;
        patreonCollections?: PatreonCollectionLink[];
      }
    ) => db.saveCreatorCatalogCache(input)
  );

  ipcMain.handle('creators:delete-catalog-cache', (_e, authorKeyOrName: string) => {
    db.deleteCreatorCatalogCache(authorKeyOrName);
  });

  // v0.8.2: Community Database (GitHub-hosted metadata + offline fallback)
  ipcMain.handle('communityDb:status', () => communityDb.getStatus());

  ipcMain.handle('communityDb:sync', async (_e, force?: boolean) => {
    const repoUrl = db.getSettings().appUpdateRepoUrl || PUBLIC_GITHUB_REPO_URL;
    const status = await communityDb.syncFromGitHub({ repoUrl, force: Boolean(force) });
    adBlocker?.setCreatorAllowlistHosts(communityDb.getCreatorAdAllowlistHosts());
    return status;
  });

  ipcMain.handle('communityDb:match-local', () =>
    communityDb.matchCommunityModsForFiles(db.listModFiles(), db.listTrackedMods())
  );

  ipcMain.handle('communityDb:apply-matches', (_e, matches: CommunityModMatchHint[]) => {
    const created: TrackedModRecord[] = [];
    for (const m of matches ?? []) {
      const fileIds = m.matchedFiles.map((f) => f.fileId);
      if (fileIds.length === 0) continue;
      const mod = db.createTrackedMod({
        name: m.name,
        author: m.author,
        installRelDir: m.installRelDir,
        ownershipMode: m.ownershipMode,
        sourceSite: m.sourceSite,
        sourceUrl: m.sourceUrl,
        notes: m.notes ?? '',
        dependencies: m.dependencies,
        fileIds,
      });
      created.push(mod);
    }
    return created;
  });

  ipcMain.handle(
    'communityDb:open-submission',
    async (
      _e,
      payload?: {
        kind?: 'mod' | 'alias' | 'compat' | 'ad_opt_out';
        modName?: string;
        author?: string;
        sourceUrl?: string;
        fileStem?: string;
      }
    ) => {
      const url = buildCommunitySubmissionIssueUrl(PUBLIC_GITHUB_REPO_URL, payload);
      await shell.openExternal(url);
    }
  );

  ipcMain.handle('app:open-github-issues', async () => {
    await shell.openExternal(PUBLIC_GITHUB_ISSUES_URL);
  });

  // 6. Auto-Organize Loose Files by Author (Preview-First)
  ipcMain.handle('organize:plan', (_e, scopeFolderRelPath?: string) =>
    planAutoOrganizeByAuthor(db, requireModsDir(), scopeFolderRelPath ?? '')
  );

  ipcMain.handle('organize:apply', (_e, input: AutoOrganizeApplyInput) =>
    applyAutoOrganizeByAuthor(db, requireModsDir(), input)
  );

  // 7. Portable Mod List Sharing & Full Vault Backup / Restore
  ipcMain.handle(
    'vault:export-modlist',
    async (_e, format: 'json' | 'markdown' | 'html') => {
      const list = buildPortableModList(db);
      const stamp = new Date().toISOString().slice(0, 10);
      const extMap = {
        json: { defaultName: `plumbob-vault-modlist-${stamp}.pvlist.json`, name: 'Plumbob Vault Mod List', exts: ['json'] },
        markdown: { defaultName: `plumbob-vault-modlist-${stamp}.md`, name: 'Markdown File', exts: ['md'] },
        html: { defaultName: `plumbob-vault-modlist-${stamp}.html`, name: 'HTML Mod List', exts: ['html'] },
      }[format];

      const res = await dialog.showSaveDialog(mainWindow!, {
        title: 'Export Shareable Mod List',
        defaultPath: path.join(app.getPath('documents'), extMap.defaultName),
        filters: [{ name: extMap.name, extensions: extMap.exts }],
      });
      if (res.canceled || !res.filePath) {
        return { cancelled: true, modCount: list.modCount };
      }

      const content =
        format === 'json'
          ? JSON.stringify(list, null, 2)
          : format === 'markdown'
            ? formatPortableModListMarkdown(list)
            : formatPortableModListHtml(list);

      fs.writeFileSync(res.filePath, content, 'utf8');
      return { cancelled: false, savedPath: res.filePath, modCount: list.modCount };
    }
  );

  ipcMain.handle('vault:import-compare-modlist', async () => {
    const res = await dialog.showOpenDialog(mainWindow!, {
      title: 'Import Plumbob Vault Mod List (.pvlist.json)',
      properties: ['openFile'],
      filters: [{ name: 'Plumbob Vault Mod List', extensions: ['json'] }],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    const filePath = res.filePaths[0];
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as PortableModList;
    if (!parsed || parsed.format !== 'plumbob-vault-modlist-v1' || !Array.isArray(parsed.mods)) {
      throw new Error('Selected file is not a valid Plumbob Vault Mod List (.pvlist.json).');
    }
    return compareImportedModList(db, path.basename(filePath), parsed);
  });

  ipcMain.handle('vault:export-backup', async () => {
    const bundle = buildVaultBackupBundle(db);
    const stamp = new Date().toISOString().slice(0, 10);
    const res = await dialog.showSaveDialog(mainWindow!, {
      title: 'Export Full Plumbob Vault Metadata Backup',
      defaultPath: path.join(app.getPath('documents'), `plumbob-vault-backup-${stamp}.pvbackup.json`),
      filters: [{ name: 'Plumbob Vault Backup', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePath) {
      return { cancelled: true };
    }
    fs.writeFileSync(res.filePath, JSON.stringify(bundle, null, 2), 'utf8');
    return {
      cancelled: false,
      savedPath: res.filePath,
      summary: {
        trackedMods: bundle.trackedMods.length,
        profiles: bundle.profiles.length,
        creatorCollections: bundle.creatorCollections.length,
      },
    };
  });

  ipcMain.handle('vault:restore-backup', async () => {
    const res = await dialog.showOpenDialog(mainWindow!, {
      title: 'Restore Plumbob Vault Backup (.pvbackup.json)',
      properties: ['openFile'],
      filters: [{ name: 'Plumbob Vault Backup', extensions: ['json'] }],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    const filePath = res.filePaths[0];
    const bundle = JSON.parse(fs.readFileSync(filePath, 'utf8')) as VaultBackupBundle;
    return restoreVaultBackupBundle(db, path.basename(filePath), bundle);
  });

  // 8. Fresh Start Wizard & Snapshot Restore
  ipcMain.handle('freshStart:inspect', (_e, customBackupsDir?: string | null) => {
    const s = db.getSettings();
    const backupsDir = customBackupsDir !== undefined ? customBackupsDir : s.freshStartBackupsDir;
    return inspectFreshStart(getActiveGameDataDir(), s.modsDir, backupsDir);
  });

  ipcMain.handle('freshStart:list-snapshots', (_e, customBackupsDir?: string | null) => {
    const s = db.getSettings();
    const backupsDir = customBackupsDir !== undefined ? customBackupsDir : s.freshStartBackupsDir;
    return listFreshStartSnapshots(getActiveGameDataDir(), backupsDir);
  });

  ipcMain.handle('freshStart:run', (_e, options: FreshStartRunOptions) => {
    const s = db.getSettings();
    if (options.backupsRootDir && options.backupsRootDir.trim()) {
      db.updateSettings({ freshStartBackupsDir: options.backupsRootDir.trim() });
    }
    return runFreshStartWizard(
      getActiveGameDataDir(),
      s.modsDir,
      {
        ...options,
        backupsRootDir: options.backupsRootDir ?? s.freshStartBackupsDir,
      },
      (target) => shell.trashItem(target)
    );
  });

  ipcMain.handle('freshStart:restore', (_e, snapshotDir: string) => {
    const s = db.getSettings();
    return restoreFreshStartSnapshot(
      getActiveGameDataDir(),
      s.modsDir,
      snapshotDir,
      s.freshStartBackupsDir
    );
  });
}

function resolveWindowIconPath(): string | undefined {
  const iconName = process.platform === 'win32' ? 'icon.ico' : 'icon.png';
  const candidates = [
    path.join(process.resourcesPath ?? '', iconName),
    path.join(__dirname, '..', 'build', iconName),
    path.join(process.cwd(), 'build', iconName),
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return undefined;
}

function resolveInitialWindowBounds(): {
  width: number;
  height: number;
  x?: number;
  y?: number;
  isMaximized: boolean;
} {
  const saved = db.getWindowBounds();
  if (!saved) {
    return { width: 1400, height: 880, isMaximized: false };
  }
  const width = Math.max(1080, saved.width);
  const height = Math.max(680, saved.height);
  let x = saved.x;
  let y = saved.y;

  if (typeof x === 'number' && typeof y === 'number') {
    // Ensure saved window position still intersects at least one connected display
    const displays = screen.getAllDisplays();
    const visibleOnAnyDisplay = displays.some((d) => {
      const wa = d.workArea;
      const overlapX = Math.min(x! + width, wa.x + wa.width) - Math.max(x!, wa.x);
      const overlapY = Math.min(y! + height, wa.y + wa.height) - Math.max(y!, wa.y);
      return overlapX >= 120 && overlapY >= 80;
    });
    if (!visibleOnAnyDisplay) {
      x = undefined;
      y = undefined;
    }
  }

  return { width, height, x, y, isMaximized: saved.isMaximized };
}

function createWindow(): void {
  const isSmokeTest = process.argv.includes('--smoke-test');
  const initialBounds = resolveInitialWindowBounds();

  mainWindow = new BrowserWindow({
    width: initialBounds.width,
    height: initialBounds.height,
    ...(typeof initialBounds.x === 'number' && typeof initialBounds.y === 'number'
      ? { x: initialBounds.x, y: initialBounds.y }
      : {}),
    minWidth: 1080,
    minHeight: 680,
    show: !isSmokeTest,
    backgroundColor: '#020617',
    title: 'Plumbob Vault',
    icon: resolveWindowIconPath(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
    },
  });

  mainWindow.setMenuBarVisibility(false);

  if (initialBounds.isMaximized && !isSmokeTest) {
    mainWindow.maximize();
  }

  const persistWindowBoundsNow = () => {
    if (!mainWindow || mainWindow.isDestroyed() || isSmokeTest || !db || db.isClosed()) return;
    try {
      const isMaximized = mainWindow.isMaximized();
      const normal = mainWindow.getNormalBounds();
      db.saveWindowBounds({
        width: normal.width,
        height: normal.height,
        x: normal.x,
        y: normal.y,
        isMaximized,
      });
    } catch {
      // Never crash shutdown if window bounds cannot be persisted
    }
  };

  const schedulePersistWindowBounds = () => {
    if (isSmokeTest) return;
    if (windowBoundsSaveTimer) clearTimeout(windowBoundsSaveTimer);
    windowBoundsSaveTimer = setTimeout(() => {
      windowBoundsSaveTimer = null;
      persistWindowBoundsNow();
    }, 250);
  };

  mainWindow.on('resize', schedulePersistWindowBounds);
  mainWindow.on('move', schedulePersistWindowBounds);
  mainWindow.on('maximize', persistWindowBoundsNow);
  mainWindow.on('unmaximize', persistWindowBoundsNow);
  mainWindow.on('close', () => {
    if (windowBoundsSaveTimer) {
      clearTimeout(windowBoundsSaveTimer);
      windowBoundsSaveTimer = null;
    }
    persistWindowBoundsNow();
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  // Automatically inject the locked-down guest preload into the In-App Browser <webview>
  // so Mouse4 / Mouse5 thumb buttons work reliably inside the webview viewport on Windows/macOS.
  mainWindow.webContents.on('will-attach-webview', (_event, webPreferences) => {
    const preloadPath = resolveWebviewPreloadPath();
    if (preloadPath) {
      webPreferences.preload = preloadPath;
    }
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
  });

  // Route hardware mouse Back/Forward thumb buttons (Windows WM_APPCOMMAND)
  // and macOS trackpad horizontal swipes to the unified app/browser history router
  mainWindow.on('app-command', (_e, cmd) => {
    if (cmd === 'browser-backward') {
      dispatchMainNavCommand('back');
    } else if (cmd === 'browser-forward') {
      dispatchMainNavCommand('forward');
    }
  });
  mainWindow.on('swipe', (_e, direction) => {
    if (direction === 'left') {
      dispatchMainNavCommand('back');
    } else if (direction === 'right') {
      dispatchMainNavCommand('forward');
    }
  });

  if (isSmokeTest) {
    const smokeLogArg = process.argv.find((a) => a.startsWith('--smoke-log='));
    const smokeLogPath = smokeLogArg ? smokeLogArg.slice('--smoke-log='.length) : null;
    const writeSmoke = (payload: unknown) => {
      const text = JSON.stringify(payload, null, 2);
      console.log('SMOKE_RESULT:', text);
      if (smokeLogPath) fs.writeFileSync(smokeLogPath, text);
    };

    const errors: string[] = [];
    mainWindow.webContents.on('console-message', (details) => {
      if (details.level === 'error') errors.push(details.message);
    });
    mainWindow.webContents.once('did-finish-load', async () => {
      // Wait briefly for React initial effect + getSettings IPC to render SetupWizard
      await new Promise((r) => setTimeout(r, 400));
      try {
        const result = (await mainWindow!.webContents.executeJavaScript(`
          (async () => {
            const hasApi = typeof window.api === 'object' && typeof window.api.getSettings === 'function';
            const settings = hasApi ? await window.api.getSettings() : null;
            const rootText = document.getElementById('root')?.innerText || '';
            return {
              hasApi,
              hasSettings: settings !== null,
              renderedTitle: rootText.includes('Plumbob Vault'),
              rootTextLen: rootText.length
            };
          })()
        `)) as {
          hasApi: boolean;
          hasSettings: boolean;
          renderedTitle: boolean;
          rootTextLen: number;
        };
        const ok =
          result.hasApi &&
          result.hasSettings &&
          result.renderedTitle &&
          result.rootTextLen > 50 &&
          errors.length === 0;
        writeSmoke({ ok, ...result, errors });
        app.exit(ok ? 0 : 1);
      } catch (err) {
        writeSmoke({ ok: false, error: String(err), errors });
        app.exit(1);
      }
    });
  }

  const isDev = !app.isPackaged && process.env.VITE_DEV_SERVER_URL !== 'off';
  const devUrl = process.env.VITE_DEV_SERVER_URL || 'http://localhost:5173';

  if (isDev && process.env.NODE_ENV !== 'production' && !fs.existsSync(path.join(__dirname, '..', 'dist-renderer', 'index.html'))) {
    void mainWindow.loadURL(devUrl);
  } else {
    const indexHtml = path.join(__dirname, '..', 'dist-renderer', 'index.html');
    if (fs.existsSync(indexHtml)) {
      void mainWindow.loadFile(indexHtml);
    } else {
      void mainWindow.loadURL(devUrl);
    }
  }
}

/**
 * One-time seamless migration from the earlier "sims4-mod-manager" AppData directory
 * to "plumbob-vault" so saved settings, SQLite DB, and LoversLab / wicked.cc cookies
 * carry over automatically with zero re-login.
 */
function migrateLegacyUserDataIfNeeded(userData: string): string | null {
  const newDbPath = path.join(userData, 'plumbob-vault.sqlite');
  if (fs.existsSync(newDbPath)) return null;
  if (process.argv.some((a) => a.startsWith('--user-data-dir='))) return null;

  const legacyDir = path.join(path.dirname(userData), 'sims4-mod-manager');
  if (
    path.resolve(legacyDir).toLowerCase() === path.resolve(userData).toLowerCase() ||
    !fs.existsSync(path.join(legacyDir, 'plumbob-vault.sqlite'))
  ) {
    return null;
  }

  try {
    fs.mkdirSync(userData, { recursive: true });
    for (const item of [
      'plumbob-vault.sqlite',
      'Partitions',
      'thumb-cache',
      'adblock-cache',
      'sandbox',
    ]) {
      const src = path.join(legacyDir, item);
      const dst = path.join(userData, item);
      if (fs.existsSync(src) && !fs.existsSync(dst)) {
        fs.cpSync(src, dst, { recursive: true });
      }
    }
    return legacyDir;
  } catch {
    return null;
  }
}

app.whenReady().then(async () => {
  const userData = app.getPath('userData');
  const migratedFrom = migrateLegacyUserDataIfNeeded(userData);
  db = await AppDatabase.open(path.join(userData, 'plumbob-vault.sqlite'));

  // If sandbox modsDir pointed inside the migrated legacy folder, update it to the new path
  if (migratedFrom) {
    const curMods = db.getSettings().modsDir;
    if (curMods && curMods.toLowerCase().startsWith(migratedFrom.toLowerCase())) {
      const newMods = path.join(userData, curMods.slice(migratedFrom.length));
      if (fs.existsSync(newMods)) {
        db.updateSettings({ modsDir: newMods });
      }
    }
  }

  // Auto-detect an existing sandbox folder on disk if sandboxModsDir wasn't saved yet
  if (!db.getSettings().sandboxModsDir) {
    const defaultSandboxMods = path.join(userData, 'sandbox', 'Sandbox_Mods');
    if (fs.existsSync(defaultSandboxMods)) {
      db.updateSettings({ sandboxModsDir: defaultSandboxMods });
    }
  }

  updater = new UpdateEngine(db);
  thumbnails = new ThumbnailService(db, path.join(userData, 'thumb-cache'));
  communityDb.initCacheDir(path.join(userData, 'community-db-cache'));
  const bootSettings = db.getSettings();
  adBlocker = new BrowserAdBlocker({
    mode: bootSettings.adShieldMode ?? (bootSettings.adBlockerEnabled ? 'popups_only' : 'off'),
    creatorAllowlistHosts: communityDb.getCreatorAdAllowlistHosts(),
    userAllowlistHosts: bootSettings.adShieldUserAllowlist ?? [],
    onChange: sendAdBlockerStatus,
  });

  setupBrowserSession();
  registerIpcHandlers();
  createWindow();

  if (!process.argv.includes('--smoke-test')) {
    void adBlocker.initPrebuiltEngine(path.join(userData, 'adblock-cache'));
    if (bootSettings.communityDbAutoSync !== false) {
      void communityDb
        .syncFromGitHub({ repoUrl: bootSettings.appUpdateRepoUrl || PUBLIC_GITHUB_REPO_URL })
        .then(() => {
          adBlocker.setCreatorAllowlistHosts(communityDb.getCreatorAdAllowlistHosts());
        })
        .catch(() => {});
    }
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('will-quit', () => {
  if (windowBoundsSaveTimer) {
    clearTimeout(windowBoundsSaveTimer);
    windowBoundsSaveTimer = null;
  }
  if (db) {
    db.close();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
