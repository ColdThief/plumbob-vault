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
  usesModdedContent: boolean;
  simNames: string[];
  simCount: number | null;
  householdFunds: number | null;
  lotSize: string | null;
  lotPrice: number | null;
  bedrooms: number | null;
  bathrooms: number | null;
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

interface ProtoField {
  fieldNum: number;
  wireType: number;
  varint?: bigint;
  bytes?: Buffer;
}

function decodeProtoFields(buf: Buffer, start = 0, end = buf.length): ProtoField[] {
  const fields: ProtoField[] = [];
  let pos = start;
  let steps = 0;
  while (pos < end && steps < 4000) {
    steps += 1;
    const tagRes = readVarint(buf, pos);
    if (!tagRes) break;
    pos = tagRes.next;
    const fieldNum = Number(tagRes.value >> 3n);
    const wireType = Number(tagRes.value & 7n);
    if (fieldNum <= 0 || fieldNum > 50000) break;

    if (wireType === 0) {
      const val = readVarint(buf, pos);
      if (!val) break;
      pos = val.next;
      fields.push({ fieldNum, wireType, varint: val.value });
    } else if (wireType === 1) {
      if (pos + 8 > end) break;
      const slice = buf.subarray(pos, pos + 8);
      pos += 8;
      fields.push({ fieldNum, wireType, bytes: slice });
    } else if (wireType === 2) {
      const lenRes = readVarint(buf, pos);
      if (!lenRes) break;
      pos = lenRes.next;
      const len = Number(lenRes.value);
      if (len < 0 || pos + len > end) break;
      const slice = buf.subarray(pos, pos + len);
      pos += len;
      fields.push({ fieldNum, wireType, bytes: slice });
    } else if (wireType === 5) {
      if (pos + 4 > end) break;
      const slice = buf.subarray(pos, pos + 4);
      pos += 4;
      fields.push({ fieldNum, wireType, bytes: slice });
    } else {
      break;
    }
  }
  return fields;
}

function isReadableUtf8Text(buf: Buffer): string | null {
  if (buf.length === 0 || buf.length > 2000) return null;
  const text = buf.toString('utf8').replace(/\0/g, '').trim();
  if (!text) return null;
  // Reject binary blobs containing control characters or replacement chars
  if (/[\x00-\x08\x0e-\x1f\ufffd]/.test(text)) return null;
  return text;
}

function parseSpecificDataIntoMeta(specBuf: Buffer, result: ParsedTrayMeta): void {
  const fields = decodeProtoFields(specBuf);
  const VALID_LOT_DIMS = new Set([15, 20, 30, 40, 50, 64]);

  for (const f of fields) {
    if (f.wireType === 0 && f.varint !== undefined) {
      const n = Number(f.varint);
      // SpecificData.is_modded_content (bool flag in Sims 4 TrayMetadata)
      if ((f.fieldNum === 4 || f.fieldNum === 5 || f.fieldNum === 6) && n === 1) {
        result.usesModdedContent = true;
      }
      continue;
    }
    if (f.wireType !== 2 || !f.bytes || f.bytes.length < 2) continue;

    // Nested submessages: bp_metadata / ro_metadata / hh_metadata
    const sub = decodeProtoFields(f.bytes);
    if (sub.length === 0) continue;

    if (result.kind === 'household') {
      const sims: string[] = [];
      let funds: number | null = null;
      let memberCount: number | null = null;

      for (const sf of sub) {
        if (sf.wireType === 0 && sf.varint !== undefined) {
          const val = Number(sf.varint);
          if (sf.fieldNum === 1 && val >= 1 && val <= 24) {
            memberCount = val;
          } else if (sf.fieldNum === 4 && val >= 0 && val <= 99_999_999) {
            funds = val;
          } else if (sf.fieldNum === 2 && funds === null && val >= 100 && val <= 99_999_999) {
            funds = val;
          }
        } else if (sf.wireType === 2 && sf.bytes && sf.bytes.length >= 4) {
          // TraySimMetadata: extract first_name & last_name strings
          const simFields = decodeProtoFields(sf.bytes);
          let first = '';
          let last = '';
          for (const simF of simFields) {
            if (simF.wireType !== 2 || !simF.bytes) continue;
            const txt = isReadableUtf8Text(simF.bytes);
            if (!txt || txt.length > 40) continue;
            if (simF.fieldNum === 4 || simF.fieldNum === 2) {
              if (!first) first = txt;
            } else if (simF.fieldNum === 5 || simF.fieldNum === 3) {
              if (!last) last = txt;
            }
          }
          const full = [first, last].filter(Boolean).join(' ').trim();
          if (full && !sims.includes(full)) sims.push(full);
        }
      }

      if (sims.length > 0 && result.simNames.length === 0) {
        result.simNames = sims;
      }
      if (memberCount !== null && result.simCount === null) {
        result.simCount = memberCount;
      } else if (sims.length > 0 && result.simCount === null) {
        result.simCount = sims.length;
      }
      if (funds !== null && result.householdFunds === null) {
        result.householdFunds = funds;
      }
    } else if (result.kind === 'lot' || result.kind === 'room') {
      const varints = new Map<number, number>();
      for (const sf of sub) {
        if (sf.wireType === 0 && sf.varint !== undefined) {
          varints.set(sf.fieldNum, Number(sf.varint));
        }
      }
      // Blueprint metadata: size_x (field 2), size_z (field 3), price (field 4), beds (5), baths (6)
      // Room metadata: size_x (field 1/2), size_z (field 2/3), price (field 3/4)
      const sx2 = varints.get(2);
      const sz3 = varints.get(3);
      const sx1 = varints.get(1);
      if (
        sx2 !== undefined &&
        sz3 !== undefined &&
        ((result.kind === 'lot' && VALID_LOT_DIMS.has(sx2) && VALID_LOT_DIMS.has(sz3)) ||
          (result.kind === 'room' && sx2 >= 1 && sx2 <= 64 && sz3 >= 1 && sz3 <= 64))
      ) {
        if (!result.lotSize) result.lotSize = `${sx2}×${sz3}`;
        const price = varints.get(4);
        if (price !== undefined && price > 0 && price < 50_000_000 && result.lotPrice === null) {
          result.lotPrice = price;
        }
        const beds = varints.get(5);
        const baths = varints.get(6);
        if (beds !== undefined && beds >= 0 && beds <= 30 && result.bedrooms === null) {
          result.bedrooms = beds;
        }
        if (baths !== undefined && baths >= 0 && baths <= 30 && result.bathrooms === null) {
          result.bathrooms = baths;
        }
      } else if (
        result.kind === 'room' &&
        sx1 !== undefined &&
        sx2 !== undefined &&
        sx1 >= 1 &&
        sx1 <= 64 &&
        sx2 >= 1 &&
        sx2 <= 64
      ) {
        if (!result.lotSize) result.lotSize = `${sx1}×${sx2}`;
        const price = varints.get(3);
        if (price !== undefined && price > 0 && price < 50_000_000 && result.lotPrice === null) {
          result.lotPrice = price;
        }
      }
    }
  }
}

/**
 * Pure-TypeScript parser for real Sims 4 `.trayitem` files (8-byte version+length header + Protobuf TrayMetadata).
 */
export function parseTrayItemMetadata(buf: Buffer, fallbackKind: TrayItemKind): ParsedTrayMeta {
  const result: ParsedTrayMeta = {
    kind: fallbackKind,
    name: '',
    description: '',
    creatorName: '',
    timestampMs: null,
    usesModdedContent: false,
    simNames: [],
    simCount: null,
    householdFunds: null,
    lotSize: null,
    lotPrice: null,
    bedrooms: null,
    bathrooms: null,
  };

  if (buf.length < 10) return result;

  // Real Sims 4 .trayitem header:
  //   bytes 0..3 = format version (e.g. 13-16 in modern Sims 4, or 1-5 in older/test files)
  //   bytes 4..7 = protobuf payload byte length
  let pos = 0;
  let end = buf.length;
  const hdrLen = buf.readUInt32LE(4);
  if (hdrLen > 0 && 8 + hdrLen <= buf.length) {
    pos = 8;
    end = 8 + hdrLen;
  }

  const fields = decodeProtoFields(buf, pos, end);
  let specificDataBuf: Buffer | null = null;

  for (const f of fields) {
    if (f.wireType === 0 && f.varint !== undefined) {
      const num = Number(f.varint);
      if (f.fieldNum === 2 && num >= 1 && num <= 3) {
        result.kind = trayTypeCodeToKind(num);
      } else if (f.fieldNum === 1 && result.kind === 'unknown' && num >= 1 && num <= 3) {
        result.kind = trayTypeCodeToKind(num);
      } else if (f.fieldNum === 9 || f.fieldNum === 11 || f.fieldNum === 12) {
        if (num > 1_000_000_000 && num < 10_000_000_000) {
          result.timestampMs = num * 1000;
        } else if (num >= 1_000_000_000_000 && num < 10_000_000_000_000) {
          result.timestampMs = num;
        }
      }
    } else if (f.wireType === 2 && f.bytes) {
      if (f.fieldNum === 4 && !result.name) {
        const s = isReadableUtf8Text(f.bytes);
        if (s) result.name = s;
      } else if (f.fieldNum === 5 && !result.description) {
        const s = isReadableUtf8Text(f.bytes);
        if (s) result.description = s;
      } else if (f.fieldNum === 7 && !result.creatorName) {
        // Real Sims 4 TrayMetadata: field 6 = creator_id (varint), field 7 = creator_name (string)
        const s = isReadableUtf8Text(f.bytes);
        if (s) result.creatorName = s;
      } else if (f.fieldNum === 6 && !result.creatorName) {
        // Backward-compatible fallback for synthetic fixtures storing creator string at field 6
        const s = isReadableUtf8Text(f.bytes);
        if (s) result.creatorName = s;
      } else if (f.fieldNum === 10) {
        specificDataBuf = f.bytes;
      }
    }
  }

  if (specificDataBuf) {
    parseSpecificDataIntoMeta(specificDataBuf, result);
  }

  return result;
}

/**
 * Extract the embedded JFIF/JPEG preview image from a Sims 4 Tray thumbnail file
 * (.hhi, .bpi, .rmi, or .sgi) and return it as a compact data URL.
 */
export function extractTrayThumbnailDataUrl(filePath: string): string | null {
  try {
    const stat = fs.statSync(filePath);
    if (stat.size < 64 || stat.size > 2 * 1024 * 1024) return null;
    const buf = fs.readFileSync(filePath);
    // Find standard JPEG SOI marker (FF D8 FF) after Sims 4's short binary header
    let soi = -1;
    const searchLimit = Math.min(buf.length - 4, 256);
    for (let i = 0; i <= searchLimit; i += 1) {
      if (buf[i] === 0xff && buf[i + 1] === 0xd8 && buf[i + 2] === 0xff) {
        soi = i;
        break;
      }
    }
    if (soi < 0) return null;
    // Find matching JPEG EOI marker (FF D9) scanning forward (first JPEG segment is the RGB portrait)
    let eoi = -1;
    for (let i = soi + 3; i < buf.length - 1; i += 1) {
      if (buf[i] === 0xff && buf[i + 1] === 0xd9) {
        eoi = i + 2;
        break;
      }
    }
    const jpegSlice = eoi > soi + 32 ? buf.subarray(soi, eoi) : buf.subarray(soi);
    if (jpegSlice.length < 32) return null;
    return `data:image/jpeg;base64,${jpegSlice.toString('base64')}`;
  } catch {
    return null;
  }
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

  // Group ALL companion Tray files strictly by their 16-hex item ID so .trayitem,
  // .householdbinary / .blueprint / .room, and .hhi / .bpi / .rmi thumbnails unify into ONE item!
  const groups = new Map<
    string,
    {
      trayId: string;
      trayItemTypeHex: string | null;
      files: Array<{
        name: string;
        typeHex: string;
        ext: string;
        absPath: string;
        sizeBytes: number;
        mtimeMs: number;
      }>;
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
    const absPath = path.join(trayDir, entry.name);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(absPath);
    } catch {
      continue;
    }
    const bucket = groups.get(idHex) ?? {
      trayId: `0x${idHex}`,
      trayItemTypeHex: null,
      files: [],
    };
    if (ext === 'trayitem') {
      bucket.trayItemTypeHex = typeHex;
    }
    bucket.files.push({
      name: entry.name,
      typeHex,
      ext,
      absPath,
      sizeBytes: stat.size,
      mtimeMs: stat.mtimeMs,
    });
    groups.set(idHex, bucket);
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
    const trayItemFile = bucket.files.find((f) => f.ext === 'trayitem');
    const hasPrimaryPayload = bucket.files.some((f) =>
      ['trayitem', 'householdbinary', 'blueprint', 'room'].includes(f.ext)
    );
    // Skip standalone Sim thumbnail sub-files (.sgi / orphan .hhi / .bpi) that belong to another
    // Household/Lot ID so they never show up as duplicate "Tray Item (unknown)" entries!
    if (!hasPrimaryPayload) continue;

    let fallbackKind: TrayItemKind = 'unknown';
    if (bucket.trayItemTypeHex) {
      fallbackKind = trayTypeCodeToKind(parseInt(bucket.trayItemTypeHex, 16));
    } else if (bucket.files.some((f) => f.ext === 'householdbinary')) {
      fallbackKind = 'household';
    } else if (bucket.files.some((f) => f.ext === 'blueprint')) {
      fallbackKind = 'lot';
    } else if (bucket.files.some((f) => f.ext === 'room')) {
      fallbackKind = 'room';
    }

    let parsedMeta: ParsedTrayMeta = {
      kind: fallbackKind,
      name: '',
      description: '',
      creatorName: '',
      timestampMs: null,
      usesModdedContent: false,
      simNames: [],
      simCount: null,
      householdFunds: null,
      lotSize: null,
      lotPrice: null,
      bedrooms: null,
      bathrooms: null,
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

    // Scan binary payload files (.householdbinary, .blueprint, .room) for CC resource IDs
    for (const tf of bucket.files) {
      if (tf.ext === 'trayitem') continue;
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

    // Extract the best Gallery JPEG preview thumbnail (.hhi / .bpi / .rmi / .sgi)
    const thumbCandidates = bucket.files
      .filter((f) => ['hhi', 'bpi', 'rmi', 'sgi'].includes(f.ext))
      .sort((a, b) => {
        // Prefer typeHex 0x00000002 (main portrait / front lot shot) over secondary angles
        const scoreA = a.typeHex === '00000002' ? 0 : 1;
        const scoreB = b.typeHex === '00000002' ? 0 : 1;
        return scoreA - scoreB || a.name.localeCompare(b.name);
      });
    let thumbnailDataUrl: string | null = null;
    for (const tc of thumbCandidates) {
      thumbnailDataUrl = extractTrayThumbnailDataUrl(tc.absPath);
      if (thumbnailDataUrl) break;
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
      thumbnailDataUrl,
      usesModdedContent: parsedMeta.usesModdedContent || matchedCc.length > 0,
      simNames: parsedMeta.simNames.length > 0 ? parsedMeta.simNames : undefined,
      simCount: parsedMeta.simCount,
      householdFunds: parsedMeta.householdFunds,
      lotSize: parsedMeta.lotSize,
      lotPrice: parsedMeta.lotPrice,
      bedrooms: parsedMeta.bedrooms,
      bathrooms: parsedMeta.bathrooms,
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
  const esc = (s: string) =>
    s.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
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
      catalogUrls: c.catalogUrls,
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
      catalogUrls: c.catalogUrls,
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
        isLocked: Boolean(rawItem.isLocked),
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
        isLocked: Boolean(rawItem.isLocked),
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
        isLocked: Boolean(rawItem.isLocked),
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
      isLocked: Boolean(rawItem.isLocked),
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
