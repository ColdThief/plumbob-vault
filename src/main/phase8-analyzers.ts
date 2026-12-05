import fs from 'node:fs';
import path from 'node:path';
import type {
  BrowserCatalogItem,
  CreatorCollectionCompareResult,
  CreatorCompareEntry,
  DependencyCheckReport,
  MissingDependencyIssue,
  MissingMeshIssue,
  ModCategory,
  ModFileRecord,
  ModListImportComparison,
  ModListImportItemResult,
  PortableModList,
  PortableModListItem,
  SourceSite,
  TrackedModRecord,
  TrayCcMatch,
  TrayEntryRecord,
  TrayInspectReport,
  TrayItemKind,
  VaultBackupBundle,
  VaultRestoreResult,
} from '../shared/types';
import {
  canonicalSourceUrlKey,
  checkRequirementInstalled,
  detectSourceSite,
  normalizeAuthorKey,
  normalizeFileMatchText,
} from '../shared/normalize';
import { APP_VERSION } from '../shared/version';
import type { AppDatabase } from './db';
import {
  formatTgiKey,
  readDbpfEntryPayloads,
  readDbpfIndex,
  type DbpfIndexEntry,
} from './dbpf';

// ==================== 1. Tray / Household & Lot CC Inspector ====================

const TRAY_FILE_RE = /^0x([0-9a-f]{8})!0x([0-9a-f]{16})\.([a-z0-9]+)$/i;

const TRAY_CC_RESOURCE_TYPES = new Set<number>([
  0x034aeecb, // CASP (CAS Part)
  0x319e4f1d, // COBJ (Object Catalog)
  0xc0db5ae7, // OBJD (Object Definition)
  0x0354796a, // SkinTone
  0x9d1ab874, // Sculpt
  0xc5f6763e, // SimModifier
  0x062c8204, // CAS Preset
  0xb4f762c9, // CFLR (Floor)
  0xd5f0f921, // CWAL (Wall)
  0x0418fe2a, // CFEN (Fence)
  0x9a20cd1c, // CSTR (Stairs)
  0x9151e6bc, // CRTR (Roof Trim)
  0x2fae983e, // CFND (Foundation)
  0xebcbb16c, // CTRN (Terrain Paint)
  0x1c1cf1f7, // CRST (Railing)
  0x1d6df1cf, // CRPT (Roof Pattern)
  0x3f0c529a, // CCOL (Column)
  0x76bcf80c, // CSPN (Spandrel)
]);

interface ParsedTrayMeta {
  kind: TrayItemKind;
  name: string;
  description: string;
  creatorName: string;
  timestampMs: number | null;
}

function readVarint(buf: Buffer, start: number): { value: bigint; next: number } | null {
  let result = 0n;
  let shift = 0n;
  let pos = start;
  while (pos < buf.length && shift <= 63n) {
    const byte = buf[pos++];
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { value: BigInt.asUintN(64, result), next: pos };
    }
    shift += 7n;
  }
  return null;
}

function trayTypeCodeToKind(code: number): TrayItemKind {
  if (code === 1) return 'household';
  if (code === 2) return 'lot';
  if (code === 3) return 'room';
  return 'unknown';
}

/**
 * Pure-TypeScript parser for Sims 4 `.trayitem` files (8-byte header + Protobuf TrayMetadata).
 */
export function parseTrayItemMetadata(buf: Buffer, fallbackKind: TrayItemKind): ParsedTrayMeta {
  const result: ParsedTrayMeta = {
    kind: fallbackKind,
    name: '',
    description: '',
    creatorName: '',
    timestampMs: null,
  };

  if (buf.length < 10) return result;

  // Standard Sims 4 .trayitem header: uint32 type + uint32 protobuf byte length
  let pos = 0;
  let end = buf.length;
  const hdrType = buf.readUInt32LE(0);
  const hdrLen = buf.readUInt32LE(4);
  if (hdrType >= 1 && hdrType <= 5 && hdrLen > 0 && 8 + hdrLen <= buf.length) {
    if (result.kind === 'unknown') {
      result.kind = trayTypeCodeToKind(hdrType);
    }
    pos = 8;
    end = 8 + hdrLen;
  }

  let steps = 0;
  while (pos < end && steps < 2000) {
    steps += 1;
    const tagRes = readVarint(buf, pos);
    if (!tagRes) break;
    pos = tagRes.next;

    const fieldNum = Number(tagRes.value >> 3n);
    const wireType = Number(tagRes.value & 7n);

    if (wireType === 0) {
      const val = readVarint(buf, pos);
      if (!val) break;
      pos = val.next;
      if (fieldNum === 1 && result.kind === 'unknown') {
        result.kind = trayTypeCodeToKind(Number(val.value));
      } else if (fieldNum === 9) {
        const num = Number(val.value);
        if (num > 1_000_000_000 && num < 10_000_000_000) {
          result.timestampMs = num * 1000;
        } else if (num >= 1_000_000_000_000 && num < 10_000_000_000_000) {
          result.timestampMs = num;
        }
      }
    } else if (wireType === 1) {
      if (pos + 8 > end) break;
      pos += 8;
    } else if (wireType === 2) {
      const lenRes = readVarint(buf, pos);
      if (!lenRes) break;
      pos = lenRes.next;
      const len = Number(lenRes.value);
      if (len < 0 || pos + len > end) break;
      const slice = buf.subarray(pos, pos + len);
      pos += len;

      if (fieldNum === 4 && !result.name) {
        const s = slice.toString('utf8').replace(/\0/g, '').trim();
        if (s) result.name = s;
      } else if (fieldNum === 5 && !result.description) {
        const s = slice.toString('utf8').replace(/\0/g, '').trim();
        if (s) result.description = s;
      } else if (fieldNum === 6 && !result.creatorName) {
        const s = slice.toString('utf8').replace(/\0/g, '').trim();
        if (s) result.creatorName = s;
      }
    } else if (wireType === 5) {
      if (pos + 4 > end) break;
      pos += 4;
    } else {
      break;
    }
  }

  return result;
}

/**
 * Scan a Tray binary payload for 64-bit resource instance IDs that exist in our indexed Mods/ CC map.
 * Scans both Protobuf varints/fixed64 values and 64-bit little-endian values with a fast low-32 prefilter.
 */
function scanBufferForIndexedInstanceIds(
  buf: Buffer,
  lo32Filter: Set<number>,
  instanceMap: Map<bigint, ModFileRecord[]>,
  hitCountsByFileId: Map<number, number>
): number {
  const seenInstances = new Set<bigint>();
  const recordHit = (val: bigint) => {
    if (seenInstances.has(val)) return;
    const files = instanceMap.get(val);
    if (!files) return;
    seenInstances.add(val);
    for (const f of files) {
      hitCountsByFileId.set(f.id, (hitCountsByFileId.get(f.id) ?? 0) + 1);
    }
  };

  // Pass 1: Fast 8-byte little-endian scan using low-32 prefilter (catches fixed64 + raw binary tables)
  if (buf.length >= 8 && lo32Filter.size > 0) {
    const limit = buf.length - 8;
    for (let i = 0; i <= limit; i += 1) {
      const lo = buf.readUInt32LE(i);
      if (!lo32Filter.has(lo)) continue;
      const val = buf.readBigUInt64LE(i);
      recordHit(val);
    }
  }

  // Pass 2: Protobuf varint scan (catches varint-encoded 64-bit CASP/OBJD IDs inside .householdbinary/.blueprint)
  // Also count plausible high-entropy 64-bit varint IDs with custom high-bit (>= 0x80000000_00000000) not found in Mods/
  let unmatchedCustomCandidates = 0;
  let pos = 0;
  while (pos < buf.length) {
    // Only inspect bytes that can start a multi-byte 64-bit varint (>= 8 bytes = high bit set)
    if ((buf[pos] & 0x80) === 0) {
      pos += 1;
      continue;
    }
    const res = readVarint(buf, pos);
    if (res && res.next - pos >= 8 && res.next - pos <= 10) {
      const val = res.value;
      if (val > 0x0000ffff_00000000n) {
        if (instanceMap.has(val)) {
          recordHit(val);
        }
      }
      pos = res.next;
    } else {
      pos += 1;
    }
  }

  // Count distinct matched IDs vs unmatched custom references
  void unmatchedCustomCandidates;
  return seenInstances.size;
}

export function inspectTrayItems(
  db: AppDatabase,
  modsDir: string,
  gameDataDir: string | null
): TrayInspectReport {
  const scannedAt = new Date().toISOString();
  if (!gameDataDir || !fs.existsSync(gameDataDir)) {
    return {
      gameDataDir: null,
      trayDir: null,
      items: [],
      indexedPackageCount: 0,
      scannedAt,
    };
  }

  const trayDir = path.join(gameDataDir, 'Tray');
  if (!fs.existsSync(trayDir)) {
    return {
      gameDataDir,
      trayDir,
      items: [],
      indexedPackageCount: 0,
      scannedAt,
    };
  }

  // Group Tray files by itemId
  const groups = new Map<
    string,
    {
      trayId: string;
      typeHex: string;
      files: Array<{ name: string; ext: string; absPath: string; sizeBytes: number; mtimeMs: number }>;
    }
  >();

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(trayDir, { withFileTypes: true });
  } catch {
    return { gameDataDir, trayDir, items: [], indexedPackageCount: 0, scannedAt };
  }

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const match = TRAY_FILE_RE.exec(entry.name);
    if (!match) continue;
    const typeHex = match[1].toLowerCase();
    const idHex = match[2].toLowerCase();
    const ext = match[3].toLowerCase();
    const key = `${typeHex}!${idHex}`;
    const absPath = path.join(trayDir, entry.name);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(absPath);
    } catch {
      continue;
    }
    const bucket = groups.get(key) ?? { trayId: `0x${idHex}`, typeHex, files: [] };
    bucket.files.push({
      name: entry.name,
      ext,
      absPath,
      sizeBytes: stat.size,
      mtimeMs: stat.mtimeMs,
    });
    groups.set(key, bucket);
  }

  if (groups.size === 0) {
    return { gameDataDir, trayDir, items: [], indexedPackageCount: 0, scannedAt };
  }

  // Build fast 64-bit Instance ID -> ModFileRecord[] index across ALL Mods/ .package files (active + *OFF)
  const modFiles = db.listModFiles();
  const trackedMods = db.listTrackedMods();
  const trackedById = new Map<number, TrackedModRecord>(trackedMods.map((m) => [m.id, m]));

  const instanceMap = new Map<bigint, ModFileRecord[]>();
  const lo32Filter = new Set<number>();
  let indexedPackageCount = 0;

  for (const mf of modFiles) {
    if (mf.fileType !== 'package') continue;
    const abs = path.join(modsDir, mf.relPath);
    if (!fs.existsSync(abs)) continue;
    const idx = readDbpfIndex(abs);
    if (idx.length === 0) continue;
    indexedPackageCount += 1;

    const fileSeen = new Set<bigint>();
    for (const e of idx) {
      if (!TRAY_CC_RESOURCE_TYPES.has(e.type >>> 0)) continue;
      // Ignore small/non-FNV64 placeholder IDs to prevent binary false matches
      if (e.instance <= 0x0000ffff_00000000n) continue;
      if (fileSeen.has(e.instance)) continue;
      fileSeen.add(e.instance);

      const list = instanceMap.get(e.instance) ?? [];
      list.push(mf);
      instanceMap.set(e.instance, list);
      lo32Filter.add(Number(e.instance & 0xffffffffn) >>> 0);
    }
  }

  const fileById = new Map<number, ModFileRecord>(modFiles.map((f) => [f.id, f]));
  const items: TrayEntryRecord[] = [];

  for (const bucket of groups.values()) {
    const fallbackKind = trayTypeCodeToKind(parseInt(bucket.typeHex, 16));
    const trayItemFile = bucket.files.find((f) => f.ext === 'trayitem');

    let parsedMeta: ParsedTrayMeta = {
      kind: fallbackKind,
      name: '',
      description: '',
      creatorName: '',
      timestampMs: null,
    };

    const hitCountsByFileId = new Map<number, number>();
    let maxMtime = 0;
    let totalSizeBytes = 0;

    for (const tf of bucket.files) {
      totalSizeBytes += tf.sizeBytes;
      if (tf.mtimeMs > maxMtime) maxMtime = tf.mtimeMs;
    }

    if (trayItemFile) {
      try {
        const metaBuf = fs.readFileSync(trayItemFile.absPath);
        parsedMeta = parseTrayItemMetadata(metaBuf, fallbackKind);
        scanBufferForIndexedInstanceIds(metaBuf, lo32Filter, instanceMap, hitCountsByFileId);
      } catch {
        // ignore unreadable trayitem
      }
    }

    // Scan binary payload files (.householdbinary, .blueprint, .room, .bpi, .hhi, .sgi, .rmi)
    for (const tf of bucket.files) {
      if (tf.ext === 'trayitem') continue;
      // Skip thumbnail image blobs (.sgi/.hhi/.bpi/.rmi are mostly thumbnails/metadata, scan <= 16 MB)
      if (tf.sizeBytes > 16 * 1024 * 1024) continue;
      if (!['householdbinary', 'blueprint', 'room', 'bpi', 'hhi', 'sgi', 'rmi'].includes(tf.ext)) {
        continue;
      }
      try {
        const buf = fs.readFileSync(tf.absPath);
        scanBufferForIndexedInstanceIds(buf, lo32Filter, instanceMap, hitCountsByFileId);
      } catch {
        // ignore unreadable payload
      }
    }

    const matchedCc: TrayCcMatch[] = [];
    for (const [fileId, matchedResourceCount] of hitCountsByFileId.entries()) {
      const mf = fileById.get(fileId);
      if (!mf) continue;
      const tm = mf.trackedModId !== null ? trackedById.get(mf.trackedModId) ?? null : null;
      matchedCc.push({
        fileId: mf.id,
        relPath: mf.relPath,
        fileName: mf.fileName,
        isDisabled: mf.isDisabled,
        category: mf.category,
        trackedModId: tm?.id ?? null,
        trackedModName: tm?.name ?? null,
        author: tm?.author || null,
        matchedResourceCount,
      });
    }

    matchedCc.sort((a, b) => {
      if (a.isDisabled !== b.isDisabled) return a.isDisabled ? -1 : 1;
      return a.fileName.localeCompare(b.fileName, undefined, { sensitivity: 'base' });
    });

    const disabledCcCount = matchedCc.filter((c) => c.isDisabled).length;
    const kindLabel =
      parsedMeta.kind === 'household'
        ? 'Household'
        : parsedMeta.kind === 'lot'
          ? 'Lot'
          : parsedMeta.kind === 'room'
            ? 'Room'
            : 'Tray Item';

    items.push({
      trayId: bucket.trayId,
      kind: parsedMeta.kind,
      name: parsedMeta.name || `${kindLabel} (${bucket.trayId})`,
      creatorName: parsedMeta.creatorName || '',
      description: parsedMeta.description || '',
      modifiedMs: parsedMeta.timestampMs || maxMtime,
      trayFiles: bucket.files.map((f) => f.name).sort(),
      totalSizeBytes,
      matchedCc,
      disabledCcCount,
      unmatchedCustomIdCount: 0,
    });
  }

  items.sort((a, b) => {
    if (b.matchedCc.length !== a.matchedCc.length) return b.matchedCc.length - a.matchedCc.length;
    return b.modifiedMs - a.modifiedMs;
  });

  return {
    gameDataDir,
    trayDir,
    items,
    indexedPackageCount,
    scannedAt,
  };
}

// ==================== 2. Dependency & Missing Mesh Checker ====================

const TYPE_CASP = 0x034aeecb;
const TYPE_GEOM = 0x015a1849;
const TYPE_COBJ = 0x319e4f1d;
const TYPE_OBJD = 0xc0db5ae7;
const TYPE_MODL = 0x01661233;
const TYPE_MLOD = 0x01d10f34;

/**
 * Extract custom-CC GEOM TGI references from a decompressed Sims 4 CASP resource buffer.
 * Only returns GEOM entries whose Group has the custom-content high bit (0x80000000) set,
 * avoiding false positives on EA base-game / pack meshes.
 */
export function extractCustomGeomRefsFromCasp(buf: Buffer): string[] {
  if (buf.length < 12) return [];
  const tgiOffset = buf.readUInt32LE(4);
  const tableStart = 8 + tgiOffset;
  if (tableStart < 8 || tableStart >= buf.length) return [];

  const count = buf.readUInt8(tableStart);
  const entriesStart = tableStart + 1;
  if (count === 0 || entriesStart + count * 16 > buf.length) return [];

  const refs: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const base = entriesStart + i * 16;
    // Sims 4 CASP TGIBlockList uses ITG order: uint64 instance, uint32 type, uint32 group
    const itgInstance = buf.readBigUInt64LE(base);
    const itgType = buf.readUInt32LE(base + 8) >>> 0;
    const itgGroup = buf.readUInt32LE(base + 12) >>> 0;

    if (itgType === TYPE_GEOM) {
      if ((itgGroup & 0x80000000) !== 0 && itgInstance !== 0n) {
        refs.push(formatTgiKey(itgType, itgGroup, itgInstance));
      }
      continue;
    }

    // Fallback check for TGI order (uint32 type, uint32 group, uint64 instance)
    const tgiType = buf.readUInt32LE(base) >>> 0;
    const tgiGroup = buf.readUInt32LE(base + 4) >>> 0;
    const tgiInstance = buf.readBigUInt64LE(base + 8);
    if (tgiType === TYPE_GEOM && (tgiGroup & 0x80000000) !== 0 && tgiInstance !== 0n) {
      refs.push(formatTgiKey(tgiType, tgiGroup, tgiInstance));
    }
  }

  return Array.from(new Set(refs));
}

export function runDependencyAndMeshCheck(
  db: AppDatabase,
  modsDir: string
): DependencyCheckReport {
  const scannedAt = new Date().toISOString();
  const files = db.listModFiles();
  const trackedMods = db.listTrackedMods();
  const trackedById = new Map<number, TrackedModRecord>(trackedMods.map((m) => [m.id, m]));
  const fileByRelLower = new Map<string, ModFileRecord>(
    files.map((f) => [f.relPath.toLowerCase(), f])
  );

  const settings = db.getSettings();
  const ownedPackCodes = settings.ownedPackCodes ?? [];
  const discoveredPacks = settings.discoveredPacks ?? [];

  // ---- Part A: Explicit Mod Dependencies ----
  const missingDependencies: MissingDependencyIssue[] = [];
  for (const mod of trackedMods) {
    // Skip disabled mods with zero active files
    if (mod.filesCount > 0 && mod.disabledFilesCount === mod.filesCount) continue;
    const deps = mod.dependencies ?? [];
    if (deps.length === 0) continue;

    for (const dep of deps) {
      const check = checkRequirementInstalled(
        dep,
        trackedMods.filter((t) => t.id !== mod.id),
        files,
        ownedPackCodes,
        discoveredPacks
      );
      if (check.installed) continue;

      const matchedFile = check.matchedBy
        ? fileByRelLower.get(check.matchedBy.toLowerCase()) ?? null
        : null;

      missingDependencies.push({
        trackedModId: mod.id,
        trackedModName: mod.name,
        trackedModAuthor: mod.author,
        dependencyName: dep.name,
        dependencyUrl: dep.url ?? null,
        status: check.disabledOnly ? 'disabled' : 'missing',
        matchedRelPath: check.matchedBy,
        matchedFileId: matchedFile?.id ?? null,
      });
    }
  }

  // ---- Part B: DBPF Custom Parent Mesh / Recolor Check ----
  const pkgFiles = files.filter((f) => f.fileType === 'package');
  const pkgIndexMap = new Map<number, DbpfIndexEntry[]>();

  // Global providers of GEOM, OBJD, MODL, MLOD (tracking active vs disabled separately)
  const activeGeomKeys = new Set<string>();
  const disabledGeomProvider = new Map<string, ModFileRecord>();

  const activeObjdInstances = new Set<bigint>();
  const disabledObjdProvider = new Map<bigint, ModFileRecord>();

  for (const f of pkgFiles) {
    const abs = path.join(modsDir, f.relPath);
    if (!fs.existsSync(abs)) continue;
    const entries = readDbpfIndex(abs);
    if (entries.length === 0) continue;
    pkgIndexMap.set(f.id, entries);

    for (const e of entries) {
      const t = e.type >>> 0;
      if (t === TYPE_GEOM) {
        if (!f.isDisabled) activeGeomKeys.add(e.tgiKey);
        else if (!disabledGeomProvider.has(e.tgiKey)) disabledGeomProvider.set(e.tgiKey, f);
      } else if (t === TYPE_OBJD || t === TYPE_MODL || t === TYPE_MLOD) {
        if (!f.isDisabled) activeObjdInstances.add(e.instance);
        else if (!disabledObjdProvider.has(e.instance)) disabledObjdProvider.set(e.instance, f);
      }
    }
  }

  const missingMeshes: MissingMeshIssue[] = [];
  let checkedPackages = 0;

  for (const f of pkgFiles) {
    if (f.isDisabled) continue;
    const entries = pkgIndexMap.get(f.id);
    if (!entries) continue;
    checkedPackages += 1;

    const localGeomKeys = new Set<string>();
    const caspEntries: DbpfIndexEntry[] = [];
    const customCobjEntries: DbpfIndexEntry[] = [];
    let hasLocalObjMesh = false;

    for (const e of entries) {
      const t = e.type >>> 0;
      if (t === TYPE_GEOM) localGeomKeys.add(e.tgiKey);
      else if (t === TYPE_CASP) caspEntries.push(e);
      else if (t === TYPE_OBJD || t === TYPE_MODL || t === TYPE_MLOD) hasLocalObjMesh = true;
      else if (t === TYPE_COBJ && ((e.group >>> 0) & 0x80000000) !== 0) {
        customCobjEntries.push(e);
      }
    }

    const tracked = f.trackedModId !== null ? trackedById.get(f.trackedModId) ?? null : null;

    // 1) CASP -> Custom GEOM check (inspect up to first 12 CASP swatches per file for speed)
    if (caspEntries.length > 0) {
      const abs = path.join(modsDir, f.relPath);
      const sampleCasps = caspEntries.slice(0, 12);
      const payloads = readDbpfEntryPayloads(abs, sampleCasps, 512 * 1024);

      const missingGeomSet = new Set<string>();
      let disabledProvider: ModFileRecord | null = null;

      for (const payload of payloads.values()) {
        const refs = extractCustomGeomRefsFromCasp(payload);
        for (const refKey of refs) {
          if (localGeomKeys.has(refKey)) continue;
          if (activeGeomKeys.has(refKey)) continue;
          missingGeomSet.add(refKey);
          if (!disabledProvider) {
            disabledProvider = disabledGeomProvider.get(refKey) ?? null;
          }
        }
      }

      if (missingGeomSet.size > 0) {
        missingMeshes.push({
          fileId: f.id,
          relPath: f.relPath,
          fileName: f.fileName,
          trackedModId: tracked?.id ?? null,
          trackedModName: tracked?.name ?? null,
          resourceKind: 'CASP_GEOM',
          missingKeys: [...missingGeomSet].slice(0, 6),
          status: disabledProvider ? 'disabled' : 'missing',
          disabledProviderFileId: disabledProvider?.id ?? null,
          disabledProviderRelPath: disabledProvider?.relPath ?? null,
        });
      }
    }

    // 2) Custom COBJ recolor without local OBJD/MODL/MLOD -> check matching custom OBJD instance
    if (customCobjEntries.length > 0 && !hasLocalObjMesh) {
      const missingObjKeys: string[] = [];
      let disabledProvider: ModFileRecord | null = null;

      for (const cobj of customCobjEntries.slice(0, 12)) {
        if (activeObjdInstances.has(cobj.instance)) continue;
        missingObjKeys.push(formatTgiKey(TYPE_OBJD, cobj.group, cobj.instance));
        if (!disabledProvider) {
          disabledProvider = disabledObjdProvider.get(cobj.instance) ?? null;
        }
      }

      if (missingObjKeys.length > 0) {
        missingMeshes.push({
          fileId: f.id,
          relPath: f.relPath,
          fileName: f.fileName,
          trackedModId: tracked?.id ?? null,
          trackedModName: tracked?.name ?? null,
          resourceKind: 'COBJ_OBJD',
          missingKeys: Array.from(new Set(missingObjKeys)).slice(0, 6),
          status: disabledProvider ? 'disabled' : 'missing',
          disabledProviderFileId: disabledProvider?.id ?? null,
          disabledProviderRelPath: disabledProvider?.relPath ?? null,
        });
      }
    }
  }

  return {
    missingDependencies,
    missingMeshes,
    checkedTrackedMods: trackedMods.length,
    checkedPackages,
    scannedAt,
  };
}

// ==================== 3. Portable Mod List Sharing & Vault Backup / Restore ====================

export function buildPortableModList(db: AppDatabase): PortableModList {
  const mods = db.listTrackedMods();
  const items: PortableModListItem[] = mods
    .map((m) => ({
      name: m.name,
      author: m.author,
      sourceSite: m.sourceSite,
      sourceUrl: m.sourceUrl,
      sourceExternalId: m.sourceExternalId,
      sourceFilePattern: m.sourceFilePattern ?? null,
      installedVersion: m.installedVersion,
      notes: m.notes || undefined,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

  return {
    format: 'plumbob-vault-modlist-v1',
    exportedAt: new Date().toISOString(),
    appVersion: APP_VERSION,
    modCount: items.length,
    mods: items,
  };
}

export function formatPortableModListMarkdown(list: PortableModList): string {
  const lines: string[] = [
    '# Plumbob Vault — Sims 4 Mod List',
    '',
    `Exported on ${list.exportedAt.slice(0, 10)} • ${list.modCount} tracked mod(s) *(links only — please download directly from creators)*`,
    '',
    '| Mod | Author | Platform | Source Link |',
    '| --- | --- | --- | --- |',
  ];
  const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  for (const m of list.mods) {
    const link = m.sourceUrl ? `[Open Page](${m.sourceUrl})` : '—';
    lines.push(
      `| ${esc(m.name)} | ${esc(m.author || '—')} | ${esc(m.sourceSite)} | ${link} |`
    );
  }
  return `${lines.join('\n')}\n`;
}

export function formatPortableModListHtml(list: PortableModList): string {
  const esc = (s: string) =>
    s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const rows = list.mods
    .map((m) => {
      const linkHtml = m.sourceUrl
        ? `<a href="${esc(m.sourceUrl)}" target="_blank" rel="noopener noreferrer">${esc(m.sourceUrl)}</a>`
        : '—';
      return `<tr><td><strong>${esc(m.name)}</strong></td><td>${esc(m.author || '—')}</td><td>${esc(m.sourceSite)}</td><td>${linkHtml}</td></tr>`;
    })
    .join('\n');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Plumbob Vault — Sims 4 Mod List (${list.modCount} mods)</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #e2e8f0; padding: 24px; }
    h1 { margin: 0 0 6px; color: #34d399; }
    p { color: #94a3b8; margin: 0 0 18px; font-size: 14px; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid #1e293b; }
    th { background: #1e293b; color: #cbd5e1; }
    a { color: #38bdf8; word-break: break-all; }
  </style>
</head>
<body>
  <h1>Plumbob Vault — Sims 4 Mod List</h1>
  <p>Exported ${esc(list.exportedAt.slice(0, 10))} • ${list.modCount} tracked mod(s) (creator source links only)</p>
  <table>
    <thead><tr><th>Mod</th><th>Author</th><th>Platform</th><th>Source Page</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
</body>
</html>`;
}

export function compareImportedModList(
  db: AppDatabase,
  sourceFileName: string,
  parsed: PortableModList
): ModListImportComparison {
  const existingTracked = db.listTrackedMods();
  const existingFiles = db.listModFiles();

  const byUrlKey = new Map<string, TrackedModRecord>();
  const byCfId = new Map<string, TrackedModRecord>();
  const byNameKey = new Map<string, TrackedModRecord>();

  for (const m of existingTracked) {
    if (m.sourceUrl) {
      const k = canonicalSourceUrlKey(m.sourceUrl);
      if (k) byUrlKey.set(k, m);
    }
    if (m.sourceExternalId && m.sourceSite === 'curseforge') {
      byCfId.set(m.sourceExternalId, m);
    }
    byNameKey.set(normalizeFileMatchText(m.name), m);
  }

  const results: ModListImportItemResult[] = [];
  let alreadyTrackedCount = 0;
  let possiblyLocalCount = 0;
  let missingCount = 0;

  for (const item of parsed.mods ?? []) {
    const urlKey = item.sourceUrl ? canonicalSourceUrlKey(item.sourceUrl) : '';
    const matched =
      (urlKey ? byUrlKey.get(urlKey) : undefined) ||
      (item.sourceExternalId && item.sourceSite === 'curseforge'
        ? byCfId.get(item.sourceExternalId)
        : undefined) ||
      byNameKey.get(normalizeFileMatchText(item.name));

    if (matched) {
      alreadyTrackedCount += 1;
      results.push({
        item,
        status: 'already_tracked',
        matchedTrackedModId: matched.id,
        matchedTrackedModName: matched.name,
        matchedLocalHint: null,
      });
      continue;
    }

    // Check if an untracked file on disk looks like this mod
    const localCheck = checkRequirementInstalled(
      { name: item.name, url: item.sourceUrl },
      [],
      existingFiles
    );
    if (localCheck.installed || localCheck.disabledOnly) {
      possiblyLocalCount += 1;
      results.push({
        item,
        status: 'possibly_local',
        matchedTrackedModId: null,
        matchedTrackedModName: null,
        matchedLocalHint: localCheck.matchedBy,
      });
      continue;
    }

    missingCount += 1;
    results.push({
      item,
      status: 'missing',
      matchedTrackedModId: null,
      matchedTrackedModName: null,
      matchedLocalHint: null,
    });
  }

  return {
    sourceFileName,
    exportedAt: parsed.exportedAt ?? null,
    totalCount: results.length,
    alreadyTrackedCount,
    possiblyLocalCount,
    missingCount,
    items: results,
  };
}

export function buildVaultBackupBundle(db: AppDatabase): VaultBackupBundle {
  const mods = db.listTrackedMods();
  const files = db.listModFiles();
  const profiles = db.listProfiles();
  const collections = db.listCreatorCollections();
  const dismissed = db.listDismissedConflicts();
  const settings = db.getSettings();

  const filesByTrackedId = new Map<number, string[]>();
  const categoryOverrides: Array<{ activeRelPath: string; category: ModCategory }> = [];

  for (const f of files) {
    if (f.trackedModId !== null) {
      const list = filesByTrackedId.get(f.trackedModId) ?? [];
      list.push(f.activeRelPath);
      filesByTrackedId.set(f.trackedModId, list);
    }
    if (f.categoryOverridden) {
      categoryOverrides.push({ activeRelPath: f.activeRelPath, category: f.category });
    }
  }

  return {
    format: 'plumbob-vault-backup-v1',
    exportedAt: new Date().toISOString(),
    appVersion: APP_VERSION,
    trackedMods: mods.map((m) => ({
      name: m.name,
      author: m.author,
      installRelDir: m.installRelDir,
      ownershipMode: m.ownershipMode,
      sourceSite: m.sourceSite,
      sourceUrl: m.sourceUrl,
      sourceExternalId: m.sourceExternalId,
      sourceFilePattern: m.sourceFilePattern ?? null,
      installedVersion: m.installedVersion,
      remoteVersion: m.remoteVersion,
      remoteUpdatedAt: m.remoteUpdatedAt,
      acknowledgedRemoteUpdatedAt: m.acknowledgedRemoteUpdatedAt ?? null,
      directDownloadStatus: m.directDownloadStatus,
      isPaywalled: Boolean(m.isPaywalled),
      ignoreWhilePaywalled: Boolean(m.ignoreWhilePaywalled),
      notes: m.notes,
      dependencies: m.dependencies ?? [],
      ownedActiveRelPaths: filesByTrackedId.get(m.id) ?? [],
    })),
    profiles: profiles.map((p) => ({
      name: p.name,
      description: p.description,
      disabledActivePaths: p.disabledActivePaths,
      enabledActivePaths: p.enabledActivePaths,
    })),
    creatorCollections: collections.map((c) => ({
      authorName: c.authorName,
      catalogUrl: c.catalogUrl,
      platform: c.platform,
      notes: c.notes,
      ignoredItems: c.ignoredItems,
    })),
    dismissedConflicts: dismissed.map((d) => ({
      resourceKey: d.resourceKey,
      note: d.note,
    })),
    categoryOverrides,
    portableSettings: {
      autoFlattenArchives: settings.autoFlattenArchives,
      adBlockerEnabled: settings.adBlockerEnabled,
      autoDetectPacksOnLaunch: settings.autoDetectPacksOnLaunch,
      autoCheckModUpdatesOnLaunch: settings.autoCheckModUpdatesOnLaunch,
      ownedPackCodes: settings.ownedPackCodes,
    },
  };
}

export function restoreVaultBackupBundle(
  db: AppDatabase,
  sourceFileName: string,
  bundle: VaultBackupBundle
): VaultRestoreResult {
  if (!bundle || bundle.format !== 'plumbob-vault-backup-v1') {
    throw new Error('Selected file is not a valid Plumbob Vault backup (.pvbackup.json).');
  }

  // Always take a pre-restore safety snapshot of the SQLite DB first
  const safetyPath = db.createSafetyBackup('pre-vault-restore');

  const existingFiles = db.listModFiles();
  const fileIdByActivePath = new Map<string, number>(
    existingFiles.map((f) => [f.activeRelPath.toLowerCase(), f.id])
  );

  const existingTracked = db.listTrackedMods();
  const existingByUrlAndPattern = new Map<string, TrackedModRecord>();
  for (const tm of existingTracked) {
    const key = `${canonicalSourceUrlKey(tm.sourceUrl)}::${(tm.sourceFilePattern || '').toLowerCase()}::${tm.name.toLowerCase()}`;
    existingByUrlAndPattern.set(key, tm);
  }

  let restoredTrackedMods = 0;
  let updatedTrackedMods = 0;

  for (const m of bundle.trackedMods ?? []) {
    const key = `${canonicalSourceUrlKey(m.sourceUrl)}::${(m.sourceFilePattern || '').toLowerCase()}::${m.name.toLowerCase()}`;
    const matchingFileIds = (m.ownedActiveRelPaths ?? [])
      .map((p) => fileIdByActivePath.get(p.toLowerCase()))
      .filter((id): id is number => id !== undefined);

    const existing = existingByUrlAndPattern.get(key);
    if (existing) {
      db.updateTrackedMod(existing.id, {
        name: m.name,
        author: m.author,
        installRelDir: m.installRelDir,
        ownershipMode: m.ownershipMode,
        sourceSite: m.sourceSite,
        sourceUrl: m.sourceUrl,
        sourceExternalId: m.sourceExternalId,
        sourceFilePattern: m.sourceFilePattern,
        installedVersion: m.installedVersion,
        remoteVersion: m.remoteVersion,
        remoteUpdatedAt: m.remoteUpdatedAt,
        acknowledgedRemoteUpdatedAt: m.acknowledgedRemoteUpdatedAt,
        directDownloadStatus: m.directDownloadStatus,
        isPaywalled: m.isPaywalled,
        ignoreWhilePaywalled: m.ignoreWhilePaywalled,
        notes: m.notes,
        dependencies: m.dependencies ?? [],
      });
      if (matchingFileIds.length > 0) {
        db.attachFilesToTrackedMod(existing.id, matchingFileIds);
      }
      updatedTrackedMods += 1;
    } else {
      const created = db.createTrackedMod({
        name: m.name,
        author: m.author,
        installRelDir: m.installRelDir,
        ownershipMode: m.ownershipMode,
        sourceSite: m.sourceSite,
        sourceUrl: m.sourceUrl,
        sourceExternalId: m.sourceExternalId,
        sourceFilePattern: m.sourceFilePattern,
        installedVersion: m.installedVersion,
        remoteVersion: m.remoteVersion,
        remoteUpdatedAt: m.remoteUpdatedAt,
        directDownloadStatus: m.directDownloadStatus,
        notes: m.notes,
        dependencies: m.dependencies ?? [],
        fileIds: matchingFileIds,
      });
      db.updateTrackedMod(created.id, {
        acknowledgedRemoteUpdatedAt: m.acknowledgedRemoteUpdatedAt,
        isPaywalled: m.isPaywalled,
        ignoreWhilePaywalled: m.ignoreWhilePaywalled,
      });
      restoredTrackedMods += 1;
    }
  }

  let restoredProfiles = 0;
  const existingProfiles = new Map(
    db.listProfiles().map((p) => [p.name.toLowerCase(), p.id])
  );
  for (const p of bundle.profiles ?? []) {
    db.saveProfile({
      overwriteId: existingProfiles.get(p.name.toLowerCase()) ?? null,
      name: p.name,
      description: p.description,
      disabledActivePaths: p.disabledActivePaths ?? [],
      enabledActivePaths: p.enabledActivePaths ?? [],
    });
    restoredProfiles += 1;
  }

  let restoredCreatorCollections = 0;
  for (const c of bundle.creatorCollections ?? []) {
    if (!c.authorName?.trim()) continue;
    db.upsertCreatorCollection({
      authorName: c.authorName,
      catalogUrl: c.catalogUrl,
      platform: c.platform,
      notes: c.notes,
      ignoredItems: c.ignoredItems,
    });
    restoredCreatorCollections += 1;
  }

  let restoredDismissedConflicts = 0;
  for (const d of bundle.dismissedConflicts ?? []) {
    if (!d.resourceKey?.trim()) continue;
    db.dismissConflict(d.resourceKey, d.note || '');
    restoredDismissedConflicts += 1;
  }

  let restoredCategoryOverrides = 0;
  for (const co of bundle.categoryOverrides ?? []) {
    const fileId = fileIdByActivePath.get(co.activeRelPath.toLowerCase());
    if (fileId !== undefined) {
      db.setFilesCategoryOverride([fileId], co.category);
      restoredCategoryOverrides += 1;
    }
  }

  if (bundle.portableSettings) {
    db.updateSettings({
      autoFlattenArchives: bundle.portableSettings.autoFlattenArchives,
      adBlockerEnabled: bundle.portableSettings.adBlockerEnabled,
      autoDetectPacksOnLaunch: bundle.portableSettings.autoDetectPacksOnLaunch,
      autoCheckModUpdatesOnLaunch: bundle.portableSettings.autoCheckModUpdatesOnLaunch,
      ownedPackCodes: bundle.portableSettings.ownedPackCodes,
    });
  }

  return {
    sourceFileName,
    restoredTrackedMods,
    updatedTrackedMods,
    restoredProfiles,
    restoredCreatorCollections,
    restoredCategoryOverrides,
    restoredDismissedConflicts,
    backupNote: safetyPath
      ? `Pre-restore SQLite backup saved at ${path.basename(safetyPath)}.`
      : 'Restored into active vault.',
  };
}

// ==================== 4. Creator Collection / "Compare with My Vault" Comparator ====================

const QUALITY_VARIANT_RE = /\b(4k|2k|uhd|hq|hd|sd|ld|lite|maxis\s*match|alpha|merged|unmerged)\b/gi;

function stripQualityVariant(title: string): { baseTitle: string; qualityVariant: string | null } {
  const hits: string[] = [];
  const baseTitle = title
    .replace(QUALITY_VARIANT_RE, (m) => {
      hits.push(m.toUpperCase());
      return ' ';
    })
    .replace(/[()[\]]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return {
    baseTitle: baseTitle || title.trim(),
    qualityVariant: hits.length > 0 ? Array.from(new Set(hits)).join('/') : null,
  };
}

function makeCatalogItemKey(item: BrowserCatalogItem): string {
  const urlKey = item.url ? canonicalSourceUrlKey(item.url) : '';
  if (urlKey) return urlKey;
  return `title:${normalizeFileMatchText(item.title)}`;
}

export function compareCreatorCatalogItems(
  db: AppDatabase,
  input: {
    authorName: string;
    pageUrl: string;
    items: BrowserCatalogItem[];
  }
): CreatorCollectionCompareResult {
  const authorName = input.authorName.trim() || 'Creator';
  const trackedMods = db.listTrackedMods();
  const files = db.listModFiles();
  const savedCol = db.getCreatorCollection(authorName);
  const ignoredSet = new Set((savedCol?.ignoredItems ?? []).map((x) => x.toLowerCase()));

  const trackedByUrl = new Map<string, TrackedModRecord>();
  for (const m of trackedMods) {
    if (m.sourceUrl) {
      const k = canonicalSourceUrlKey(m.sourceUrl);
      if (k) trackedByUrl.set(k, m);
    }
  }

  const authorKey = normalizeAuthorKey(authorName);
  const authorTrackedMods = trackedMods.filter(
    (m) => normalizeAuthorKey(m.author) === authorKey
  );

  // Deduplicate incoming catalog items by canonical key
  const seenKeys = new Set<string>();
  const entries: CreatorCompareEntry[] = [];
  let installedTrackedCount = 0;
  let installedUntrackedCount = 0;
  let missingCount = 0;
  let ignoredCount = 0;

  for (const rawItem of input.items) {
    const cleanTitle = rawItem.title.trim();
    if (!cleanTitle) continue;
    const itemKey = makeCatalogItemKey(rawItem);
    if (seenKeys.has(itemKey)) continue;
    seenKeys.add(itemKey);

    const { baseTitle, qualityVariant } = stripQualityVariant(cleanTitle);
    const effectiveVariant = rawItem.qualityVariant || qualityVariant;
    const urlKey = rawItem.url ? canonicalSourceUrlKey(rawItem.url) : '';

    // 1. Check exact URL match against all tracked mods
    let matchedTracked: TrackedModRecord | null = (urlKey && trackedByUrl.get(urlKey)) || null;

    // 2. Check normalized title match (handling HD/SD variant stems!) against this creator's tracked mods
    if (!matchedTracked) {
      const baseNorm = normalizeFileMatchText(baseTitle);
      if (baseNorm.length >= 4) {
        for (const tm of authorTrackedMods.length > 0 ? authorTrackedMods : trackedMods) {
          const tmBase = normalizeFileMatchText(stripQualityVariant(tm.name).baseTitle);
          if (
            tmBase === baseNorm ||
            (tmBase.length >= 6 && baseNorm.includes(tmBase)) ||
            (baseNorm.length >= 6 && tmBase.includes(baseNorm))
          ) {
            matchedTracked = tm;
            break;
          }
        }
      }
    }

    if (matchedTracked) {
      installedTrackedCount += 1;
      const owned = files.filter((f) => f.trackedModId === matchedTracked!.id);
      entries.push({
        itemKey,
        title: cleanTitle,
        url: rawItem.url,
        dateText: rawItem.dateText ?? null,
        qualityVariant: effectiveVariant,
        status: 'installed_tracked',
        matchedTrackedModId: matchedTracked.id,
        matchedTrackedModName: matchedTracked.name,
        matchedFileIds: owned.map((f) => f.id),
        matchedRelPaths: owned.map((f) => f.relPath),
      });
      continue;
    }

    // 3. Check untracked local files on disk matching the base title (ignoring HD/SD differences)
    const baseNorm = normalizeFileMatchText(baseTitle);
    const untrackedHits: ModFileRecord[] = [];
    if (baseNorm.length >= 4) {
      const tokens = baseNorm.split(/\s+/).filter((t) => t.length >= 3);
      for (const f of files) {
        if (f.trackedModId !== null) continue;
        const fileNorm = normalizeFileMatchText(
          `${f.folderRelPath} ${f.fileName.replace(/\.(package|ts4script)(OFF)?$/i, '')}`
        );
        if (
          fileNorm.includes(baseNorm) ||
          (tokens.length >= 2 && tokens.filter((t) => fileNorm.includes(t)).length >= Math.ceil(tokens.length * 0.75))
        ) {
          untrackedHits.push(f);
        }
      }
    }

    if (untrackedHits.length > 0) {
      installedUntrackedCount += 1;
      entries.push({
        itemKey,
        title: cleanTitle,
        url: rawItem.url,
        dateText: rawItem.dateText ?? null,
        qualityVariant: effectiveVariant,
        status: 'installed_untracked',
        matchedTrackedModId: null,
        matchedTrackedModName: null,
        matchedFileIds: untrackedHits.map((f) => f.id),
        matchedRelPaths: untrackedHits.map((f) => f.relPath),
      });
      continue;
    }

    // 4. Ignored vs Missing
    if (ignoredSet.has(itemKey.toLowerCase())) {
      ignoredCount += 1;
      entries.push({
        itemKey,
        title: cleanTitle,
        url: rawItem.url,
        dateText: rawItem.dateText ?? null,
        qualityVariant: effectiveVariant,
        status: 'ignored',
        matchedTrackedModId: null,
        matchedTrackedModName: null,
        matchedFileIds: [],
        matchedRelPaths: [],
      });
      continue;
    }

    missingCount += 1;
    entries.push({
      itemKey,
      title: cleanTitle,
      url: rawItem.url,
      dateText: rawItem.dateText ?? null,
      qualityVariant: effectiveVariant,
      status: 'missing',
      matchedTrackedModId: null,
      matchedTrackedModName: null,
      matchedFileIds: [],
      matchedRelPaths: [],
    });
  }

  return {
    authorName,
    pageUrl: input.pageUrl,
    totalFound: entries.length,
    installedTrackedCount,
    installedUntrackedCount,
    missingCount,
    ignoredCount,
    entries,
  };
}

export function detectCatalogPlatform(url: string): SourceSite {
  return url ? detectSourceSite(url) : 'generic';
}
