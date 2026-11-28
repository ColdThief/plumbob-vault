import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parentPort } from 'node:worker_threads';
import type {
  ConflictGroup,
  DepthIssue,
  DuplicateGroup,
  ModCategory,
  ModFileRecord,
  ModsFolderPreview,
  ScanProgressEvent,
} from '../shared/types';
import {
  computeSubfolderDepth,
  getFolderRelPath,
  parseModFileName,
  stripOffSuffix,
  toPosixRelPath,
} from '../shared/normalize';
import {
  classifyModFileCategory,
  CONFLICT_RESOURCE_TYPE_NAMES,
  formatHex32,
  readDbpfIndex,
} from './dbpf';
import { calculateCurseForgeFingerprintFile } from './curseforge-hash';

const IGNORED_DIR_NAMES = new Set(['.plumbob-vault-backup', '.s4mm-backup', '.git', '__MACOSX']);

export interface WorkerScanInput {
  type: 'scan';
  modsDir: string;
  existingMeta: Array<[string, { sizeBytes: number; mtimeMs: number; detectedCategory: ModCategory | null }]>;
}

export interface WorkerScannedFile {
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
}

export interface WorkerScanOutput {
  maxScriptDepth: number;
  maxPackageDepth: number;
  allDirs: string[];
  discovered: WorkerScannedFile[];
}

export interface WorkerHealthInput {
  type: 'health';
  modsDir: string;
  files: ModFileRecord[];
  maxScriptDepth: number;
  maxPackageDepth: number;
}

export interface WorkerHealthOutput {
  depthIssues: DepthIssue[];
  duplicateGroups: DuplicateGroup[];
  conflictGroups: ConflictGroup[];
  emptyFolders: string[];
  computedHashes: Array<{ fileId: number; sha256: string }>;
}

export interface WorkerPreviewInput {
  type: 'preview';
  modsDir: string;
}

export interface WorkerFingerprintInput {
  type: 'fingerprint';
  modsDir: string;
  files: Array<{
    fileId: number;
    relPath: string;
    fileName: string;
    cfFingerprint: number | null;
  }>;
}

export interface WorkerFingerprintOutput {
  results: Array<{ fileId: number; cfFingerprint: number }>;
  newlyComputed: Array<{ fileId: number; cfFingerprint: number }>;
}

export type WorkerRequest =
  | WorkerScanInput
  | WorkerHealthInput
  | WorkerPreviewInput
  | WorkerFingerprintInput;

function parseResourceCfg(modsDir: string): {
  hasResourceCfg: boolean;
  maxScriptDepth: number;
  maxPackageDepth: number;
} {
  const cfgPath = path.join(modsDir, 'Resource.cfg');
  if (!fs.existsSync(cfgPath)) {
    return { hasResourceCfg: false, maxScriptDepth: 1, maxPackageDepth: 5 };
  }
  try {
    const content = fs.readFileSync(cfgPath, 'utf8');
    let maxPkgDepth = 0;
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const match = /^PackedFile\s+(.+\.package)\s*$/i.exec(line);
      if (match) {
        const slashCount = (match[1].replace(/\\/g, '/').match(/\//g) || []).length;
        if (slashCount > maxPkgDepth) maxPkgDepth = slashCount;
      }
    }
    return {
      hasResourceCfg: true,
      maxScriptDepth: 1,
      maxPackageDepth: maxPkgDepth > 0 ? maxPkgDepth : 5,
    };
  } catch {
    return { hasResourceCfg: true, maxScriptDepth: 1, maxPackageDepth: 5 };
  }
}

function hashFileSha256(absPath: string): string {
  const hash = crypto.createHash('sha256');
  const buf = fs.readFileSync(absPath);
  hash.update(buf);
  return hash.digest('hex');
}

function findEmptyFoldersInWorker(modsDir: string): string[] {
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
        if (IGNORED_DIR_NAMES.has(entry.name)) {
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

export function executeScanJob(
  input: WorkerScanInput,
  onProgress?: (evt: ScanProgressEvent) => void
): WorkerScanOutput {
  const { modsDir } = input;
  if (!fs.existsSync(modsDir)) {
    throw new Error(`Mods directory does not exist: ${modsDir}`);
  }

  const rules = parseResourceCfg(modsDir);
  const existingMap = new Map(input.existingMeta);
  const allDirs: string[] = [];
  const rawFiles: Array<{
    absFile: string;
    relPath: string;
    fileName: string;
    parsed: NonNullable<ReturnType<typeof parseModFileName>>;
    sizeBytes: number;
    mtimeMs: number;
  }> = [];

  onProgress?.({
    job: 'scan',
    phase: 'Discovering mod files...',
    current: 0,
    total: 0,
  });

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
        allDirs.push(childRel);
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
        rawFiles.push({
          absFile,
          relPath,
          fileName: entry.name,
          parsed,
          sizeBytes: stat.size,
          mtimeMs: Math.floor(stat.mtimeMs),
        });
      }
    }
  }

  walk(modsDir, '');

  const total = rawFiles.length;
  const discovered: WorkerScannedFile[] = [];

  for (let i = 0; i < total; i++) {
    const item = rawFiles[i];
    const activeRelPath = stripOffSuffix(item.relPath);
    const depth = computeSubfolderDepth(item.relPath);
    const maxDepth =
      item.parsed.fileType === 'ts4script' ? rules.maxScriptDepth : rules.maxPackageDepth;

    const prevMeta = existingMap.get(activeRelPath.toLowerCase());
    const detectedCategory =
      prevMeta &&
      prevMeta.detectedCategory !== null &&
      prevMeta.sizeBytes === item.sizeBytes &&
      prevMeta.mtimeMs === item.mtimeMs
        ? prevMeta.detectedCategory
        : classifyModFileCategory(item.absFile, item.parsed.fileType, item.relPath);

    discovered.push({
      relPath: item.relPath,
      activeRelPath,
      fileName: item.fileName,
      canonicalName: item.parsed.canonicalName,
      folderRelPath: getFolderRelPath(item.relPath),
      fileType: item.parsed.fileType,
      isDisabled: item.parsed.isDisabled,
      sizeBytes: item.sizeBytes,
      mtimeMs: item.mtimeMs,
      depth,
      depthExceeded: depth > maxDepth,
      detectedCategory,
    });

    if (total >= 150 && (i % 100 === 0 || i === total - 1)) {
      onProgress?.({
        job: 'scan',
        phase: 'Indexing & categorizing mods...',
        current: i + 1,
        total,
        detail: item.fileName,
      });
    }
  }

  return {
    maxScriptDepth: rules.maxScriptDepth,
    maxPackageDepth: rules.maxPackageDepth,
    allDirs,
    discovered,
  };
}

export function executeHealthJob(
  input: WorkerHealthInput,
  onProgress?: (evt: ScanProgressEvent) => void
): WorkerHealthOutput {
  const { modsDir, files, maxScriptDepth, maxPackageDepth } = input;

  // 1. Depth issues
  onProgress?.({
    job: 'health',
    phase: 'Checking script & package subfolder depths...',
    current: 0,
    total: files.length,
  });

  const depthIssues: DepthIssue[] = [];
  for (const f of files) {
    const maxAllowed = f.fileType === 'ts4script' ? maxScriptDepth : maxPackageDepth;
    if (f.depth <= maxAllowed) continue;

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

  // 2. Two-tier SHA-256 Duplicate Finder
  const bySize = new Map<number, ModFileRecord[]>();
  for (const f of files) {
    if (f.sizeBytes === 0) continue;
    const list = bySize.get(f.sizeBytes) ?? [];
    list.push(f);
    bySize.set(f.sizeBytes, list);
  }

  const hashCandidates: ModFileRecord[] = [];
  for (const group of bySize.values()) {
    if (group.length >= 2) {
      hashCandidates.push(...group);
    }
  }

  const computedHashes: Array<{ fileId: number; sha256: string }> = [];
  const byHash = new Map<string, ModFileRecord[]>();
  for (let i = 0; i < hashCandidates.length; i++) {
    const f = hashCandidates[i];
    let sha = f.sha256;
    if (!sha) {
      const abs = path.join(modsDir, f.relPath);
      if (!fs.existsSync(abs)) continue;
      sha = hashFileSha256(abs);
      computedHashes.push({ fileId: f.id, sha256: sha });
      f.sha256 = sha;
    }
    const list = byHash.get(sha) ?? [];
    list.push(f);
    byHash.set(sha, list);

    if (hashCandidates.length > 0 && (i % 25 === 0 || i === hashCandidates.length - 1)) {
      onProgress?.({
        job: 'health',
        phase: 'Hashing potential duplicates (SHA-256)...',
        current: i + 1,
        total: hashCandidates.length,
        detail: f.fileName,
      });
    }
  }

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

  // 3. DBPF TGI Resource Conflict Scanner
  const activePackages = files.filter((f) => f.fileType === 'package' && !f.isDisabled);
  const tgiOwners = new Map<
    string,
    {
      type: number;
      files: Array<{ fileId: number; relPath: string; isDisabled: boolean; sha256: string | null }>;
    }
  >();

  for (let i = 0; i < activePackages.length; i++) {
    const f = activePackages[i];
    const abs = path.join(modsDir, f.relPath);
    if (fs.existsSync(abs)) {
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

    if (activePackages.length > 0 && (i % 50 === 0 || i === activePackages.length - 1)) {
      onProgress?.({
        job: 'health',
        phase: 'Scanning DBPF resource conflicts...',
        current: i + 1,
        total: activePackages.length,
        detail: f.fileName,
      });
    }
  }

  const conflictGroups: ConflictGroup[] = [];
  for (const [resourceKey, bucket] of tgiOwners.entries()) {
    if (bucket.files.length < 2) continue;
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

  // 4. Empty folders
  onProgress?.({
    job: 'health',
    phase: 'Checking for empty folders...',
    current: 1,
    total: 1,
  });
  const emptyFolders = findEmptyFoldersInWorker(modsDir);

  return {
    depthIssues,
    duplicateGroups,
    conflictGroups,
    emptyFolders,
    computedHashes,
  };
}

export function executePreviewJob(
  input: WorkerPreviewInput,
  onProgress?: (evt: ScanProgressEvent) => void
): ModsFolderPreview {
  const { modsDir } = input;
  if (!fs.existsSync(modsDir)) {
    throw new Error(`Folder does not exist: ${modsDir}`);
  }

  const rules = parseResourceCfg(modsDir);
  const topFolders = new Set<string>();
  let totalFiles = 0;
  let disabledFiles = 0;
  let scriptFiles = 0;
  let depthWarnings = 0;
  let totalSizeBytes = 0;

  onProgress?.({
    job: 'preview',
    phase: 'Inspecting folder (read-only preview)...',
    current: 0,
    total: 0,
  });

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
        if (!relDir) topFolders.add(entry.name);
        const childRel = relDir ? `${relDir}/${entry.name}` : entry.name;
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
        const depth = computeSubfolderDepth(relPath);
        const maxDepth =
          parsed.fileType === 'ts4script' ? rules.maxScriptDepth : rules.maxPackageDepth;

        totalFiles += 1;
        totalSizeBytes += stat.size;
        if (parsed.isDisabled) disabledFiles += 1;
        if (parsed.fileType === 'ts4script') scriptFiles += 1;
        if (depth > maxDepth) depthWarnings += 1;

        if (totalFiles % 250 === 0) {
          onProgress?.({
            job: 'preview',
            phase: `Read-only preview: found ${totalFiles.toLocaleString()} mod files...`,
            current: totalFiles,
            total: 0,
          });
        }
      }
    }
  }

  walk(modsDir, '');

  // Detect parent Sims 4 user data folder if present (contains saves/, Options.ini, or localthumbcache.package)
  const parentDir = path.dirname(modsDir);
  const looksLikeSims4DataDir =
    path.basename(parentDir).toLowerCase() === 'the sims 4' ||
    fs.existsSync(path.join(parentDir, 'localthumbcache.package')) ||
    fs.existsSync(path.join(parentDir, 'Options.ini')) ||
    fs.existsSync(path.join(parentDir, 'saves'));

  const sortedTopFolders = Array.from(topFolders).sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: 'base' })
  );

  return {
    modsDir,
    gameDataDir: looksLikeSims4DataDir ? parentDir : null,
    totalFiles,
    enabledFiles: totalFiles - disabledFiles,
    disabledFiles,
    scriptFiles,
    packageFiles: totalFiles - scriptFiles,
    depthWarnings,
    totalSizeBytes,
    topLevelFolders: sortedTopFolders.length,
    sampleFolders: sortedTopFolders.slice(0, 8),
    hasResourceCfg: rules.hasResourceCfg,
    maxScriptDepth: rules.maxScriptDepth,
    maxPackageDepth: rules.maxPackageDepth,
  };
}

export function executeFingerprintJob(
  input: WorkerFingerprintInput,
  onProgress?: (evt: ScanProgressEvent) => void
): WorkerFingerprintOutput {
  const results: Array<{ fileId: number; cfFingerprint: number }> = [];
  const newlyComputed: Array<{ fileId: number; cfFingerprint: number }> = [];
  const total = input.files.length;

  onProgress?.({
    job: 'curseforge',
    phase: 'Computing CurseForge MurmurHash2 fingerprints...',
    current: 0,
    total,
  });

  for (let i = 0; i < total; i++) {
    const f = input.files[i];
    if (f.cfFingerprint != null && f.cfFingerprint > 0) {
      results.push({ fileId: f.fileId, cfFingerprint: f.cfFingerprint });
    } else {
      const abs = path.join(input.modsDir, f.relPath);
      if (fs.existsSync(abs)) {
        try {
          const fp = calculateCurseForgeFingerprintFile(abs);
          results.push({ fileId: f.fileId, cfFingerprint: fp });
          newlyComputed.push({ fileId: f.fileId, cfFingerprint: fp });
        } catch {
          // ignore unreadable file
        }
      }
    }

    if (total > 0 && (i % 50 === 0 || i === total - 1)) {
      onProgress?.({
        job: 'curseforge',
        phase: 'Computing CurseForge MurmurHash2 fingerprints...',
        current: i + 1,
        total,
        detail: f.fileName,
      });
    }
  }

  return { results, newlyComputed };
}

// Worker thread entrypoint when executed as dist-electron/scan-worker.cjs
if (parentPort) {
  const port = parentPort;
  port.on('message', (req: WorkerRequest) => {
    try {
      const emitProgress = (evt: ScanProgressEvent) => {
        port.postMessage({ kind: 'progress', event: evt });
      };
      if (req.type === 'scan') {
        const result = executeScanJob(req, emitProgress);
        port.postMessage({ kind: 'result', data: result });
      } else if (req.type === 'health') {
        const result = executeHealthJob(req, emitProgress);
        port.postMessage({ kind: 'result', data: result });
      } else if (req.type === 'preview') {
        const result = executePreviewJob(req, emitProgress);
        port.postMessage({ kind: 'result', data: result });
      } else if (req.type === 'fingerprint') {
        const result = executeFingerprintJob(req, emitProgress);
        port.postMessage({ kind: 'result', data: result });
      }
    } catch (err) {
      port.postMessage({
        kind: 'error',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
}
