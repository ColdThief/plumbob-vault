import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { ConflictGroup, ModCategory, ModFileType } from '../shared/types';

export interface DbpfIndexEntry {
  type: number;
  group: number;
  instance: bigint;
  tgiKey: string;
  offset: number;
  compressedSize: number;
  uncompressedSize: number;
  compressionType: number;
}

/**
 * Known Sims 4 DBPF resource types for thumbnails and gameplay/catalog items.
 */
export const THUMBNAIL_RESOURCE_TYPES = new Set<number>([
  0x3c1af1f2, // CAS Part Thumbnail
  0x5b282d45, // Body Part / CAS Swatch Thumbnail
  0x3c2a8647, // Build/Buy Object Thumbnail
  0xcd9de247, // Catalog / Lot Thumbnail
  0x00b2d882, // DST / Image (fallback if PNG/JPEG payload)
]);

/**
 * Resource types meaningful for conflict scanning and DBPF fingerprinting.
 * (Excludes generic metadata / boilerplate thumbnails / string tables that often share templates.)
 */
export const CONFLICT_RESOURCE_TYPE_NAMES: Record<number, string> = {
  0x034aeecb: 'CAS Part (CASP)',
  0x319e4f1d: 'Object Catalog (OBJD)',
  0xc0db5ae7: 'Object Definition',
  0x545ac67a: 'SimData',
  0x03b33ddf: 'Module Tuning XML',
  0x6017e896: 'Buff Tuning',
  0xcb5fdadc: 'Trait Tuning',
  0xe882d22f: 'Interaction Tuning',
  0x0c772e27: 'Loot Action Tuning',
  0x7df2169c: 'Snippet Tuning',
  0xb61de6b4: 'Object Tuning',
  0x220557da: 'String Table (STBL)',
  0x8eaf13de: 'Sim Skeleton Rig (_RIG)',
};

const FINGERPRINT_SKIP_TYPES = new Set<number>([
  0x0166038c, // NameMap
  0x73e93eeb, // Manifest
  ...THUMBNAIL_RESOURCE_TYPES,
]);

const CAS_RESOURCE_TYPES = new Set<number>([
  0x034aeecb, // CASP (CAS Part)
  0x9d1ab874, // Sculpt
  0xc5f6763e, // SimModifier
  0x0354796a, // SkinTone
  0x062c8204, // CAS Preset
]);

const BUILD_BUY_RESOURCE_TYPES = new Set<number>([
  0x319e4f1d, // COBJ (Object Catalog)
  0xc0db5ae7, // OBJD (Object Definition)
  0xb4f762c9, // CFLR (Floor)
  0xd5f0f921, // CWAL (Wall)
  0x0418fe2a, // CFEN (Fence)
  0x9a20cd1c, // CSTR (Stairs)
  0x9151e6bc, // CRTR (Roof Trim)
  0x07936ce0, // CBLK (Block/Platform)
  0x2fae983e, // CFND (Foundation)
  0xa057811c, // CPLT (Pool Trim)
  0xebcbb16c, // CTRN (Terrain Paint)
  0x1c1cf1f7, // CRST (Railing)
  0x1d6df1cf, // CRPT (Roof Pattern)
  0x3f0c529a, // CCOL (Column)
  0x76bcf80c, // CSPN (Spandrel)
]);

const ANIMATION_RESOURCE_TYPES = new Set<number>([
  0x6b20c4f3, // CLIP Animation
  0xbc4a5044, // CLIP Header
]);

const GAMEPLAY_TUNING_TYPES = new Set<number>([
  0x03b33ddf, // Module Tuning XML
  0xe882d22f, // Interaction Tuning
  0x6017e896, // Buff Tuning
  0xcb5fddc7, // Trait Tuning
  0xcb5fdadc, // Trait Tuning (alt)
  0x0c772e27, // Loot Action Tuning
  0x7df2169c, // Snippet Tuning
  0xb61de6b4, // Object Tuning
  0x73996beb, // Career Tuning
  0x28b64675, // Aspiration Tuning
  0x749a0636, // Whim Tuning
  0x545ac67a, // SimData
]);

const OVERRIDE_UI_TYPES = new Set<number>([
  0x62ecc59a, // Scaleform / UI GFX
  0x220557da, // STBL String Table
  0x00b2d882, // DST Image
  0x3453cf95, // RLE2 Texture
]);

const ANIMATION_PATH_RE =
  /(?:^|[\s/\\_-])(anim|animations?|poses?|posepack|wickedwhims.*anim|ww_.*anim)(?:$|[\s/\\_.-])/i;
const OVERRIDE_PATH_RE =
  /(?:^|[\s/\\_-])(override|overrides|default|replacement|translation|translations|loading.?screen|cas.?background|ui.?cheats?|ui)(?:$|[\s/\\_.-])/i;
const CAS_PATH_RE =
  /(?:^|[\s/\\_-])(cas|hair|outfits?|dress|shirt|top|bottom|pants|jeans|skirt|shoes?|boots?|makeup|eyelash|eyelashes|lipstick|blush|eyeshadow|skin|eyes?|necklace|earrings?|bracelet|gloves?|hat|acc|accessories|corset|stockings?|lingerie|bikini|swimwear|jacket|coat|hoodie|sweater|maid|clothing)(?:$|[\s/\\_.-])/i;
const BUILD_BUY_PATH_RE =
  /(?:^|[\s/\\_-])(build|buy|furniture|chair|sofa|couch|table|desk|bed|lamp|rug|curtain|plant|decor|kitchen|bathroom|wallpaper|floor|clutter|shelf|window|door|obj|object)(?:$|[\s/\\_.-])/i;

/**
 * Automatically classify a Sims 4 mod/CC file using its file type, DBPF 2.1 resource
 * type IDs, and path/filename hints (fast: only reads the DBPF index header).
 */
export function classifyModFileCategory(
  filePath: string,
  fileType: ModFileType,
  relPath: string
): ModCategory {
  if (fileType === 'ts4script') {
    return 'script';
  }

  const entries = readDbpfIndex(filePath);
  const typeSet = new Set<number>();
  for (const e of entries) {
    typeSet.add(e.type >>> 0);
  }

  const hasAny = (set: Set<number>) => {
    for (const t of set) {
      if (typeSet.has(t)) return true;
    }
    return false;
  };

  // 1. Primary DBPF resource classification
  if (hasAny(CAS_RESOURCE_TYPES)) return 'cas';
  if (hasAny(BUILD_BUY_RESOURCE_TYPES)) return 'build_buy';
  if (hasAny(ANIMATION_RESOURCE_TYPES)) return 'animations';

  // Animation packs sometimes contain tuning snippets alongside or instead of CLIPs
  if (ANIMATION_PATH_RE.test(relPath)) return 'animations';

  if (hasAny(GAMEPLAY_TUNING_TYPES)) {
    // Check if it's purely a translation/override tuning by path
    if (OVERRIDE_PATH_RE.test(relPath)) return 'overrides';
    return 'gameplay';
  }

  if (hasAny(OVERRIDE_UI_TYPES)) return 'overrides';

  // 2. Thumbnail type fallback
  if (typeSet.has(0x3c1af1f2) || typeSet.has(0x5b282d45)) return 'cas';
  if (typeSet.has(0x3c2a8647) || typeSet.has(0xcd9de247)) return 'build_buy';

  // 3. Path / filename fallback
  if (OVERRIDE_PATH_RE.test(relPath)) return 'overrides';
  if (CAS_PATH_RE.test(relPath)) return 'cas';
  if (BUILD_BUY_PATH_RE.test(relPath)) return 'build_buy';

  return 'other';
}

export function formatHex32(val: number): string {
  return (val >>> 0).toString(16).toUpperCase().padStart(8, '0');
}

export function formatHex64(val: bigint): string {
  return BigInt.asUintN(64, val).toString(16).toUpperCase().padStart(16, '0');
}

export function formatTgiKey(type: number, group: number, instance: bigint): string {
  return `${formatHex32(type)}:${formatHex32(group)}:${formatHex64(instance)}`;
}

/**
 * Fast, low-memory Sims 4 DBPF 2.1 index reader.
 * Only reads the 96-byte header + index table without loading the entire .package into memory.
 */
export function readDbpfIndex(filePath: string): DbpfIndexEntry[] {
  let fd: number | null = null;
  try {
    const stat = fs.statSync(filePath);
    if (stat.size < 96) return [];

    fd = fs.openSync(filePath, 'r');
    const header = Buffer.alloc(96);
    fs.readSync(fd, header, 0, 96, 0);

    if (header.toString('ascii', 0, 4) !== 'DBPF') {
      return [];
    }

    const indexEntryCount = header.readUInt32LE(36);
    const indexOffsetLegacy = header.readUInt32LE(40);
    const indexSize = header.readUInt32LE(44);
    const indexOffset64 = Number(header.readBigUInt64LE(64));
    const indexOffset = indexOffset64 > 0 ? indexOffset64 : indexOffsetLegacy;

    if (
      indexEntryCount === 0 ||
      indexEntryCount > 250_000 ||
      indexSize === 0 ||
      indexOffset <= 0 ||
      indexOffset + indexSize > stat.size
    ) {
      return [];
    }

    const indexBuf = Buffer.alloc(indexSize);
    fs.readSync(fd, indexBuf, 0, indexSize, indexOffset);

    let pos = 0;
    if (pos + 4 > indexBuf.length) return [];
    const flags = indexBuf.readUInt32LE(pos);
    pos += 4;

    const hasConstType = (flags & 0x01) !== 0;
    const hasConstGroup = (flags & 0x02) !== 0;
    const hasConstInstHi = (flags & 0x04) !== 0;

    const constType = hasConstType ? indexBuf.readUInt32LE(pos) : 0;
    if (hasConstType) pos += 4;

    const constGroup = hasConstGroup ? indexBuf.readUInt32LE(pos) : 0;
    if (hasConstGroup) pos += 4;

    const constInstHi = hasConstInstHi ? indexBuf.readUInt32LE(pos) : 0;
    if (hasConstInstHi) pos += 4;

    const entries: DbpfIndexEntry[] = [];
    for (let i = 0; i < indexEntryCount; i++) {
      if (pos + 12 > indexBuf.length) break;

      const type = hasConstType ? constType : indexBuf.readUInt32LE(pos);
      if (!hasConstType) pos += 4;

      const group = hasConstGroup ? constGroup : indexBuf.readUInt32LE(pos);
      if (!hasConstGroup) pos += 4;

      const instHi = hasConstInstHi ? constInstHi : indexBuf.readUInt32LE(pos);
      if (!hasConstInstHi) pos += 4;

      if (pos + 16 > indexBuf.length) break;
      const instLo = indexBuf.readUInt32LE(pos);
      pos += 4;

      const offset = indexBuf.readUInt32LE(pos);
      pos += 4;

      const rawFileSize = indexBuf.readUInt32LE(pos);
      pos += 4;

      const uncompressedSize = indexBuf.readUInt32LE(pos);
      pos += 4;

      const extendedFlag = (rawFileSize & 0x80000000) !== 0;
      const compressedSize = rawFileSize & 0x7fffffff;

      let compressionType = 0x0000;
      if (extendedFlag) {
        if (pos + 4 > indexBuf.length) break;
        compressionType = indexBuf.readUInt16LE(pos);
        pos += 4; // 2 bytes compression + 2 bytes committed
      }

      const instance = (BigInt(instHi >>> 0) << 32n) | BigInt(instLo >>> 0);
      entries.push({
        type,
        group,
        instance,
        tgiKey: formatTgiKey(type, group, instance),
        offset,
        compressedSize,
        uncompressedSize,
        compressionType,
      });
    }

    return entries;
  } catch {
    return [];
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

/**
 * Extract a compact DBPF resource fingerprint (up to 16 stable TGI keys) for matching
 * renamed .package files across mod updates.
 */
export function extractDbpfFingerprint(filePath: string): string[] {
  const entries = readDbpfIndex(filePath);
  if (entries.length === 0) return [];

  const keys: string[] = [];
  for (const e of entries) {
    if (FINGERPRINT_SKIP_TYPES.has(e.type)) continue;
    keys.push(e.tgiKey);
  }

  keys.sort();
  return keys.slice(0, 16);
}

/**
 * Read and SHA-1 hash multiple DBPF entries from a single .package file using one open FD.
 */
export function hashDbpfEntriesInFile(
  filePath: string,
  entries: DbpfIndexEntry[]
): Map<string, string> {
  const hashes = new Map<string, string>();
  if (entries.length === 0) return hashes;

  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, 'r');
    for (const entry of entries) {
      if (entry.compressedSize <= 0 || entry.compressedSize > 25 * 1024 * 1024) continue;
      try {
        const raw = Buffer.alloc(entry.compressedSize);
        fs.readSync(fd, raw, 0, entry.compressedSize, entry.offset);
        let payload: Buffer | null = null;
        if (entry.compressionType === 0x0000) {
          payload = raw;
        } else if (entry.compressionType === 0x5a42) {
          payload = zlib.inflateSync(raw);
        } else if (entry.compressionType === 0xffff) {
          payload = decompressRefPack(raw);
        }
        if (payload) {
          hashes.set(entry.tgiKey, crypto.createHash('sha1').update(payload).digest('hex'));
        }
      } catch {
        // skip unreadable/corrupt individual entry
      }
    }
  } catch {
    // ignore file open failure
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }

  return hashes;
}

/**
 * Decompress and return raw buffers for selected DBPF entries from a single .package file
 * using one open file descriptor (supports uncompressed, zlib, and RefPack).
 */
export function readDbpfEntryPayloads(
  filePath: string,
  entries: DbpfIndexEntry[],
  maxEntryBytes = 4 * 1024 * 1024
): Map<string, Buffer> {
  const payloads = new Map<string, Buffer>();
  if (entries.length === 0) return payloads;

  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, 'r');
    for (const entry of entries) {
      if (entry.compressedSize <= 0 || entry.compressedSize > maxEntryBytes) continue;
      try {
        const raw = Buffer.alloc(entry.compressedSize);
        fs.readSync(fd, raw, 0, entry.compressedSize, entry.offset);
        let payload: Buffer | null = null;
        if (entry.compressionType === 0x0000) {
          payload = raw;
        } else if (entry.compressionType === 0x5a42) {
          payload = zlib.inflateSync(raw);
        } else if (entry.compressionType === 0xffff) {
          payload = decompressRefPack(raw);
        }
        if (payload) {
          payloads.set(entry.tgiKey, payload);
        }
      } catch {
        // skip unreadable entry
      }
    }
  } catch {
    // ignore file open error
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }

  return payloads;
}

const DEFAULT_REPLACEMENT_PATH_RE = /(?:^|[\s/\\_-])defaults?(?:$|[\s/\\_.-])/i;
const ALL_IN_ONE_NAME_RE = /(?:all.?in.?one|merged|aio)(?:$|[\s_.-])/i;

/**
 * Payload-aware Sims 4 DBPF TGI conflict analyzer shared by health.ts and scan-worker.ts.
 * Distinguishes true override conflicts (different decompressed payload bytes fighting over
 * the exact same resource T:G:I) from harmless identical shared resources bundled across
 * multiple packages from the same creator/series.
 */
export function analyzeDbpfConflicts(
  modsDir: string,
  activePackages: Array<{
    id: number;
    relPath: string;
    fileName: string;
    isDisabled: boolean;
    sha256: string | null;
  }>,
  onProgress?: (current: number, total: number, detail: string) => void
): ConflictGroup[] {
  const tgiOwners = new Map<
    string,
    {
      type: number;
      instance: bigint;
      owners: Array<{
        fileId: number;
        relPath: string;
        absPath: string;
        isDisabled: boolean;
        sha256: string | null;
        entry: DbpfIndexEntry;
      }>;
    }
  >();

  for (let i = 0; i < activePackages.length; i++) {
    const f = activePackages[i];
    const absPath = path.join(modsDir, f.relPath);
    if (fs.existsSync(absPath)) {
      const entries = readDbpfIndex(absPath);
      const seenInFile = new Set<string>();
      for (const entry of entries) {
        if (!(entry.type in CONFLICT_RESOURCE_TYPE_NAMES)) continue;
        if (seenInFile.has(entry.tgiKey)) continue;
        seenInFile.add(entry.tgiKey);

        let bucket = tgiOwners.get(entry.tgiKey);
        if (!bucket) {
          bucket = { type: entry.type, instance: entry.instance, owners: [] };
          tgiOwners.set(entry.tgiKey, bucket);
        }
        bucket.owners.push({
          fileId: f.id,
          relPath: f.relPath,
          absPath,
          isDisabled: f.isDisabled,
          sha256: f.sha256,
          entry,
        });
      }
    }

    if (activePackages.length > 0 && (i % 50 === 0 || i === activePackages.length - 1)) {
      onProgress?.(i + 1, activePackages.length, f.fileName);
    }
  }

  // Gather candidate collisions (skipping pure byte-for-byte duplicate packages)
  const collidingKeys: string[] = [];
  const entriesByFile = new Map<string, DbpfIndexEntry[]>();

  for (const [resourceKey, bucket] of tgiOwners.entries()) {
    if (bucket.owners.length < 2) continue;
    const uniqueFileHashes = new Set(bucket.owners.map((x) => x.sha256).filter(Boolean));
    if (uniqueFileHashes.size === 1 && bucket.owners.every((x) => x.sha256)) continue;

    collidingKeys.push(resourceKey);
    for (const owner of bucket.owners) {
      let list = entriesByFile.get(owner.absPath);
      if (!list) {
        list = [];
        entriesByFile.set(owner.absPath, list);
      }
      list.push(owner.entry);
    }
  }

  // Open each colliding .package file at most once to hash colliding resource payloads
  const payloadHashesByFile = new Map<string, Map<string, string>>();
  for (const [absPath, entries] of entriesByFile.entries()) {
    payloadHashesByFile.set(absPath, hashDbpfEntriesInFile(absPath, entries));
  }

  const conflictGroups: ConflictGroup[] = [];
  for (const resourceKey of collidingKeys) {
    const bucket = tgiOwners.get(resourceKey)!;
    const payloadHashes = new Set<string>();
    let allHashed = true;

    for (const owner of bucket.owners) {
      const h = payloadHashesByFile.get(owner.absPath)?.get(resourceKey);
      if (h) {
        payloadHashes.add(h);
      } else {
        allHashed = false;
      }
    }

    const conflictKind =
      allHashed && payloadHashes.size === 1 ? 'identical_shared' : 'override';

    const topFolders = new Set(
      bucket.owners.map((o) => {
        const parts = o.relPath.split('/');
        return parts.length > 1 ? parts[0].toLowerCase() : '(root)';
      })
    );
    const sameFolder = topFolders.size === 1;

    // Generate helpful context hints for common Sims 4 situations
    let hint: string | null = null;
    if (conflictKind === 'identical_shared') {
      const hasAllInOne = bucket.owners.some((o) =>
        ALL_IN_ONE_NAME_RE.test(path.basename(o.relPath))
      );
      hint = hasAllInOne
        ? 'Identical shared resource across an All-in-One package and individual packages — harmless in-game, though you can usually keep either the All-in-One OR the individual files.'
        : 'All files contain byte-for-byte identical data for this resource (common shared base/template resource bundled across a creator pack) — harmless in-game.';
    } else if (bucket.type === 0x8eaf13de) {
      hint =
        'Sim Skeleton Rig (_RIG) conflict: two active mods override the same animation skeleton, which can cause distorted, stretched, or floating body parts, tongues, or hair. Keep only one rig override enabled.';
    } else if (
      bucket.type === 0x034aeecb &&
      (bucket.owners.filter((o) => DEFAULT_REPLACEMENT_PATH_RE.test(o.relPath)).length >= 2 ||
        bucket.instance < 0x10000000n)
    ) {
      hint =
        'Default Replacement conflict: only 1 Default package per EA CAS slot can take effect in-game (the last alphabetically wins). Keep only 1 Default enabled — for WickedWhims Body Selector, use Non-Default / Addon packages instead.';
    } else if (
      bucket.owners.some((o) => ALL_IN_ONE_NAME_RE.test(path.basename(o.relPath))) &&
      sameFolder
    ) {
      hint =
        'All-in-One overlap: this folder contains both an All-in-One/Merged package and separate individual packages overriding the same resource.';
    }

    // Sort files in Sims 4 alphabetical load order (case-insensitive POSIX path: Z loads last & wins!)
    const sortedOwners = [...bucket.owners].sort((a, b) =>
      a.relPath.localeCompare(b.relPath, undefined, { sensitivity: 'base' })
    );
    const winnerOwner =
      conflictKind === 'override'
        ? [...sortedOwners].reverse().find((o) => !o.isDisabled) ?? null
        : null;

    conflictGroups.push({
      resourceKey,
      typeHex: `0x${formatHex32(bucket.type)}`,
      typeName: CONFLICT_RESOURCE_TYPE_NAMES[bucket.type] ?? 'Resource',
      conflictKind,
      sameFolder,
      hint,
      winnerFileId: winnerOwner ? winnerOwner.fileId : null,
      files: sortedOwners.map(({ fileId, relPath, isDisabled }) => ({
        fileId,
        relPath,
        isDisabled,
        isLoadOrderWinner: winnerOwner ? fileId === winnerOwner.fileId : false,
      })),
    });
  }

  // Sort: real overrides first (cross-folder overrides first, then by file count), harmless shared last
  conflictGroups.sort((a, b) => {
    if (a.conflictKind !== b.conflictKind) {
      return a.conflictKind === 'override' ? -1 : 1;
    }
    if (a.sameFolder !== b.sameFolder) {
      return a.sameFolder ? 1 : -1;
    }
    return b.files.length - a.files.length;
  });

  return conflictGroups;
}

/**
 * Read and decompress a single DBPF entry's raw payload.
 */
export function readDbpfEntryPayload(filePath: string, entry: DbpfIndexEntry): Buffer | null {
  let fd: number | null = null;
  try {
    if (entry.compressedSize <= 0 || entry.compressedSize > 25 * 1024 * 1024) return null;
    fd = fs.openSync(filePath, 'r');
    const raw = Buffer.alloc(entry.compressedSize);
    fs.readSync(fd, raw, 0, entry.compressedSize, entry.offset);

    if (entry.compressionType === 0x0000) {
      return raw;
    }
    if (entry.compressionType === 0x5a42) {
      return zlib.inflateSync(raw);
    }
    if (entry.compressionType === 0xffff) {
      return decompressRefPack(raw);
    }
    return null;
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

export interface ExtractedImage {
  mimeType: 'image/png' | 'image/jpeg';
  buffer: Buffer;
}

/**
 * Detect whether a DBPF thumbnail payload is a PNG or JPEG (including Sims 4 JFIF+ALFA images,
 * which remain valid JPEGs for browsers when rendered directly).
 */
function detectImagePayload(buf: Buffer): ExtractedImage | null {
  if (buf.length < 16) return null;

  // PNG magic: 89 50 4E 47 0D 0A 1A 0A
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { mimeType: 'image/png', buffer: buf };
  }

  // JPEG magic: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mimeType: 'image/jpeg', buffer: buf };
  }

  // Some Sims 4 thumbnail wrappers prepend a tiny header before the JPEG SOI marker
  const soiIdx = buf.indexOf(Buffer.from([0xff, 0xd8, 0xff]));
  if (soiIdx > 0 && soiIdx < 64) {
    return { mimeType: 'image/jpeg', buffer: buf.subarray(soiIdx) };
  }

  const pngIdx = buf.indexOf(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  if (pngIdx > 0 && pngIdx < 64) {
    return { mimeType: 'image/png', buffer: buf.subarray(pngIdx) };
  }

  return null;
}

let cachedLocalThumbIndex: {
  filePath: string;
  sizeBytes: number;
  mtimeMs: number;
  byInstance: Map<bigint, DbpfIndexEntry[]>;
} | null = null;

/**
 * Invalidate the in-memory localthumbcache.package index (called after clearing game cache).
 */
export function clearLocalThumbCacheIndex(): void {
  cachedLocalThumbIndex = null;
}

function getLocalThumbCacheIndex(cachePath: string): Map<bigint, DbpfIndexEntry[]> | null {
  try {
    if (!fs.existsSync(cachePath)) {
      cachedLocalThumbIndex = null;
      return null;
    }
    const stat = fs.statSync(cachePath);
    const mtimeMs = Math.floor(stat.mtimeMs);
    if (
      cachedLocalThumbIndex &&
      cachedLocalThumbIndex.filePath === cachePath &&
      cachedLocalThumbIndex.sizeBytes === stat.size &&
      cachedLocalThumbIndex.mtimeMs === mtimeMs
    ) {
      return cachedLocalThumbIndex.byInstance;
    }

    const entries = readDbpfIndex(cachePath);
    const byInstance = new Map<bigint, DbpfIndexEntry[]>();
    for (const entry of entries) {
      if (!THUMBNAIL_RESOURCE_TYPES.has(entry.type)) continue;
      let bucket = byInstance.get(entry.instance);
      if (!bucket) {
        bucket = [];
        byInstance.set(entry.instance, bucket);
      }
      bucket.push(entry);
    }

    cachedLocalThumbIndex = {
      filePath: cachePath,
      sizeBytes: stat.size,
      mtimeMs,
      byInstance,
    };
    return byInstance;
  } catch {
    return null;
  }
}

/**
 * Attempt to extract the best 2D thumbnail from a .package file, with O(1) cached fallback
 * lookup in the Sims 4 `localthumbcache.package` file by matching catalog/CAS Instance IDs.
 */
export function extractPackageThumbnail(
  packagePath: string,
  localThumbCachePath?: string | null
): ExtractedImage | null {
  const entries = readDbpfIndex(packagePath);
  if (entries.length === 0) return null;

  // 1. Check embedded thumbnail entries directly inside the package
  const thumbEntries = entries.filter((e) => THUMBNAIL_RESOURCE_TYPES.has(e.type));
  for (const entry of thumbEntries) {
    const payload = readDbpfEntryPayload(packagePath, entry);
    if (!payload) continue;
    const img = detectImagePayload(payload);
    if (img) return img;
  }

  // 2. Fallback: O(1) lookup of CASP / OBJD instance IDs inside cached localthumbcache.package index
  if (localThumbCachePath) {
    const itemInstances = new Set<bigint>();
    for (const e of entries) {
      if (e.type === 0x034aeecb || e.type === 0x319e4f1d || e.type === 0xc0db5ae7) {
        itemInstances.add(e.instance);
      }
    }
    if (itemInstances.size > 0) {
      const thumbIndex = getLocalThumbCacheIndex(localThumbCachePath);
      if (thumbIndex) {
        for (const inst of itemInstances) {
          const matches = thumbIndex.get(inst);
          if (!matches) continue;
          for (const ce of matches) {
            const payload = readDbpfEntryPayload(localThumbCachePath, ce);
            if (!payload) continue;
            const img = detectImagePayload(payload);
            if (img) return img;
          }
        }
      }
    }
  }

  return null;
}

/**
 * Create a valid Sims 4 DBPF 2.1 .package buffer (used by the Sandbox generator & unit tests).
 */
export function buildDbpfPackage(
  resources: Array<{
    type: number;
    group: number;
    instance: bigint;
    data: Buffer;
    compress?: boolean;
  }>
): Buffer {
  const header = Buffer.alloc(96, 0);
  header.write('DBPF', 0, 'ascii');
  header.writeUInt32LE(2, 4); // major
  header.writeUInt32LE(1, 8); // minor
  header.writeUInt32LE(resources.length, 36);

  const payloadChunks: Buffer[] = [];
  const indexMeta: Array<{
    type: number;
    group: number;
    instance: bigint;
    offset: number;
    compressedSize: number;
    uncompressedSize: number;
    compressionType: number;
  }> = [];

  let currentOffset = 96;
  for (const res of resources) {
    const useZlib = res.compress !== false;
    const stored = useZlib ? zlib.deflateSync(res.data) : res.data;
    payloadChunks.push(stored);
    indexMeta.push({
      type: res.type >>> 0,
      group: res.group >>> 0,
      instance: BigInt.asUintN(64, res.instance),
      offset: currentOffset,
      compressedSize: stored.length,
      uncompressedSize: res.data.length,
      compressionType: useZlib ? 0x5a42 : 0x0000,
    });
    currentOffset += stored.length;
  }

  // Index block: 4 bytes flags (0) + 32 bytes per entry
  const indexBuf = Buffer.alloc(4 + indexMeta.length * 32);
  indexBuf.writeUInt32LE(0, 0);
  let pos = 4;
  for (const m of indexMeta) {
    const instHi = Number((m.instance >> 32n) & 0xffffffffn);
    const instLo = Number(m.instance & 0xffffffffn);
    indexBuf.writeUInt32LE(m.type, pos);
    pos += 4;
    indexBuf.writeUInt32LE(m.group, pos);
    pos += 4;
    indexBuf.writeUInt32LE(instHi, pos);
    pos += 4;
    indexBuf.writeUInt32LE(instLo, pos);
    pos += 4;
    indexBuf.writeUInt32LE(m.offset, pos);
    pos += 4;
    indexBuf.writeUInt32LE((m.compressedSize | 0x80000000) >>> 0, pos);
    pos += 4;
    indexBuf.writeUInt32LE(m.uncompressedSize, pos);
    pos += 4;
    indexBuf.writeUInt16LE(m.compressionType, pos);
    pos += 2;
    indexBuf.writeUInt16LE(1, pos); // committed
    pos += 2;
  }

  header.writeUInt32LE(indexBuf.length, 44);
  header.writeBigUInt64LE(BigInt(currentOffset), 64);

  return Buffer.concat([header, ...payloadChunks, indexBuf]);
}

/**
 * Decompress Maxis RefPack / QFS (0x10FB) payloads used by legacy Sims 4 DBPF resources.
 */
function decompressRefPack(src: Buffer): Buffer | null {
  try {
    if (src.length < 5) return null;
    let pos = 0;
    const b0 = src[pos++];
    const b1 = src[pos++];
    if ((b0 & 0x3e) !== 0x10 || b1 !== 0xfb) return null;

    const is4ByteLen = (b0 & 0x80) !== 0;
    const hasCompressedSize = (b0 & 0x01) !== 0;

    if (hasCompressedSize) {
      pos += is4ByteLen ? 4 : 3;
    }

    let outLen = 0;
    if (is4ByteLen) {
      if (pos + 4 > src.length) return null;
      outLen = src.readUInt32BE(pos);
      pos += 4;
    } else {
      if (pos + 3 > src.length) return null;
      outLen = (src[pos] << 16) | (src[pos + 1] << 8) | src[pos + 2];
      pos += 3;
    }

    if (outLen <= 0 || outLen > 25 * 1024 * 1024) return null;
    const out = Buffer.alloc(outLen);
    let outPos = 0;

    while (pos < src.length && outPos < outLen) {
      const c0 = src[pos++];
      let numPlain = 0;
      let numCopy = 0;
      let copyOffset = 0;
      let stop = false;

      if (c0 < 0x80) {
        if (pos >= src.length) break;
        const c1 = src[pos++];
        numPlain = c0 & 0x03;
        numCopy = ((c0 & 0x1c) >> 2) + 3;
        copyOffset = (((c0 & 0x60) << 3) | c1) + 1;
      } else if (c0 < 0xc0) {
        if (pos + 1 >= src.length) break;
        const c1 = src[pos++];
        const c2 = src[pos++];
        numPlain = (c1 >> 6) & 0x03;
        numCopy = (c0 & 0x3f) + 4;
        copyOffset = (((c1 & 0x3f) << 8) | c2) + 1;
      } else if (c0 < 0xe0) {
        if (pos + 2 >= src.length) break;
        const c1 = src[pos++];
        const c2 = src[pos++];
        const c3 = src[pos++];
        numPlain = c0 & 0x03;
        numCopy = (((c0 & 0x0c) << 6) | c3) + 5;
        copyOffset = (((c0 & 0x10) << 12) | (c1 << 8) | c2) + 1;
      } else if (c0 < 0xfc) {
        numPlain = ((c0 & 0x1f) + 1) * 4;
      } else {
        numPlain = c0 & 0x03;
        stop = true;
      }

      for (let i = 0; i < numPlain && pos < src.length && outPos < outLen; i++) {
        out[outPos++] = src[pos++];
      }
      for (let i = 0; i < numCopy && outPos < outLen; i++) {
        const refIdx = outPos - copyOffset;
        out[outPos++] = refIdx >= 0 ? out[refIdx] : 0;
      }
      if (stop) break;
    }

    return out;
  } catch {
    return null;
  }
}
