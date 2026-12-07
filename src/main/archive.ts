import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import AdmZip from 'adm-zip';
import { path7za } from '7zip-bin';
import { createExtractorFromData } from 'node-unrar-js';
import { parseModFileName, toPosixRelPath } from '../shared/normalize';
import type { ArchiveReadmeFile, CompanionFileKind, ModFileType } from '../shared/types';

export interface StagedModFile {
  stagedAbsPath: string;
  relPathInArchive: string;
  fileName: string;
  fileType: ModFileType;
  isDisabledInArchive: boolean;
  canonicalName: string;
  sizeBytes: number;
}

export interface ExtractedCompanionFile {
  fileName: string;
  archiveRelPath: string;
  stagedAbsPath: string;
  sizeBytes: number;
  kind: CompanionFileKind;
}

export interface ExtractedArchiveResult {
  stagingDir: string;
  flattenedFrom: string | null;
  files: StagedModFile[];
  readmeFiles: ArchiveReadmeFile[];
  companionFiles: ExtractedCompanionFile[];
  skippedNonModCount: number;
}

const IGNORED_ENTRIES = new Set(['__MACOSX', '.DS_Store', 'Thumbs.db', 'desktop.ini']);
const TEXT_README_EXTS = new Set(['.txt', '.md']);
const DOC_README_EXTS = new Set(['.pdf', '.rtf', '.docx']);
const MCCC_CONFIG_FILES = new Set(['mc_dresser.cfg', 'mc_settings.cfg', 'mc_tuner.cfg']);
const COMPANION_CONFIG_EXTS = new Set(['.cfg', '.ini', '.json', '.settings', '.wws']);
const IGNORED_CONFIG_NAMES = new Set(['resource.cfg', 'manifest.json', 'package.json']);
const TRAY_FILE_EXTS = new Set([
  '.trayitem',
  '.blueprint',
  '.householdbinary',
  '.bpi',
  '.hhi',
  '.sgi',
  '.rmi',
]);
const URGENT_README_NAME_RE =
  /(?:read[\s_-]?me|please[\s_-]?read|only[\s_-]?one|\bonly\b|important|warning|choose|pick|conflict|instruction|how[\s_-]?to|attention|notice|must[\s_-]?read)/i;
const MAX_README_TEXT_BYTES = 16 * 1024;

let unrarWasmCache: ArrayBuffer | null = null;

function toUnpackedAsarPath(filePath: string): string {
  const unpacked = filePath.replace(/app\.asar([\\/])/i, 'app.asar.unpacked$1');
  if (unpacked !== filePath && fs.existsSync(unpacked)) {
    return unpacked;
  }
  return filePath;
}

function loadUnrarWasm(): ArrayBuffer {
  if (unrarWasmCache) return unrarWasmCache;
  const rawCandidates = [
    path.join(__dirname, '..', 'node_modules', 'node-unrar-js', 'dist', 'js', 'unrar.wasm'),
    path.join(process.cwd(), 'node_modules', 'node-unrar-js', 'dist', 'js', 'unrar.wasm'),
  ];
  const candidates = rawCandidates.flatMap((c) => [toUnpackedAsarPath(c), c]);
  let wasmPath: string | null = null;
  for (const c of candidates) {
    if (fs.existsSync(c)) {
      wasmPath = c;
      break;
    }
  }
  if (!wasmPath) {
    wasmPath = toUnpackedAsarPath(require.resolve('node-unrar-js/dist/js/unrar.wasm'));
  }
  const buf = fs.readFileSync(wasmPath);
  unrarWasmCache = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  return unrarWasmCache;
}

export function assertSafeExtractPath(rootDir: string, entryRelPath: string): string {
  if (!entryRelPath || entryRelPath.includes('\0')) {
    throw new Error(`Blocked unsafe archive path: ${entryRelPath}`);
  }
  const normalizedEntry = entryRelPath.replace(/\\/g, '/');
  if (
    normalizedEntry.startsWith('/') ||
    /^[a-zA-Z]:/.test(normalizedEntry) ||
    path.isAbsolute(entryRelPath) ||
    normalizedEntry.split('/').some((seg) => seg === '..')
  ) {
    throw new Error(`Blocked unsafe archive path traversal: ${entryRelPath}`);
  }
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(resolvedRoot, normalizedEntry);
  if (!resolvedTarget.startsWith(resolvedRoot + path.sep)) {
    throw new Error(`Blocked unsafe archive path traversal: ${entryRelPath}`);
  }
  return resolvedTarget;
}

async function extractRarArchive(archivePath: string, outDir: string): Promise<void> {
  const resolvedRoot = path.resolve(outDir);
  const data = fs.readFileSync(archivePath);
  const arrayBuffer = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
  const extractor = await createExtractorFromData({
    wasmBinary: loadUnrarWasm(),
    data: arrayBuffer,
  });
  const extracted = extractor.extract();
  for (const file of extracted.files) {
    if (file.fileHeader.flags.directory) continue;
    const safeName = assertSafeExtractPath(resolvedRoot, file.fileHeader.name);
    const targetPath = path.resolve(resolvedRoot, path.relative(resolvedRoot, safeName));
    if (!targetPath.startsWith(resolvedRoot + path.sep)) {
      throw new Error(`Blocked unsafe archive path traversal: ${file.fileHeader.name}`);
    }
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    if (file.extraction) {
      fs.writeFileSync(targetPath, Buffer.from(file.extraction));
    }
  }
}

function extractZipArchive(archivePath: string, outDir: string): void {
  const resolvedRoot = path.resolve(outDir);
  const zip = new AdmZip(archivePath);
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    const entryName = entry.entryName.replace(/\\/g, '/');
    if (entryName.split('/').some((part) => IGNORED_ENTRIES.has(part))) continue;
    const safePath = assertSafeExtractPath(resolvedRoot, entryName);
    const targetPath = path.resolve(resolvedRoot, path.relative(resolvedRoot, safePath));
    if (!targetPath.startsWith(resolvedRoot + path.sep)) {
      throw new Error(`Blocked unsafe archive path traversal: ${entryName}`);
    }
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, entry.getData());
  }
}

function extract7zArchive(archivePath: string, outDir: string): void {
  fs.mkdirSync(outDir, { recursive: true });
  const binPath = toUnpackedAsarPath(path7za);
  execFileSync(binPath, ['x', archivePath, `-o${outDir}`, '-y'], {
    stdio: 'pipe',
    windowsHide: true,
  });
}

/**
 * Extract a downloaded mod archive (.zip, .rar, .7z) or single mod file (.package/.ts4script)
 * into a temporary staging directory, optionally stripping redundant single-child wrapper folders.
 */
export async function extractModArchive(
  archivePath: string,
  stagingDir: string,
  autoFlatten = true
): Promise<ExtractedArchiveResult> {
  fs.mkdirSync(stagingDir, { recursive: true });
  const rawExtractDir = path.join(stagingDir, 'raw');
  fs.mkdirSync(rawExtractDir, { recursive: true });

  const fileName = path.basename(archivePath);
  const ext = path.extname(fileName).toLowerCase();

  if (parseModFileName(fileName)) {
    // Direct .package or .ts4script download (not archived)
    fs.copyFileSync(archivePath, path.join(rawExtractDir, fileName));
  } else if (ext === '.zip') {
    extractZipArchive(archivePath, rawExtractDir);
  } else if (ext === '.rar') {
    await extractRarArchive(archivePath, rawExtractDir);
  } else if (ext === '.7z') {
    extract7zArchive(archivePath, rawExtractDir);
  } else {
    throw new Error(
      `Unsupported file type "${ext || fileName}". Supported: .zip, .rar, .7z, .package, .ts4script`
    );
  }

  // Collect all extracted files (plus ReadMe docs & optional companion config/Tray files)
  const allFoundModFiles: Array<{ absPath: string; relPath: string }> = [];
  const readmeFiles: ArchiveReadmeFile[] = [];
  const companionFiles: ExtractedCompanionFile[] = [];
  let skippedNonModCount = 0;

  function walk(dir: string, relDir: string): void {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (IGNORED_ENTRIES.has(entry.name)) continue;
      const abs = path.join(dir, entry.name);
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(abs, rel);
      } else if (entry.isFile()) {
        if (parseModFileName(entry.name)) {
          allFoundModFiles.push({ absPath: abs, relPath: toPosixRelPath(rel) });
        } else {
          skippedNonModCount += 1;
          const fileExt = path.extname(entry.name).toLowerCase();
          const lowerName = entry.name.toLowerCase();
          if (TEXT_README_EXTS.has(fileExt) || DOC_README_EXTS.has(fileExt)) {
            try {
              const stat = fs.statSync(abs);
              const isText = TEXT_README_EXTS.has(fileExt);
              let content: string | null = null;
              let truncated = false;
              if (isText && stat.size > 0 && stat.size <= 512 * 1024) {
                const rawBuf = fs.readFileSync(abs);
                truncated = rawBuf.length > MAX_README_TEXT_BYTES;
                const slice = truncated ? rawBuf.subarray(0, MAX_README_TEXT_BYTES) : rawBuf;
                content = slice
                  .toString('utf8')
                  .replace(/^\uFEFF/, '')
                  .replace(/\r\n/g, '\n')
                  .trim();
              }
              if (content || !isText) {
                readmeFiles.push({
                  fileName: entry.name,
                  relPath: toPosixRelPath(rel),
                  stagedAbsPath: abs,
                  content,
                  truncated,
                  isUrgent: URGENT_README_NAME_RE.test(entry.name),
                  sizeBytes: stat.size,
                });
              }
            } catch {
              // ignore unreadable text attachment
            }
          } else if (
            MCCC_CONFIG_FILES.has(lowerName) ||
            (COMPANION_CONFIG_EXTS.has(fileExt) && !IGNORED_CONFIG_NAMES.has(lowerName)) ||
            TRAY_FILE_EXTS.has(fileExt)
          ) {
            try {
              const stat = fs.statSync(abs);
              const kind: CompanionFileKind = MCCC_CONFIG_FILES.has(lowerName)
                ? 'mccc_config'
                : TRAY_FILE_EXTS.has(fileExt)
                  ? 'tray_file'
                  : 'mod_config';
              companionFiles.push({
                fileName: entry.name,
                archiveRelPath: toPosixRelPath(rel),
                stagedAbsPath: abs,
                sizeBytes: stat.size,
                kind,
              });
            } catch {
              // ignore unreadable companion file
            }
          }
        }
      }
    }
  }

  walk(rawExtractDir, '');

  readmeFiles.sort((a, b) => {
    if (a.isUrgent !== b.isUrgent) return a.isUrgent ? -1 : 1;
    return a.fileName.localeCompare(b.fileName, undefined, { sensitivity: 'base' });
  });

  // Smart-flatten redundant common wrapper directories (e.g. "WickedWhimsMod_v185k/...")
  let flattenedFrom: string | null = null;
  const strippedSegments: string[] = [];

  if (autoFlatten && allFoundModFiles.length > 0) {
    while (true) {
      const firstSegments = new Set<string>();
      let allHaveFolder = true;
      for (const f of allFoundModFiles) {
        const parts = f.relPath.split('/');
        if (parts.length < 2) {
          allHaveFolder = false;
          break;
        }
        firstSegments.add(parts[0]);
      }
      if (!allHaveFolder || firstSegments.size !== 1) break;

      const commonPrefix = Array.from(firstSegments)[0];
      strippedSegments.push(commonPrefix);
      for (const f of allFoundModFiles) {
        f.relPath = f.relPath.slice(commonPrefix.length + 1);
      }
    }
  }

  if (strippedSegments.length > 0) {
    flattenedFrom = strippedSegments.join('/');
  }

  const files: StagedModFile[] = allFoundModFiles.map((f) => {
    const parsed = parseModFileName(path.basename(f.relPath))!;
    const stat = fs.statSync(f.absPath);
    return {
      stagedAbsPath: f.absPath,
      relPathInArchive: f.relPath,
      fileName: path.basename(f.relPath),
      fileType: parsed.fileType,
      isDisabledInArchive: parsed.isDisabled,
      canonicalName: parsed.canonicalName,
      sizeBytes: stat.size,
    };
  });

  files.sort((a, b) => a.relPathInArchive.localeCompare(b.relPathInArchive));

  return {
    stagingDir,
    flattenedFrom,
    files,
    readmeFiles,
    companionFiles,
    skippedNonModCount,
  };
}
