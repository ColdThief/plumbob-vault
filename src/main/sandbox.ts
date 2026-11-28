import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import AdmZip from 'adm-zip';
import { buildDbpfPackage } from './dbpf';
import type { AppDatabase } from './db';
import { scanModsDirectory } from './scanner';

/**
 * Generate a tiny, valid RGB PNG buffer (pure Node + zlib, no external image libs needed)
 * with a clean two-tone geometric card pattern so sandbox .package thumbnails look great!
 */
function createProceduralPng(
  width: number,
  height: number,
  bgRgb: [number, number, number],
  accentRgb: [number, number, number]
): Buffer {
  const rawRows: Buffer[] = [];
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 3);
    row[0] = 0; // filter type: None
    for (let x = 0; x < width; x++) {
      // Draw a plumbob-like diamond accent in the center
      const cx = Math.abs(x - width / 2) / (width * 0.28);
      const cy = Math.abs(y - height / 2) / (height * 0.36);
      const inDiamond = cx + cy <= 1.0;
      const inBorder = x < 4 || x >= width - 4 || y < 4 || y >= height - 4;
      const shade = inDiamond ? (x < width / 2 ? 1.0 : 0.82) : inBorder ? 0.65 : 1.0;
      const [r, g, b] = inDiamond ? accentRgb : bgRgb;
      const off = 1 + x * 3;
      row[off] = Math.min(255, Math.round(r * shade));
      row[off + 1] = Math.min(255, Math.round(g * shade));
      row[off + 2] = Math.min(255, Math.round(b * shade));
    }
    rawRows.push(row);
  }

  const rawData = Buffer.concat(rawRows);
  const compressed = zlib.deflateSync(rawData);

  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    crcTable[n] = c >>> 0;
  }

  function crc32(buf: Buffer): number {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  function chunk(type: string, data: Buffer): Buffer {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([len, typeBuf, data, crcBuf]);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', compressed),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function makeFakeTs4ScriptZip(moduleName: string, version: string): Buffer {
  const zip = new AdmZip();
  zip.addFile(
    `${moduleName}/__init__.py`,
    Buffer.from(`# Mock Sims 4 Script Mod\nVERSION = "${version}"\n`, 'utf8')
  );
  return zip.toBuffer();
}

function writeFileEnsureDir(filePath: string, data: Buffer | string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, data);
}

/**
 * Create a realistic Sandbox Mods Folder matching the user's exact layout:
 * - Author subfolder with mixed mods (LittleMsSam — flat, 1 subfolder deep for scripts + packages)
 * - Author subfolder with nested package-only folders (Noir/Hair, Noir/Outfits)
 * - WickedWhims / TURBODRIVER folder with enabled + disabled (.packageOFF) addon files
 * - LoversLab animation pack with some animations disabled (.packageOFF)
 * - Deliberate edge cases to test every tool:
 *     * A .ts4script buried 2 subfolders deep (triggers Script Depth Guard)
 *     * Duplicate .package files under different filenames (triggers Duplicate Finder)
 *     * Two active .package files overriding the same Tuning Instance ID (triggers Conflict Scanner)
 *     * An empty subfolder (triggers Empty Folder Cleaner)
 * - Also generates ready-to-test sample Update `.zip` archives in a sibling `SampleUpdateArchives/` folder!
 */
export function generateSandboxEnvironment(
  baseDir: string,
  db?: AppDatabase
): { modsDir: string; sampleArchivesDir: string; createdFiles: number } {
  const modsDir = path.join(baseDir, 'Sandbox_Mods');
  const sampleArchivesDir = path.join(baseDir, 'SampleUpdateArchives');

  fs.mkdirSync(modsDir, { recursive: true });
  fs.mkdirSync(sampleArchivesDir, { recursive: true });

  // Standard Sims 4 Resource.cfg
  writeFileEnsureDir(
    path.join(modsDir, 'Resource.cfg'),
    [
      'Priority 500',
      'PackedFile *.package',
      'PackedFile */*.package',
      'PackedFile */*/*.package',
      'PackedFile */*/*/*.package',
      'PackedFile */*/*/*/*.package',
      'PackedFile */*/*/*/*/*.package',
      '',
    ].join('\n')
  );

  let createdFiles = 0;
  const writeMod = (relPath: string, buf: Buffer) => {
    writeFileEnsureDir(path.join(modsDir, relPath), buf);
    createdFiles += 1;
  };

  // 1. TURBODRIVER (wicked.cc tracked mod, folder-owned, with 1 optional addon disabled!)
  const wwThumb = createProceduralPng(96, 96, [30, 27, 75], [236, 72, 153]);
  writeMod(
    'TURBODRIVER/TURBODRIVER_WickedWhims_Scripts.ts4script',
    makeFakeTs4ScriptZip('wickedwhims', 'v184b')
  );
  writeMod(
    'TURBODRIVER/TURBODRIVER_WickedWhims_Tuning.package',
    buildDbpfPackage([
      { type: 0x3c1af1f2, group: 0, instance: 0x1000000000000001n, data: wwThumb },
      {
        type: 0x03b33ddf,
        group: 0,
        instance: 0xa111000000000001n,
        data: Buffer.from('<M n="wickedwhims_tuning_v184b"/>'),
      },
    ])
  );
  writeMod(
    'TURBODRIVER/TURBODRIVER_WickedWhims_ExtraVisuals.packageOFF',
    buildDbpfPackage([
      { type: 0x3c1af1f2, group: 0, instance: 0x1000000000000002n, data: wwThumb },
      {
        type: 0x6017e896,
        group: 0,
        instance: 0xa111000000000002n,
        data: Buffer.from('<I n="ww_extra_visuals_v184b"/>'),
      },
    ])
  );

  // 2. LittleMsSam (shared author folder with MULTIPLE independent mods — manifest-owned!)
  const lmsThumb1 = createProceduralPng(96, 96, [20, 83, 45], [52, 211, 153]);
  const lmsThumb2 = createProceduralPng(96, 96, [17, 94, 89], [45, 212, 191]);
  writeMod(
    'LittleMsSam/LMS_BetterButler_v2.4.ts4script',
    makeFakeTs4ScriptZip('lms_better_butler', '2.4')
  );
  writeMod(
    'LittleMsSam/LMS_BetterButler_v2.4.package',
    buildDbpfPackage([
      { type: 0x3c2a8647, group: 0, instance: 0x2000000000000001n, data: lmsThumb1 },
      {
        type: 0xe882d22f,
        group: 0,
        instance: 0xb222000000000001n,
        data: Buffer.from('<I n="lms_better_butler"/>'),
      },
    ])
  );
  writeMod(
    'LittleMsSam/LMS_BetterButler_NoAutoClean_Addon.packageOFF',
    buildDbpfPackage([
      { type: 0x3c2a8647, group: 0, instance: 0x2000000000000002n, data: lmsThumb1 },
      {
        type: 0xe882d22f,
        group: 0,
        instance: 0xb222000000000002n,
        data: Buffer.from('<I n="lms_butler_no_autoclean"/>'),
      },
    ])
  );
  // Another completely separate LittleMsSam mod living in the same LittleMsSam/ folder
  writeMod(
    'LittleMsSam/LMS_LiveInBusiness_v3.1.ts4script',
    makeFakeTs4ScriptZip('lms_live_in_business', '3.1')
  );
  writeMod(
    'LittleMsSam/LMS_LiveInBusiness_v3.1.package',
    buildDbpfPackage([
      { type: 0x3c2a8647, group: 0, instance: 0x2000000000000003n, data: lmsThumb2 },
      {
        type: 0x7df2169c,
        group: 0,
        instance: 0xb222000000000099n,
        data: Buffer.from('<I n="lms_live_in_business"/>'),
      },
    ])
  );

  // 3. Noir (nested package-only subfolders, e.g., Noir/Hair and Noir/Outfits)
  const noirHairThumb = createProceduralPng(96, 96, [69, 26, 3], [251, 146, 60]);
  const noirOutfitThumb = createProceduralPng(96, 96, [76, 29, 149], [192, 132, 252]);
  const sharedDuplicateBuf = buildDbpfPackage([
    { type: 0x3c1af1f2, group: 0, instance: 0x3000000000000001n, data: noirHairThumb },
    {
      type: 0x034aeecb,
      group: 0,
      instance: 0xc333000000000001n,
      data: Buffer.from('NOIR_WAVY_HAIR_CASP_DATA'),
    },
  ]);
  writeMod('Noir/Hair/Noir_WavyHair_01.package', sharedDuplicateBuf);
  writeMod(
    'Noir/Outfits/Noir_Jacket_SetA.package',
    buildDbpfPackage([
      { type: 0x3c1af1f2, group: 0, instance: 0x3000000000000002n, data: noirOutfitThumb },
      {
        type: 0x034aeecb,
        group: 0,
        instance: 0xc333000000000002n,
        data: Buffer.from('NOIR_JACKET_SETA_CASP_DATA'),
      },
    ])
  );
  // Intentional renamed duplicate (in a Misc folder) to showcase SHA-256 Duplicate Finder
  writeMod('Unsorted/Noir_WavyHair_01_COPY.package', sharedDuplicateBuf);

  // 4. LoversLab Animation Pack (with 2 animations disabled as .packageOFF!)
  const llThumb = createProceduralPng(96, 96, [127, 29, 29], [248, 113, 113]);
  writeMod(
    'Anarcis_Animations/Anarcis_MainPack_v4.2.package',
    buildDbpfPackage([
      { type: 0x5b282d45, group: 0, instance: 0x4000000000000001n, data: llThumb },
      {
        type: 0x7df2169c,
        group: 0,
        instance: 0xd444000000000001n,
        data: Buffer.from('ANARCIS_ANIM_MAIN_4_2'),
      },
    ])
  );
  writeMod(
    'Anarcis_Animations/Anarcis_SoloPack_v4.2.packageOFF',
    buildDbpfPackage([
      { type: 0x5b282d45, group: 0, instance: 0x4000000000000002n, data: llThumb },
      {
        type: 0x7df2169c,
        group: 0,
        instance: 0xd444000000000002n,
        data: Buffer.from('ANARCIS_ANIM_SOLO_4_2'),
      },
    ])
  );

  // 5. Intentional Script Depth Warning (.ts4script 2 subfolders deep!) + DBPF TGI Conflict
  const conflictThumb = createProceduralPng(96, 96, [30, 58, 138], [96, 165, 250]);
  writeMod(
    'Gameplay/TooDeepMod/DeepUtility.ts4script',
    makeFakeTs4ScriptZip('deep_utility', '1.0')
  );
  writeMod(
    'Gameplay/TooDeepMod/DeepUtility.package',
    buildDbpfPackage([
      { type: 0x3c2a8647, group: 0, instance: 0x5000000000000001n, data: conflictThumb },
      // Deliberately shares Tuning Instance ID 0xb222000000000001 with LMS_BetterButler!
      {
        type: 0xe882d22f,
        group: 0,
        instance: 0xb222000000000001n,
        data: Buffer.from('<I n="conflicting_butler_override"/>'),
      },
    ])
  );

  // 6. Intentional Empty Folder for Empty Folder Cleaner
  fs.mkdirSync(path.join(modsDir, 'OldDeletedCC', 'EmptySubfolder'), { recursive: true });

  // 7. Create Sample Update Archives (to test the "Keep Disabled on Update" flow immediately!)
  // 7a. WickedWhims v185k update zip (wrapped in a top-level folder to test Smart Flattening!)
  const wwUpdateZip = new AdmZip();
  wwUpdateZip.addFile(
    'WickedWhimsMod_v185k/TURBODRIVER_WickedWhims_Scripts.ts4script',
    makeFakeTs4ScriptZip('wickedwhims', 'v185k')
  );
  wwUpdateZip.addFile(
    'WickedWhimsMod_v185k/TURBODRIVER_WickedWhims_Tuning.package',
    buildDbpfPackage([
      { type: 0x3c1af1f2, group: 0, instance: 0x1000000000000001n, data: wwThumb },
      {
        type: 0x03b33ddf,
        group: 0,
        instance: 0xa111000000000001n,
        data: Buffer.from('<M n="wickedwhims_tuning_v185k"/>'),
      },
    ])
  );
  wwUpdateZip.addFile(
    'WickedWhimsMod_v185k/TURBODRIVER_WickedWhims_ExtraVisuals.package',
    buildDbpfPackage([
      { type: 0x3c1af1f2, group: 0, instance: 0x1000000000000002n, data: wwThumb },
      {
        type: 0x6017e896,
        group: 0,
        instance: 0xa111000000000002n,
        data: Buffer.from('<I n="ww_extra_visuals_v185k"/>'),
      },
    ])
  );
  wwUpdateZip.addFile(
    'WickedWhimsMod_v185k/TURBODRIVER_WickedWhims_NewOptionalAddon.package',
    buildDbpfPackage([
      { type: 0x3c1af1f2, group: 0, instance: 0x1000000000000009n, data: wwThumb },
      {
        type: 0x6017e896,
        group: 0,
        instance: 0xa111000000000009n,
        data: Buffer.from('<I n="ww_new_addon_v185k"/>'),
      },
    ])
  );
  wwUpdateZip.writeZip(path.join(sampleArchivesDir, 'WickedWhims_v185k_Update.zip'));

  // 7b. Anarcis Animations v4.5 update zip (version bumped in filenames to test canonical matching!)
  const llUpdateZip = new AdmZip();
  llUpdateZip.addFile(
    'Anarcis_MainPack_v4.5.package',
    buildDbpfPackage([
      { type: 0x5b282d45, group: 0, instance: 0x4000000000000001n, data: llThumb },
      {
        type: 0x7df2169c,
        group: 0,
        instance: 0xd444000000000001n,
        data: Buffer.from('ANARCIS_ANIM_MAIN_4_5'),
      },
    ])
  );
  llUpdateZip.addFile(
    'Anarcis_SoloPack_v4.5.package',
    buildDbpfPackage([
      { type: 0x5b282d45, group: 0, instance: 0x4000000000000002n, data: llThumb },
      {
        type: 0x7df2169c,
        group: 0,
        instance: 0xd444000000000002n,
        data: Buffer.from('ANARCIS_ANIM_SOLO_4_5'),
      },
    ])
  );
  llUpdateZip.writeZip(path.join(sampleArchivesDir, 'Anarcis_Animations_v4.5.zip'));

  // 7c. LittleMsSam Better Butler v2.6 update zip (updates ONLY Better Butler inside shared LittleMsSam/)
  const lmsUpdateZip = new AdmZip();
  lmsUpdateZip.addFile(
    'LMS_BetterButler_v2.6.ts4script',
    makeFakeTs4ScriptZip('lms_better_butler', '2.6')
  );
  lmsUpdateZip.addFile(
    'LMS_BetterButler_v2.6.package',
    buildDbpfPackage([
      { type: 0x3c2a8647, group: 0, instance: 0x2000000000000001n, data: lmsThumb1 },
      {
        type: 0xe882d22f,
        group: 0,
        instance: 0xb222000000000001n,
        data: Buffer.from('<I n="lms_better_butler_2_6"/>'),
      },
    ])
  );
  lmsUpdateZip.addFile(
    'LMS_BetterButler_NoAutoClean_Addon.package',
    buildDbpfPackage([
      { type: 0x3c2a8647, group: 0, instance: 0x2000000000000002n, data: lmsThumb1 },
      {
        type: 0xe882d22f,
        group: 0,
        instance: 0xb222000000000002n,
        data: Buffer.from('<I n="lms_butler_no_autoclean_2_6"/>'),
      },
    ])
  );
  lmsUpdateZip.writeZip(path.join(sampleArchivesDir, 'LMS_BetterButler_v2.6.zip'));

  // Seed tracked mod entries if DB is provided
  if (db) {
    db.updateSettings({ modsDir, sandboxModsDir: modsDir, sandboxMode: true });
    const scan = scanModsDirectory(db, modsDir);

    const existingNames = new Set(db.listTrackedMods().map((m) => m.name));

    if (!existingNames.has('WickedWhims')) {
      const wwMod = db.createTrackedMod({
        name: 'WickedWhims',
        author: 'TURBODRIVER',
        installRelDir: 'TURBODRIVER',
        ownershipMode: 'folder',
        sourceSite: 'wickedcc',
        sourceUrl: 'https://wicked.cc/',
        installedVersion: 'v184b',
        notes: 'Folder-owned mod. ExtraVisuals.packageOFF should stay disabled after updating!',
      });
      db.updateTrackedMod(wwMod.id, {
        remoteVersion: 'v185k',
        updateStatus: 'update_available',
      });
    }

    if (!existingNames.has('Anarcis Animations')) {
      const llMod = db.createTrackedMod({
        name: 'Anarcis Animations',
        author: 'Anarcis',
        installRelDir: 'Anarcis_Animations',
        ownershipMode: 'folder',
        sourceSite: 'loverslab',
        sourceUrl: 'https://www.loverslab.com/files/category/161-the-sims-4/',
        installedVersion: 'v4.2',
        notes: 'LoversLab animation pack. SoloPack is disabled (.packageOFF) and stays disabled on v4.5 update.',
      });
      db.updateTrackedMod(llMod.id, {
        remoteVersion: 'v4.5',
        updateStatus: 'update_available',
      });
    }

    if (!existingNames.has('Better Butler')) {
      const butlerFiles = scan.files.filter((f) =>
        f.relPath.toLowerCase().startsWith('littlemssam/lms_betterbutler')
      );
      const lmsMod = db.createTrackedMod({
        name: 'Better Butler',
        author: 'LittleMsSam',
        installRelDir: 'LittleMsSam',
        ownershipMode: 'manifest',
        sourceSite: 'curseforge',
        sourceUrl: 'https://www.curseforge.com/sims4/mods',
        installedVersion: '2.4',
        fileIds: butlerFiles.map((f) => f.id),
        notes:
          'Manifest-owned inside shared LittleMsSam/ folder — updating leaves LiveInBusiness untouched!',
      });
      db.updateTrackedMod(lmsMod.id, {
        remoteVersion: '2.6',
        updateStatus: 'update_available',
      });
    }
  }

  return { modsDir, sampleArchivesDir, createdFiles };
}
