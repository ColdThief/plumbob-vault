import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  CurseForgeApiTestResult,
  CurseForgeAuthorSearchResult,
  CurseForgeDirectDownloadResult,
  CurseForgeMatchCandidate,
  CurseForgeScanResult,
  CurseForgeSearchItem,
  DirectDownloadStatus,
  ModFileRecord,
  OwnershipMode,
  ScanProgressEvent,
  TrackedModRecord,
} from '../shared/types';
import {
  canonicalSourceUrlKey,
  extractVersionFromText,
  isVersionDifferent,
} from '../shared/normalize';
import type { AppDatabase } from './db';
import { extractCurseForgeSlug } from './adapters';
import { computeCurseForgeFingerprintsAsync } from './worker-runner';

const SIMS4_CURSEFORGE_GAME_ID = 78062;
const FINGERPRINT_BATCH_SIZE = 400;
const MODS_BATCH_SIZE = 100;

interface CfFileDto {
  id: number;
  modId: number;
  displayName?: string;
  fileName?: string;
  fileDate?: string;
  isAvailable?: boolean;
  fileFingerprint?: number;
  downloadUrl?: string | null;
  modules?: Array<{ name?: string; fingerprint?: number }>;
}

interface CfFingerprintMatchDto {
  id: number;
  file: CfFileDto;
  latestFiles?: CfFileDto[];
}

interface CfFingerprintResponse {
  data?: {
    exactMatches?: CfFingerprintMatchDto[];
    exactFingerprints?: number[];
    partialMatches?: CfFingerprintMatchDto[];
    partialMatchFingerprints?: Record<string, number[]>;
    unmatchedFingerprints?: number[];
  };
}

interface CfModDetailsDto {
  id: number;
  gameId?: number;
  name: string;
  slug: string;
  summary?: string;
  status?: number; // CurseForge ModStatus: 4 = Approved, 5 = Rejected, 9 = Deleted
  isAvailable?: boolean;
  allowModDistribution?: boolean | null;
  classId?: number;
  categories?: Array<{ id?: number; name?: string; slug?: string }>;
  authors?: Array<{ id?: number; name?: string }>;
  links?: { websiteUrl?: string };
  logo?: { thumbnailUrl?: string; url?: string };
  dateModified?: string;
  latestFiles?: CfFileDto[];
}

const CF_MOD_STATUS_APPROVED = 4;

/**
 * Returns true if a CurseForge project is deleted, rejected, unavailable, or has no live files
 * left (CurseForge's Fingerprint API still returns hashes from taken-down / deleted re-uploads!).
 */
export function isUnavailableCurseForgeProject(
  details: CfModDetailsDto | undefined,
  remoteFiles: CfFileDto[]
): boolean {
  if (!details) return true;
  if (details.isAvailable === false) return true;
  if (details.status !== undefined && details.status !== CF_MOD_STATUS_APPROVED) return true;
  if (remoteFiles.length === 0 || remoteFiles.every((f) => f.isAvailable === false)) return true;
  return false;
}

const TRAY_EXT_RE = /\.(trayitem|blueprint|bpi|householdbinary|hhi|sgi|room|rmi)$/i;
const MOD_EXT_RE = /\.(package|ts4script)$/i;
const TRAY_NAME_RE = /\btray(?:\s+files?|\s+only|files?)?\b/i;
const TRAY_URL_PATH_RE = /\/sims4\/(sims|rooms-lots|lots|rooms|pets|households)\//i;
const TRAY_CATEGORY_SLUGS = new Set(['sims', 'rooms-lots', 'lots', 'rooms', 'pets', 'households']);
const GENERIC_MATCH_TOKENS = new Set([
  'sims',
  'sims4',
  'ts4',
  'mod',
  'mods',
  'pack',
  'package',
  'files',
  'file',
  'tray',
  'beta',
  'update',
  'version',
  'female',
  'male',
  'hair',
  'skin',
  'eyes',
  'outfit',
  'dress',
  'shoes',
  'addon',
  'base',
  'override',
  'default',
  'gothic',
]);

/**
 * Returns true if a CurseForge file entry is a Sims 4 Tray-only archive (.trayitem, .blueprint,
 * .householdbinary, etc.) rather than a Mods/ .package or .ts4script archive.
 */
export function isTrayOnlyCurseForgeFile(file: CfFileDto | undefined): boolean {
  if (!file) return false;
  const mods = file.modules ?? [];
  if (mods.length > 0) {
    const hasModFile = mods.some((m) => m.name && MOD_EXT_RE.test(m.name));
    const hasTrayFile = mods.some((m) => m.name && TRAY_EXT_RE.test(m.name));
    if (!hasModFile && hasTrayFile) return true;
    if (!hasModFile && TRAY_NAME_RE.test(`${file.displayName ?? ''} ${file.fileName ?? ''}`)) {
      return true;
    }
    return false;
  }
  return TRAY_NAME_RE.test(`${file.displayName ?? ''} ${file.fileName ?? ''}`);
}

/**
 * Returns true if a CurseForge project is a Sims 4 Tray upload (Sim, Household, Lot, Room, or Pet)
 * — these often bundle dozens of 3rd-party CC .package files inside a zip, causing false partial
 * fingerprint collisions against unrelated Mods/ CC.
 */
export function isTrayCurseForgeProject(
  details: CfModDetailsDto | undefined,
  matchedFile: CfFileDto | undefined,
  latestFiles: CfFileDto[]
): boolean {
  if (details?.links?.websiteUrl && TRAY_URL_PATH_RE.test(details.links.websiteUrl)) {
    return true;
  }
  if (
    details?.categories?.some(
      (c) => c.slug && TRAY_CATEGORY_SLUGS.has(c.slug.toLowerCase())
    )
  ) {
    return true;
  }
  // If the matched file itself contains Sims 4 Tray files (.trayitem/.blueprint/etc.), skip it
  if (matchedFile?.modules?.some((m) => m.name && TRAY_EXT_RE.test(m.name))) {
    return true;
  }
  // If EVERY latest file on the project is Tray-only (no .package/.ts4script releases), skip it
  if (latestFiles.length > 0 && latestFiles.every((f) => isTrayOnlyCurseForgeFile(f))) {
    return true;
  }
  return false;
}

function tokenizeForMatchCheck(text: string): Set<string> {
  const out = new Set<string>();
  const parts = text
    .toLowerCase()
    .replace(/\.(package|ts4script|zip|rar|7z)(off)?$/i, '')
    .split(/[^a-z0-9]+/);
  for (const p of parts) {
    if (p.length >= 4 && !GENERIC_MATCH_TOKENS.has(p)) {
      out.add(p);
    }
  }
  return out;
}

/**
 * Guard against false partial matches where a CurseForge compilation / Sim-CC zip bundles many
 * third-party packages and happens to share just 1–2 unrelated files with the user's Mods/ folder.
 */
function isWeakBundlePartialMatch(
  matchType: 'exact' | 'partial',
  matchedFile: CfFileDto | undefined,
  localFiles: ModFileRecord[],
  details: CfModDetailsDto | undefined
): boolean {
  if (matchType !== 'partial') return false;
  const modModules = (matchedFile?.modules ?? []).filter(
    (m) => m.name && MOD_EXT_RE.test(m.name)
  );
  if (modModules.length < 6) return false;

  const coverage = localFiles.length / modModules.length;
  if (coverage >= 0.25) return false;

  // Low coverage (< 25% of a 6+ file bundle): only accept if local file/folder shares a meaningful
  // token with the CurseForge project name, slug, or author (e.g. LittleMsSam addon packs)
  const cfTokens = tokenizeForMatchCheck(
    `${details?.name ?? ''} ${details?.slug ?? ''} ${(details?.authors ?? []).map((a) => a.name ?? '').join(' ')}`
  );
  for (const lf of localFiles) {
    const localTokens = tokenizeForMatchCheck(`${lf.fileName} ${lf.folderRelPath}`);
    for (const tok of localTokens) {
      if (cfTokens.has(tok)) return false;
    }
  }
  return true;
}

function resolveDirectDownloadStatus(
  modDto: CfModDetailsDto | undefined | null,
  latestFile: CfFileDto | undefined
): DirectDownloadStatus {
  if (modDto?.allowModDistribution === false) return 'opt_out';
  if (latestFile?.downloadUrl) return 'allowed';
  if (latestFile && latestFile.downloadUrl === null) return 'opt_out';
  if (modDto?.allowModDistribution === true) return 'allowed';
  return 'unknown';
}

function pickVersionLabel(file: CfFileDto | undefined): string | null {
  if (!file) return null;
  return (
    (file.displayName && extractVersionFromText(file.displayName)) ??
    (file.fileName && extractVersionFromText(file.fileName)) ??
    file.displayName ??
    file.fileName ??
    null
  );
}

function pickNewestFile(files: CfFileDto[] | undefined): CfFileDto | undefined {
  if (!files || files.length === 0) return undefined;
  const available = files.filter((f) => f.isAvailable !== false);
  const nonTray = available.filter((f) => !isTrayOnlyCurseForgeFile(f));
  const pool = nonTray.length > 0 ? nonTray : available.length > 0 ? available : files;
  return [...pool].sort((a, b) => {
    const ta = a.fileDate ? Date.parse(a.fileDate) : 0;
    const tb = b.fileDate ? Date.parse(b.fileDate) : 0;
    return tb - ta;
  })[0];
}

function computeCommonFolder(files: ModFileRecord[]): string {
  if (files.length === 0) return '';
  const folderLists = files.map((f) =>
    f.folderRelPath ? f.folderRelPath.split('/').filter(Boolean) : []
  );
  const first = folderLists[0];
  let commonLen = first.length;
  for (let i = 1; i < folderLists.length; i++) {
    const cur = folderLists[i];
    let j = 0;
    while (j < commonLen && j < cur.length && first[j].toLowerCase() === cur[j].toLowerCase()) {
      j += 1;
    }
    commonLen = j;
  }
  return first.slice(0, commonLen).join('/');
}

/**
 * Scan the active Mods/ folder and match installed .package / .ts4script files against
 * CurseForge's official Sims 4 Fingerprint API (POST /v1/fingerprints/78062),
 * catching both standalone exact files and extracted zip-archive module files.
 */
export async function matchInstalledModsOnCurseForge(
  db: AppDatabase,
  modsDir: string,
  apiKey: string,
  onProgress?: (evt: ScanProgressEvent) => void,
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<CurseForgeScanResult> {
  const cleanKey = apiKey.trim();
  if (!cleanKey) {
    throw new Error(
      'A personal CurseForge Core API key (x-api-key) is required to auto-match installed mods against CurseForge.'
    );
  }

  const allFiles = db.listModFiles();
  if (allFiles.length === 0) {
    return { scannedFiles: 0, fingerprintedNow: 0, matches: [], unmatchedCount: 0 };
  }

  const fileById = new Map(allFiles.map((f) => [f.id, f]));

  // 1. Compute / reuse cached MurmurHash2 fingerprints in background worker
  const fpOut = await computeCurseForgeFingerprintsAsync(db, modsDir, onProgress);

  // Map fingerprint -> local file records (handles duplicate copies cleanly)
  const filesByFingerprint = new Map<number, ModFileRecord[]>();
  for (const r of fpOut.results) {
    const rec = fileById.get(r.fileId);
    if (!rec) continue;
    const list = filesByFingerprint.get(r.cfFingerprint) ?? [];
    list.push(rec);
    filesByFingerprint.set(r.cfFingerprint, list);
  }

  const uniqueFingerprints = Array.from(filesByFingerprint.keys());
  const headers = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'x-api-key': cleanKey,
  };

  // Group matched files by CurseForge modId
  const modHits = new Map<
    number,
    {
      matchType: 'exact' | 'partial';
      matchedFileDto: CfFileDto;
      latestFiles: CfFileDto[];
      localFiles: Map<number, ModFileRecord>;
    }
  >();

  // 2. Query POST /v1/fingerprints/78062 in batches
  const totalBatches = Math.max(1, Math.ceil(uniqueFingerprints.length / FINGERPRINT_BATCH_SIZE));
  for (let b = 0; b < totalBatches; b++) {
    const slice = uniqueFingerprints.slice(
      b * FINGERPRINT_BATCH_SIZE,
      (b + 1) * FINGERPRINT_BATCH_SIZE
    );
    if (slice.length === 0) continue;

    onProgress?.({
      job: 'curseforge',
      phase: `Matching against CurseForge API (batch ${b + 1} of ${totalBatches})...`,
      current: b,
      total: totalBatches,
    });

    const resp = await fetchImpl(
      `https://api.curseforge.com/v1/fingerprints/${SIMS4_CURSEFORGE_GAME_ID}`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ fingerprints: slice }),
      }
    );

    if (resp.status === 401 || resp.status === 403) {
      throw new Error(
        `CurseForge API rejected the API key (HTTP ${resp.status}). Double-check your x-api-key from console.curseforge.com.`
      );
    }
    if (!resp.ok) {
      throw new Error(`CurseForge Fingerprint API returned HTTP ${resp.status} ${resp.statusText}`);
    }

    const json = (await resp.json()) as CfFingerprintResponse;
    const data = json.data;
    if (!data) continue;

    const recordHit = (
      match: CfFingerprintMatchDto,
      matchType: 'exact' | 'partial',
      matchedFps: number[]
    ) => {
      const cfModId = match.id || match.file?.modId;
      if (!cfModId) return;

      let entry = modHits.get(cfModId);
      if (!entry) {
        entry = {
          matchType,
          matchedFileDto: match.file,
          latestFiles: match.latestFiles ?? [],
          localFiles: new Map(),
        };
        modHits.set(cfModId, entry);
      } else if (matchType === 'exact') {
        entry.matchType = 'exact';
      }

      for (const fp of matchedFps) {
        const locals = filesByFingerprint.get(fp) ?? [];
        for (const lf of locals) {
          entry.localFiles.set(lf.id, lf);
        }
      }
    };

    for (const em of data.exactMatches ?? []) {
      const fps: number[] = [];
      if (em.file?.fileFingerprint) fps.push(em.file.fileFingerprint);
      for (const m of em.file?.modules ?? []) {
        if (m.fingerprint && filesByFingerprint.has(m.fingerprint)) {
          fps.push(m.fingerprint);
        }
      }
      recordHit(em, 'exact', fps);
    }

    const partialMap = data.partialMatchFingerprints ?? {};
    for (const pm of data.partialMatches ?? []) {
      const fps: number[] = [];
      const fromMap = partialMap[String(pm.id)] ?? [];
      for (const fp of fromMap) {
        if (filesByFingerprint.has(fp)) fps.push(fp);
      }
      if (pm.file?.fileFingerprint && filesByFingerprint.has(pm.file.fileFingerprint)) {
        fps.push(pm.file.fileFingerprint);
      }
      for (const m of pm.file?.modules ?? []) {
        if (m.fingerprint && filesByFingerprint.has(m.fingerprint)) {
          fps.push(m.fingerprint);
        }
      }
      if (fps.length > 0) {
        recordHit(pm, 'partial', fps);
      }
    }
  }

  // 3. Batch fetch rich mod metadata via POST /v1/mods
  const matchedModIds = Array.from(modHits.keys());
  const modDetailsById = new Map<number, CfModDetailsDto>();

  for (let i = 0; i < matchedModIds.length; i += MODS_BATCH_SIZE) {
    const idBatch = matchedModIds.slice(i, i + MODS_BATCH_SIZE);
    onProgress?.({
      job: 'curseforge',
      phase: `Loading CurseForge mod details (${Math.min(i + idBatch.length, matchedModIds.length)} / ${matchedModIds.length})...`,
      current: i,
      total: matchedModIds.length,
    });

    const resp = await fetchImpl('https://api.curseforge.com/v1/mods', {
      method: 'POST',
      headers,
      body: JSON.stringify({ modIds: idBatch }),
    });

    if (resp.ok) {
      const json = (await resp.json()) as { data?: CfModDetailsDto[] };
      for (const modDto of json.data ?? []) {
        modDetailsById.set(modDto.id, modDto);
      }
    }
  }

  // 4. Assemble candidates with safe folder-vs-manifest ownership detection
  const existingTracked = db.listTrackedMods();
  const matchedFileIdSet = new Set<number>();
  const candidates: CurseForgeMatchCandidate[] = [];
  let filteredFalseMatches = 0;

  for (const [cfModId, hit] of modHits.entries()) {
    const localFiles = Array.from(hit.localFiles.values()).sort((a, b) =>
      a.relPath.localeCompare(b.relPath)
    );
    if (localFiles.length === 0) continue;

    const details = modDetailsById.get(cfModId);
    const allRemoteFiles = details?.latestFiles ?? hit.latestFiles;

    // Filter out deleted/taken-down CurseForge projects (e.g. removed 3rd-party re-uploads),
    // Sims/Lots/Rooms/Pets Tray projects, and weak low-coverage CC-bundle partial collisions
    if (
      isUnavailableCurseForgeProject(details, allRemoteFiles) ||
      isTrayCurseForgeProject(details, hit.matchedFileDto, allRemoteFiles) ||
      isWeakBundlePartialMatch(hit.matchType, hit.matchedFileDto, localFiles, details)
    ) {
      filteredFalseMatches += 1;
      continue;
    }

    for (const lf of localFiles) matchedFileIdSet.add(lf.id);
    const installRelDir = computeCommonFolder(localFiles);

    // Check if any OTHER local files share this folder (if so, use safe manifest-only mode!)
    let ownershipMode: OwnershipMode = 'manifest';
    if (installRelDir !== '') {
      const ownIds = new Set(localFiles.map((f) => f.id));
      const folderLower = installRelDir.toLowerCase();
      const otherFilesInFolder = allFiles.some(
        (f) =>
          !ownIds.has(f.id) &&
          (f.folderRelPath.toLowerCase() === folderLower ||
            f.folderRelPath.toLowerCase().startsWith(`${folderLower}/`))
      );
      ownershipMode = otherFilesInFolder ? 'manifest' : 'folder';
    }

    const latestFile = pickNewestFile(details?.latestFiles ?? hit.latestFiles);
    const installedVersion = pickVersionLabel(hit.matchedFileDto);
    const remoteVersion = pickVersionLabel(latestFile) ?? installedVersion;
    const remoteUpdatedAt = latestFile?.fileDate ?? details?.dateModified ?? null;

    const matchedTime = hit.matchedFileDto?.fileDate ? Date.parse(hit.matchedFileDto.fileDate) : 0;
    const latestTime = latestFile?.fileDate ? Date.parse(latestFile.fileDate) : 0;
    const hasUpdate = Boolean(
      latestFile &&
        hit.matchedFileDto &&
        latestFile.id !== hit.matchedFileDto.id &&
        (latestTime > matchedTime || isVersionDifferent(installedVersion, remoteVersion))
    );

    const websiteUrl =
      details?.links?.websiteUrl ||
      (details?.slug ? `https://www.curseforge.com/sims4/mods/${details.slug}` : '');

    const alreadyTracked = existingTracked.find(
      (tm) =>
        tm.sourceExternalId === String(cfModId) ||
        (websiteUrl &&
          tm.sourceUrl &&
          canonicalSourceUrlKey(tm.sourceUrl) === canonicalSourceUrlKey(websiteUrl))
    );

    candidates.push({
      cfModId,
      name: details?.name || hit.matchedFileDto?.displayName || `CurseForge Mod #${cfModId}`,
      author: details?.authors?.[0]?.name || installRelDir.split('/')[0] || 'Unknown',
      slug: details?.slug || '',
      websiteUrl,
      summary: details?.summary || '',
      logoUrl: details?.logo?.thumbnailUrl || details?.logo?.url || null,
      matchType: hit.matchType,
      installedVersion,
      remoteVersion,
      remoteUpdatedAt,
      hasUpdate,
      directDownloadUrl: latestFile?.downloadUrl ?? null,
      directDownloadStatus: resolveDirectDownloadStatus(details, latestFile),
      installRelDir,
      ownershipMode,
      alreadyTrackedModId: alreadyTracked?.id ?? null,
      matchedFiles: localFiles.map((f) => ({
        fileId: f.id,
        relPath: f.relPath,
        fileName: f.fileName,
        isDisabled: f.isDisabled,
      })),
    });
  }

  // Sort: updates available first, then untracked first, then alphabetically
  candidates.sort((a, b) => {
    if (a.hasUpdate !== b.hasUpdate) return a.hasUpdate ? -1 : 1;
    if ((a.alreadyTrackedModId === null) !== (b.alreadyTrackedModId === null)) {
      return a.alreadyTrackedModId === null ? -1 : 1;
    }
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  });

  onProgress?.({
    job: 'curseforge',
    phase: `Matched ${candidates.length} CurseForge mod(s)!`,
    current: totalBatches,
    total: totalBatches,
  });

  return {
    scannedFiles: allFiles.length,
    fingerprintedNow: fpOut.newlyComputed.length,
    matches: candidates,
    unmatchedCount: allFiles.length - matchedFileIdSet.size,
    filteredFalseMatches,
  };
}

/**
 * Persist user-approved CurseForge matches into tracked_mods (updating existing records
 * or creating new ones with exact manifest file links and update status).
 */
export function applyCurseForgeMatches(
  db: AppDatabase,
  selected: CurseForgeMatchCandidate[]
): TrackedModRecord[] {
  const now = new Date().toISOString();
  const saved: TrackedModRecord[] = [];

  for (const m of selected) {
    const fileIds = m.matchedFiles.map((f) => f.fileId);
    const updateStatus = m.hasUpdate ? 'update_available' : 'up_to_date';

    let mod: TrackedModRecord;
    if (m.alreadyTrackedModId != null && db.getTrackedMod(m.alreadyTrackedModId)) {
      mod = db.updateTrackedMod(m.alreadyTrackedModId, {
        sourceSite: 'curseforge',
        sourceExternalId: String(m.cfModId),
        sourceUrl: m.websiteUrl || undefined,
        installedVersion: m.installedVersion,
        remoteVersion: m.remoteVersion,
        remoteUpdatedAt: m.remoteUpdatedAt,
        lastCheckedAt: now,
        updateStatus,
        directDownloadStatus: m.directDownloadStatus ?? 'unknown',
        lastError: null,
      });
      if (fileIds.length > 0) {
        db.assignFilesToTrackedMod(mod.id, fileIds);
        db.syncTrackedModDisabledFlag(mod.id);
      }
      mod = db.getTrackedMod(mod.id)!;
    } else {
      const created = db.createTrackedMod({
        name: m.name,
        author: m.author,
        installRelDir: m.installRelDir,
        ownershipMode: m.ownershipMode,
        sourceSite: 'curseforge',
        sourceUrl: m.websiteUrl,
        installedVersion: m.installedVersion,
        fileIds,
      });
      mod = db.updateTrackedMod(created.id, {
        sourceExternalId: String(m.cfModId),
        remoteVersion: m.remoteVersion,
        remoteUpdatedAt: m.remoteUpdatedAt,
        lastCheckedAt: now,
        updateStatus,
        directDownloadStatus: m.directDownloadStatus ?? 'unknown',
        lastError: null,
      });
    }
    saved.push(mod);
  }

  db.save();
  return saved;
}

/**
 * Download the latest file for a tracked CurseForge mod directly via the CurseForge Core API.
 * If the creator disabled third-party API distribution (downloadUrl === null), returns
 * `status: 'author_opt_out'` so the UI can cleanly open the mod page in the In-App Browser.
 */
export async function downloadCurseForgeLatestUpdate(
  db: AppDatabase,
  trackedModId: number,
  downloadsRoot: string,
  apiKey: string,
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<CurseForgeDirectDownloadResult> {
  const mod = db.getTrackedMod(trackedModId);
  if (!mod) throw new Error(`Tracked mod ${trackedModId} not found.`);
  if (mod.sourceSite !== 'curseforge') {
    throw new Error('Direct API downloads are only supported for CurseForge mods.');
  }

  const cleanKey = apiKey.trim();
  if (!cleanKey) {
    return {
      status: 'author_opt_out',
      trackedModId,
      reason: 'missing_api_key',
      websiteUrl: mod.sourceUrl,
      message: 'No CurseForge API key configured — opening in In-App Browser instead.',
    };
  }

  const headers = {
    Accept: 'application/json',
    'x-api-key': cleanKey,
  };

  // 1. Resolve CurseForge modId (either already stored or by URL slug)
  let cfMod: CfModDetailsDto | null = null;
  if (mod.sourceExternalId) {
    const r = await fetchImpl(`https://api.curseforge.com/v1/mods/${mod.sourceExternalId}`, {
      headers,
    });
    if (r.status === 401 || r.status === 403) {
      throw new Error(
        `CurseForge API rejected your API key (HTTP ${r.status}). Double-check x-api-key in Settings.`
      );
    }
    if (r.ok) {
      const json = (await r.json()) as { data?: CfModDetailsDto };
      cfMod = json.data ?? null;
    }
  }

  if (!cfMod && mod.sourceUrl) {
    const slug = extractCurseForgeSlug(mod.sourceUrl);
    if (slug) {
      const r = await fetchImpl(
        `https://api.curseforge.com/v1/mods/search?gameId=${SIMS4_CURSEFORGE_GAME_ID}&slug=${encodeURIComponent(slug)}`,
        { headers }
      );
      if (r.status === 401 || r.status === 403) {
        throw new Error(
          `CurseForge API rejected your API key (HTTP ${r.status}). Double-check x-api-key in Settings.`
        );
      }
      if (r.ok) {
        const json = (await r.json()) as { data?: CfModDetailsDto[] };
        cfMod = json.data?.[0] ?? null;
      }
    }
  }

  if (!cfMod) {
    return {
      status: 'author_opt_out',
      trackedModId,
      reason: 'mod_not_found',
      websiteUrl: mod.sourceUrl,
      message: 'Could not locate this mod via CurseForge API — opening in In-App Browser.',
    };
  }

  // Persist resolved external ID if missing
  if (!mod.sourceExternalId) {
    db.updateTrackedMod(mod.id, { sourceExternalId: String(cfMod.id) });
  }

  const websiteUrl =
    cfMod.links?.websiteUrl ||
    mod.sourceUrl ||
    (cfMod.slug ? `https://www.curseforge.com/sims4/mods/${cfMod.slug}` : '');

  // If the author explicitly turned off CurseForge 3rd-party distribution, persist & report clearly
  if (cfMod.allowModDistribution === false) {
    db.updateTrackedMod(mod.id, { directDownloadStatus: 'opt_out' });
    return {
      status: 'author_opt_out',
      trackedModId,
      reason: 'allow_mod_distribution_false',
      websiteUrl,
      message:
        `"${cfMod.name}" has 3rd-party API downloads disabled by its creator on CurseForge (your API key is fine) — opening in In-App Browser.`,
    };
  }

  // 2. Get newest file (fallback to /files endpoint if latestFiles is empty)
  let latestFile = pickNewestFile(cfMod.latestFiles);
  if (!latestFile) {
    const fr = await fetchImpl(
      `https://api.curseforge.com/v1/mods/${cfMod.id}/files?pageSize=10`,
      { headers }
    );
    if (fr.ok) {
      const json = (await fr.json()) as { data?: CfFileDto[] };
      latestFile = pickNewestFile(json.data);
    }
  }

  if (!latestFile) {
    return {
      status: 'author_opt_out',
      trackedModId,
      reason: 'no_download_url',
      websiteUrl,
      message: 'No downloadable files found via CurseForge API — opening in In-App Browser.',
    };
  }

  // 3. Resolve direct CDN downloadUrl (check latestFile.downloadUrl, then /download-url endpoint)
  let downloadUrl = latestFile.downloadUrl ?? null;
  if (!downloadUrl) {
    const dr = await fetchImpl(
      `https://api.curseforge.com/v1/mods/${cfMod.id}/files/${latestFile.id}/download-url`,
      { headers }
    );
    if (dr.ok) {
      const json = (await dr.json()) as { data?: string | null };
      downloadUrl = json.data ?? null;
    }
  }

  if (!downloadUrl) {
    db.updateTrackedMod(mod.id, { directDownloadStatus: 'opt_out' });
    return {
      status: 'author_opt_out',
      trackedModId,
      reason: 'no_download_url',
      fileName: latestFile.fileName,
      websiteUrl,
      message:
        `"${cfMod.name}" opted out of 3rd-party API downloads on CurseForge (your API key is fine) — opening in In-App Browser so clicking Download installs it automatically.`,
    };
  }

  db.updateTrackedMod(mod.id, { directDownloadStatus: 'allowed' });

  // 4. Stream / save archive to isolated UUID directory preserving exact original filename
  const rawName = latestFile.fileName || `curseforge-${cfMod.id}-${latestFile.id}.zip`;
  const safeName = rawName.replace(/[<>:"/\\|?*]+/g, '_');
  const itemDir = path.join(downloadsRoot, crypto.randomUUID());
  fs.mkdirSync(itemDir, { recursive: true });
  const savePath = path.join(itemDir, safeName);

  const fileResp = await fetchImpl(downloadUrl, { redirect: 'follow' });
  if (!fileResp.ok) {
    throw new Error(`Failed to download "${rawName}" from CurseForge CDN (HTTP ${fileResp.status}).`);
  }

  const arrBuf = await fileResp.arrayBuffer();
  fs.writeFileSync(savePath, Buffer.from(arrBuf));

  const version = pickVersionLabel(latestFile);

  return {
    status: 'downloaded',
    trackedModId,
    reason: 'downloaded',
    fileName: rawName,
    savePath,
    version,
    websiteUrl,
    message: `Downloaded "${rawName}" directly from CurseForge — review changes to apply.`,
  };
}

/**
 * Verify a CurseForge Core API key against GET /v1/games/78062 and (if tracked CurseForge mods
 * exist in the active vault) batch-check their `allowModDistribution` / `downloadUrl` flags
 * via POST /v1/mods so the user immediately sees which mods allow Direct API downloads.
 */
export async function testCurseForgeApiConnection(
  db: AppDatabase,
  apiKey: string,
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<CurseForgeApiTestResult> {
  const cleanKey = apiKey.trim();
  if (!cleanKey) {
    return {
      ok: false,
      statusCode: 0,
      trackedChecked: 0,
      directAllowedCount: 0,
      optOutCount: 0,
      sampleDirectAllowedNames: [],
      message: 'Enter a CurseForge Core API key (x-api-key) first.',
    };
  }

  const headers = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'x-api-key': cleanKey,
  };

  let gameResp: Response;
  try {
    gameResp = await fetchImpl(`https://api.curseforge.com/v1/games/${SIMS4_CURSEFORGE_GAME_ID}`, {
      headers: { Accept: 'application/json', 'x-api-key': cleanKey },
    });
  } catch (err) {
    return {
      ok: false,
      statusCode: 0,
      trackedChecked: 0,
      directAllowedCount: 0,
      optOutCount: 0,
      sampleDirectAllowedNames: [],
      message: `Network error contacting api.curseforge.com: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (gameResp.status === 401 || gameResp.status === 403) {
    return {
      ok: false,
      statusCode: gameResp.status,
      trackedChecked: 0,
      directAllowedCount: 0,
      optOutCount: 0,
      sampleDirectAllowedNames: [],
      message: `API key rejected by CurseForge (HTTP ${gameResp.status}). Double-check the full x-api-key string copied from console.curseforge.com (it starts with $2a$10$...).`,
    };
  }

  if (!gameResp.ok) {
    return {
      ok: false,
      statusCode: gameResp.status,
      trackedChecked: 0,
      directAllowedCount: 0,
      optOutCount: 0,
      sampleDirectAllowedNames: [],
      message: `CurseForge API returned HTTP ${gameResp.status} ${gameResp.statusText}.`,
    };
  }

  let gameName = 'The Sims 4';
  try {
    const gameJson = (await gameResp.json()) as { data?: { name?: string } };
    if (gameJson.data?.name) gameName = gameJson.data.name;
  } catch {
    // ignore JSON parse quirk
  }

  // Batch-inspect all tracked CurseForge mods in the active vault to refresh Direct vs Browser-Only flags
  const cfTracked = db
    .listTrackedMods()
    .filter((m) => m.sourceSite === 'curseforge' && m.sourceExternalId);

  const byExternalId = new Map<number, TrackedModRecord[]>();
  for (const m of cfTracked) {
    const numId = Number(m.sourceExternalId);
    if (!Number.isFinite(numId) || numId <= 0) continue;
    const arr = byExternalId.get(numId) ?? [];
    arr.push(m);
    byExternalId.set(numId, arr);
  }

  const ids = Array.from(byExternalId.keys());
  let trackedChecked = 0;
  let directAllowedCount = 0;
  let optOutCount = 0;
  let unavailableCount = 0;
  const sampleDirectAllowedNames: string[] = [];

  for (let i = 0; i < ids.length; i += MODS_BATCH_SIZE) {
    const batch = ids.slice(i, i + MODS_BATCH_SIZE);
    const resp = await fetchImpl('https://api.curseforge.com/v1/mods', {
      method: 'POST',
      headers,
      body: JSON.stringify({ modIds: batch }),
    });
    if (!resp.ok) continue;
    const json = (await resp.json()) as { data?: CfModDetailsDto[] };
    const returnedIds = new Set<number>();

    for (const dto of json.data ?? []) {
      returnedIds.add(dto.id);
      const mods = byExternalId.get(dto.id) ?? [];
      if (isUnavailableCurseForgeProject(dto, dto.latestFiles ?? [])) {
        for (const localMod of mods) {
          db.updateTrackedMod(localMod.id, {
            updateStatus: 'error',
            directDownloadStatus: 'opt_out',
            lastError:
              'Removed / unavailable on CurseForge (404 — may have been a deleted re-upload). Click Fix Match to link the real creator page or Unmatch.',
          });
          trackedChecked += 1;
          unavailableCount += 1;
        }
        continue;
      }

      const latestFile = pickNewestFile(dto.latestFiles);
      const status = resolveDirectDownloadStatus(dto, latestFile);
      for (const localMod of mods) {
        db.updateTrackedMod(localMod.id, { directDownloadStatus: status });
        trackedChecked += 1;
        if (status === 'allowed') {
          directAllowedCount += 1;
          if (sampleDirectAllowedNames.length < 5) {
            sampleDirectAllowedNames.push(localMod.name);
          }
        } else if (status === 'opt_out') {
          optOutCount += 1;
        }
      }
    }

    // Any ID omitted from POST /v1/mods was permanently deleted from CurseForge
    for (const requestedId of batch) {
      if (returnedIds.has(requestedId)) continue;
      const mods = byExternalId.get(requestedId) ?? [];
      for (const localMod of mods) {
        db.updateTrackedMod(localMod.id, {
          updateStatus: 'error',
          directDownloadStatus: 'opt_out',
          lastError:
            'Project no longer exists on CurseForge (404 — may have been a deleted re-upload). Click Fix Match to link the real creator page or Unmatch.',
        });
        trackedChecked += 1;
        unavailableCount += 1;
      }
    }
  }

  const removedNote =
    unavailableCount > 0 ? `, ${unavailableCount} removed/404 on CurseForge` : '';
  const summaryPart =
    trackedChecked > 0
      ? ` Checked ${trackedChecked} tracked CurseForge mod(s): ${directAllowedCount} allow Direct API downloads, ${optOutCount} are Browser-Only (creator opted out)${removedNote}.`
      : ' Your key is ready — run Match CurseForge in Tracked Updates to scan your Mods folder.';

  return {
    ok: true,
    statusCode: gameResp.status,
    gameName,
    trackedChecked,
    directAllowedCount,
    optOutCount,
    sampleDirectAllowedNames,
    message: `Connected to CurseForge API (${gameName})!${summaryPart}`,
  };
}

function mapModDtoToSearchItem(dto: CfModDetailsDto): CurseForgeSearchItem {
  const latestFile = pickNewestFile(dto.latestFiles);
  return {
    cfModId: dto.id,
    name: dto.name,
    author: dto.authors?.[0]?.name || 'Unknown',
    slug: dto.slug || '',
    websiteUrl:
      dto.links?.websiteUrl ||
      (dto.slug ? `https://www.curseforge.com/sims4/mods/${dto.slug}` : ''),
    summary: dto.summary || '',
    logoUrl: dto.logo?.thumbnailUrl || dto.logo?.url || null,
    latestVersion: pickVersionLabel(latestFile),
    latestUpdatedAt: latestFile?.fileDate ?? dto.dateModified ?? null,
    directDownloadStatus: resolveDirectDownloadStatus(dto, latestFile),
  };
}

/**
 * Search CurseForge's Sims 4 catalog by keyword, CurseForge URL, or numeric project ID
 * so users can fix wrong auto-matches or manually assign CurseForge mods.
 */
export async function searchCurseForgeMods(
  query: string,
  apiKey: string,
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<CurseForgeSearchItem[]> {
  const cleanKey = apiKey.trim();
  if (!cleanKey) {
    throw new Error(
      'Configure your CurseForge Core API key in Settings to search CurseForge directly.'
    );
  }

  const q = query.trim();
  if (!q) return [];

  const headers = {
    Accept: 'application/json',
    'x-api-key': cleanKey,
  };

  // 1. Direct numeric mod ID lookup (e.g. "710001")
  if (/^\d{4,10}$/.test(q)) {
    const r = await fetchImpl(`https://api.curseforge.com/v1/mods/${q}`, { headers });
    if (r.status === 401 || r.status === 403) {
      throw new Error(`CurseForge API rejected your API key (HTTP ${r.status}).`);
    }
    if (r.ok) {
      const json = (await r.json()) as { data?: CfModDetailsDto };
      if (json.data) return [mapModDtoToSearchItem(json.data)];
    }
  }

  // 2. Direct CurseForge URL lookup by slug
  if (/^https?:\/\/[^/]*curseforge\.com\//i.test(q)) {
    const slug = extractCurseForgeSlug(q);
    if (slug) {
      const r = await fetchImpl(
        `https://api.curseforge.com/v1/mods/search?gameId=${SIMS4_CURSEFORGE_GAME_ID}&slug=${encodeURIComponent(slug)}`,
        { headers }
      );
      if (r.status === 401 || r.status === 403) {
        throw new Error(`CurseForge API rejected your API key (HTTP ${r.status}).`);
      }
      if (r.ok) {
        const json = (await r.json()) as { data?: CfModDetailsDto[] };
        if (json.data && json.data.length > 0) {
          return json.data.map(mapModDtoToSearchItem);
        }
      }
    }
  }

  // 3. Keyword search sorted by popularity (sortField=2)
  const resp = await fetchImpl(
    `https://api.curseforge.com/v1/mods/search?gameId=${SIMS4_CURSEFORGE_GAME_ID}&searchFilter=${encodeURIComponent(q)}&sortField=2&sortOrder=desc&pageSize=12`,
    { headers }
  );
  if (resp.status === 401 || resp.status === 403) {
    throw new Error(`CurseForge API rejected your API key (HTTP ${resp.status}).`);
  }
  if (!resp.ok) {
    throw new Error(`CurseForge search failed (HTTP ${resp.status} ${resp.statusText}).`);
  }
  const json = (await resp.json()) as { data?: CfModDetailsDto[] };
  return (json.data ?? []).map(mapModDtoToSearchItem);
}

function normalizeCfHandle(raw: string): string {
  return raw.trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/**
 * Dedicated official-author CurseForge catalog lookup with full pagination (pageSize=50, up to 500 mods).
 * 1. If any tracked mod under this creator has a CurseForge external mod ID, reads the creator's exact
 *    numeric CurseForge `authorId` so even renamed display names ("Deaderpool" vs "deaderpool_mccc")
 *    return 100% official uploads with zero third-party translations.
 * 2. Otherwise searches with pageSize=50, strictly matches official author handles, resolves `authorId`,
 *    and paginates all their official releases — NEVER falling back to unrelated third-party translators!
 */
export async function searchCurseForgeModsByAuthor(
  input: {
    authorName: string;
    knownCfModIds?: string[];
  },
  apiKey: string,
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<CurseForgeAuthorSearchResult> {
  const cleanKey = apiKey.trim();
  if (!cleanKey) {
    throw new Error(
      'Configure your CurseForge Core API key in Settings to check CurseForge creator catalogs.'
    );
  }

  const headers = {
    Accept: 'application/json',
    'x-api-key': cleanKey,
  };

  let authorId: number | null = null;
  let matchedAuthorName: string | null = null;

  // Step 1: Resolve exact numeric authorId from any known CurseForge mod ID under this creator
  const cfIds = (input.knownCfModIds ?? []).filter((id) => /^\d{4,10}$/.test(id.trim()));
  for (const modId of cfIds.slice(0, 3)) {
    try {
      const r = await fetchImpl(`https://api.curseforge.com/v1/mods/${modId.trim()}`, { headers });
      if (r.status === 401 || r.status === 403) {
        throw new Error(`CurseForge API rejected your API key (HTTP ${r.status}).`);
      }
      if (!r.ok) continue;
      const json = (await r.json()) as {
        data?: CfModDetailsDto & { authors?: Array<{ id?: number; name?: string }> };
      };
      const firstAuthor = json.data?.authors?.[0];
      if (firstAuthor?.id && Number.isSafeInteger(firstAuthor.id)) {
        authorId = firstAuthor.id;
        matchedAuthorName = firstAuthor.name?.trim() || null;
        break;
      }
    } catch (err) {
      if (err instanceof Error && /rejected your API key/i.test(err.message)) throw err;
    }
  }

  // Step 2: If no known CF mod ID, search with pageSize=50 and find a STRICT official author match
  const targetHandle = normalizeCfHandle(input.authorName);
  const strictFallbackMatches: CfModDetailsDto[] = [];
  if (authorId === null && targetHandle.length >= 2) {
    const resp = await fetchImpl(
      `https://api.curseforge.com/v1/mods/search?gameId=${SIMS4_CURSEFORGE_GAME_ID}&searchFilter=${encodeURIComponent(input.authorName.trim())}&sortField=2&sortOrder=desc&pageSize=50`,
      { headers }
    );
    if (resp.status === 401 || resp.status === 403) {
      throw new Error(`CurseForge API rejected your API key (HTTP ${resp.status}).`);
    }
    if (!resp.ok) {
      throw new Error(`CurseForge search failed (HTTP ${resp.status} ${resp.statusText}).`);
    }
    const json = (await resp.json()) as {
      data?: Array<CfModDetailsDto & { authors?: Array<{ id?: number; name?: string }> }>;
    };
    for (const m of json.data ?? []) {
      const authors = m.authors ?? [];
      const exactAuthor = authors.find((a) => {
        const h = normalizeCfHandle(a.name || '');
        if (!h) return false;
        return (
          h === targetHandle ||
          (h.length >= 4 && targetHandle.length >= 4 && (h.startsWith(targetHandle) || targetHandle.startsWith(h)))
        );
      });
      if (exactAuthor) {
        strictFallbackMatches.push(m);
        if (authorId === null && exactAuthor.id && Number.isSafeInteger(exactAuthor.id)) {
          authorId = exactAuthor.id;
          matchedAuthorName = exactAuthor.name?.trim() || null;
        }
      }
    }
  }

  // Step 3: Paginate ALL official mods by this exact CurseForge authorId (50/page, up to 500)
  if (authorId !== null) {
    const allMods = new Map<number, CurseForgeSearchItem>();
    let totalCount = 0;
    const PAGE_SIZE = 50;
    const MAX_PAGES = 10;

    for (let page = 0; page < MAX_PAGES; page += 1) {
      const index = page * PAGE_SIZE;
      const resp = await fetchImpl(
        `https://api.curseforge.com/v1/mods/search?gameId=${SIMS4_CURSEFORGE_GAME_ID}&authorId=${authorId}&sortField=2&sortOrder=desc&pageSize=${PAGE_SIZE}&index=${index}`,
        { headers }
      );
      if (!resp.ok) break;
      const json = (await resp.json()) as {
        data?: CfModDetailsDto[];
        pagination?: { totalCount?: number; resultCount?: number };
      };
      const batch = json.data ?? [];
      if (typeof json.pagination?.totalCount === 'number') {
        totalCount = json.pagination.totalCount;
      }
      for (const m of batch) {
        allMods.set(m.id, mapModDtoToSearchItem(m));
      }
      if (batch.length < PAGE_SIZE || (totalCount > 0 && allMods.size >= totalCount)) {
        break;
      }
    }

    const items = [...allMods.values()];
    return {
      authorId,
      matchedAuthorName,
      totalCount: Math.max(totalCount, items.length),
      items,
    };
  }

  // Strictly return ONLY author-matched items (never dump unrelated third-party translators!)
  const items = strictFallbackMatches.map(mapModDtoToSearchItem);
  return {
    authorId: null,
    matchedAuthorName,
    totalCount: items.length,
    items,
  };
}

/**
 * Parse CurseForge's "Install with App" custom protocol URI:
 *   curseforge://install?addonId=710001&fileId=5099
 *   curseforge://install/?addonId=710001
 *   cf://install?addonId=710001&fileId=5099
 */
export function parseCurseForgeInstallUrl(
  rawUrl: string
): { addonId: number; fileId: number | null } | null {
  const trimmed = rawUrl.trim();
  if (!/^(?:curseforge|cf):\/\//i.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    const addonStr =
      parsed.searchParams.get('addonId') ??
      parsed.searchParams.get('modId') ??
      parsed.searchParams.get('projectId');
    if (!addonStr || !/^\d+$/.test(addonStr)) return null;
    const addonId = Number(addonStr);
    if (!Number.isSafeInteger(addonId) || addonId <= 0) return null;

    const fileStr = parsed.searchParams.get('fileId');
    const fileId =
      fileStr && /^\d+$/.test(fileStr) && Number(fileStr) > 0 ? Number(fileStr) : null;

    return { addonId, fileId };
  } catch {
    return null;
  }
}

/**
 * Build the official CurseForge web download URL for a mod/file when a creator opted out
 * of 3rd-party API downloads or when the user hasn't configured an API key.
 */
export function buildCurseForgeWebDownloadUrl(
  websiteUrl: string | null | undefined,
  fileId: number | null,
  fallbackPageUrl?: string
): string | null {
  let base = (websiteUrl || '').trim();
  if (!base && fallbackPageUrl && /curseforge\.com\/sims4\//i.test(fallbackPageUrl)) {
    try {
      const u = new URL(fallbackPageUrl);
      const parts = u.pathname.split('/').filter(Boolean);
      const simsIdx = parts.findIndex((p) => p.toLowerCase() === 'sims4');
      if (simsIdx !== -1 && parts[simsIdx + 1] && parts[simsIdx + 2]) {
        base = `${u.origin}/sims4/${parts[simsIdx + 1]}/${parts[simsIdx + 2]}`;
      }
    } catch {
      // ignore
    }
  }
  if (!base) return null;
  const cleanBase = base.replace(/\/+$/, '');
  return fileId ? `${cleanBase}/download/${fileId}` : `${cleanBase}/download`;
}

export interface CurseForgeProtocolInstallResult {
  status: 'downloaded' | 'open_web_download' | 'error';
  addonId: number;
  fileId: number | null;
  matchedTrackedModId: number | null;
  modName?: string;
  author?: string;
  version?: string | null;
  updatedAt?: string | null;
  websiteUrl?: string;
  webDownloadUrl?: string | null;
  fileName?: string;
  savePath?: string;
  message: string;
}

/**
 * Handle an intercepted `curseforge://install?addonId=...&fileId=...` click from the In-App
 * Browser using the official CurseForge Core API. Respects creator opt-outs 100% by falling
 * back cleanly to the official CurseForge web download page when `allowModDistribution === false`
 * or `downloadUrl` is unavailable.
 */
export async function downloadCurseForgeByProtocolIds(
  db: AppDatabase,
  downloadsRoot: string,
  apiKey: string,
  addonId: number,
  fileId: number | null,
  sourcePageUrl?: string,
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<CurseForgeProtocolInstallResult> {
  const existingTracked = db.listTrackedMods().find((m) => {
    if (m.sourceSite !== 'curseforge') return false;
    if (m.sourceExternalId === String(addonId)) return true;
    if (
      sourcePageUrl &&
      m.sourceUrl &&
      canonicalSourceUrlKey(m.sourceUrl) === canonicalSourceUrlKey(sourcePageUrl)
    ) {
      return true;
    }
    return false;
  });
  const matchedTrackedModId = existingTracked?.id ?? null;

  const cleanKey = apiKey.trim();
  if (!cleanKey) {
    const webDownloadUrl = buildCurseForgeWebDownloadUrl(
      existingTracked?.sourceUrl,
      fileId,
      sourcePageUrl
    );
    return {
      status: 'open_web_download',
      addonId,
      fileId,
      matchedTrackedModId,
      webDownloadUrl,
      message:
        'Intercepted CurseForge "Install" — add a free CurseForge API key in Settings for 1-click direct installs (opening CurseForge web download page instead).',
    };
  }

  const headers = {
    Accept: 'application/json',
    'x-api-key': cleanKey,
  };

  const modResp = await fetchImpl(`https://api.curseforge.com/v1/mods/${addonId}`, { headers });
  if (modResp.status === 401 || modResp.status === 403) {
    return {
      status: 'error',
      addonId,
      fileId,
      matchedTrackedModId,
      message: `CurseForge API rejected your API key (HTTP ${modResp.status}). Check Settings → CurseForge API Key.`,
    };
  }
  if (!modResp.ok) {
    const webDownloadUrl = buildCurseForgeWebDownloadUrl(
      existingTracked?.sourceUrl,
      fileId,
      sourcePageUrl
    );
    return {
      status: 'open_web_download',
      addonId,
      fileId,
      matchedTrackedModId,
      webDownloadUrl,
      message: `Could not fetch mod #${addonId} via CurseForge API (HTTP ${modResp.status}) — opening web download instead.`,
    };
  }

  const modJson = (await modResp.json()) as { data?: CfModDetailsDto };
  const cfMod = modJson.data;
  if (!cfMod) {
    return {
      status: 'error',
      addonId,
      fileId,
      matchedTrackedModId,
      message: `CurseForge mod #${addonId} was not found.`,
    };
  }

  if (cfMod.gameId && cfMod.gameId !== SIMS4_CURSEFORGE_GAME_ID) {
    return {
      status: 'error',
      addonId,
      fileId,
      matchedTrackedModId,
      modName: cfMod.name,
      message: `"${cfMod.name}" is not a Sims 4 mod (CurseForge gameId ${cfMod.gameId}) — skipped to protect your Mods folder.`,
    };
  }

  const websiteUrl =
    cfMod.links?.websiteUrl ||
    existingTracked?.sourceUrl ||
    (cfMod.slug ? `https://www.curseforge.com/sims4/mods/${cfMod.slug}` : '');
  const author = cfMod.authors?.[0]?.name ?? '';

  if (cfMod.allowModDistribution === false) {
    if (matchedTrackedModId != null) {
      db.updateTrackedMod(matchedTrackedModId, { directDownloadStatus: 'opt_out' });
    }
    return {
      status: 'open_web_download',
      addonId,
      fileId,
      matchedTrackedModId,
      modName: cfMod.name,
      author,
      websiteUrl,
      webDownloadUrl: buildCurseForgeWebDownloadUrl(websiteUrl, fileId, sourcePageUrl),
      message: `"${cfMod.name}" has 3rd-party API downloads disabled by its creator — opening the official CurseForge web download page instead.`,
    };
  }

  let targetFile: CfFileDto | null = null;
  if (fileId) {
    targetFile = (cfMod.latestFiles ?? []).find((f) => f.id === fileId) ?? null;
    if (!targetFile) {
      const fr = await fetchImpl(
        `https://api.curseforge.com/v1/mods/${addonId}/files/${fileId}`,
        { headers }
      );
      if (fr.ok) {
        const fJson = (await fr.json()) as { data?: CfFileDto };
        targetFile = fJson.data ?? null;
      }
    }
  } else {
    targetFile = pickNewestFile(cfMod.latestFiles) ?? null;
    if (!targetFile) {
      const fr = await fetchImpl(
        `https://api.curseforge.com/v1/mods/${addonId}/files?pageSize=10`,
        { headers }
      );
      if (fr.ok) {
        const fJson = (await fr.json()) as { data?: CfFileDto[] };
        targetFile = pickNewestFile(fJson.data) ?? null;
      }
    }
  }

  if (!targetFile) {
    return {
      status: 'open_web_download',
      addonId,
      fileId,
      matchedTrackedModId,
      modName: cfMod.name,
      author,
      websiteUrl,
      webDownloadUrl: buildCurseForgeWebDownloadUrl(websiteUrl, fileId, sourcePageUrl),
      message: `No downloadable file found via CurseForge API for "${cfMod.name}" — opening web download instead.`,
    };
  }

  let downloadUrl = targetFile.downloadUrl ?? null;
  if (!downloadUrl) {
    const dr = await fetchImpl(
      `https://api.curseforge.com/v1/mods/${addonId}/files/${targetFile.id}/download-url`,
      { headers }
    );
    if (dr.ok) {
      const dJson = (await dr.json()) as { data?: string | null };
      downloadUrl = dJson.data ?? null;
    }
  }

  if (!downloadUrl) {
    if (matchedTrackedModId != null) {
      db.updateTrackedMod(matchedTrackedModId, { directDownloadStatus: 'opt_out' });
    }
    return {
      status: 'open_web_download',
      addonId,
      fileId: targetFile.id,
      matchedTrackedModId,
      modName: cfMod.name,
      author,
      websiteUrl,
      webDownloadUrl: buildCurseForgeWebDownloadUrl(websiteUrl, targetFile.id, sourcePageUrl),
      message: `"${cfMod.name}" opted out of 3rd-party API downloads — opening the official CurseForge web download page instead.`,
    };
  }

  if (matchedTrackedModId != null) {
    db.updateTrackedMod(matchedTrackedModId, { directDownloadStatus: 'allowed' });
  }

  const rawName = targetFile.fileName || `curseforge-${addonId}-${targetFile.id}.zip`;
  const safeName = rawName.replace(/[<>:"/\\|?*]+/g, '_');
  const itemDir = path.join(downloadsRoot, crypto.randomUUID());
  fs.mkdirSync(itemDir, { recursive: true });
  const savePath = path.join(itemDir, safeName);

  const fileResp = await fetchImpl(downloadUrl, { redirect: 'follow' });
  if (!fileResp.ok) {
    return {
      status: 'error',
      addonId,
      fileId: targetFile.id,
      matchedTrackedModId,
      modName: cfMod.name,
      message: `Failed to download "${rawName}" from CurseForge CDN (HTTP ${fileResp.status}).`,
    };
  }

  const arrBuf = await fileResp.arrayBuffer();
  fs.writeFileSync(savePath, Buffer.from(arrBuf));

  return {
    status: 'downloaded',
    addonId,
    fileId: targetFile.id,
    matchedTrackedModId,
    modName: cfMod.name,
    author,
    version: pickVersionLabel(targetFile),
    updatedAt: targetFile.fileDate ?? cfMod.dateModified ?? null,
    websiteUrl,
    fileName: rawName,
    savePath,
    message: `Intercepted CurseForge "Install" for "${cfMod.name}" — review changes to apply!`,
  };
}
