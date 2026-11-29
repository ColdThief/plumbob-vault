import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import AdmZip from 'adm-zip';
import { path7za } from '7zip-bin';
import { createExtractorFromData } from 'node-unrar-js';
import { parseModFileName, toPosixRelPath } from '../shared/normalize';
import type { ModFileType } from '../shared/types';

export interface StagedModFile {
  stagedAbsPath: string;
  relPathInArchive: string;
  fileName: string;
  fileType: ModFileType;
  isDisabledInArchive: boolean;
  canonicalName: string;
  sizeBytes: number;
}

export interface ExtractedArchiveResult {
  stagingDir: string;
  flattenedFrom: string | null;
  files: StagedModFile[];
  skippedNonModCount: number;
}

const IGNORED_ENTRIES = new Set(['__MACOSX', '.DS_Store', 'Thumbs.db']);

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

function assertSafeExtractPath(rootDir: string, entryRelPath: string): string {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(resolvedRoot, entryRelPath);
  if (
    resolvedTarget !== resolvedRoot &&
    !resolvedTarget.startsWith(resolvedRoot + path.sep)
  ) {
    throw new Error(`Blocked unsafe archive path traversal: ${entryRelPath}`);
  }
  return resolvedTarget;
}

async function extractRarArchive(archivePath: string, outDir: string): Promise<void> {
  const data = fs.readFileSync(archivePath);
  const arrayBuffer = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
  const extractor = await createExtractorFromData({
    wasmBinary: loadUnrarWasm(),
    data: arrayBuffer,
  });
  const extracted = extractor.extract();
  for (const file of extracted.files) {
    if (file.fileHeader.flags.directory) continue;
    const targetPath = assertSafeExtractPath(outDir, file.fileHeader.name);
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    if (file.extraction) {
      fs.writeFileSync(targetPath, Buffer.from(file.extraction));
    }
  }
}

function extractZipArchive(archivePath: string, outDir: string): void {
  const zip = new AdmZip(archivePath);
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    const entryName = entry.entryName.replace(/\\/g, '/');
    if (entryName.split('/').some((part) => IGNORED_ENTRIES.has(part))) continue;
    const targetPath = assertSafeExtractPath(outDir, entryName);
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

  // Collect all extracted files
  const allFoundModFiles: Array<{ absPath: string; relPath: string }> = [];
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
        }
      }
    }
  }

  walk(rawExtractDir, '');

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
    skippedNonModCount,
  };
}
