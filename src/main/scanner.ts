import fs from 'node:fs';
import path from 'node:path';
import type { FolderNode, ModCategory, ModFileRecord, ScanResult } from '../shared/types';
import {
  computeSubfolderDepth,
  countActionableUpdates,
  getFolderRelPath,
  parseModFileName,
  setOffSuffix,
  stripOffSuffix,
  toPosixRelPath,
} from '../shared/normalize';
import { communityDb } from './community-db';
import type { AppDatabase } from './db';
import { classifyModFileCategory } from './dbpf';

const IGNORED_DIR_NAMES = new Set(['.plumbob-vault-backup', '.s4mm-backup', '.git', '__MACOSX']);

export interface DepthRules {
  maxScriptDepth: number;
  maxPackageDepth: number;
}

/**
 * Parse Resource.cfg (if present in Mods/) to detect max allowed .package subfolder depth.
 * Script mods (.ts4script) are strictly capped at 1 subfolder deep by The Sims 4 engine.
 */
export function parseResourceCfgDepth(modsDir: string): DepthRules {
  const defaultRules: DepthRules = { maxScriptDepth: 1, maxPackageDepth: 5 };
  const cfgPath = path.join(modsDir, 'Resource.cfg');
  if (!fs.existsSync(cfgPath)) return defaultRules;

  try {
    const content = fs.readFileSync(cfgPath, 'utf8');
    let maxPkgDepth = 0;
    const lines = content.split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const match = /^PackedFile\s+(.+\.package)\s*$/i.exec(line);
      if (match) {
        const pattern = match[1].replace(/\\/g, '/');
        const slashCount = (pattern.match(/\//g) || []).length;
        if (slashCount > maxPkgDepth) maxPkgDepth = slashCount;
      }
    }
    return {
      maxScriptDepth: 1,
      maxPackageDepth: maxPkgDepth > 0 ? maxPkgDepth : 5,
    };
  } catch {
    return defaultRules;
  }
}

/**
 * Recursively scan a Sims 4 Mods folder, update the SQLite index, and return
 * files, folder tree, tracked mods, and summary stats.
 */
export function scanModsDirectory(db: AppDatabase, modsDir: string): ScanResult {
  if (!fs.existsSync(modsDir)) {
    throw new Error(`Mods directory does not exist: ${modsDir}`);
  }

  const rules = parseResourceCfgDepth(modsDir);
  const existingCatMeta = db.getExistingScanMetaMap();
  const discovered: Array<{
    relPath: string;
    activeRelPath: string;
    fileName: string;
    canonicalName: string;
    folderRelPath: string;
    fileType: 'package' | 'ts4script';
    isDisabled: boolean;
    sizeBytes: number;
    mtimeMs: number;
    depth: number;
    depthExceeded: boolean;
    detectedCategory: ModCategory;
  }> = [];

  const allDirs = new Set<string>();

  function walk(absDir: string, relDir: string): void {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (IGNORED_DIR_NAMES.has(entry.name)) continue;
        const childRel = relDir ? `${relDir}/${entry.name}` : entry.name;
        allDirs.add(childRel);
        walk(path.join(absDir, entry.name), childRel);
      } else if (entry.isFile()) {
        const parsed = parseModFileName(entry.name);
        if (!parsed) continue;
        const absFile = path.join(absDir, entry.name);
        let stat: fs.Stats;
        try {
          stat = fs.statSync(absFile);
        } catch {
          continue;
        }
        const relPath = toPosixRelPath(relDir ? `${relDir}/${entry.name}` : entry.name);
        const activeRelPath = stripOffSuffix(relPath);
        const depth = computeSubfolderDepth(relPath);
        const maxDepth =
          parsed.fileType === 'ts4script' ? rules.maxScriptDepth : rules.maxPackageDepth;
        const mtimeMs = Math.floor(stat.mtimeMs);

        // Reuse cached DBPF category when file size & mtime haven't changed
        const prevMeta = existingCatMeta.get(activeRelPath.toLowerCase());
        const detectedCategory =
          prevMeta &&
          prevMeta.detectedCategory !== null &&
          prevMeta.sizeBytes === stat.size &&
          prevMeta.mtimeMs === mtimeMs
            ? prevMeta.detectedCategory
            : classifyModFileCategory(absFile, parsed.fileType, relPath);

        discovered.push({
          relPath,
          activeRelPath,
          fileName: entry.name,
          canonicalName: parsed.canonicalName,
          folderRelPath: getFolderRelPath(relPath),
          fileType: parsed.fileType,
          isDisabled: parsed.isDisabled,
          sizeBytes: stat.size,
          mtimeMs,
          depth,
          depthExceeded: depth > maxDepth,
          detectedCategory,
        });
      }
    }
  }

  walk(modsDir, '');

  return buildScanResultFromDiscovered(db, discovered, allDirs, rules);
}

/**
 * Shared DB upsert + folder-tree + summary builder used by both synchronous scans
 * (tests/updater) and non-blocking Worker Thread scans.
 */
export function buildScanResultFromDiscovered(
  db: AppDatabase,
  discovered: Array<{
    relPath: string;
    activeRelPath: string;
    fileName: string;
    canonicalName: string;
    folderRelPath: string;
    fileType: 'package' | 'ts4script';
    isDisabled: boolean;
    sizeBytes: number;
    mtimeMs: number;
    depth: number;
    depthExceeded: boolean;
    detectedCategory: ModCategory;
  }>,
  allDirs: Set<string>,
  rules: DepthRules
): ScanResult {
  for (const item of discovered) {
    if (item.fileType === 'package') {
      const hint = communityDb.getCommunityCategoryHint(item.fileName.replace(/OFF$/i, ''));
      if (hint) {
        item.detectedCategory = hint;
      }
    }
  }
  db.upsertScannedFiles(discovered);

  const files = db.listModFiles();
  const trackedMods = db.listTrackedMods();
  const folders = buildFolderTree(files, allDirs);

  const disabledFiles = files.filter((f) => f.isDisabled).length;
  const scriptFiles = files.filter((f) => f.fileType === 'ts4script').length;
  const depthWarnings = files.filter((f) => f.depthExceeded).length;
  const updatesAvailable = countActionableUpdates(trackedMods);

  const categoryCounts: Record<ModCategory, number> = {
    script: 0,
    cas: 0,
    build_buy: 0,
    animations: 0,
    gameplay: 0,
    overrides: 0,
    other: 0,
  };
  for (const f of files) {
    categoryCounts[f.category] = (categoryCounts[f.category] ?? 0) + 1;
  }

  return {
    files,
    folders,
    trackedMods,
    maxScriptDepth: rules.maxScriptDepth,
    maxPackageDepth: rules.maxPackageDepth,
    stats: {
      totalFiles: files.length,
      enabledFiles: files.length - disabledFiles,
      disabledFiles,
      scriptFiles,
      packageFiles: files.length - scriptFiles,
      depthWarnings,
      trackedCount: trackedMods.length,
      updatesAvailable,
      categoryCounts,
    },
  };
}

function buildFolderTree(files: ModFileRecord[], allDirs: Set<string>): FolderNode[] {
  const nodeMap = new Map<string, FolderNode>();

  const ensureNode = (relPath: string): FolderNode => {
    const existing = nodeMap.get(relPath);
    if (existing) return existing;
    const parts = relPath.split('/').filter(Boolean);
    const name = parts[parts.length - 1] ?? relPath;
    const node: FolderNode = {
      relPath,
      name,
      depth: parts.length,
      fileCount: 0,
      disabledCount: 0,
      warningCount: 0,
      children: [],
    };
    nodeMap.set(relPath, node);

    if (parts.length > 1) {
      const parentRel = parts.slice(0, -1).join('/');
      const parent = ensureNode(parentRel);
      if (!parent.children.some((c) => c.relPath === relPath)) {
        parent.children.push(node);
      }
    }
    return node;
  };

  for (const dir of allDirs) {
    ensureNode(dir);
  }

  for (const f of files) {
    if (!f.folderRelPath) continue;
    const parts = f.folderRelPath.split('/').filter(Boolean);
    // Roll counts up through every ancestor folder for clear sidebar badges
    for (let i = 1; i <= parts.length; i++) {
      const ancestor = parts.slice(0, i).join('/');
      const node = ensureNode(ancestor);
      node.fileCount += 1;
      if (f.isDisabled) node.disabledCount += 1;
      if (f.depthExceeded) node.warningCount += 1;
    }
  }

  const sortChildren = (nodes: FolderNode[]) => {
    nodes.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    for (const n of nodes) sortChildren(n.children);
  };

  const roots = Array.from(nodeMap.values()).filter((n) => n.depth === 1);
  sortChildren(roots);
  return roots;
}

/**
 * Toggle a single mod file between active (.package/.ts4script) and disabled (.packageOFF/.ts4scriptOFF).
 */
export function toggleModFileOnDisk(
  db: AppDatabase,
  modsDir: string,
  fileId: number,
  forceDisable?: boolean
): ModFileRecord {
  const record = db.getModFile(fileId);
  if (!record) throw new Error(`File record ${fileId} not found`);

  const targetDisabled = forceDisable !== undefined ? forceDisable : !record.isDisabled;
  if (targetDisabled === record.isDisabled) return record;

  const newRelPath = setOffSuffix(record.relPath, targetDisabled);
  const oldAbs = path.join(modsDir, record.relPath);
  const newAbs = path.join(modsDir, newRelPath);

  if (!fs.existsSync(oldAbs)) {
    throw new Error(`File no longer exists on disk: ${record.relPath}`);
  }
  if (fs.existsSync(newAbs)) {
    throw new Error(
      `Cannot toggle because "${newRelPath}" already exists on disk. Run Duplicate Finder to resolve.`
    );
  }

  fs.renameSync(oldAbs, newAbs);

  const newFileName = path.basename(newRelPath);
  db.updateFileRelPath(
    record.id,
    newRelPath,
    stripOffSuffix(newRelPath),
    newFileName,
    getFolderRelPath(newRelPath),
    targetDisabled,
    record.depth,
    record.depthExceeded
  );

  return db.getModFile(record.id)!;
}

export function toggleFolderDisabledOnDisk(
  db: AppDatabase,
  modsDir: string,
  folderRelPath: string,
  disable: boolean
): number {
  const cleanFolder = toPosixRelPath(folderRelPath).toLowerCase();
  const files = db.listModFiles().filter((f) => {
    const fFolder = f.folderRelPath.toLowerCase();
    return cleanFolder === ''
      ? fFolder === ''
      : fFolder === cleanFolder || fFolder.startsWith(`${cleanFolder}/`);
  });

  let changed = 0;
  for (const f of files) {
    if (f.isDisabled !== disable) {
      toggleModFileOnDisk(db, modsDir, f.id, disable);
      changed += 1;
    }
  }
  return changed;
}

export function toggleTrackedModDisabledOnDisk(
  db: AppDatabase,
  modsDir: string,
  trackedModId: number,
  disable: boolean
): void {
  const files = db.listFilesForTrackedMod(trackedModId);
  for (const f of files) {
    if (f.isDisabled !== disable) {
      toggleModFileOnDisk(db, modsDir, f.id, disable);
    }
  }
  db.updateTrackedMod(trackedModId, { isDisabled: disable });
}
