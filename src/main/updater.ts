import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  ApplyUpdateInput,
  InArchiveConflictGroup,
  MatchReason,
  ModFileRecord,
  OwnershipMode,
  StagedCompanionFile,
  TrackedModRecord,
  UpdateDiffItem,
  UpdateDiffSummary,
  UpdateHistoryRecord,
  UpdatePreview,
} from '../shared/types';
import {
  computeSubfolderDepth,
  extractMeaningfulTokens,
  extractVersionFromText,
  parseArchiveNaming,
  setOffSuffix,
  stripOffSuffix,
  toPosixRelPath,
} from '../shared/normalize';
import { communityDb } from './community-db';
import { evaluateArchiveCompatibilityWarnings } from './compatibility';
import type { AppDatabase } from './db';
import { extractDbpfFingerprint } from './dbpf';
import { extractModArchive } from './archive';
import { parseResourceCfgDepth, scanModsDirectory } from './scanner';

interface BackupManifest {
  trackedModId: number;
  previousVersion: string | null;
  appliedVersion: string | null;
  appliedAt: string;
  /** Old files backed up (relPath inside Mods/ -> relPath inside backupDir/files/) */
  backedUpFiles: Array<{ originalRelPath: string; backupRelPath: string }>;
  /** New files written to Mods/ during the update */
  writtenRelPaths: string[];
  /** Optional companion files (.cfg / Tray) backed up before overwrite/merge */
  backedUpCompanions?: Array<{ targetAbsPath: string; backupRelPath: string }>;
  /** Optional newly created companion files (.cfg / Tray) to remove on rollback */
  createdCompanions?: string[];
}

function tryParseJsonFile(filePath: string): unknown | null {
  try {
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '').trim();
    if (!raw || (!raw.startsWith('{') && !raw.startsWith('['))) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function mergeJsonConfigSafe(existing: unknown, incoming: unknown): unknown {
  if (Array.isArray(existing) && Array.isArray(incoming)) {
    const seen = new Set(existing.map((item) => JSON.stringify(item)));
    const merged = [...existing];
    for (const item of incoming) {
      const key = JSON.stringify(item);
      if (!seen.has(key)) {
        seen.add(key);
        merged.push(item);
      }
    }
    return merged;
  }
  if (
    existing &&
    incoming &&
    typeof existing === 'object' &&
    typeof incoming === 'object' &&
    !Array.isArray(existing) &&
    !Array.isArray(incoming)
  ) {
    const out: Record<string, unknown> = { ...(existing as Record<string, unknown>) };
    for (const [k, v] of Object.entries(incoming as Record<string, unknown>)) {
      if (k in out) {
        out[k] = mergeJsonConfigSafe(out[k], v);
      } else {
        out[k] = v;
      }
    }
    return out;
  }
  return incoming;
}

interface PendingPreview {
  preview: UpdatePreview;
  createdAt: number;
  oldFilesSnapshot: Array<{
    relPath: string;
    activeRelPath: string;
    canonicalName: string;
    fileType: 'package' | 'ts4script';
    isDisabled: boolean;
    sizeBytes: number;
    dbpfFingerprint: string[];
  }>;
}

export class UpdateEngine {
  private previews = new Map<string, PendingPreview>();

  constructor(private db: AppDatabase) {}

  /**
   * Prepare an UpdatePreview from an archive or single mod file without modifying Mods/.
   * Crucially, this re-reads the live on-disk .packageOFF / .ts4scriptOFF state right now
   * so any external toggles (File Explorer or other tools) are respected.
   */
  async preparePreview(
    modsDir: string,
    archivePath: string,
    trackedModId: number | null,
    overrideTargetRelDir?: string
  ): Promise<UpdatePreview> {
    if (!fs.existsSync(archivePath)) {
      throw new Error(`Archive does not exist: ${archivePath}`);
    }

    // Re-scan Mods/ first so DB reflects live on-disk *OFF states
    scanModsDirectory(this.db, modsDir);

    const settings = this.db.getSettings();
    const depthRules = parseResourceCfgDepth(modsDir);
    const trackedMod = trackedModId != null ? this.db.getTrackedMod(trackedModId) : null;

    const previewId = crypto.randomUUID();
    const stagingDir = path.join(os.tmpdir(), 'plumbob-vault-staging', previewId);
    const extracted = await extractModArchive(
      archivePath,
      stagingDir,
      settings.autoFlattenArchives
    );

    const archiveFileName = path.basename(archivePath);
    const archiveNaming = parseArchiveNaming(archiveFileName);
    const detectedVersion = archiveNaming.detectedVersion ?? extractVersionFromText(archiveFileName);
    const warnings: string[] = [];

    if (extracted.files.length === 0) {
      warnings.push('No .package or .ts4script files were found inside this archive.');
    }

    const defaultNewFolder = archiveNaming.defaultFolderName;

    const targetRelDir = toPosixRelPath(
      overrideTargetRelDir ?? trackedMod?.installRelDir ?? defaultNewFolder
    );
    const ownershipMode: OwnershipMode = trackedMod?.ownershipMode ?? 'folder';

    // Snapshot existing files owned by this tracked mod (live on-disk state)
    const oldFiles: ModFileRecord[] = trackedMod
      ? this.db.listFilesForTrackedMod(trackedMod.id)
      : [];

    const oldFilesSnapshot = oldFiles.map((f) => {
      let fp = f.dbpfFingerprint;
      if (f.fileType === 'package' && fp.length === 0) {
        fp = extractDbpfFingerprint(path.join(modsDir, f.relPath));
        if (fp.length > 0) {
          this.db.updateFileHashAndFingerprint(f.id, f.sha256, fp);
        }
      }
      return {
        relPath: f.relPath,
        activeRelPath: f.activeRelPath,
        canonicalName: f.canonicalName,
        fileType: f.fileType,
        isDisabled: f.isDisabled,
        sizeBytes: f.sizeBytes,
        dbpfFingerprint: fp,
      };
    });

    const matchedOldIndices = new Set<number>();
    const items: UpdateDiffItem[] = [];
    const wholeModDisabled = trackedMod ? trackedMod.isDisabled && oldFilesSnapshot.length > 0 : false;

    const stagedPrepared = extracted.files.map((staged) => {
      const stagedActiveRel = stripOffSuffix(staged.relPathInArchive);
      const targetActiveRelPath = toPosixRelPath(
        targetRelDir ? `${targetRelDir}/${stagedActiveRel}` : stagedActiveRel
      );
      const depth = computeSubfolderDepth(targetActiveRelPath);
      const maxDepth =
        staged.fileType === 'ts4script' ? depthRules.maxScriptDepth : depthRules.maxPackageDepth;
      const depthWarning = depth > maxDepth;
      return {
        id: crypto.randomUUID(),
        staged,
        targetActiveRelPath,
        depth,
        depthWarning,
        dbpfFingerprint: null as string[] | null,
        matchedOldIdx: -1,
        matchReason: undefined as MatchReason | undefined,
      };
    });

    const getStagedFp = (entry: (typeof stagedPrepared)[number]): string[] => {
      if (entry.staged.fileType !== 'package') return [];
      if (entry.dbpfFingerprint === null) {
        entry.dbpfFingerprint = extractDbpfFingerprint(entry.staged.stagedAbsPath);
      }
      return entry.dbpfFingerprint;
    };

    const filenameTokenSimilarity = (nameA: string, nameB: string): number => {
      const normalizeToks = (name: string): Set<string> => {
        const out = new Set<string>();
        for (const t of extractMeaningfulTokens(name)) {
          // Strip trailing revision digits (e.g. "traits2" -> "traits", "mesh3" -> "mesh")
          const stripped = t.replace(/\d+$/, '');
          out.add(stripped.length >= 3 ? stripped : t);
        }
        return out;
      };
      const tokA = normalizeToks(nameA);
      const tokB = normalizeToks(nameB);
      if (tokA.size === 0 || tokB.size === 0) return 0;
      let common = 0;
      for (const t of tokA) {
        if (tokB.has(t)) common += 1;
      }
      const union = new Set([...tokA, ...tokB]).size;
      return union > 0 ? common / union : 0;
    };

    // Global Multi-Pass 3-Tier Matcher:
    // Pass 1 (Tier 1): Exact relative path across ALL incoming files first
    for (const entry of stagedPrepared) {
      const idx = oldFilesSnapshot.findIndex(
        (old, i) =>
          !matchedOldIndices.has(i) &&
          old.activeRelPath.toLowerCase() === entry.targetActiveRelPath.toLowerCase()
      );
      if (idx !== -1) {
        matchedOldIndices.add(idx);
        entry.matchedOldIdx = idx;
        entry.matchReason = 'exact_path';
      }
    }

    // Pass 2 (Tier 2): Normalized canonical filename across remaining files
    for (const entry of stagedPrepared) {
      if (entry.matchedOldIdx !== -1) continue;
      const idx = oldFilesSnapshot.findIndex(
        (old, i) =>
          !matchedOldIndices.has(i) &&
          old.fileType === entry.staged.fileType &&
          old.canonicalName === entry.staged.canonicalName
      );
      if (idx !== -1) {
        matchedOldIndices.add(idx);
        entry.matchedOldIdx = idx;
        entry.matchReason = 'canonical_name';
      }
    }

    // Pass 3 (Tier 3): Global DBPF TGI resource fingerprint overlap + filename similarity tie-breaker
    // (Prevents alphabetically earlier flavor variants like ExclusiveTraits from stealing InclusiveTraits' match)
    const dbpfCandidates: Array<{
      stagedIdx: number;
      oldIdx: number;
      score: number;
    }> = [];
    for (let sIdx = 0; sIdx < stagedPrepared.length; sIdx++) {
      const entry = stagedPrepared[sIdx];
      if (entry.matchedOldIdx !== -1 || entry.staged.fileType !== 'package') continue;
      const stagedFp = getStagedFp(entry);
      if (stagedFp.length === 0) continue;
      const stagedSet = new Set(stagedFp);

      for (let oIdx = 0; oIdx < oldFilesSnapshot.length; oIdx++) {
        if (matchedOldIndices.has(oIdx)) continue;
        const old = oldFilesSnapshot[oIdx];
        if (old.fileType !== 'package' || old.dbpfFingerprint.length === 0) continue;
        let overlap = 0;
        for (const key of old.dbpfFingerprint) {
          if (stagedSet.has(key)) overlap += 1;
        }
        const denom = Math.min(stagedFp.length, old.dbpfFingerprint.length);
        const ratio = denom > 0 ? overlap / denom : 0;
        if (overlap >= 1 && ratio >= 0.5) {
          const nameSim = filenameTokenSimilarity(
            entry.staged.fileName,
            path.basename(old.activeRelPath)
          );
          dbpfCandidates.push({
            stagedIdx: sIdx,
            oldIdx: oIdx,
            score: ratio * 100 + nameSim * 45,
          });
        }
      }
    }
    dbpfCandidates.sort((a, b) => b.score - a.score);
    const assignedStaged = new Set<number>();
    for (const cand of dbpfCandidates) {
      if (assignedStaged.has(cand.stagedIdx) || matchedOldIndices.has(cand.oldIdx)) continue;
      assignedStaged.add(cand.stagedIdx);
      matchedOldIndices.add(cand.oldIdx);
      stagedPrepared[cand.stagedIdx].matchedOldIdx = cand.oldIdx;
      stagedPrepared[cand.stagedIdx].matchReason = 'dbpf_fingerprint';
    }

    for (const entry of stagedPrepared) {
      let willBeDisabled = false;
      let action: UpdateDiffItem['action'] = 'add';
      let matchedFromRelPath: string | undefined;
      let matchReason = entry.matchReason;

      if (entry.matchedOldIdx !== -1) {
        const old = oldFilesSnapshot[entry.matchedOldIdx];
        matchedFromRelPath = old.relPath;
        if (old.isDisabled || wholeModDisabled) {
          willBeDisabled = true;
          action = 'keep_disabled';
        } else {
          willBeDisabled = false;
          action = 'replace';
        }
      } else {
        // Brand-new file introduced in this update
        action = 'add';
        if (wholeModDisabled) {
          willBeDisabled = true;
          matchReason = 'mod_disabled';
        } else if (entry.staged.isDisabledInArchive) {
          willBeDisabled = true;
        }
      }

      const finalRelPath = setOffSuffix(entry.targetActiveRelPath, willBeDisabled);
      items.push({
        id: entry.id,
        action,
        stagedAbsPath: entry.staged.stagedAbsPath,
        targetActiveRelPath: entry.targetActiveRelPath,
        finalRelPath,
        fileType: entry.staged.fileType,
        willBeDisabled,
        matchedFromRelPath,
        matchReason,
        depth: entry.depth,
        depthWarning: entry.depthWarning,
        sizeBytes: entry.staged.sizeBytes,
      });
    }

    // Detect mutually exclusive flavor variants inside the SAME archive (2+ incoming .package
    // files sharing >= 50% DBPF TGI resources, e.g. ExclusiveTraits vs InclusiveTraits)
    const inArchiveConflicts: InArchiveConflictGroup[] = [];
    const pkgEntries = stagedPrepared.filter((e) => e.staged.fileType === 'package');
    if (pkgEntries.length >= 2 && pkgEntries.length <= 60) {
      const parent = pkgEntries.map((_, i) => i);
      const findRoot = (i: number): number => {
        while (parent[i] !== i) {
          parent[i] = parent[parent[i]];
          i = parent[i];
        }
        return i;
      };
      const union = (a: number, b: number) => {
        const ra = findRoot(a);
        const rb = findRoot(b);
        if (ra !== rb) parent[rb] = ra;
      };

      const fpSets = pkgEntries.map((e) => new Set(getStagedFp(e)));
      const pairOverlap = new Map<string, number>();

      for (let i = 0; i < pkgEntries.length; i++) {
        if (fpSets[i].size === 0) continue;
        for (let j = i + 1; j < pkgEntries.length; j++) {
          if (fpSets[j].size === 0) continue;
          let overlap = 0;
          const [smaller, larger] =
            fpSets[i].size <= fpSets[j].size ? [fpSets[i], fpSets[j]] : [fpSets[j], fpSets[i]];
          for (const key of smaller) {
            if (larger.has(key)) overlap += 1;
          }
          const ratio = smaller.size > 0 ? overlap / smaller.size : 0;
          if (overlap >= 1 && ratio >= 0.5) {
            union(i, j);
            pairOverlap.set(`${i}:${j}`, overlap);
          }
        }
      }

      const groups = new Map<number, number[]>();
      for (let i = 0; i < pkgEntries.length; i++) {
        const r = findRoot(i);
        const arr = groups.get(r) ?? [];
        arr.push(i);
        groups.set(r, arr);
      }

      for (const indices of groups.values()) {
        if (indices.length < 2) continue;
        let maxShared = 0;
        for (let a = 0; a < indices.length; a++) {
          for (let b = a + 1; b < indices.length; b++) {
            const ov = pairOverlap.get(`${indices[a]}:${indices[b]}`) ?? 0;
            if (ov > maxShared) maxShared = ov;
          }
        }
        inArchiveConflicts.push({
          itemIds: indices.map((i) => pkgEntries[i].id),
          fileNames: indices.map((i) => pkgEntries[i].staged.fileName),
          sharedResourceCount: maxShared,
        });
      }
    }

    // Any old file belonging to this tracked mod not matched by an incoming file will be cleanly removed
    for (let i = 0; i < oldFilesSnapshot.length; i++) {
      if (matchedOldIndices.has(i)) continue;
      const old = oldFilesSnapshot[i];
      items.push({
        id: crypto.randomUUID(),
        action: 'remove',
        targetActiveRelPath: old.activeRelPath,
        finalRelPath: old.relPath,
        fileType: old.fileType,
        willBeDisabled: old.isDisabled,
        matchedFromRelPath: old.relPath,
        depth: computeSubfolderDepth(old.relPath),
        depthWarning: false,
        sizeBytes: old.sizeBytes,
      });
    }

    const depthWarnings = items.filter((i) => i.depthWarning && i.action !== 'remove').length;
    if (depthWarnings > 0) {
      warnings.push(
        `${depthWarnings} file(s) would exceed Sims 4's max subfolder depth (.ts4script max 1 subfolder deep). Adjust the target folder or flatten before applying.`
      );
    }

    // Build opt-in companion file descriptors (MCCC .cfg, mod configs, bundled Tray files)
    const allVaultFiles = this.db.listModFiles();
    const mcccScript = allVaultFiles.find((f) =>
      /^mc_cmd_center\.ts4script(off)?$/i.test(f.fileName)
    );
    const mcccFolderRel = mcccScript?.folderRelPath ?? '';
    const gameDataDir = settings.gameDataDir || path.dirname(modsDir);
    const trayDirAbs = path.join(gameDataDir, 'Tray');

    const companionFiles: StagedCompanionFile[] = extracted.companionFiles.map((cf) => {
      if (cf.kind === 'mccc_config') {
        const relInMods = toPosixRelPath(
          mcccFolderRel ? `${mcccFolderRel}/${cf.fileName}` : cf.fileName
        );
        const destAbs = path.join(modsDir, relInMods);
        const exists = fs.existsSync(destAbs);
        const canMerge =
          exists &&
          tryParseJsonFile(cf.stagedAbsPath) !== null &&
          tryParseJsonFile(destAbs) !== null;
        return {
          id: crypto.randomUUID(),
          fileName: cf.fileName,
          archiveRelPath: cf.archiveRelPath,
          stagedAbsPath: cf.stagedAbsPath,
          sizeBytes: cf.sizeBytes,
          kind: cf.kind,
          targetScope: 'mods',
          suggestedTargetRelPath: relInMods,
          suggestedTargetLabel: `Mods/${relInMods}`,
          targetExistsOnDisk: exists,
          existingTargetAbsPath: exists ? destAbs : null,
          canSafeJsonMerge: canMerge,
          note: mcccScript
            ? exists
              ? `Existing ${cf.fileName} detected in your MCCC folder — choose Safe Merge or inspect first to preserve your settings.`
              : `Detected MC Command Center in Mods/${mcccFolderRel || '(root)'}.`
            : 'MC Command Center not detected yet — copy into your MCCC folder once installed.',
        };
      }
      if (cf.kind === 'tray_file') {
        const destAbs = path.join(trayDirAbs, cf.fileName);
        const exists = fs.existsSync(destAbs);
        return {
          id: crypto.randomUUID(),
          fileName: cf.fileName,
          archiveRelPath: cf.archiveRelPath,
          stagedAbsPath: cf.stagedAbsPath,
          sizeBytes: cf.sizeBytes,
          kind: cf.kind,
          targetScope: 'tray',
          suggestedTargetRelPath: cf.fileName,
          suggestedTargetLabel: `Tray/${cf.fileName}`,
          targetExistsOnDisk: exists,
          existingTargetAbsPath: exists ? destAbs : null,
          note: 'Bundled Household / Lot / Room Tray file.',
        };
      }
      const relInMods = toPosixRelPath(
        targetRelDir ? `${targetRelDir}/${cf.fileName}` : cf.fileName
      );
      const destAbs = path.join(modsDir, relInMods);
      const exists = fs.existsSync(destAbs);
      const canMerge =
        exists &&
        tryParseJsonFile(cf.stagedAbsPath) !== null &&
        tryParseJsonFile(destAbs) !== null;
      return {
        id: crypto.randomUUID(),
        fileName: cf.fileName,
        archiveRelPath: cf.archiveRelPath,
        stagedAbsPath: cf.stagedAbsPath,
        sizeBytes: cf.sizeBytes,
        kind: cf.kind,
        targetScope: 'mods',
        suggestedTargetRelPath: relInMods,
        suggestedTargetLabel: `Mods/${relInMods}`,
        targetExistsOnDisk: exists,
        existingTargetAbsPath: exists ? destAbs : null,
        canSafeJsonMerge: canMerge,
        note: exists
          ? 'A config file with this name already exists — skipped by default so your preferences stay safe.'
          : 'Optional bundled mod configuration file (skipped by default).',
      };
    });

    // Check staged mod files against active vault compatibility / rig rules
    const compatibilityWarnings = evaluateArchiveCompatibilityWarnings(
      extracted.files.map((f) => f.fileName),
      allVaultFiles,
      communityDb.getCompatibilityRules()
    );

    const summary = computeSummary(items);
    const preview: UpdatePreview = {
      previewId,
      trackedModId: trackedMod?.id ?? null,
      modName: trackedMod?.name ?? archiveNaming.cleanTitle,
      author: trackedMod?.author ?? archiveNaming.bracketAuthor ?? '',
      targetRelDir,
      ownershipMode,
      archivePath,
      archiveFileName,
      stagingDir,
      detectedVersion,
      flattenedFrom: extracted.flattenedFrom,
      items,
      readmeFiles: extracted.readmeFiles.length > 0 ? extracted.readmeFiles : undefined,
      companionFiles: companionFiles.length > 0 ? companionFiles : undefined,
      compatibilityWarnings: compatibilityWarnings.length > 0 ? compatibilityWarnings : undefined,
      inArchiveConflicts: inArchiveConflicts.length > 0 ? inArchiveConflicts : undefined,
      warnings,
      summary,
    };

    this.previews.set(previewId, {
      preview,
      createdAt: Date.now(),
      oldFilesSnapshot,
    });

    return preview;
  }

  /**
   * Apply a previously prepared UpdatePreview atomically with pre-update rollback backup.
   */
  applyPreview(
    modsDir: string,
    input: ApplyUpdateInput
  ): { history: UpdateHistoryRecord; trackedMod: TrackedModRecord } {
    const pending = this.previews.get(input.previewId);
    if (!pending) {
      throw new Error('Update preview expired or not found. Please prepare the update again.');
    }

    const { preview, oldFilesSnapshot } = pending;
    const overrides = input.disabledOverrides ?? {};
    const excluded = new Set(input.excludedIds ?? []);

    const effectiveTargetDir = toPosixRelPath(input.targetRelDir ?? preview.targetRelDir);
    const dirChanged = effectiveTargetDir !== preview.targetRelDir;

    // Ensure or create TrackedMod record
    let trackedMod: TrackedModRecord;
    if (preview.trackedModId != null) {
      const existing = this.db.getTrackedMod(preview.trackedModId);
      if (!existing) throw new Error(`Tracked mod ${preview.trackedModId} no longer exists`);
      trackedMod = existing;
      if (dirChanged) {
        trackedMod = this.db.updateTrackedMod(trackedMod.id, {
          installRelDir: effectiveTargetDir,
        });
      }
    } else {
      trackedMod = this.db.createTrackedMod({
        name: (input.modName ?? preview.modName).trim() || 'Untitled Mod',
        author: (input.author ?? preview.author).trim(),
        installRelDir: effectiveTargetDir,
        ownershipMode: input.ownershipMode ?? preview.ownershipMode,
        sourceSite: input.sourceSite ?? 'generic',
        sourceUrl: input.sourceUrl ?? '',
        sourceExternalId: input.sourceExternalId ?? null,
        installedVersion: input.newVersion ?? preview.detectedVersion ?? null,
        dependencies: input.dependencies,
        directDownloadStatus:
          input.sourceSite === 'curseforge' && input.sourceExternalId ? 'allowed' : 'unknown',
      });
    }
    if (input.dependencies && input.dependencies.length > 0) {
      this.db.mergeTrackedModDependencies(trackedMod.id, input.dependencies);
    }

    const previousVersion = trackedMod.installedVersion;
    const appliedVersion =
      input.newVersion !== undefined
        ? input.newVersion
        : preview.detectedVersion ?? trackedMod.remoteVersion ?? trackedMod.installedVersion;

    // Create rollback backup directory
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupDir = path.join(modsDir, '.plumbob-vault-backup', `${stamp}-mod-${trackedMod.id}`);
    const backupFilesRoot = path.join(backupDir, 'files');
    fs.mkdirSync(backupFilesRoot, { recursive: true });

    const backedUpFiles: BackupManifest['backedUpFiles'] = [];
    const writtenRelPaths: string[] = [];
    const backedUpCompanions: NonNullable<BackupManifest['backedUpCompanions']> = [];
    const createdCompanions: string[] = [];
    const finalItems: UpdateDiffItem[] = [];

    // Old files the user explicitly chose to "Keep" on Remove Old rows must NOT be deleted!
    const keptRemovePaths = new Set<string>(
      preview.items
        .filter((it) => it.action === 'remove' && excluded.has(it.id))
        .map((it) => it.finalRelPath.toLowerCase())
    );

    try {
      // 1. Back up and remove old files owned by this tracked mod (respecting any explicitly kept files)
      for (const old of oldFilesSnapshot) {
        if (keptRemovePaths.has(old.relPath.toLowerCase())) continue;
        const oldAbs = path.join(modsDir, old.relPath);
        if (!fs.existsSync(oldAbs)) continue;
        const backupAbs = path.join(backupFilesRoot, old.relPath);
        fs.mkdirSync(path.dirname(backupAbs), { recursive: true });
        fs.copyFileSync(oldAbs, backupAbs);
        fs.unlinkSync(oldAbs);
        backedUpFiles.push({
          originalRelPath: old.relPath,
          backupRelPath: old.relPath,
        });
      }

      // 1b. Back up and remove any extra existing folder files explicitly marked for cleanup by the user
      const resolvedModsRoot = path.resolve(modsDir);
      for (const rawExtraRel of input.extraRemoveRelPaths ?? []) {
        const extraRel = toPosixRelPath(rawExtraRel);
        if (!extraRel) continue;
        const extraAbs = path.resolve(resolvedModsRoot, extraRel);
        if (!extraAbs.startsWith(resolvedModsRoot + path.sep)) continue;
        if (!fs.existsSync(extraAbs) || !fs.statSync(extraAbs).isFile()) continue;
        if (!backedUpFiles.some((b) => b.originalRelPath.toLowerCase() === extraRel.toLowerCase())) {
          const backupAbs = path.join(backupFilesRoot, extraRel);
          fs.mkdirSync(path.dirname(backupAbs), { recursive: true });
          fs.copyFileSync(extraAbs, backupAbs);
          backedUpFiles.push({
            originalRelPath: extraRel,
            backupRelPath: extraRel,
          });
        }
        const stat = fs.statSync(extraAbs);
        fs.unlinkSync(extraAbs);
        finalItems.push({
          id: crypto.randomUUID(),
          action: 'remove',
          targetActiveRelPath: stripOffSuffix(extraRel),
          finalRelPath: extraRel,
          fileType: extraRel.toLowerCase().includes('.ts4script') ? 'ts4script' : 'package',
          willBeDisabled: /OFF$/i.test(extraRel),
          matchedFromRelPath: extraRel,
          depth: computeSubfolderDepth(extraRel),
          depthWarning: false,
          sizeBytes: stat.size,
        });
      }

      // 2. Compute effective active paths (applying optional flattenDeepScripts for depth-exceeding .ts4script + paired .package files)
      const rules = parseResourceCfgDepth(modsDir);
      const resolvedActiveByItemId = new Map<string, string>();
      for (const item of preview.items) {
        if (item.action === 'remove' || excluded.has(item.id) || !item.stagedAbsPath) continue;
        let activeRelPath = item.targetActiveRelPath;
        if (dirChanged) {
          const suffix =
            preview.targetRelDir &&
            activeRelPath.toLowerCase().startsWith(`${preview.targetRelDir.toLowerCase()}/`)
              ? activeRelPath.slice(preview.targetRelDir.length + 1)
              : path.basename(activeRelPath);
          activeRelPath = toPosixRelPath(
            effectiveTargetDir ? `${effectiveTargetDir}/${suffix}` : suffix
          );
        }
        resolvedActiveByItemId.set(item.id, activeRelPath);
      }

      if (input.flattenDeepScripts) {
        const deepScriptSubdirs = new Set<string>();
        for (const item of preview.items) {
          const activeRel = resolvedActiveByItemId.get(item.id);
          if (!activeRel) continue;
          if (
            item.fileType === 'ts4script' &&
            computeSubfolderDepth(activeRel) > rules.maxScriptDepth
          ) {
            const sub = path.posix.dirname(activeRel);
            if (sub && sub !== '.') deepScriptSubdirs.add(sub.toLowerCase());
          }
        }
        if (deepScriptSubdirs.size > 0) {
          const flattenBase = effectiveTargetDir
            .split('/')
            .filter(Boolean)
            .slice(0, rules.maxScriptDepth)
            .join('/');
          const occupied = new Set(
            Array.from(resolvedActiveByItemId.values()).map((p) => p.toLowerCase())
          );
          for (const item of preview.items) {
            const activeRel = resolvedActiveByItemId.get(item.id);
            if (!activeRel) continue;
            const sub = path.posix.dirname(activeRel);
            if (!sub || sub === '.' || !deepScriptSubdirs.has(sub.toLowerCase())) continue;
            const flatRel = toPosixRelPath(
              flattenBase ? `${flattenBase}/${path.posix.basename(activeRel)}` : path.posix.basename(activeRel)
            );
            if (flatRel.toLowerCase() !== activeRel.toLowerCase() && !occupied.has(flatRel.toLowerCase())) {
              occupied.delete(activeRel.toLowerCase());
              occupied.add(flatRel.toLowerCase());
              resolvedActiveByItemId.set(item.id, flatRel);
            }
          }
        }
      }

      // 2b. Copy incoming files with disabled states preserved / applied
      for (const item of preview.items) {
        if (item.action === 'remove') {
          if (!excluded.has(item.id)) {
            finalItems.push(item);
          }
          continue;
        }
        if (excluded.has(item.id) || !item.stagedAbsPath) continue;

        const activeRelPath = resolvedActiveByItemId.get(item.id) ?? item.targetActiveRelPath;

        // Preserve existing on-disk *OFF disabled state even when replacing an untracked file
        const existingOffAtDest = fs.existsSync(
          path.join(modsDir, setOffSuffix(activeRelPath, true))
        );
        const willBeDisabled =
          overrides[item.id] !== undefined
            ? overrides[item.id]
            : item.action === 'add' && existingOffAtDest
              ? true
              : item.willBeDisabled;

        const finalRelPath = setOffSuffix(activeRelPath, willBeDisabled);
        const destAbs = path.join(modsDir, finalRelPath);

        // Back up any pre-existing untracked file already sitting at destAbs before overwriting
        let replacedExistingOnDisk = false;
        if (
          fs.existsSync(destAbs) &&
          !backedUpFiles.some((b) => b.originalRelPath.toLowerCase() === finalRelPath.toLowerCase())
        ) {
          const backupAbs = path.join(backupFilesRoot, finalRelPath);
          fs.mkdirSync(path.dirname(backupAbs), { recursive: true });
          fs.copyFileSync(destAbs, backupAbs);
          backedUpFiles.push({
            originalRelPath: finalRelPath,
            backupRelPath: finalRelPath,
          });
          replacedExistingOnDisk = true;
        }

        // Also remove any pre-existing opposite-state file at the exact same destination to avoid duplicates
        const oppositeRel = setOffSuffix(activeRelPath, !willBeDisabled);
        const oppositeAbs = path.join(modsDir, oppositeRel);
        if (
          fs.existsSync(oppositeAbs) &&
          !backedUpFiles.some((b) => b.originalRelPath.toLowerCase() === oppositeRel.toLowerCase())
        ) {
          const backupAbs = path.join(backupFilesRoot, oppositeRel);
          fs.mkdirSync(path.dirname(backupAbs), { recursive: true });
          fs.copyFileSync(oppositeAbs, backupAbs);
          fs.unlinkSync(oppositeAbs);
          backedUpFiles.push({
            originalRelPath: oppositeRel,
            backupRelPath: oppositeRel,
          });
          replacedExistingOnDisk = true;
        }

        fs.mkdirSync(path.dirname(destAbs), { recursive: true });
        fs.copyFileSync(item.stagedAbsPath, destAbs);
        writtenRelPaths.push(finalRelPath);

        finalItems.push({
          ...item,
          targetActiveRelPath: activeRelPath,
          finalRelPath,
          willBeDisabled,
          action:
            item.action === 'add' && !replacedExistingOnDisk
              ? 'add'
              : willBeDisabled
                ? 'keep_disabled'
                : 'replace',
        });
      }

      // 2c. Process optional opt-in companion files (.cfg / Tray) with full rollback backups
      const companionActions = input.companionActions ?? {};
      const backupCompanionsRoot = path.join(backupDir, 'companions');
      const settingsNow = this.db.getSettings();
      const trayDirRoot = path.join(settingsNow.gameDataDir || path.dirname(modsDir), 'Tray');
      let companionIdx = 0;

      for (const cf of preview.companionFiles ?? []) {
        const act = companionActions[cf.id] ?? 'skip';
        if (act === 'skip' || !fs.existsSync(cf.stagedAbsPath)) continue;

        let destAbs: string;
        if (cf.targetScope === 'tray') {
          destAbs = path.join(trayDirRoot, path.basename(cf.suggestedTargetRelPath));
        } else if (cf.kind === 'mod_config' && dirChanged) {
          const relInTarget = toPosixRelPath(
            effectiveTargetDir ? `${effectiveTargetDir}/${cf.fileName}` : cf.fileName
          );
          destAbs = path.join(modsDir, relInTarget);
        } else {
          destAbs = path.join(modsDir, cf.suggestedTargetRelPath);
        }

        const existedBefore = fs.existsSync(destAbs);
        if (existedBefore) {
          companionIdx += 1;
          const bRel = `${companionIdx}_${cf.fileName}`;
          const bAbs = path.join(backupCompanionsRoot, bRel);
          fs.mkdirSync(path.dirname(bAbs), { recursive: true });
          fs.copyFileSync(destAbs, bAbs);
          backedUpCompanions.push({ targetAbsPath: destAbs, backupRelPath: bRel });
        } else {
          createdCompanions.push(destAbs);
        }

        fs.mkdirSync(path.dirname(destAbs), { recursive: true });
        if (act === 'merge_json' && existedBefore) {
          const existingJson = tryParseJsonFile(destAbs);
          const incomingJson = tryParseJsonFile(cf.stagedAbsPath);
          if (existingJson !== null && incomingJson !== null) {
            const merged = mergeJsonConfigSafe(existingJson, incomingJson);
            fs.writeFileSync(destAbs, JSON.stringify(merged, null, 2), 'utf8');
          } else {
            fs.copyFileSync(cf.stagedAbsPath, destAbs);
          }
        } else {
          fs.copyFileSync(cf.stagedAbsPath, destAbs);
        }
      }

      const manifest: BackupManifest = {
        trackedModId: trackedMod.id,
        previousVersion,
        appliedVersion,
        appliedAt: new Date().toISOString(),
        backedUpFiles,
        writtenRelPaths,
        backedUpCompanions: backedUpCompanions.length > 0 ? backedUpCompanions : undefined,
        createdCompanions: createdCompanions.length > 0 ? createdCompanions : undefined,
      };
      fs.writeFileSync(path.join(backupDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
    } catch (err) {
      // Automatic recovery on write failure
      for (const written of writtenRelPaths) {
        const abs = path.join(modsDir, written);
        if (fs.existsSync(abs)) fs.unlinkSync(abs);
      }
      for (const b of backedUpFiles) {
        const src = path.join(backupFilesRoot, b.backupRelPath);
        const dst = path.join(modsDir, b.originalRelPath);
        if (fs.existsSync(src)) {
          fs.mkdirSync(path.dirname(dst), { recursive: true });
          fs.copyFileSync(src, dst);
        }
      }
      throw err;
    }

    // 3. Re-scan Mods/ and bind newly written files explicitly to trackedModId
    scanModsDirectory(this.db, modsDir);
    const writtenIds: number[] = [];
    for (const rel of writtenRelPaths) {
      const rec = this.db.getModFileByRelPath(rel);
      if (rec) writtenIds.push(rec.id);
    }
    if (writtenIds.length > 0) {
      this.db.assignFilesToTrackedMod(trackedMod.id, writtenIds);
      this.db.syncTrackedModDisabledFlag(trackedMod.id);
    }

    const updatedMod = this.db.updateTrackedMod(trackedMod.id, {
      installedVersion: appliedVersion,
      acknowledgedRemoteUpdatedAt: trackedMod.remoteUpdatedAt ?? new Date().toISOString(),
      updateStatus: 'up_to_date',
      lastArchivePath: preview.archivePath || null,
      lastError: null,
    });

    const summary = computeSummary(finalItems);
    const history = this.db.recordUpdateHistory({
      trackedModId: trackedMod.id,
      fromVersion: previousVersion,
      toVersion: appliedVersion,
      backupDir,
      summary,
    });

    this.discardPreview(input.previewId);

    return { history, trackedMod: updatedMod };
  }

  /**
   * Restore a previous mod version exactly from its pre-update backup manifest,
   * including original .packageOFF / .ts4scriptOFF file states.
   */
  rollbackHistory(modsDir: string, historyId: number): void {
    const history = this.db.getUpdateHistory(historyId);
    if (!history) throw new Error(`Update history ${historyId} not found`);

    const manifestPath = path.join(history.backupDir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) {
      throw new Error('Rollback backup files are missing or have been deleted.');
    }

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as BackupManifest;
    const backupFilesRoot = path.join(history.backupDir, 'files');

    // 1. Remove files written by the update (checking both active and *OFF variants in case user toggled after)
    for (const rel of manifest.writtenRelPaths) {
      const candidates = [rel, setOffSuffix(rel, true), setOffSuffix(rel, false)];
      for (const cand of new Set(candidates)) {
        const abs = path.join(modsDir, cand);
        if (fs.existsSync(abs)) {
          fs.unlinkSync(abs);
        }
      }
    }

    // 2. Restore backed-up files to their exact original paths
    const restoredRelPaths: string[] = [];
    for (const b of manifest.backedUpFiles) {
      const src = path.join(backupFilesRoot, b.backupRelPath);
      const dst = path.join(modsDir, b.originalRelPath);
      if (fs.existsSync(src)) {
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(src, dst);
        restoredRelPaths.push(b.originalRelPath);
      }
    }

    // 2b. Roll back any optional companion files (.cfg / Tray) created or modified
    for (const createdAbs of manifest.createdCompanions ?? []) {
      if (fs.existsSync(createdAbs)) {
        try {
          fs.unlinkSync(createdAbs);
        } catch {
          // ignore
        }
      }
    }
    const backupCompanionsRoot = path.join(history.backupDir, 'companions');
    for (const bc of manifest.backedUpCompanions ?? []) {
      const src = path.join(backupCompanionsRoot, bc.backupRelPath);
      if (fs.existsSync(src)) {
        fs.mkdirSync(path.dirname(bc.targetAbsPath), { recursive: true });
        fs.copyFileSync(src, bc.targetAbsPath);
      }
    }

    // 3. Re-scan and re-bind restored files
    scanModsDirectory(this.db, modsDir);
    const restoredIds: number[] = [];
    for (const rel of restoredRelPaths) {
      const rec = this.db.getModFileByRelPath(rel);
      if (rec) restoredIds.push(rec.id);
    }
    if (restoredIds.length > 0 && this.db.getTrackedMod(manifest.trackedModId)) {
      this.db.assignFilesToTrackedMod(manifest.trackedModId, restoredIds);
      this.db.syncTrackedModDisabledFlag(manifest.trackedModId);
      this.db.updateTrackedMod(manifest.trackedModId, {
        installedVersion: manifest.previousVersion,
        updateStatus: 'unknown',
      });
    }
  }

  discardPreview(previewId: string): void {
    const pending = this.previews.get(previewId);
    if (!pending) return;
    this.previews.delete(previewId);
    try {
      fs.rmSync(pending.preview.stagingDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup errors
    }
  }
}

function computeSummary(items: UpdateDiffItem[]): UpdateDiffSummary {
  let replaced = 0;
  let keptDisabled = 0;
  let added = 0;
  let removed = 0;
  let depthWarnings = 0;

  for (const item of items) {
    if (item.action === 'replace') replaced += 1;
    else if (item.action === 'keep_disabled') keptDisabled += 1;
    else if (item.action === 'add') added += 1;
    else if (item.action === 'remove') removed += 1;
    if (item.depthWarning && item.action !== 'remove') depthWarnings += 1;
  }

  return { replaced, keptDisabled, added, removed, depthWarnings };
}
