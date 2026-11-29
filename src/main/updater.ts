import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  ApplyUpdateInput,
  MatchReason,
  ModFileRecord,
  OwnershipMode,
  TrackedModRecord,
  UpdateDiffItem,
  UpdateDiffSummary,
  UpdateHistoryRecord,
  UpdatePreview,
} from '../shared/types';
import {
  computeSubfolderDepth,
  extractVersionFromText,
  parseArchiveNaming,
  setOffSuffix,
  stripOffSuffix,
  toPosixRelPath,
} from '../shared/normalize';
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

    for (const staged of extracted.files) {
      const stagedActiveRel = stripOffSuffix(staged.relPathInArchive);
      const targetActiveRelPath = toPosixRelPath(
        targetRelDir ? `${targetRelDir}/${stagedActiveRel}` : stagedActiveRel
      );
      const depth = computeSubfolderDepth(targetActiveRelPath);
      const maxDepth =
        staged.fileType === 'ts4script' ? depthRules.maxScriptDepth : depthRules.maxPackageDepth;
      const depthWarning = depth > maxDepth;

      // 3-tier matching against old files of this tracked mod
      let matchedIndex = -1;
      let matchReason: MatchReason | undefined;

      // Tier 1: Exact relative path (ignoring OFF suffix)
      matchedIndex = oldFilesSnapshot.findIndex(
        (old, idx) =>
          !matchedOldIndices.has(idx) &&
          old.activeRelPath.toLowerCase() === targetActiveRelPath.toLowerCase()
      );
      if (matchedIndex !== -1) {
        matchReason = 'exact_path';
      }

      // Tier 2: Normalized canonical filename (handles version bumps like _v4.2 -> _v4.5)
      if (matchedIndex === -1) {
        matchedIndex = oldFilesSnapshot.findIndex(
          (old, idx) =>
            !matchedOldIndices.has(idx) &&
            old.fileType === staged.fileType &&
            old.canonicalName === staged.canonicalName
        );
        if (matchedIndex !== -1) {
          matchReason = 'canonical_name';
        }
      }

      // Tier 3: DBPF TGI resource fingerprint overlap (handles renamed .package files)
      if (matchedIndex === -1 && staged.fileType === 'package') {
        const stagedFp = extractDbpfFingerprint(staged.stagedAbsPath);
        if (stagedFp.length > 0) {
          const stagedSet = new Set(stagedFp);
          let bestScore = 0;
          let bestIdx = -1;
          for (let i = 0; i < oldFilesSnapshot.length; i++) {
            if (matchedOldIndices.has(i)) continue;
            const old = oldFilesSnapshot[i];
            if (old.fileType !== 'package' || old.dbpfFingerprint.length === 0) continue;
            let overlap = 0;
            for (const key of old.dbpfFingerprint) {
              if (stagedSet.has(key)) overlap += 1;
            }
            const denom = Math.min(stagedFp.length, old.dbpfFingerprint.length);
            const ratio = denom > 0 ? overlap / denom : 0;
            if (overlap >= 1 && ratio >= 0.5 && ratio > bestScore) {
              bestScore = ratio;
              bestIdx = i;
            }
          }
          if (bestIdx !== -1) {
            matchedIndex = bestIdx;
            matchReason = 'dbpf_fingerprint';
          }
        }
      }

      let willBeDisabled = false;
      let action: UpdateDiffItem['action'] = 'add';
      let matchedFromRelPath: string | undefined;

      if (matchedIndex !== -1) {
        matchedOldIndices.add(matchedIndex);
        const old = oldFilesSnapshot[matchedIndex];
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
        } else if (staged.isDisabledInArchive) {
          willBeDisabled = true;
        }
      }

      const finalRelPath = setOffSuffix(targetActiveRelPath, willBeDisabled);
      items.push({
        id: crypto.randomUUID(),
        action,
        stagedAbsPath: staged.stagedAbsPath,
        targetActiveRelPath,
        finalRelPath,
        fileType: staged.fileType,
        willBeDisabled,
        matchedFromRelPath,
        matchReason,
        depth,
        depthWarning,
        sizeBytes: staged.sizeBytes,
      });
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

    const summary = computeSummary(items);
    const preview: UpdatePreview = {
      previewId,
      trackedModId: trackedMod?.id ?? null,
      modName: trackedMod?.name ?? archiveNaming.cleanTitle,
      author:
        trackedMod?.author ??
        archiveNaming.bracketAuthor ??
        (targetRelDir.split('/')[0] || ''),
      targetRelDir,
      ownershipMode,
      archivePath,
      archiveFileName,
      stagingDir,
      detectedVersion,
      flattenedFrom: extracted.flattenedFrom,
      items,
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
        directDownloadStatus:
          input.sourceSite === 'curseforge' && input.sourceExternalId ? 'allowed' : 'unknown',
      });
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

      // 2. Copy incoming files with disabled states preserved / applied
      for (const item of preview.items) {
        if (item.action === 'remove') {
          if (!excluded.has(item.id)) {
            finalItems.push(item);
          }
          continue;
        }
        if (excluded.has(item.id) || !item.stagedAbsPath) continue;

        const willBeDisabled =
          overrides[item.id] !== undefined ? overrides[item.id] : item.willBeDisabled;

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

        const finalRelPath = setOffSuffix(activeRelPath, willBeDisabled);
        const destAbs = path.join(modsDir, finalRelPath);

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
            item.action === 'add'
              ? 'add'
              : willBeDisabled
                ? 'keep_disabled'
                : 'replace',
        });
      }

      const manifest: BackupManifest = {
        trackedModId: trackedMod.id,
        previousVersion,
        appliedVersion,
        appliedAt: new Date().toISOString(),
        backedUpFiles,
        writtenRelPaths,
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
      updateStatus: 'up_to_date',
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
