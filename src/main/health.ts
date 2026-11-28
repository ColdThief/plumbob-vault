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
import { CONFLICT_RESOURCE_TYPE_NAMES, formatHex32, readDbpfIndex } from './dbpf';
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

    // Suggest moving the file (and any paired files in its same subfolder for script mods)
    // up to a depth-1 folder named after its immediate parent folder (e.g. "TooDeepMod/DeepUtility.ts4script")
    const parts = f.folderRelPath.split('/').filter(Boolean);
    const targetTopFolder =
      f.fileType === 'ts4script'
        ? parts[parts.length - 1] ?? ''
        : parts.slice(0, maxAllowed).join('/');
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

  // 3. DBPF Resource Conflict Scanner (active .package files only, excluding identical SHA-256 duplicates)
  const tgiOwners = new Map<
    string,
    {
      type: number;
      files: Array<{ fileId: number; relPath: string; isDisabled: boolean; sha256: string | null }>;
    }
  >();

  for (const f of files) {
    if (f.fileType !== 'package' || f.isDisabled) continue;
    const abs = path.join(modsDir, f.relPath);
    if (!fs.existsSync(abs)) continue;
    const entries = readDbpfIndex(abs);
    const seenInFile = new Set<string>();
    for (const entry of entries) {
      if (!(entry.type in CONFLICT_RESOURCE_TYPE_NAMES)) continue;
      if (seenInFile.has(entry.tgiKey)) continue;
      seenInFile.add(entry.tgiKey);

      let bucket = tgiOwners.get(entry.tgiKey);
      if (!bucket) {
        bucket = { type: entry.type, files: [] };
        tgiOwners.set(entry.tgiKey, bucket);
      }
      bucket.files.push({
        fileId: f.id,
        relPath: f.relPath,
        isDisabled: f.isDisabled,
        sha256: f.sha256,
      });
    }
  }

  const conflictGroups: ConflictGroup[] = [];
  for (const [resourceKey, bucket] of tgiOwners.entries()) {
    if (bucket.files.length < 2) continue;
    // Skip pure byte-for-byte duplicates (already reported in Duplicate Finder)
    const uniqueHashes = new Set(bucket.files.map((x) => x.sha256).filter(Boolean));
    if (uniqueHashes.size === 1 && bucket.files.every((x) => x.sha256)) continue;

    conflictGroups.push({
      resourceKey,
      typeHex: `0x${formatHex32(bucket.type)}`,
      typeName: CONFLICT_RESOURCE_TYPE_NAMES[bucket.type] ?? 'Resource',
      files: bucket.files.map(({ fileId, relPath, isDisabled }) => ({
        fileId,
        relPath,
        isDisabled,
      })),
    });
  }
  conflictGroups.sort((a, b) => b.files.length - a.files.length);

  // 4. Empty Folders
  const emptyFolders = findEmptyFolders(modsDir);

  return {
    depthIssues,
    duplicateGroups,
    conflictGroups,
    emptyFolders,
    maxScriptDepth: rules.maxScriptDepth,
    maxPackageDepth: rules.maxPackageDepth,
    scannedAt: new Date().toISOString(),
  };
}

/**
 * 1-Click Fix for a Script Depth Issue: moves the offending .ts4script AND all paired
 * .package files in its same deep subfolder up to a depth-1 folder in Mods/.
 */
export function fixDepthIssueOnDisk(db: AppDatabase, modsDir: string, fileId: number): void {
  const file = db.getModFile(fileId);
  if (!file) throw new Error(`File ${fileId} not found`);

  const rules = parseResourceCfgDepth(modsDir);
  const maxAllowed = file.fileType === 'ts4script' ? rules.maxScriptDepth : rules.maxPackageDepth;
  if (file.depth <= maxAllowed) return;

  const parts = file.folderRelPath.split('/').filter(Boolean);
  const targetFolder =
    file.fileType === 'ts4script'
      ? parts[parts.length - 1] ?? ''
      : parts.slice(0, maxAllowed).join('/');

  // Move the script file AND any sibling files in its exact deep subfolder so paired .package files stay together
  const toMove =
    file.fileType === 'ts4script'
      ? db
          .listModFiles()
          .filter((f) => f.folderRelPath.toLowerCase() === file.folderRelPath.toLowerCase())
      : [file];

  const targetAbsDir = targetFolder ? path.join(modsDir, targetFolder) : modsDir;
  fs.mkdirSync(targetAbsDir, { recursive: true });

  for (const item of toMove) {
    const srcAbs = path.join(modsDir, item.relPath);
    const dstAbs = path.join(targetAbsDir, item.fileName);
    if (!fs.existsSync(srcAbs)) continue;
    if (fs.existsSync(dstAbs) && path.resolve(srcAbs) !== path.resolve(dstAbs)) {
      throw new Error(`Destination already exists: ${path.relative(modsDir, dstAbs)}`);
    }
    fs.renameSync(srcAbs, dstAbs);
  }

  // Clean up now-empty old folder chain if empty
  let curDir = path.join(modsDir, file.folderRelPath);
  const rootResolved = path.resolve(modsDir);
  while (path.resolve(curDir) !== rootResolved && path.resolve(curDir).startsWith(rootResolved)) {
    try {
      if (fs.readdirSync(curDir).length === 0) {
        fs.rmdirSync(curDir);
        curDir = path.dirname(curDir);
      } else {
        break;
      }
    } catch {
      break;
    }
  }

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
