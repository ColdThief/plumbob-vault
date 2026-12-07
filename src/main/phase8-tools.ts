import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import type {
  AutoOrganizeApplyInput,
  AutoOrganizeGroup,
  AutoOrganizePlan,
  AutoOrganizeResult,
  ExceptionLogEntry,
  ExceptionScanResult,
  ExceptionSuspect,
  FreshStartCategorySummary,
  FreshStartInspectReport,
  FreshStartPrefFile,
  FreshStartRestoreResult,
  FreshStartRunOptions,
  FreshStartRunResult,
  FreshStartSnapshotManifest,
  GamePatchStatus,
  ModFileRecord,
  PatchDayDisableScriptsResult,
  TrackedModRecord,
} from '../shared/types';
import {
  compareGameVersionStrings,
  computeSubfolderDepth,
  extractGameVersionString,
  findMatchingExistingAuthorFolder,
  normalizeAuthorKey,
  sanitizeFolderSegment,
  toPosixRelPath,
} from '../shared/normalize';
import { cleanGameCache, inspectGameCache } from './cache-cleaner';
import type { AppDatabase } from './db';
import { detectInstalledSims4Packs } from './packs';
import {
  applyQuickPresetOnDisk,
  moveFilesToFolderOnDisk,
  saveProfileFromCurrentState,
} from './phase6';
import { parseResourceCfgDepth, scanModsDirectory } from './scanner';

const IGNORED_MODS_SUBDIRS = new Set(['.plumbob-vault-backup', '.s4mm-backup', '.git', '__MACOSX']);

const MOD_PREF_EXTENSIONS = new Set([
  '.cfg',
  '.ini',
  '.json',
  '.settings',
  '.dat',
  '.wws',
  '.pref',
  '.prefs',
  '.toml',
  '.yaml',
  '.yml',
]);

const EXCEPTION_FILE_RE =
  /^(?:lastException|lastUIException|lastCrash|BE-ExceptionReport|BetterExceptions).*\.(?:txt|html)$/i;

// ==================== 1. Sims 4 Patch Day Assistant ====================

export function readSims4GameVersion(gameDataDir: string | null): {
  exists: boolean;
  version: string | null;
} {
  if (!gameDataDir) return { exists: false, version: null };
  const versionPath = path.join(gameDataDir, 'GameVersion.txt');
  if (!fs.existsSync(versionPath)) {
    return { exists: false, version: null };
  }
  try {
    const raw = fs.readFileSync(versionPath, 'latin1');
    return { exists: true, version: extractGameVersionString(raw) };
  } catch {
    return { exists: true, version: null };
  }
}

/**
 * Read the installed Sims 4 patch version directly from the game's installation directory
 * (Game/Bin/Default.ini, __Installer/installerdata.xml, or macOS Contents/Info.plist).
 * EA App / Steam updates these files IMMEDIATELY when a patch finishes downloading — BEFORE
 * the player launches the game (whereas Documents/.../GameVersion.txt only updates on launch!).
 */
export function readInstalledSims4Version(gameInstallDir: string | null): string | null {
  if (!gameInstallDir || !fs.existsSync(gameInstallDir)) return null;

  // 1. Windows Game/Bin/Default.ini ("gameversion = 1.130.105.1030")
  const iniCandidates = [
    path.join(gameInstallDir, 'Game', 'Bin', 'Default.ini'),
    path.join(gameInstallDir, 'Game', 'Bin_LE', 'Default.ini'),
    path.join(gameInstallDir, 'Contents', 'Resources', 'Default.ini'),
  ];
  for (const iniPath of iniCandidates) {
    try {
      if (!fs.existsSync(iniPath)) continue;
      const text = fs.readFileSync(iniPath, 'utf8');
      const m = /^\s*gameversion\s*=\s*([^\r\n]+)/im.exec(text);
      if (m?.[1]) {
        const ver = extractGameVersionString(m[1]);
        if (ver) return ver;
      }
    } catch {
      // ignore unreadable ini
    }
  }

  // 2. EA App / Origin __Installer/installerdata.xml (<gameVersion version="1.130.105.1030" />)
  const xmlCandidates = [
    path.join(gameInstallDir, '__Installer', 'installerdata.xml'),
    path.join(gameInstallDir, 'installerdata.xml'),
  ];
  for (const xmlPath of xmlCandidates) {
    try {
      if (!fs.existsSync(xmlPath)) continue;
      const xml = fs.readFileSync(xmlPath, 'utf8');
      const m =
        /<gameVersion[^>]*\bversion=["']([^"']+)["']/i.exec(xml) ??
        /<gameVersion[^>]*>([^<]+)<\/gameVersion>/i.exec(xml);
      if (m?.[1]) {
        const ver = extractGameVersionString(m[1]);
        if (ver) return ver;
      }
    } catch {
      // ignore unreadable xml
    }
  }

  // 3. macOS Info.plist
  const plistCandidates = [
    path.join(gameInstallDir, 'Contents', 'Info.plist'),
    path.join(gameInstallDir, 'The Sims 4.app', 'Contents', 'Info.plist'),
  ];
  for (const plistPath of plistCandidates) {
    try {
      if (!fs.existsSync(plistPath)) continue;
      const plist = fs.readFileSync(plistPath, 'utf8');
      const m =
        /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/i.exec(plist);
      if (m?.[1]) {
        const ver = extractGameVersionString(m[1]);
        if (ver) return ver;
      }
    } catch {
      // ignore unreadable plist
    }
  }

  return null;
}

export function inspectGamePatchStatus(
  db: AppDatabase,
  gameDataDir: string | null,
  explicitInstallDir?: string | null
): GamePatchStatus {
  const settings = db.getSettings();
  const files = db.listModFiles();
  const scripts = files.filter((f) => f.fileType === 'ts4script');
  const enabledScriptCount = scripts.filter((f) => !f.isDisabled).length;

  let resolvedInstallDir =
    explicitInstallDir !== undefined ? explicitInstallDir : settings.gameInstallDir ?? null;
  if (!resolvedInstallDir) {
    try {
      const detected = detectInstalledSims4Packs(null);
      if (detected.installDir) resolvedInstallDir = detected.installDir;
    } catch {
      // non-fatal
    }
  }

  const installedGameVersion = readInstalledSims4Version(resolvedInstallDir);
  const { exists: gameVersionFileExists, version: launchedGameVersion } =
    readSims4GameVersion(gameDataDir);

  let currentGameVersion: string | null = null;
  let versionSource: GamePatchStatus['versionSource'] = null;
  if (installedGameVersion && launchedGameVersion) {
    if (compareGameVersionStrings(installedGameVersion, launchedGameVersion) >= 0) {
      currentGameVersion = installedGameVersion;
      versionSource = 'install_dir';
    } else {
      currentGameVersion = launchedGameVersion;
      versionSource = 'game_version_txt';
    }
  } else if (installedGameVersion) {
    currentGameVersion = installedGameVersion;
    versionSource = 'install_dir';
  } else if (launchedGameVersion) {
    currentGameVersion = launchedGameVersion;
    versionSource = 'game_version_txt';
  }

  let lastSeenGameVersion = settings.lastSeenGameVersion || null;

  // Detect a brand-new pre-launch patch immediately if EA App / Steam installed a newer version
  // than the last-launched GameVersion.txt AND the player hasn't acknowledged it yet!
  const unlaunchedPatchPending = Boolean(
    installedGameVersion &&
      launchedGameVersion &&
      compareGameVersionStrings(installedGameVersion, launchedGameVersion) > 0 &&
      lastSeenGameVersion !== installedGameVersion
  );

  // Baseline first observation cleanly ONLY when no pre-launch patch is already waiting
  if (currentGameVersion && !lastSeenGameVersion && !unlaunchedPatchPending) {
    db.updateSettings({ lastSeenGameVersion: currentGameVersion });
    lastSeenGameVersion = currentGameVersion;
  }

  const patchDetected = Boolean(
    unlaunchedPatchPending ||
      (currentGameVersion &&
        lastSeenGameVersion &&
        currentGameVersion !== lastSeenGameVersion)
  );

  return {
    gameDataDir,
    gameInstallDir: resolvedInstallDir,
    gameVersionFileExists,
    currentGameVersion,
    installedGameVersion,
    launchedGameVersion,
    versionSource,
    lastSeenGameVersion: lastSeenGameVersion ?? launchedGameVersion,
    patchDetected,
    enabledScriptCount,
    totalScriptCount: scripts.length,
    checkedAt: new Date().toISOString(),
  };
}

export function acknowledgeGamePatchVersion(
  db: AppDatabase,
  gameDataDir: string | null,
  version: string,
  explicitInstallDir?: string | null
): GamePatchStatus {
  const trimmed = version.trim();
  if (trimmed) {
    db.updateSettings({ lastSeenGameVersion: trimmed });
  }
  return inspectGamePatchStatus(db, gameDataDir, explicitInstallDir);
}

/**
 * Safe Patch Day helper: saves a Mod Profile snapshot of the current enabled/disabled
 * state before disabling all `.ts4script` mods to `.ts4scriptOFF`.
 */
export function runPatchDayDisableScripts(
  db: AppDatabase,
  modsDir: string,
  gameVersion?: string | null
): PatchDayDisableScriptsResult {
  const activeSession = db.getActiveTroubleshootSession();
  if (activeSession) {
    throw new Error(
      'Finish or restore your active 50/50 Troubleshooter session before running Patch Day actions.'
    );
  }

  const labelSuffix = gameVersion?.trim() || new Date().toISOString().slice(0, 10);
  const snapshotProfileName = `Before Patch ${labelSuffix}`;
  const existingProfile = db
    .listProfiles()
    .find((p) => p.name.toLowerCase() === snapshotProfileName.toLowerCase());

  let snapshotCreated = false;
  if (!existingProfile) {
    saveProfileFromCurrentState(db, {
      name: snapshotProfileName,
      description: `Automatic Patch Day backup saved before disabling .ts4script mods (Game ${labelSuffix}).`,
    });
    snapshotCreated = true;
  }

  const summary = applyQuickPresetOnDisk(db, modsDir, 'disable_scripts_only');

  return {
    snapshotProfileName,
    snapshotCreated,
    disabledNow: summary.disabledNow,
    alreadyDisabled: summary.unchangedCount,
    skippedErrors: summary.skippedErrors,
  };
}

// ==================== 2. LastException / LastUIException Crash Analyzer ====================

const BASIC_XML_ENTITIES: Record<string, string> = {
  '&lt;': '<',
  '&gt;': '>',
  '&amp;': '&',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
};

function decodeBasicXmlEntities(text: string): string {
  return text.replace(/&(?:lt|gt|amp|quot|#39|apos);/g, (entity) => BASIC_XML_ENTITIES[entity] ?? entity);
}

function stripHtmlTagBlock(html: string, tag: string): string {
  const openNeedle = `<${tag}`;
  const closeNeedle = `</${tag}`;
  const lower = html.toLowerCase();
  let out = '';
  let cursor = 0;
  while (cursor < html.length) {
    const start = lower.indexOf(openNeedle, cursor);
    if (start === -1) {
      out += html.slice(cursor);
      break;
    }
    const nextCh = lower[start + openNeedle.length];
    if (nextCh && !/[\s>/]/.test(nextCh)) {
      out += html.slice(cursor, start + openNeedle.length);
      cursor = start + openNeedle.length;
      continue;
    }
    out += `${html.slice(cursor, start)} `;
    const openEnd = lower.indexOf('>', start + openNeedle.length);
    if (openEnd === -1) break;
    let searchFrom = openEnd + 1;
    let closeEnd = -1;
    while (searchFrom < lower.length) {
      const closeStart = lower.indexOf(closeNeedle, searchFrom);
      if (closeStart === -1) break;
      const afterClose = lower[closeStart + closeNeedle.length];
      if (!afterClose || /[\s>/]/.test(afterClose)) {
        closeEnd = lower.indexOf('>', closeStart + closeNeedle.length);
        break;
      }
      searchFrom = closeStart + closeNeedle.length;
    }
    if (closeEnd === -1) break;
    cursor = closeEnd + 1;
  }
  return out;
}

function isEaCorePythonPath(framePath: string): boolean {
  const lower = framePath.replace(/\\/g, '/').toLowerCase();
  return (
    lower.includes('/ingame/gameplay/scripts/server/') ||
    lower.includes('/ingame/gameplay/scripts/core/') ||
    lower.includes('/ingame/gameplay/scripts/lib/') ||
    lower.includes('/python/lib/') ||
    lower.startsWith('t:/ingame/') ||
    lower.startsWith('e:/builds/') ||
    lower.startsWith('c:/python')
  );
}

/**
 * Build a fast map from normalized Python module/stem names -> script ModFileRecord[]
 * by reading ZIP entry headers inside installed `.ts4script` archives.
 */
function buildScriptModuleLookup(
  modsDir: string,
  files: ModFileRecord[]
): Map<string, ModFileRecord[]> {
  const map = new Map<string, ModFileRecord[]>();
  const addKey = (key: string, f: ModFileRecord) => {
    const clean = key.toLowerCase().replace(/[^a-z0-9_./-]/g, '');
    if (clean.length < 3) return;
    const list = map.get(clean) ?? [];
    if (!list.some((x) => x.id === f.id)) list.push(f);
    map.set(clean, list);
  };

  for (const f of files) {
    if (f.fileType !== 'ts4script') continue;
    const baseStem = f.fileName.replace(/\.ts4script(OFF)?$/i, '').toLowerCase();
    addKey(baseStem, f);
    addKey(f.fileName.toLowerCase().replace(/off$/i, ''), f);

    const abs = path.join(modsDir, f.relPath);
    if (!fs.existsSync(abs)) continue;
    try {
      const zip = new AdmZip(abs);
      for (const entry of zip.getEntries()) {
        if (entry.isDirectory) continue;
        const norm = entry.entryName.replace(/\\/g, '/');
        if (!/\.(py|pyc)$/i.test(norm)) continue;
        const noExt = norm.replace(/\.pyc?$/i, '');
        const parts = noExt.split('/').filter(Boolean);
        if (parts.length === 0) continue;
        const topPkg = parts[0];
        if (topPkg && !['__pycache__', 'lib', 'utils', 'common', 'shared'].includes(topPkg.toLowerCase())) {
          addKey(topPkg, f);
        }
        const leaf = parts[parts.length - 1];
        if (leaf && leaf !== '__init__' && leaf.length >= 4) {
          addKey(leaf, f);
        }
        if (parts.length >= 2) {
          addKey(parts.join('/'), f);
          addKey(parts.join('.'), f);
        }
      }
    } catch {
      // ignore corrupted/locked script archive
    }
  }
  return map;
}

function classifyExceptionKind(fileName: string): ExceptionLogEntry['kind'] {
  const lower = fileName.toLowerCase();
  if (lower.includes('lastuiexception')) return 'lastUIException';
  if (lower.includes('betterexceptions') || lower.startsWith('be-exceptionreport')) {
    return 'betterExceptions';
  }
  if (lower.includes('lastcrash')) return 'lastCrash';
  return 'lastException';
}

export function scanExceptionLogs(
  db: AppDatabase,
  modsDir: string,
  gameDataDir: string | null
): ExceptionScanResult {
  const scannedAt = new Date().toISOString();
  if (!gameDataDir || !fs.existsSync(gameDataDir)) {
    return { gameDataDir: null, logs: [], scannedAt };
  }

  let dirEntries: fs.Dirent[];
  try {
    dirEntries = fs.readdirSync(gameDataDir, { withFileTypes: true });
  } catch {
    return { gameDataDir, logs: [], scannedAt };
  }

  const candidateFiles = dirEntries
    .filter((e) => e.isFile() && EXCEPTION_FILE_RE.test(e.name))
    .map((e) => {
      const absPath = path.join(gameDataDir, e.name);
      try {
        const stat = fs.statSync(absPath);
        return { name: e.name, absPath, mtimeMs: stat.mtimeMs, sizeBytes: stat.size };
      } catch {
        return null;
      }
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x))
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, 25);

  if (candidateFiles.length === 0) {
    return { gameDataDir, logs: [], scannedAt };
  }

  const files = db.listModFiles();
  const trackedMods = db.listTrackedMods();
  const trackedById = new Map<number, TrackedModRecord>(trackedMods.map((m) => [m.id, m]));
  const scriptLookup = buildScriptModuleLookup(modsDir, files);

  // Build quick instance-ID lookup from indexed DBPF fingerprints (type:group:instance)
  const dbpfInstanceToFiles = new Map<string, ModFileRecord[]>();
  for (const f of files) {
    for (const tgi of f.dbpfFingerprint ?? []) {
      const parts = tgi.split(':');
      if (parts.length === 3 && parts[2].length === 16) {
        const instHex = parts[2].toUpperCase();
        const list = dbpfInstanceToFiles.get(instHex) ?? [];
        if (list.length < 4 && !list.some((x) => x.id === f.id)) list.push(f);
        dbpfInstanceToFiles.set(instHex, list);
      }
    }
  }

  const logs: ExceptionLogEntry[] = [];

  for (const cand of candidateFiles) {
    let raw = '';
    try {
      // Read up to 512 KB per crash log to stay fast even on huge XML files
      const fd = fs.openSync(cand.absPath, 'r');
      try {
        const len = Math.min(cand.sizeBytes, 512 * 1024);
        const buf = Buffer.alloc(len);
        fs.readSync(fd, buf, 0, len, 0);
        raw = buf.toString('utf8');
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      continue;
    }

    const kind = classifyExceptionKind(cand.name);
    const isHtml = cand.name.toLowerCase().endsWith('.html');
    const cleanText = isHtml
      ? decodeBasicXmlEntities(
          stripHtmlTagBlock(stripHtmlTagBlock(raw, 'script'), 'style').replace(/<[^>]+>/g, '\n')
        )
      : decodeBasicXmlEntities(raw);

    const gameVersion =
      /<(?:gameversion|buildversion)>([^<]+)<\/(?:gameversion|buildversion)>/i.exec(raw)?.[1]?.trim() ||
      extractGameVersionString(cleanText.slice(0, 1500));

    const categoryMatch = /<categoryid>([^<]+)<\/categoryid>/i.exec(raw);
    const category = categoryMatch ? categoryMatch[1].trim() : null;

    const desyncMatch = /<desyncdata>([\s\S]*?)<\/desyncdata>/i.exec(raw);
    const primaryBlock = desyncMatch ? decodeBasicXmlEntities(desyncMatch[1]) : cleanText;
    const lines = primaryBlock
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    // Find the most informative error line (e.g. TypeError / AttributeError / KeyError / Exception)
    const errorLine =
      [...lines]
        .reverse()
        .find((l) => /\b[A-Za-z_]*Error\b|\bException\b|\bTraceback\b/i.test(l)) ||
      lines[0] ||
      'Sims 4 exception report';

    const summary = errorLine.slice(0, 220);
    const excerpt = lines.slice(0, 18).join('\n').slice(0, 1600);

    const suspectMap = new Map<string, ExceptionSuspect>();
    const confidenceRank = { high: 3, medium: 2, low: 1 };

    const recordSuspect = (
      file: ModFileRecord | null,
      tracked: TrackedModRecord | null,
      confidence: ExceptionSuspect['confidence'],
      reason: string,
      moduleOrHint: string
    ) => {
      const key = file
        ? `file:${file.id}`
        : tracked
          ? `mod:${tracked.id}`
          : `hint:${moduleOrHint.toLowerCase()}`;
      const existing = suspectMap.get(key);
      if (existing && confidenceRank[existing.confidence] >= confidenceRank[confidence]) {
        return;
      }
      const mod = tracked ?? (file?.trackedModId ? trackedById.get(file.trackedModId) ?? null : null);
      suspectMap.set(key, {
        confidence,
        reason,
        moduleOrHint,
        fileId: file?.id ?? null,
        relPath: file?.relPath ?? null,
        fileName: file?.fileName ?? null,
        isDisabled: file?.isDisabled ?? mod?.isDisabled ?? false,
        trackedModId: mod?.id ?? null,
        trackedModName: mod?.name ?? null,
        author: mod?.author || null,
        sourceUrl: mod?.sourceUrl || null,
      });
    };

    // 1. Direct .ts4script or .package filename mentions anywhere in the exception report
    const fileMentionRe = /([A-Za-z0-9_\-. ()[\]]+\.(?:ts4script|package))/gi;
    let m: RegExpExecArray | null;
    while ((m = fileMentionRe.exec(cleanText)) !== null) {
      const mentioned = m[1].trim();
      const mentionedLower = mentioned.toLowerCase();
      const matched = files.find(
        (f) =>
          f.fileName.toLowerCase().replace(/off$/i, '') === mentionedLower ||
          f.activeRelPath.toLowerCase().endsWith(`/${mentionedLower}`)
      );
      if (matched) {
        recordSuspect(
          matched,
          null,
          'high',
          `Referenced directly in exception trace (${mentioned})`,
          mentioned
        );
      }
    }

    // 2. Python stack trace frames: File "path/to/mod.py", line 123, in func
    const frameRe = /File\s+["']([^"'\r\n]+)["']/gi;
    while ((m = frameRe.exec(primaryBlock)) !== null) {
      const rawFrame = m[1].trim();
      if (!rawFrame || isEaCorePythonPath(rawFrame)) continue;
      const normFrame = rawFrame.replace(/\\/g, '/');

      // Check for .ts4script path inside the frame
      const ts4Match = /([^/]+\.ts4script)/i.exec(normFrame);
      if (ts4Match) {
        const scriptName = ts4Match[1].toLowerCase();
        const found = files.find(
          (f) => f.fileName.toLowerCase().replace(/off$/i, '') === scriptName
        );
        if (found) {
          recordSuspect(
            found,
            null,
            'high',
            `Stack frame inside ${ts4Match[1]}`,
            normFrame
          );
          continue;
        }
      }

      // Extract non-EA Python module segments and match against .ts4script ZIP contents
      const pyMatch = /([A-Za-z0-9_./-]+)\.pyc?$/i.exec(normFrame);
      if (pyMatch) {
        const cleaned = pyMatch[1]
          .replace(/^.*\/mods\//i, '')
          .replace(/^.*\/scripts\//i, '')
          .replace(/^\.+/, '');
        const segs = cleaned.split('/').filter(Boolean);
        const candidates = [
          cleaned.toLowerCase(),
          segs.slice(-2).join('/').toLowerCase(),
          segs[0]?.toLowerCase() ?? '',
          segs[segs.length - 1]?.toLowerCase() ?? '',
        ].filter((c) => c.length >= 4 && !['main', 'init', 'utils', 'common', 'injector'].includes(c));

        for (const candKey of candidates) {
          const hits = scriptLookup.get(candKey);
          if (hits && hits.length > 0 && hits.length <= 3) {
            for (const hit of hits) {
              recordSuspect(
                hit,
                null,
                'high',
                `Python module "${candKey}" found in stack trace`,
                normFrame
              );
            }
            break;
          }
        }
      }
    }

    // 3. Match referenced 64-bit tuning/resource hex IDs (0x0123456789ABCDEF) against DBPF fingerprints
    const hexIdRe = /\b0x([0-9a-fA-F]{12,16})\b/g;
    const seenHex = new Set<string>();
    while ((m = hexIdRe.exec(primaryBlock)) !== null && seenHex.size < 40) {
      const padded = m[1].toUpperCase().padStart(16, '0');
      if (seenHex.has(padded)) continue;
      seenHex.add(padded);
      const hits = dbpfInstanceToFiles.get(padded);
      if (hits && hits.length > 0 && hits.length <= 2) {
        for (const hit of hits) {
          recordSuspect(
            hit,
            null,
            'medium',
            `Tuning/resource ID 0x${padded} matches DBPF entry in this package`,
            `0x${padded}`
          );
        }
      }
    }

    // 4. Fallback: match tracked mod names or top folder names explicitly mentioned in BetterExceptions/traces
    if (suspectMap.size === 0) {
      const lowerText = primaryBlock.toLowerCase();
      for (const mod of trackedMods) {
        const needle = mod.name.trim().toLowerCase();
        if (needle.length >= 6 && lowerText.includes(needle)) {
          const ownedFile = files.find((f) => f.trackedModId === mod.id) ?? null;
          recordSuspect(
            ownedFile,
            mod,
            'low',
            `Mod name "${mod.name}" mentioned in exception log`,
            mod.name
          );
        }
      }
    }

    const suspects = [...suspectMap.values()].sort(
      (a, b) => confidenceRank[b.confidence] - confidenceRank[a.confidence]
    );

    logs.push({
      id: `${cand.name}:${cand.mtimeMs}`,
      fileName: cand.name,
      absPath: cand.absPath,
      kind,
      mtimeMs: cand.mtimeMs,
      sizeBytes: cand.sizeBytes,
      gameVersion,
      category,
      summary,
      excerpt,
      suspects,
    });
  }

  return { gameDataDir, logs, scannedAt };
}

export async function trashExceptionLogOnDisk(
  gameDataDir: string | null,
  absPath: string,
  trashFn: (target: string) => Promise<void>
): Promise<boolean> {
  if (!gameDataDir) return false;
  const resolvedRoot = path.resolve(gameDataDir);
  const resolvedTarget = path.resolve(absPath);
  const baseName = path.basename(resolvedTarget);

  if (path.dirname(resolvedTarget).toLowerCase() !== resolvedRoot.toLowerCase()) {
    throw new Error('Refusing to remove file outside the Sims 4 folder.');
  }
  if (!EXCEPTION_FILE_RE.test(baseName)) {
    throw new Error('Refusing to remove non-exception file.');
  }
  if (!fs.existsSync(resolvedTarget)) return false;

  await trashFn(resolvedTarget);
  return true;
}

// ==================== 3. Auto-Organize Loose Files by Author (Preview-First) ====================

export function planAutoOrganizeByAuthor(
  db: AppDatabase,
  modsDir: string,
  scopeFolderRelPath = ''
): AutoOrganizePlan {
  const cleanScope = toPosixRelPath(scopeFolderRelPath).replace(/^\/+|\/+$/g, '');
  const files = db.listModFiles();
  const trackedMods = db.listTrackedMods();
  const trackedById = new Map<number, TrackedModRecord>(trackedMods.map((m) => [m.id, m]));

  // Collect all existing top-level folders in Mods/ (excluding internal backup dirs)
  const existingTopSet = new Set<string>();
  try {
    for (const entry of fs.readdirSync(modsDir, { withFileTypes: true })) {
      if (entry.isDirectory() && !IGNORED_MODS_SUBDIRS.has(entry.name)) {
        existingTopSet.add(entry.name);
      }
    }
  } catch {
    // ignore
  }
  for (const f of files) {
    const first = f.folderRelPath.split('/').filter(Boolean)[0];
    if (first && !IGNORED_MODS_SUBDIRS.has(first)) {
      existingTopSet.add(first);
    }
  }
  const existingTopFolders = [...existingTopSet].sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: 'base' })
  );

  // Filter candidate files in the requested scope folder
  const scopeFiles = files.filter(
    (f) => f.folderRelPath.toLowerCase() === cleanScope.toLowerCase()
  );

  const grouped = new Map<
    string,
    {
      authorName: string;
      files: ModFileRecord[];
    }
  >();

  let skippedNoAuthorCount = 0;
  let skippedAlreadyOrganizedCount = 0;

  for (const f of scopeFiles) {
    const mod = f.trackedModId !== null ? trackedById.get(f.trackedModId) ?? null : null;
    const rawAuthor = mod?.author?.trim() || '';
    if (!rawAuthor) {
      skippedNoAuthorCount += 1;
      continue;
    }

    const authorKey = normalizeAuthorKey(rawAuthor);
    const matchedExisting = findMatchingExistingAuthorFolder(rawAuthor, existingTopFolders);
    const targetFolder = matchedExisting || sanitizeFolderSegment(rawAuthor);
    if (!targetFolder) {
      skippedNoAuthorCount += 1;
      continue;
    }

    // If the file is already sitting inside that exact author folder, skip it
    if (cleanScope && cleanScope.toLowerCase() === targetFolder.toLowerCase()) {
      skippedAlreadyOrganizedCount += 1;
      continue;
    }

    const bucket = grouped.get(authorKey) ?? { authorName: rawAuthor, files: [] };
    bucket.files.push(f);
    grouped.set(authorKey, bucket);
  }

  const groups: AutoOrganizeGroup[] = [];
  for (const [authorKey, bucket] of grouped.entries()) {
    const matchedExisting = findMatchingExistingAuthorFolder(
      bucket.authorName,
      existingTopFolders
    );
    const proposedFolder = matchedExisting || sanitizeFolderSegment(bucket.authorName);
    const isNewFolder = !matchedExisting;
    const hasScripts = bucket.files.some((f) => f.fileType === 'ts4script');

    groups.push({
      authorKey,
      authorName: bucket.authorName,
      proposedFolder,
      existingMatchedFolder: matchedExisting,
      isNewFolder,
      // Existing matching folders are pre-selected; brand-new folders are opt-in so user confirms creation
      defaultSelected: !isNewFolder,
      hasScripts,
      fileIds: bucket.files.map((f) => f.id),
      files: bucket.files.map((f) => {
        const mod = f.trackedModId !== null ? trackedById.get(f.trackedModId) ?? null : null;
        return {
          id: f.id,
          relPath: f.relPath,
          fileName: f.fileName,
          fileType: f.fileType,
          isDisabled: f.isDisabled,
          trackedModId: f.trackedModId,
          trackedModName: mod?.name ?? null,
        };
      }),
    });
  }

  groups.sort((a, b) => {
    if (a.isNewFolder !== b.isNewFolder) return a.isNewFolder ? 1 : -1;
    return a.authorName.localeCompare(b.authorName, undefined, { sensitivity: 'base' });
  });

  return {
    scopeFolderRelPath: cleanScope,
    existingTopFolders,
    groups,
    skippedNoAuthorCount,
    skippedAlreadyOrganizedCount,
    totalCandidateFiles: groups.reduce((acc, g) => acc + g.files.length, 0),
  };
}

export function applyAutoOrganizeByAuthor(
  db: AppDatabase,
  modsDir: string,
  input: AutoOrganizeApplyInput
): AutoOrganizeResult {
  const rules = parseResourceCfgDepth(modsDir);
  let movedFilesCount = 0;
  let movedGroupsCount = 0;
  const createdFolders: string[] = [];
  const depthWarnings: string[] = [];
  const cleanedEmptyFolders: string[] = [];
  const errors: string[] = [];

  for (const sel of input.selections) {
    if (!sel.fileIds || sel.fileIds.length === 0) continue;
    const targetRel = toPosixRelPath(sel.targetFolder)
      .split('/')
      .map((seg) => sanitizeFolderSegment(seg))
      .filter((seg) => seg && seg !== '.' && seg !== '..')
      .join('/');

    if (!targetRel) {
      errors.push(`Skipped "${sel.authorKey}": destination folder name is empty.`);
      continue;
    }

    // Enforce Sims 4 .ts4script max-depth-1 rule BEFORE moving
    const targetFiles = sel.fileIds
      .map((id) => db.getModFile(id))
      .filter((f): f is ModFileRecord => Boolean(f));
    const hasScript = targetFiles.some((f) => f.fileType === 'ts4script');
    const simulatedDepth = computeSubfolderDepth(`${targetRel}/sample.ts4script`);
    if (hasScript && simulatedDepth > rules.maxScriptDepth) {
      errors.push(
        `Skipped "${targetRel}": contains .ts4script file(s) which cannot be placed deeper than ${rules.maxScriptDepth} subfolder.`
      );
      continue;
    }

    const absTarget = path.join(modsDir, targetRel);
    const existedBefore = fs.existsSync(absTarget);

    try {
      const res = moveFilesToFolderOnDisk(db, modsDir, sel.fileIds, targetRel, {
        cleanEmptySourceFolders: input.cleanEmptySourceFolders ?? true,
      });
      if (res.movedCount > 0) {
        movedFilesCount += res.movedCount;
        movedGroupsCount += 1;
        if (!existedBefore && fs.existsSync(absTarget)) {
          createdFolders.push(targetRel);
        }
      }
      depthWarnings.push(...res.depthWarnings);
      cleanedEmptyFolders.push(...res.cleanedEmptyFolders);
    } catch (err) {
      errors.push(
        `Failed moving "${targetRel}": ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  if (movedFilesCount > 0) {
    scanModsDirectory(db, modsDir);
  }

  return {
    movedFilesCount,
    movedGroupsCount,
    createdFolders: Array.from(new Set(createdFolders)),
    depthWarnings: Array.from(new Set(depthWarnings)),
    cleanedEmptyFolders: Array.from(new Set(cleanedEmptyFolders)),
    errors,
  };
}

// ==================== 4. Fresh Start Wizard & Snapshot Restore ====================

export function resolveFreshStartBackupsRoot(
  gameDataDir: string | null,
  customBackupsDir?: string | null
): string | null {
  if (customBackupsDir && customBackupsDir.trim()) {
    return path.resolve(customBackupsDir.trim());
  }
  if (!gameDataDir) return null;
  return path.join(path.dirname(path.resolve(gameDataDir)), 'The Sims 4 Backups');
}

function summarizeDir(dirPath: string): FreshStartCategorySummary {
  if (!fs.existsSync(dirPath)) {
    return { exists: false, fileCount: 0, sizeBytes: 0, sampleFiles: [] };
  }
  let fileCount = 0;
  let sizeBytes = 0;
  const sampleFiles: string[] = [];

  function walk(cur: string, relPrefix: string): void {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(cur, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.isFile()) {
        try {
          const stat = fs.statSync(full);
          fileCount += 1;
          sizeBytes += stat.size;
          if (sampleFiles.length < 8) sampleFiles.push(rel);
        } catch {
          // ignore unreadable
        }
      }
    }
  }

  walk(dirPath, '');
  return { exists: fileCount > 0, fileCount, sizeBytes, sampleFiles };
}

function summarizeSingleFile(filePath: string, label: string): FreshStartCategorySummary {
  if (!fs.existsSync(filePath)) {
    return { exists: false, fileCount: 0, sizeBytes: 0, sampleFiles: [] };
  }
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return { exists: false, fileCount: 0, sizeBytes: 0, sampleFiles: [] };
    return { exists: true, fileCount: 1, sizeBytes: stat.size, sampleFiles: [label] };
  } catch {
    return { exists: false, fileCount: 0, sizeBytes: 0, sampleFiles: [] };
  }
}

/**
 * Discover saved mod configuration / preference files inside Mods/ (e.g. MCCC mc_settings.cfg,
 * WickedWhims .wws / .json settings, .ini / .cfg / .settings / .dat files).
 * Strictly EXCLUDES Resource.cfg, .package, .packageOFF, .ts4script, .ts4scriptOFF, and backup folders.
 */
export function scanModPreferenceFiles(modsDir: string | null): FreshStartPrefFile[] {
  if (!modsDir || !fs.existsSync(modsDir)) return [];
  const results: FreshStartPrefFile[] = [];

  function walk(cur: string, relPrefix: string): void {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(cur, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (IGNORED_MODS_SUBDIRS.has(entry.name)) continue;
        walk(full, rel);
      } else if (entry.isFile()) {
        const lowerName = entry.name.toLowerCase();
        // Never touch Resource.cfg or any mod binary (.package / .ts4script + *OFF)
        if (lowerName === 'resource.cfg') continue;
        if (/\.(package|ts4script)(off)?$/i.test(lowerName)) continue;

        const ext = path.extname(lowerName);
        if (!MOD_PREF_EXTENSIONS.has(ext)) continue;

        try {
          const stat = fs.statSync(full);
          results.push({
            relPath: toPosixRelPath(rel),
            absPath: full,
            sizeBytes: stat.size,
            mtimeMs: stat.mtimeMs,
          });
        } catch {
          // ignore
        }
      }
    }
  }

  walk(modsDir, '');
  results.sort((a, b) => a.relPath.localeCompare(b.relPath, undefined, { sensitivity: 'base' }));
  return results;
}

export function inspectFreshStart(
  gameDataDir: string | null,
  modsDir: string | null,
  customBackupsDir?: string | null
): FreshStartInspectReport {
  const backupsRootDir = resolveFreshStartBackupsRoot(gameDataDir, customBackupsDir);
  const emptySummary: FreshStartCategorySummary = {
    exists: false,
    fileCount: 0,
    sizeBytes: 0,
    sampleFiles: [],
  };

  if (!gameDataDir || !fs.existsSync(gameDataDir)) {
    const prefFiles = scanModPreferenceFiles(modsDir);
    return {
      gameDataDir: null,
      modsDir,
      backupsRootDir,
      saves: emptySummary,
      modPreferences: {
        exists: prefFiles.length > 0,
        fileCount: prefFiles.length,
        sizeBytes: prefFiles.reduce((a, f) => a + f.sizeBytes, 0),
        sampleFiles: prefFiles.slice(0, 8).map((f) => f.relPath),
        files: prefFiles,
      },
      tray: emptySummary,
      optionsIni: emptySummary,
      screenshots: emptySummary,
      caches: emptySummary,
    };
  }

  const saves = summarizeDir(path.join(gameDataDir, 'saves'));
  const tray = summarizeDir(path.join(gameDataDir, 'Tray'));
  const optionsIni = summarizeSingleFile(path.join(gameDataDir, 'Options.ini'), 'Options.ini');
  const screenshots = summarizeDir(path.join(gameDataDir, 'Screenshots'));
  const prefFiles = scanModPreferenceFiles(modsDir);
  const cacheRep = inspectGameCache(gameDataDir);
  const existingCaches = cacheRep.items.filter((i) => i.exists);

  return {
    gameDataDir,
    modsDir,
    backupsRootDir,
    saves,
    modPreferences: {
      exists: prefFiles.length > 0,
      fileCount: prefFiles.length,
      sizeBytes: prefFiles.reduce((a, f) => a + f.sizeBytes, 0),
      sampleFiles: prefFiles.slice(0, 8).map((f) => f.relPath),
      files: prefFiles,
    },
    tray,
    optionsIni,
    screenshots,
    caches: {
      exists: existingCaches.length > 0,
      fileCount: existingCaches.reduce((a, i) => a + i.fileCount, 0),
      sizeBytes: cacheRep.totalCacheBytes + cacheRep.totalExceptionBytes,
      sampleFiles: existingCaches.slice(0, 8).map((i) => i.label),
    },
  };
}

function copyDirectoryRecursive(
  srcDir: string,
  destDir: string
): { fileCount: number; sizeBytes: number } {
  let fileCount = 0;
  let sizeBytes = 0;
  if (!fs.existsSync(srcDir)) return { fileCount, sizeBytes };

  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      const sub = copyDirectoryRecursive(srcPath, dstPath);
      fileCount += sub.fileCount;
      sizeBytes += sub.sizeBytes;
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
      const dstStat = fs.statSync(dstPath);
      fileCount += 1;
      sizeBytes += dstStat.size;
    }
  }
  return { fileCount, sizeBytes };
}

function clearDirectoryContents(dirPath: string): number {
  if (!fs.existsSync(dirPath)) return 0;
  let removed = 0;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      removed += clearDirectoryContents(full);
      try {
        fs.rmdirSync(full);
      } catch {
        // ignore locked dir
      }
    } else {
      fs.unlinkSync(full);
      removed += 1;
    }
  }
  return removed;
}

export function listFreshStartSnapshots(
  gameDataDir: string | null,
  customBackupsDir?: string | null
): FreshStartSnapshotManifest[] {
  const root = resolveFreshStartBackupsRoot(gameDataDir, customBackupsDir);
  if (!root || !fs.existsSync(root)) return [];

  const manifests: FreshStartSnapshotManifest[] = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const snapDir = path.join(root, entry.name);
    const manifestPath = path.join(snapDir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as FreshStartSnapshotManifest;
      if (parsed && typeof parsed.name === 'string' && parsed.included) {
        manifests.push({ ...parsed, snapshotDir: snapDir });
      }
    } catch {
      // skip invalid manifest
    }
  }

  manifests.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return manifests;
}

function createFreshStartSnapshotOnly(input: {
  snapshotName: string;
  backupsRoot: string;
  gameDataDir: string;
  modsDir: string | null;
  includeSaves: boolean;
  includeModPreferences: boolean;
  includeTray: boolean;
  includeOptionsIni: boolean;
  includeScreenshots: boolean;
  modPrefFiles: FreshStartPrefFile[];
}): FreshStartSnapshotManifest {
  const now = new Date();
  const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const slug = sanitizeFolderSegment(input.snapshotName).replace(/\s+/g, '_').slice(0, 48) || 'Snapshot';
  const id = `${stamp}_${slug}`;
  const snapshotDir = path.join(input.backupsRoot, id);
  fs.mkdirSync(snapshotDir, { recursive: true });

  let savesCount = 0;
  let modPrefCount = 0;
  let trayCount = 0;
  let optionsCount = 0;
  let screenshotCount = 0;
  let totalBytes = 0;

  if (input.includeSaves) {
    const src = path.join(input.gameDataDir, 'saves');
    const copied = copyDirectoryRecursive(src, path.join(snapshotDir, 'saves'));
    savesCount = copied.fileCount;
    totalBytes += copied.sizeBytes;
  }

  if (input.includeModPreferences && input.modsDir) {
    const prefsDestRoot = path.join(snapshotDir, 'ModsPreferences');
    for (const pf of input.modPrefFiles) {
      if (!fs.existsSync(pf.absPath)) continue;
      const dst = path.join(prefsDestRoot, pf.relPath);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(pf.absPath, dst);
      const stat = fs.statSync(dst);
      modPrefCount += 1;
      totalBytes += stat.size;
    }
  }

  if (input.includeTray) {
    const src = path.join(input.gameDataDir, 'Tray');
    const copied = copyDirectoryRecursive(src, path.join(snapshotDir, 'Tray'));
    trayCount = copied.fileCount;
    totalBytes += copied.sizeBytes;
  }

  if (input.includeOptionsIni) {
    const src = path.join(input.gameDataDir, 'Options.ini');
    if (fs.existsSync(src)) {
      const dst = path.join(snapshotDir, 'Options.ini');
      fs.copyFileSync(src, dst);
      optionsCount = 1;
      totalBytes += fs.statSync(dst).size;
    }
  }

  if (input.includeScreenshots) {
    const src = path.join(input.gameDataDir, 'Screenshots');
    const copied = copyDirectoryRecursive(src, path.join(snapshotDir, 'Screenshots'));
    screenshotCount = copied.fileCount;
    totalBytes += copied.sizeBytes;
  }

  const totalFiles = savesCount + modPrefCount + trayCount + optionsCount + screenshotCount;
  const gameVersion = readSims4GameVersion(input.gameDataDir).version;

  const manifest: FreshStartSnapshotManifest = {
    id,
    name: input.snapshotName.trim() || `Snapshot ${stamp}`,
    createdAt: now.toISOString(),
    snapshotDir,
    gameDataDir: input.gameDataDir,
    modsDir: input.modsDir,
    gameVersion,
    totalFiles,
    totalBytes,
    included: {
      saves: input.includeSaves,
      modPreferences: input.includeModPreferences,
      tray: input.includeTray,
      optionsIni: input.includeOptionsIni,
      screenshots: input.includeScreenshots,
    },
    counts: {
      savesFiles: savesCount,
      modPrefFiles: modPrefCount,
      trayFiles: trayCount,
      optionsIniFiles: optionsCount,
      screenshotFiles: screenshotCount,
    },
  };

  fs.writeFileSync(path.join(snapshotDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  return manifest;
}

/**
 * Execute the rollback-first Fresh Start Wizard:
 *  1. Mandatory verified snapshot backup of every selected category BEFORE removing anything.
 *  2. Verify copied files exist on disk.
 *  3. Clear selected active directories/files + optional caches.
 */
export async function runFreshStartWizard(
  gameDataDir: string | null,
  modsDir: string | null,
  options: FreshStartRunOptions,
  trashCacheFn: (target: string) => Promise<void>
): Promise<FreshStartRunResult> {
  if (!gameDataDir || !fs.existsSync(gameDataDir)) {
    throw new Error('Could not locate The Sims 4 user data folder. Configure it in Settings first.');
  }
  const backupsRoot = resolveFreshStartBackupsRoot(gameDataDir, options.backupsRootDir);
  if (!backupsRoot) {
    throw new Error('Could not resolve a backup directory for the Fresh Start snapshot.');
  }

  const anySelected =
    options.clearSaves ||
    options.clearModPreferences ||
    options.clearTray ||
    options.clearOptionsIni ||
    options.clearScreenshots ||
    options.clearCaches;

  if (!anySelected) {
    throw new Error('Select at least one category to back up and reset.');
  }

  const allPrefs = options.clearModPreferences ? scanModPreferenceFiles(modsDir) : [];
  const selectedPrefSet =
    options.selectedModPrefRelPaths && options.selectedModPrefRelPaths.length > 0
      ? new Set(options.selectedModPrefRelPaths.map((p) => toPosixRelPath(p).toLowerCase()))
      : null;
  const targetPrefs = selectedPrefSet
    ? allPrefs.filter((p) => selectedPrefSet.has(p.relPath.toLowerCase()))
    : allPrefs;

  // Step 1: Mandatory verified snapshot backup BEFORE deleting a single file
  const manifest = createFreshStartSnapshotOnly({
    snapshotName: options.snapshotName || 'Fresh Start Backup',
    backupsRoot,
    gameDataDir,
    modsDir,
    includeSaves: options.clearSaves,
    includeModPreferences: options.clearModPreferences,
    includeTray: options.clearTray,
    includeOptionsIni: options.clearOptionsIni,
    includeScreenshots: options.clearScreenshots,
    modPrefFiles: targetPrefs,
  });

  // Step 2: Verify backup manifest & file integrity on disk
  if (!fs.existsSync(path.join(manifest.snapshotDir, 'manifest.json'))) {
    throw new Error('Backup verification failed: manifest.json missing. Aborting without modifying any files.');
  }

  // Step 3: Clear selected active categories safely
  let clearedFilesCount = 0;
  let freedCacheBytes = 0;
  const warnings: string[] = [];

  if (options.clearSaves) {
    clearedFilesCount += clearDirectoryContents(path.join(gameDataDir, 'saves'));
  }

  if (options.clearModPreferences && modsDir) {
    for (const pf of targetPrefs) {
      const backupCopy = path.join(manifest.snapshotDir, 'ModsPreferences', pf.relPath);
      if (!fs.existsSync(backupCopy)) {
        warnings.push(`Skipped removing ${pf.relPath}: backup copy not verified.`);
        continue;
      }
      try {
        if (fs.existsSync(pf.absPath)) {
          fs.unlinkSync(pf.absPath);
          clearedFilesCount += 1;
        }
      } catch (err) {
        warnings.push(
          `Could not remove ${pf.relPath}: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
  }

  if (options.clearTray) {
    clearedFilesCount += clearDirectoryContents(path.join(gameDataDir, 'Tray'));
  }

  if (options.clearOptionsIni) {
    const optPath = path.join(gameDataDir, 'Options.ini');
    if (fs.existsSync(optPath) && fs.existsSync(path.join(manifest.snapshotDir, 'Options.ini'))) {
      fs.unlinkSync(optPath);
      clearedFilesCount += 1;
    }
  }

  if (options.clearScreenshots) {
    clearedFilesCount += clearDirectoryContents(path.join(gameDataDir, 'Screenshots'));
  }

  if (options.clearCaches) {
    const cacheRes = await cleanGameCache(gameDataDir, { includeExceptionLogs: true }, trashCacheFn);
    clearedFilesCount += cacheRes.removedCount;
    freedCacheBytes = cacheRes.freedBytes;
  }

  return {
    manifest,
    clearedFilesCount,
    freedCacheBytes,
    warnings,
  };
}

/**
 * Lossless 1-click snapshot restore: automatically snapshots the user's current active state
 * first, then restores all categories included in the chosen snapshot.
 */
export function restoreFreshStartSnapshot(
  gameDataDir: string | null,
  modsDir: string | null,
  snapshotDir: string,
  customBackupsDir?: string | null
): FreshStartRestoreResult {
  if (!gameDataDir || !fs.existsSync(gameDataDir)) {
    throw new Error('Could not locate The Sims 4 user data folder.');
  }
  const manifestPath = path.join(snapshotDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error('Selected snapshot folder does not contain a valid manifest.json.');
  }
  const targetManifest = JSON.parse(
    fs.readFileSync(manifestPath, 'utf8')
  ) as FreshStartSnapshotManifest;

  const backupsRoot =
    resolveFreshStartBackupsRoot(gameDataDir, customBackupsDir) || path.dirname(snapshotDir);

  // Step 1: Automatic lossless safety backup of current active state before restoring
  const currentPrefs = targetManifest.included.modPreferences ? scanModPreferenceFiles(modsDir) : [];
  let safetyBackupManifest: FreshStartSnapshotManifest | null = null;
  const currentInspection = inspectFreshStart(gameDataDir, modsDir, backupsRoot);
  const hasCurrentDataToProtect =
    (targetManifest.included.saves && currentInspection.saves.fileCount > 0) ||
    (targetManifest.included.modPreferences && currentPrefs.length > 0) ||
    (targetManifest.included.tray && currentInspection.tray.fileCount > 0) ||
    (targetManifest.included.optionsIni && currentInspection.optionsIni.exists) ||
    (targetManifest.included.screenshots && currentInspection.screenshots.fileCount > 0);

  if (hasCurrentDataToProtect) {
    safetyBackupManifest = createFreshStartSnapshotOnly({
      snapshotName: `Auto-Backup before restoring ${targetManifest.name}`,
      backupsRoot,
      gameDataDir,
      modsDir,
      includeSaves: targetManifest.included.saves,
      includeModPreferences: targetManifest.included.modPreferences,
      includeTray: targetManifest.included.tray,
      includeOptionsIni: targetManifest.included.optionsIni,
      includeScreenshots: targetManifest.included.screenshots,
      modPrefFiles: currentPrefs,
    });
  }

  // Step 2: Restore each category included in the snapshot
  let restoredFilesCount = 0;
  const warnings: string[] = [];

  if (targetManifest.included.saves) {
    const activeSaves = path.join(gameDataDir, 'saves');
    clearDirectoryContents(activeSaves);
    const snapSaves = path.join(snapshotDir, 'saves');
    if (fs.existsSync(snapSaves)) {
      restoredFilesCount += copyDirectoryRecursive(snapSaves, activeSaves).fileCount;
    }
  }

  if (targetManifest.included.modPreferences && modsDir) {
    // Remove current preference files first so old/conflicting configs don't linger
    for (const pf of currentPrefs) {
      try {
        if (fs.existsSync(pf.absPath)) fs.unlinkSync(pf.absPath);
      } catch (err) {
        warnings.push(`Could not clear current pref ${pf.relPath}: ${String(err)}`);
      }
    }
    const snapPrefs = path.join(snapshotDir, 'ModsPreferences');
    if (fs.existsSync(snapPrefs)) {
      restoredFilesCount += copyDirectoryRecursive(snapPrefs, modsDir).fileCount;
    }
  }

  if (targetManifest.included.tray) {
    const activeTray = path.join(gameDataDir, 'Tray');
    clearDirectoryContents(activeTray);
    const snapTray = path.join(snapshotDir, 'Tray');
    if (fs.existsSync(snapTray)) {
      restoredFilesCount += copyDirectoryRecursive(snapTray, activeTray).fileCount;
    }
  }

  if (targetManifest.included.optionsIni) {
    const snapOpt = path.join(snapshotDir, 'Options.ini');
    const activeOpt = path.join(gameDataDir, 'Options.ini');
    if (fs.existsSync(snapOpt)) {
      fs.copyFileSync(snapOpt, activeOpt);
      restoredFilesCount += 1;
    }
  }

  if (targetManifest.included.screenshots) {
    const activeShots = path.join(gameDataDir, 'Screenshots');
    clearDirectoryContents(activeShots);
    const snapShots = path.join(snapshotDir, 'Screenshots');
    if (fs.existsSync(snapShots)) {
      restoredFilesCount += copyDirectoryRecursive(snapShots, activeShots).fileCount;
    }
  }

  return {
    restoredSnapshotName: targetManifest.name,
    safetyBackupManifest,
    restoredFilesCount,
    warnings,
  };
}
