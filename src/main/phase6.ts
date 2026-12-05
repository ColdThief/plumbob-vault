import fs from 'node:fs';
import path from 'node:path';
import type {
  ApplyProfileResult,
  FinishTroubleshootResult,
  ModFileRecord,
  ModProfileRecord,
  MoveFilesOptions,
  MoveFilesResult,
  TroubleshootRoundRecord,
  TroubleshootScope,
  TroubleshootSessionRecord,
} from '../shared/types';
import {
  computeCommonFolderRelPath,
  computeSubfolderDepth,
  getFolderRelPath,
  setOffSuffix,
  stripOffSuffix,
  toPosixRelPath,
} from '../shared/normalize';
import type { AppDatabase } from './db';
import { parseResourceCfgDepth } from './scanner';

export interface BatchToggleSummary {
  enabledNow: number;
  disabledNow: number;
  unchangedCount: number;
  skippedErrors: string[];
}

/**
 * High-speed batched toggle helper: renames only files whose enabled/disabled state actually
 * changes on disk and commits all SQLite updates inside a single transaction + single db.save().
 */
export function applyDisabledStateBatch(
  db: AppDatabase,
  modsDir: string,
  desiredDisabledByFileId: Map<number, boolean>
): BatchToggleSummary {
  const files = db.listModFiles();
  const byId = new Map(files.map((f) => [f.id, f]));

  const dbUpdates: Array<{
    fileId: number;
    newRelPath: string;
    newActiveRelPath: string;
    newFileName: string;
    newFolderRelPath: string;
    isDisabled: boolean;
    depth: number;
    depthExceeded: boolean;
  }> = [];

  let enabledNow = 0;
  let disabledNow = 0;
  let unchangedCount = 0;
  const skippedErrors: string[] = [];

  for (const [fileId, targetDisabled] of desiredDisabledByFileId.entries()) {
    const rec = byId.get(fileId);
    if (!rec) continue;

    if (rec.isDisabled === targetDisabled) {
      unchangedCount += 1;
      continue;
    }

    const newRelPath = setOffSuffix(rec.relPath, targetDisabled);
    const oldAbs = path.join(modsDir, rec.relPath);
    const newAbs = path.join(modsDir, newRelPath);

    if (!fs.existsSync(oldAbs)) {
      skippedErrors.push(`Missing on disk: ${rec.relPath}`);
      continue;
    }
    if (fs.existsSync(newAbs)) {
      skippedErrors.push(`Collision on disk: ${newRelPath}`);
      continue;
    }

    try {
      fs.renameSync(oldAbs, newAbs);
    } catch (err) {
      skippedErrors.push(
        `Could not rename ${rec.relPath}: ${err instanceof Error ? err.message : String(err)}`
      );
      continue;
    }

    if (targetDisabled) disabledNow += 1;
    else enabledNow += 1;

    dbUpdates.push({
      fileId: rec.id,
      newRelPath,
      newActiveRelPath: stripOffSuffix(newRelPath),
      newFileName: path.basename(newRelPath),
      newFolderRelPath: getFolderRelPath(newRelPath),
      isDisabled: targetDisabled,
      depth: rec.depth,
      depthExceeded: rec.depthExceeded,
    });
  }

  if (dbUpdates.length > 0) {
    db.bulkUpdateFileRelPaths(dbUpdates);
  }

  return { enabledNow, disabledNow, unchangedCount, skippedErrors };
}

// ==================== Mod Profiles (Loadouts) ====================

export function saveProfileFromCurrentState(
  db: AppDatabase,
  input: { name: string; description?: string; overwriteId?: number | null }
): ModProfileRecord {
  const files = db.listModFiles();
  const disabledActivePaths: string[] = [];
  const enabledActivePaths: string[] = [];

  for (const f of files) {
    const key = f.activeRelPath.toLowerCase();
    if (f.isDisabled) disabledActivePaths.push(key);
    else enabledActivePaths.push(key);
  }

  return db.saveProfile({
    overwriteId: input.overwriteId ?? null,
    name: input.name,
    description: input.description,
    disabledActivePaths,
    enabledActivePaths,
  });
}

export function applyProfileOnDisk(
  db: AppDatabase,
  modsDir: string,
  profileId: number
): ApplyProfileResult {
  const activeSession = db.getActiveTroubleshootSession();
  if (activeSession) {
    throw new Error(
      'Finish or restore your active 50/50 Troubleshooter session before switching Mod Profiles so your baseline is preserved.'
    );
  }

  const profile = db.getProfile(profileId);
  if (!profile) throw new Error(`Profile ${profileId} not found.`);

  const disabledSet = new Set(profile.disabledActivePaths.map((p) => p.toLowerCase()));
  const enabledSet = new Set(profile.enabledActivePaths.map((p) => p.toLowerCase()));

  const files = db.listModFiles();
  const desired = new Map<number, boolean>();
  let newFilesUntouched = 0;

  for (const f of files) {
    const key = f.activeRelPath.toLowerCase();
    if (disabledSet.has(key)) {
      desired.set(f.id, true);
    } else if (enabledSet.has(key)) {
      desired.set(f.id, false);
    } else {
      newFilesUntouched += 1;
    }
  }

  const summary = applyDisabledStateBatch(db, modsDir, desired);
  db.markProfileApplied(profile.id);

  return {
    profileId: profile.id,
    profileName: profile.name,
    enabledNow: summary.enabledNow,
    disabledNow: summary.disabledNow,
    unchangedCount: summary.unchangedCount,
    newFilesUntouched,
    skippedErrors: summary.skippedErrors,
  };
}

export function applyQuickPresetOnDisk(
  db: AppDatabase,
  modsDir: string,
  preset: 'enable_all' | 'disable_all' | 'disable_scripts_only'
): BatchToggleSummary {
  const activeSession = db.getActiveTroubleshootSession();
  if (activeSession) {
    throw new Error(
      'Finish or restore your active 50/50 Troubleshooter session before running bulk presets.'
    );
  }

  const files = db.listModFiles();
  const desired = new Map<number, boolean>();

  for (const f of files) {
    if (preset === 'enable_all') {
      desired.set(f.id, false);
    } else if (preset === 'disable_all') {
      desired.set(f.id, true);
    } else if (preset === 'disable_scripts_only') {
      if (f.fileType === 'ts4script') {
        desired.set(f.id, true);
      }
    }
  }

  return applyDisabledStateBatch(db, modsDir, desired);
}

// ==================== 50/50 Broken Mod Troubleshooter ====================

function splitSuspectsInHalf(suspects: string[]): { activeHalf: string[]; parkedHalf: string[] } {
  if (suspects.length <= 1) {
    return { activeHalf: [...suspects], parkedHalf: [] };
  }
  const mid = Math.ceil(suspects.length / 2);
  return {
    activeHalf: suspects.slice(0, mid),
    parkedHalf: suspects.slice(mid),
  };
}

function applyTroubleshootStateToDisk(
  db: AppDatabase,
  modsDir: string,
  activeHalf: string[],
  disabledPaths: string[]
): BatchToggleSummary {
  const files = db.listModFiles();
  const activeSet = new Set(activeHalf.map((p) => p.toLowerCase()));
  const disabledSet = new Set(disabledPaths.map((p) => p.toLowerCase()));

  const desired = new Map<number, boolean>();
  for (const f of files) {
    const key = f.activeRelPath.toLowerCase();
    if (activeSet.has(key)) {
      desired.set(f.id, false);
    } else if (disabledSet.has(key)) {
      desired.set(f.id, true);
    }
  }
  return applyDisabledStateBatch(db, modsDir, desired);
}

export function startTroubleshootSessionOnDisk(
  db: AppDatabase,
  modsDir: string,
  input: { scope: TroubleshootScope; folderRelPath?: string }
): TroubleshootSessionRecord {
  const existing = db.getActiveTroubleshootSession();
  if (existing) {
    throw new Error('A 50/50 Troubleshooter session is already active. Restore or finish it first.');
  }

  const allFiles = db.listModFiles();
  const baselineDisabledPaths = allFiles
    .filter((f) => f.isDisabled)
    .map((f) => f.activeRelPath);

  const cleanFolder = input.folderRelPath ? toPosixRelPath(input.folderRelPath).toLowerCase() : '';

  let scopeLabel = 'All Enabled Mods';
  const suspectFiles = allFiles.filter((f) => {
    if (f.isDisabled) return false;
    if (input.scope === 'scripts_only') return f.fileType === 'ts4script';
    if (input.scope === 'packages_only') return f.fileType === 'package';
    if (input.scope === 'folder') {
      if (!cleanFolder) return true;
      const folder = f.folderRelPath.toLowerCase();
      return folder === cleanFolder || folder.startsWith(`${cleanFolder}/`);
    }
    return true;
  });

  if (input.scope === 'scripts_only') scopeLabel = 'Enabled Script Mods (.ts4script)';
  else if (input.scope === 'packages_only') scopeLabel = 'Enabled Packages (.package)';
  else if (input.scope === 'folder') {
    scopeLabel = cleanFolder ? `Folder: ${input.folderRelPath}` : 'All Enabled Mods';
  }

  if (suspectFiles.length === 0) {
    throw new Error('No enabled mod files found in the selected scope to troubleshoot.');
  }

  // Sort deterministically by folder + path so mods from the same creator/folder stay grouped
  suspectFiles.sort((a, b) =>
    a.activeRelPath.localeCompare(b.activeRelPath, undefined, { sensitivity: 'base' })
  );
  const suspects = suspectFiles.map((f) => f.activeRelPath);

  if (suspects.length === 1) {
    return db.createTroubleshootSession({
      scopeLabel,
      baselineDisabledPaths,
      suspects,
      cleared: [],
      activeHalf: suspects,
      parkedHalf: [],
      status: 'found',
      culpritPath: suspects[0],
    });
  }

  const { activeHalf, parkedHalf } = splitSuspectsInHalf(suspects);

  // Round 1: keep activeHalf ON, toggle parkedHalf OFF
  applyTroubleshootStateToDisk(db, modsDir, activeHalf, parkedHalf);

  return db.createTroubleshootSession({
    scopeLabel,
    baselineDisabledPaths,
    suspects,
    cleared: [],
    activeHalf,
    parkedHalf,
    status: 'active',
    culpritPath: null,
  });
}

export function recordTroubleshootOutcomeOnDisk(
  db: AppDatabase,
  modsDir: string,
  outcome: 'broken' | 'fixed'
): TroubleshootSessionRecord {
  const session = db.getActiveTroubleshootSession();
  if (!session) throw new Error('No active 50/50 Troubleshooter session.');
  if (session.status !== 'active') {
    throw new Error('This 50/50 session has already narrowed down to the culprit.');
  }

  // If the bug STILL occurred with activeHalf ON -> culprit is inside activeHalf (parkedHalf is cleared).
  // If the bug was FIXED with activeHalf ON -> activeHalf is cleared and culprit is inside parkedHalf.
  const nextSuspects = outcome === 'broken' ? [...session.activeHalf] : [...session.parkedHalf];
  const newlyCleared = outcome === 'broken' ? [...session.parkedHalf] : [...session.activeHalf];
  const nextCleared = [...session.cleared, ...newlyCleared];

  const roundEntry: TroubleshootRoundRecord = {
    round: session.roundNumber,
    activeCount: session.activeHalf.length,
    parkedCount: session.parkedHalf.length,
    outcome,
    remainingSuspects: nextSuspects.length,
    timestamp: new Date().toISOString(),
    prevSuspects: session.suspects,
    prevCleared: session.cleared,
    prevActiveHalf: session.activeHalf,
    prevParkedHalf: session.parkedHalf,
  };
  const nextHistory = [...session.history, roundEntry];

  if (nextSuspects.length <= 1) {
    const culprit = nextSuspects[0] ?? null;
    // Keep only culprit active and all cleared files disabled so state matches what was found
    applyTroubleshootStateToDisk(db, modsDir, culprit ? [culprit] : [], nextCleared);

    return db.updateTroubleshootSession(session.id, {
      status: 'found',
      suspects: nextSuspects,
      cleared: nextCleared,
      activeHalf: culprit ? [culprit] : [],
      parkedHalf: [],
      history: nextHistory,
      culpritPath: culprit,
    });
  }

  const { activeHalf, parkedHalf } = splitSuspectsInHalf(nextSuspects);
  applyTroubleshootStateToDisk(db, modsDir, activeHalf, [...nextCleared, ...parkedHalf]);

  return db.updateTroubleshootSession(session.id, {
    status: 'active',
    suspects: nextSuspects,
    cleared: nextCleared,
    activeHalf,
    parkedHalf,
    roundNumber: session.roundNumber + 1,
    history: nextHistory,
    culpritPath: null,
  });
}

export function undoTroubleshootStepOnDisk(
  db: AppDatabase,
  modsDir: string
): TroubleshootSessionRecord {
  const session = db.getActiveTroubleshootSession();
  if (!session) throw new Error('No active 50/50 Troubleshooter session.');
  if (session.history.length === 0) {
    throw new Error('No previous round to undo yet.');
  }

  const last = session.history[session.history.length - 1];
  const nextHistory = session.history.slice(0, -1);

  applyTroubleshootStateToDisk(
    db,
    modsDir,
    last.prevActiveHalf,
    [...last.prevCleared, ...last.prevParkedHalf]
  );

  return db.updateTroubleshootSession(session.id, {
    status: 'active',
    suspects: last.prevSuspects,
    cleared: last.prevCleared,
    activeHalf: last.prevActiveHalf,
    parkedHalf: last.prevParkedHalf,
    roundNumber: last.round,
    history: nextHistory,
    culpritPath: null,
  });
}

export function finishTroubleshootSessionOnDisk(
  db: AppDatabase,
  modsDir: string,
  mode: 'restore_all' | 'keep_culprit_off'
): FinishTroubleshootResult {
  const session = db.getActiveTroubleshootSession();
  if (!session) throw new Error('No active 50/50 Troubleshooter session.');

  const baselineDisabledSet = new Set(session.baselineDisabledPaths.map((p) => p.toLowerCase()));
  const culpritKey =
    mode === 'keep_culprit_off' && session.culpritPath
      ? session.culpritPath.toLowerCase()
      : null;

  const files = db.listModFiles();
  const desired = new Map<number, boolean>();

  for (const f of files) {
    const key = f.activeRelPath.toLowerCase();
    if (culpritKey && key === culpritKey) {
      desired.set(f.id, true);
    } else if (baselineDisabledSet.has(key)) {
      desired.set(f.id, true);
    } else {
      desired.set(f.id, false);
    }
  }

  const summary = applyDisabledStateBatch(db, modsDir, desired);
  db.updateTroubleshootSession(session.id, {
    status: mode === 'keep_culprit_off' ? 'restored' : 'cancelled',
  });

  return {
    mode,
    reEnabled: summary.enabledNow,
    reDisabled: summary.disabledNow,
    culpritPath: culpritKey ? session.culpritPath : null,
    skippedErrors: summary.skippedErrors,
  };
}

// ==================== In-App File Mover & Folder Organizer ====================

function sanitizeTargetFolderRelPath(raw: string): string {
  const cleaned = toPosixRelPath(raw.trim());
  if (!cleaned) return '';
  const segments = cleaned.split('/').filter(Boolean);
  for (const seg of segments) {
    if (seg === '.' || seg === '..') {
      throw new Error('Target folder path cannot contain "." or ".." segments.');
    }
    if (/[<>:"|?*]/.test(seg)) {
      throw new Error(`Invalid character in folder name "${seg}".`);
    }
  }
  return segments.join('/');
}

/**
 * Safely move one or more mod files into a destination subfolder inside Mods/, preserving
 * .packageOFF / .ts4scriptOFF states, checking Resource.cfg depth limits, updating tracked_mods
 * ownership/paths cleanly, and optionally pruning empty source folders.
 */
export function moveFilesToFolderOnDisk(
  db: AppDatabase,
  modsDir: string,
  fileIds: number[],
  targetFolderRelPath: string,
  options: boolean | MoveFilesOptions = true
): MoveFilesResult {
  const uniqueIds = Array.from(new Set(fileIds));
  if (uniqueIds.length === 0) {
    throw new Error('Select at least one file to move.');
  }

  const cleanEmptySourceFolders =
    typeof options === 'boolean' ? options : (options.cleanEmptySourceFolders ?? true);
  const preserveSubfolders =
    typeof options === 'object' && options !== null ? Boolean(options.preserveSubfolders) : false;

  const cleanTarget = sanitizeTargetFolderRelPath(targetFolderRelPath);
  const rootResolved = path.resolve(modsDir);
  const targetAbsDir = cleanTarget ? path.resolve(modsDir, cleanTarget) : rootResolved;

  if (targetAbsDir !== rootResolved && !targetAbsDir.startsWith(`${rootResolved}${path.sep}`)) {
    throw new Error('Destination folder must stay inside your Mods directory.');
  }

  const rules = parseResourceCfgDepth(modsDir);
  const allFiles = db.listModFiles();
  const byId = new Map(allFiles.map((f) => [f.id, f]));

  const selectedRecords: ModFileRecord[] = [];
  for (const id of uniqueIds) {
    const rec = byId.get(id);
    if (rec) selectedRecords.push(rec);
  }

  const sourceBase = preserveSubfolders
    ? sanitizeTargetFolderRelPath(
        typeof options === 'object' && options?.sourceBaseFolderRelPath !== undefined
          ? options.sourceBaseFolderRelPath
          : computeCommonFolderRelPath(selectedRecords.map((r) => r.folderRelPath))
      )
    : '';

  const computeDestRelPath = (rec: ModFileRecord): string => {
    if (!preserveSubfolders) {
      return cleanTarget ? `${cleanTarget}/${rec.fileName}` : rec.fileName;
    }
    let relUnderBase: string;
    if (sourceBase && rec.relPath.toLowerCase().startsWith(`${sourceBase.toLowerCase()}/`)) {
      relUnderBase = rec.relPath.slice(sourceBase.length + 1);
    } else if (!sourceBase) {
      relUnderBase = rec.relPath;
    } else {
      relUnderBase = rec.fileName;
    }
    return toPosixRelPath(cleanTarget ? `${cleanTarget}/${relUnderBase}` : relUnderBase);
  };

  const plannedMoves: Array<{ rec: ModFileRecord; newRelPath: string }> = [];
  for (const rec of selectedRecords) {
    const newRelPath = computeDestRelPath(rec);
    if (newRelPath.toLowerCase() === rec.relPath.toLowerCase()) continue; // already there
    plannedMoves.push({ rec, newRelPath });
  }

  if (plannedMoves.length === 0) {
    return {
      movedCount: 0,
      destinationFolder: cleanTarget,
      depthWarnings: [],
      cleanedEmptyFolders: [],
      updatedTrackedMods: 0,
    };
  }

  // Sort shallowest source paths first when relocating upward so parent folders vacate cleanly
  plannedMoves.sort((a, b) => a.rec.relPath.split('/').length - b.rec.relPath.split('/').length);

  // Pre-flight collision check across the entire batch before touching disk
  const seenDestLower = new Set<string>();
  const batchSourceLower = new Set(plannedMoves.map((m) => m.rec.relPath.toLowerCase()));
  for (const { rec, newRelPath } of plannedMoves) {
    const srcAbs = path.join(modsDir, rec.relPath);
    if (!fs.existsSync(srcAbs)) {
      throw new Error(`File no longer exists on disk: ${rec.relPath}`);
    }
    const destKey = newRelPath.toLowerCase();
    if (seenDestLower.has(destKey)) {
      throw new Error(
        `Multiple selected files would map to "${newRelPath}" — cannot overwrite in one move.`
      );
    }
    seenDestLower.add(destKey);

    const dstAbs = path.join(modsDir, newRelPath);
    if (
      fs.existsSync(dstAbs) &&
      path.resolve(srcAbs) !== path.resolve(dstAbs) &&
      !batchSourceLower.has(destKey)
    ) {
      throw new Error(`A file already exists at "${newRelPath}".`);
    }
  }

  fs.mkdirSync(targetAbsDir, { recursive: true });

  const depthWarnings: string[] = [];
  const sourceFoldersToCheck = new Set<string>();
  const affectedTrackedModIds = new Set<number>();
  if (typeof options === 'object' && options?.trackedModId != null) {
    affectedTrackedModIds.add(options.trackedModId);
  }
  const dbUpdates: Array<{
    fileId: number;
    newRelPath: string;
    newActiveRelPath: string;
    newFileName: string;
    newFolderRelPath: string;
    isDisabled: boolean;
    depth: number;
    depthExceeded: boolean;
  }> = [];

  for (const { rec, newRelPath } of plannedMoves) {
    const srcAbs = path.join(modsDir, rec.relPath);
    const dstAbs = path.join(modsDir, newRelPath);
    fs.mkdirSync(path.dirname(dstAbs), { recursive: true });

    fs.renameSync(srcAbs, dstAbs);

    if (rec.folderRelPath) sourceFoldersToCheck.add(rec.folderRelPath);
    if (rec.trackedModId != null) affectedTrackedModIds.add(rec.trackedModId);

    const newFolderRelPath = getFolderRelPath(newRelPath);
    const newDepth = computeSubfolderDepth(newRelPath);
    const maxAllowed =
      rec.fileType === 'ts4script' ? rules.maxScriptDepth : rules.maxPackageDepth;
    const depthExceeded = newDepth > maxAllowed;
    if (depthExceeded) {
      depthWarnings.push(
        `${rec.fileName} is now at depth ${newDepth} (max ${maxAllowed} for .${rec.fileType})`
      );
    }

    dbUpdates.push({
      fileId: rec.id,
      newRelPath,
      newActiveRelPath: stripOffSuffix(newRelPath),
      newFileName: rec.fileName,
      newFolderRelPath,
      isDisabled: rec.isDisabled,
      depth: newDepth,
      depthExceeded,
    });
  }

  db.bulkUpdateFileRelPaths(dbUpdates);

  // Keep tracked_mods installRelDir & ownershipMode accurate after moving files
  let updatedTrackedMods = 0;
  const currentAllFiles = db.listModFiles();
  for (const modId of affectedTrackedModIds) {
    const mod = db.getTrackedMod(modId);
    if (!mod) continue;
    const ownedFiles = db.listFilesForTrackedMod(modId);
    if (ownedFiles.length === 0) continue;

    const commonFolder = computeCommonFolderRelPath(ownedFiles.map((f) => f.folderRelPath));
    const commonLower = commonFolder.toLowerCase();
    const hasUnrelatedInTree =
      commonLower === '' ||
      currentAllFiles.some(
        (f) =>
          f.trackedModId !== modId &&
          (f.folderRelPath.toLowerCase() === commonLower ||
            f.folderRelPath.toLowerCase().startsWith(`${commonLower}/`))
      );
    const patch: { installRelDir?: string; ownershipMode?: 'folder' | 'manifest' } = {};
    if (commonLower !== mod.installRelDir.toLowerCase()) {
      patch.installRelDir = commonFolder;
    }
    if (mod.ownershipMode === 'folder' && hasUnrelatedInTree) {
      patch.ownershipMode = 'manifest';
    }
    if (patch.installRelDir !== undefined || patch.ownershipMode !== undefined) {
      db.updateTrackedMod(modId, patch);
      updatedTrackedMods += 1;
    }
  }

  // Optionally prune now-empty source directories up to Mods/ root
  const cleanedEmptyFolders: string[] = [];
  if (cleanEmptySourceFolders) {
    const sortedSources = Array.from(sourceFoldersToCheck).sort(
      (a, b) => b.split('/').length - a.split('/').length
    );
    for (const srcFolder of sortedSources) {
      let curDir = path.join(modsDir, srcFolder);
      while (
        path.resolve(curDir) !== rootResolved &&
        path.resolve(curDir).startsWith(`${rootResolved}${path.sep}`)
      ) {
        try {
          if (fs.existsSync(curDir) && fs.readdirSync(curDir).length === 0) {
            fs.rmdirSync(curDir);
            cleanedEmptyFolders.push(toPosixRelPath(path.relative(modsDir, curDir)));
            curDir = path.dirname(curDir);
          } else {
            break;
          }
        } catch {
          break;
        }
      }
    }
  }

  return {
    movedCount: dbUpdates.length,
    destinationFolder: cleanTarget,
    depthWarnings,
    cleanedEmptyFolders,
    updatedTrackedMods,
  };
}
