import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  ConflictGroup,
  DepthIssue,
  DuplicateGroup,
  HealthReport,
  ModFileRecord,
} from '../shared/types';
import { toPosixRelPath } from '../shared/normalize';
import type { AppDatabase } from './db';
import { analyzeDbpfConflicts } from './dbpf';
import { communityDb } from './community-db';
import { evaluateCompatibilityAdvisories } from './compatibility';
import { analyzeScriptConflicts } from './script-conflicts';
import { moveFilesToFolderOnDisk } from './phase6';
import { parseResourceCfgDepth, scanModsDirectory } from './scanner';

const IGNORED_DIRS = new Set(['.plumbob-vault-backup', '.s4mm-backup', '.git', '__MACOSX']);

function hashFileSha256(absPath: string): string {
  const hash = crypto.createHash('sha256');
  const buf = fs.readFileSync(absPath);
  hash.update(buf);
  return hash.digest('hex');
}

/**
 * Find all empty subdirectories inside Mods/ (bottom-up order so nested empties are listed cleanly).
 */
export function findEmptyFolders(modsDir: string): string[] {
  const emptyDirs: string[] = [];

  function checkDir(absDir: string, relDir: string): boolean {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return false;
    }

    let hasContent = false;
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) {
          hasContent = true;
          continue;
        }
        const childRel = relDir ? `${relDir}/${entry.name}` : entry.name;
        const childEmpty = checkDir(path.join(absDir, entry.name), childRel);
        if (!childEmpty) hasContent = true;
      } else {
        hasContent = true;
      }
    }

    if (!hasContent && relDir !== '') {
      emptyDirs.push(toPosixRelPath(relDir));
      return true;
    }
    return false;
  }

  checkDir(modsDir, '');
  return emptyDirs;
}

/**
 * Run a full Sims 4 Mods Health Scan:
 *  1. Script & Package subfolder depth guard
 *  2. Fast two-tier (size -> SHA-256) Duplicate Finder (catches duplicates across active + *OFF)
 *  3. DBPF TGI Resource Conflict Scanner (active .package files overriding the same TGI)
 *  4. Empty Folder Cleaner scan
 */
export function runHealthScan(db: AppDatabase, modsDir: string): HealthReport {
  const scan = scanModsDirectory(db, modsDir);
  const files = scan.files;
  const rules = parseResourceCfgDepth(modsDir);

  // 1. Depth Issues
  const depthIssues: DepthIssue[] = [];
  for (const f of files) {
    const maxAllowed = f.fileType === 'ts4script' ? rules.maxScriptDepth : rules.maxPackageDepth;
    if (f.depth <= maxAllowed) continue;

    // Keep files inside their existing top-level folder (depth 1 for .ts4script, maxAllowed for .package)
    // instead of creating a brand-new root folder named after the deepest subfolder
    const parts = f.folderRelPath.split('/').filter(Boolean);
    const targetTopFolder = parts.slice(0, maxAllowed).join('/');
    const suggestedRelPath = toPosixRelPath(
      targetTopFolder ? `${targetTopFolder}/${f.fileName}` : f.fileName
    );

    const pairedRelPaths =
      f.fileType === 'ts4script'
        ? files
            .filter(
              (other) =>
                other.id !== f.id &&
                other.folderRelPath.toLowerCase() === f.folderRelPath.toLowerCase()
            )
            .map((other) => other.relPath)
        : [];

    depthIssues.push({
      fileId: f.id,
      relPath: f.relPath,
      fileName: f.fileName,
      fileType: f.fileType,
      isDisabled: f.isDisabled,
      currentDepth: f.depth,
      maxAllowedDepth: maxAllowed,
      suggestedRelPath,
      pairedRelPaths,
    });
  }

  // 2. Two-tier Duplicate Finder (group by size first, hash only colliding sizes)
  const bySize = new Map<number, ModFileRecord[]>();
  for (const f of files) {
    if (f.sizeBytes === 0) continue;
    const list = bySize.get(f.sizeBytes) ?? [];
    list.push(f);
    bySize.set(f.sizeBytes, list);
  }

  const byHash = new Map<string, ModFileRecord[]>();
  for (const group of bySize.values()) {
    if (group.length < 2) continue;
    for (const f of group) {
      let sha = f.sha256;
      if (!sha) {
        const abs = path.join(modsDir, f.relPath);
        if (!fs.existsSync(abs)) continue;
        sha = hashFileSha256(abs);
        db.updateFileHashAndFingerprint(f.id, sha);
        f.sha256 = sha;
      }
      const list = byHash.get(sha) ?? [];
      list.push(f);
      byHash.set(sha, list);
    }
  }
  db.save();

  const duplicateGroups: DuplicateGroup[] = [];
  for (const [sha256, dupFiles] of byHash.entries()) {
    if (dupFiles.length < 2) continue;
    duplicateGroups.push({
      sha256,
      sizeBytes: dupFiles[0].sizeBytes,
      files: dupFiles,
    });
  }
  duplicateGroups.sort((a, b) => b.sizeBytes * b.files.length - a.sizeBytes * a.files.length);

  // 3. Payload-aware DBPF Resource + .ts4script Python Module Conflict Scanner
  const activePackages = files.filter((f) => f.fileType === 'package' && !f.isDisabled);
  const activeScripts = files.filter((f) => f.fileType === 'ts4script' && !f.isDisabled);
  const scriptConflicts = analyzeScriptConflicts(modsDir, activeScripts);
  const dbpfConflicts = analyzeDbpfConflicts(modsDir, activePackages);
  const conflictGroups = [
    ...scriptConflicts.filter((g) => g.conflictKind === 'override'),
    ...dbpfConflicts,
    ...scriptConflicts.filter((g) => g.conflictKind !== 'override'),
  ];

  // 4. Context-aware Compatibility & Sim Skeleton Rig (_RIG) Advisories
  const compatibilityAdvisories = evaluateCompatibilityAdvisories(
    files,
    conflictGroups,
    communityDb.getCompatibilityRules()
  );

  // 5. Empty Folders
  const emptyFolders = findEmptyFolders(modsDir);

  return {
    depthIssues,
    duplicateGroups,
    conflictGroups,
    compatibilityAdvisories,
    emptyFolders,
    maxScriptDepth: rules.maxScriptDepth,
    maxPackageDepth: rules.maxPackageDepth,
    scannedAt: new Date().toISOString(),
  };
}

/**
 * 1-Click Fix for a Script/Package Depth Issue: moves the offending .ts4script (and any paired
 * files in its same deep subfolder) straight up into its existing top-level folder at safe depth,
 * keeping tracked_mods synced and pruning now-empty subfolders.
 */
export function fixDepthIssueOnDisk(db: AppDatabase, modsDir: string, fileId: number): void {
  const file = db.getModFile(fileId);
  if (!file) throw new Error(`File ${fileId} not found`);

  const rules = parseResourceCfgDepth(modsDir);
  const maxAllowed = file.fileType === 'ts4script' ? rules.maxScriptDepth : rules.maxPackageDepth;
  if (file.depth <= maxAllowed) return;

  const parts = file.folderRelPath.split('/').filter(Boolean);
  const targetFolder = parts.slice(0, maxAllowed).join('/');

  // Move the script file AND any sibling files in its exact deep subfolder so paired .package files stay together
  const toMove =
    file.fileType === 'ts4script'
      ? db
          .listModFiles()
          .filter((f) => f.folderRelPath.toLowerCase() === file.folderRelPath.toLowerCase())
      : [file];

  moveFilesToFolderOnDisk(
    db,
    modsDir,
    toMove.map((item) => item.id),
    targetFolder,
    true
  );

  scanModsDirectory(db, modsDir);
}

/**
 * Remove all empty subdirectories inside Mods/ safely.
 */
export function cleanEmptyFoldersOnDisk(modsDir: string): string[] {
  const removed: string[] = [];
  // Iterate until no more empty folders remain (handles nested empty chains)
  for (let pass = 0; pass < 10; pass++) {
    const empties = findEmptyFolders(modsDir);
    if (empties.length === 0) break;
    let removedThisPass = 0;
    for (const rel of empties) {
      const abs = path.join(modsDir, rel);
      try {
        if (fs.existsSync(abs) && fs.readdirSync(abs).length === 0) {
          fs.rmdirSync(abs);
          removed.push(rel);
          removedThisPass += 1;
        }
      } catch {
        // ignore locked folders
      }
    }
    if (removedThisPass === 0) break;
  }
  return removed;
}
