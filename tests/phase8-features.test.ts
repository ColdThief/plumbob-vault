import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AppDatabase } from '../src/main/db';
import { buildDbpfPackage } from '../src/main/dbpf';
import { scanModsDirectory } from '../src/main/scanner';
import {
  acknowledgeGamePatchVersion,
  applyAutoOrganizeByAuthor,
  inspectFreshStart,
  inspectGamePatchStatus,
  listFreshStartSnapshots,
  planAutoOrganizeByAuthor,
  restoreFreshStartSnapshot,
  runFreshStartWizard,
  runPatchDayDisableScripts,
  scanExceptionLogs,
  trashExceptionLogOnDisk,
} from '../src/main/phase8-tools';
import {
  buildPortableModList,
  buildVaultBackupBundle,
  compareCreatorCatalogItems,
  compareImportedModList,
  formatPortableModListHtml,
  formatPortableModListMarkdown,
  inspectTrayItems,
  parseTrayItemMetadata,
  restoreVaultBackupBundle,
  runDependencyAndMeshCheck,
} from '../src/main/phase8-analyzers';
import { countActionableUpdates } from '../src/shared/normalize';

function makeSyntheticCaspPayload(geomTgis: Array<{ group: number; instance: bigint }>): Buffer {
  // CASP header: uint32 version (0x2E) + uint32 tgiOffset (relative to byte 8)
  // Body: 16 bytes of dummy CASP fields -> tgiOffset = 16 -> table starts at byte 24
  const bodyLen = 16;
  const tableLen = 1 + geomTgis.length * 16;
  const buf = Buffer.alloc(8 + bodyLen + tableLen);
  buf.writeUInt32LE(0x2e, 0);
  buf.writeUInt32LE(bodyLen, 4);
  buf.writeUInt8(geomTgis.length, 8 + bodyLen);
  let pos = 8 + bodyLen + 1;
  for (const g of geomTgis) {
    // Sims 4 CASP TGIBlockList uses ITG order: uint64 instance, uint32 type (GEOM), uint32 group
    buf.writeBigUInt64LE(g.instance, pos);
    buf.writeUInt32LE(0x015a1849, pos + 8);
    buf.writeUInt32LE(g.group >>> 0, pos + 12);
    pos += 16;
  }
  return buf;
}

function encodeProtobufVarint(val: bigint): Buffer {
  const bytes: number[] = [];
  let n = BigInt.asUintN(64, val);
  while (n >= 0x80n) {
    bytes.push(Number((n & 0x7fn) | 0x80n));
    n >>= 7n;
  }
  bytes.push(Number(n));
  return Buffer.from(bytes);
}

function encodeProtobufString(fieldNum: number, str: string): Buffer {
  const payload = Buffer.from(str, 'utf8');
  const tag = encodeProtobufVarint(BigInt((fieldNum << 3) | 2));
  const len = encodeProtobufVarint(BigInt(payload.length));
  return Buffer.concat([tag, len, payload]);
}

function makeSyntheticTrayItem(kindCode: number, name: string, creator: string): Buffer {
  const proto = Buffer.concat([
    encodeProtobufVarint(BigInt((1 << 3) | 0)),
    encodeProtobufVarint(BigInt(kindCode)),
    encodeProtobufString(4, name),
    encodeProtobufString(5, 'Built with custom CC'),
    encodeProtobufString(6, creator),
  ]);
  const hdr = Buffer.alloc(8);
  hdr.writeUInt32LE(kindCode, 0);
  hdr.writeUInt32LE(proto.length, 4);
  return Buffer.concat([hdr, proto]);
}

describe('Phase 8 (v0.8.0) — Creators, Tray Inspector, Dependencies/Meshes, Patch Day, Crash Analyzer, Auto-Organize, Fresh Start & Badge Fix', () => {
  let tmpRoot: string;
  let gameDataDir: string;
  let modsDir: string;
  let db: AppDatabase;

  beforeEach(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'plumbob-vault-p8-'));
    gameDataDir = path.join(tmpRoot, 'The Sims 4');
    modsDir = path.join(gameDataDir, 'Mods');
    fs.mkdirSync(modsDir, { recursive: true });
    fs.writeFileSync(
      path.join(modsDir, 'Resource.cfg'),
      'Priority 500\nPackedFile *.package\nPackedFile */*.package\nPackedFile */*/*.package\n',
      'utf8'
    );
    db = await AppDatabase.open(path.join(tmpRoot, 'vault.sqlite'));
    db.updateSettings({ modsDir, gameDataDir, sandboxMode: false });
  });

  afterEach(() => {
    db.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('excludes ignored paywalled mods consistently in countActionableUpdates and scanner stats', () => {
    const count = countActionableUpdates([
      { updateStatus: 'update_available', isPaywalled: false, ignoreWhilePaywalled: false },
      { updateStatus: 'update_available', isPaywalled: true, ignoreWhilePaywalled: true },
      { updateStatus: 'update_available', isPaywalled: true, ignoreWhilePaywalled: false },
      { updateStatus: 'up_to_date', isPaywalled: false, ignoreWhilePaywalled: false },
    ]);
    expect(count).toBe(2);

    fs.writeFileSync(path.join(modsDir, 'Normal.package'), Buffer.from('DBPF'));
    const m1 = db.createTrackedMod({
      name: 'Locked Patreon Mod',
      author: 'CreatorA',
      installRelDir: '',
      ownershipMode: 'manifest',
      sourceSite: 'patreon',
      sourceUrl: 'https://www.patreon.com/posts/locked-123',
    });
    db.updateTrackedMod(m1.id, {
      updateStatus: 'update_available',
      isPaywalled: true,
      ignoreWhilePaywalled: true,
    });

    const scan = scanModsDirectory(db, modsDir);
    expect(scan.stats.updatesAvailable).toBe(0);
  });

  it('detects Sims 4 GameVersion.txt patches (including 4-byte binary header) and safely disables scripts with backup profile', () => {
    // Sims 4 writes a 4-byte binary length header before ASCII version text
    const makeVersionBuf = (ver: string) => {
      const hdr = Buffer.alloc(4);
      hdr.writeUInt32LE(ver.length, 0);
      return Buffer.concat([hdr, Buffer.from(ver, 'ascii')]);
    };

    fs.writeFileSync(path.join(gameDataDir, 'GameVersion.txt'), makeVersionBuf('1.111.102.1030'));
    const scriptZip = new AdmZip();
    scriptZip.addFile('coolmod/main.py', Buffer.from('print("hi")'));
    scriptZip.writeZip(path.join(modsDir, 'CoolMod.ts4script'));
    scanModsDirectory(db, modsDir);

    // First run establishes baseline without false alarm
    const first = inspectGamePatchStatus(db, gameDataDir);
    expect(first.currentGameVersion).toBe('1.111.102.1030');
    expect(first.patchDetected).toBe(false);
    expect(first.enabledScriptCount).toBe(1);

    // Simulate a Sims 4 patch update
    fs.writeFileSync(path.join(gameDataDir, 'GameVersion.txt'), makeVersionBuf('1.112.481.1030'));
    const patched = inspectGamePatchStatus(db, gameDataDir);
    expect(patched.patchDetected).toBe(true);
    expect(patched.lastSeenGameVersion).toBe('1.111.102.1030');
    expect(patched.currentGameVersion).toBe('1.112.481.1030');

    // Run 1-click safe Patch Day disable scripts
    const res = runPatchDayDisableScripts(db, modsDir, patched.currentGameVersion);
    expect(res.snapshotCreated).toBe(true);
    expect(res.disabledNow).toBe(1);
    expect(fs.existsSync(path.join(modsDir, 'CoolMod.ts4scriptOFF'))).toBe(true);
    expect(db.listProfiles().some((p) => p.name === res.snapshotProfileName)).toBe(true);

    // Acknowledge clears the patch banner
    const ack = acknowledgeGamePatchVersion(db, gameDataDir, '1.112.481.1030');
    expect(ack.patchDetected).toBe(false);
  });

  it('analyzes LastException.txt XML traces, matches installed .ts4script modules, and trashes logs safely', async () => {
    const scriptZip = new AdmZip();
    scriptZip.addFile('awesome_gameplay/interactions.py', Buffer.from('def run(): pass'));
    fs.mkdirSync(path.join(modsDir, 'AwesomeMod'), { recursive: true });
    scriptZip.writeZip(path.join(modsDir, 'AwesomeMod', 'AwesomeGameplay.ts4script'));
    scanModsDirectory(db, modsDir);
    const f = db.getModFileByRelPath('AwesomeMod/AwesomeGameplay.ts4script')!;
    db.createTrackedMod({
      name: 'Awesome Gameplay Overhaul',
      author: 'ModAuthor',
      installRelDir: 'AwesomeMod',
      ownershipMode: 'folder',
      sourceSite: 'patreon',
      sourceUrl: 'https://www.patreon.com/posts/awesome-99',
      fileIds: [f.id],
    });

    const xml = `<?xml version="1.0" ?>
      <root><report><version>2</version><gameversion>1.112.481.1030</gameversion>
      <categoryid>interactions</categoryid>
      <desyncdata>Traceback (most recent call last):
        File "T:\\InGame\\Gameplay\\Scripts\\Server\\sims\\sim.py", line 100, in update
        File "Mods\\AwesomeMod\\awesome_gameplay\\interactions.py", line 42, in run
      AttributeError: 'Sim' object has no attribute 'foo'
      </desyncdata></report></root>`;
    const logPath = path.join(gameDataDir, 'lastException_20261205.txt');
    fs.writeFileSync(logPath, xml, 'utf8');

    const report = scanExceptionLogs(db, modsDir, gameDataDir);
    expect(report.logs.length).toBe(1);
    expect(report.logs[0].gameVersion).toBe('1.112.481.1030');
    expect(report.logs[0].suspects.length).toBeGreaterThanOrEqual(1);
    expect(report.logs[0].suspects[0].confidence).toBe('high');
    expect(report.logs[0].suspects[0].trackedModName).toBe('Awesome Gameplay Overhaul');

    // Trashing a non-exception file is strictly rejected
    const fakeSave = path.join(gameDataDir, 'Options.ini');
    fs.writeFileSync(fakeSave, '[options]', 'utf8');
    await expect(
      trashExceptionLogOnDisk(gameDataDir, fakeSave, async () => {})
    ).rejects.toThrow(/non-exception/i);

    const trashed: string[] = [];
    const ok = await trashExceptionLogOnDisk(gameDataDir, logPath, async (p) => {
      trashed.push(p);
      fs.unlinkSync(p);
    });
    expect(ok).toBe(true);
    expect(trashed).toEqual([path.resolve(logPath)]);
  });

  it('cross-references Tray Households & Lots against Mods/ DBPF packages and flags disabled *OFF CC', () => {
    const customHairInstance = 0x9123456789abcdefn;
    const disabledDressInstance = 0xa987654321fedcban;

    fs.writeFileSync(
      path.join(modsDir, 'Creator_Hair.package'),
      buildDbpfPackage([
        { type: 0x034aeecb, group: 0x80000000, instance: customHairInstance, data: Buffer.from('HAIR') },
      ])
    );
    fs.writeFileSync(
      path.join(modsDir, 'Creator_Dress.packageOFF'),
      buildDbpfPackage([
        { type: 0x034aeecb, group: 0x80000000, instance: disabledDressInstance, data: Buffer.from('DRESS') },
      ])
    );
    scanModsDirectory(db, modsDir);

    const trayDir = path.join(gameDataDir, 'Tray');
    fs.mkdirSync(trayDir, { recursive: true });
    const trayMeta = makeSyntheticTrayItem(1, 'The Goth Family', 'SimmerJane');
    fs.writeFileSync(path.join(trayDir, '0x00000001!0x0011223344556677.trayitem'), trayMeta);

    // Build householdbinary containing both 64-bit CC instance IDs
    const hhBuf = Buffer.alloc(32);
    hhBuf.writeBigUInt64LE(customHairInstance, 4);
    hhBuf.writeBigUInt64LE(disabledDressInstance, 16);
    fs.writeFileSync(path.join(trayDir, '0x00000001!0x0011223344556677.householdbinary'), hhBuf);

    const parsedMeta = parseTrayItemMetadata(trayMeta, 'unknown');
    expect(parsedMeta.name).toBe('The Goth Family');
    expect(parsedMeta.creatorName).toBe('SimmerJane');
    expect(parsedMeta.kind).toBe('household');

    const trayReport = inspectTrayItems(db, modsDir, gameDataDir);
    expect(trayReport.items.length).toBe(1);
    expect(trayReport.items[0].name).toBe('The Goth Family');
    expect(trayReport.items[0].matchedCc.length).toBe(2);
    expect(trayReport.items[0].disabledCcCount).toBe(1);
    expect(trayReport.items[0].matchedCc.some((c) => c.fileName === 'Creator_Dress.packageOFF' && c.isDisabled)).toBe(true);
  });

  it('detects missing & disabled explicit mod dependencies and missing/disabled custom DBPF parent meshes (ignoring EA base meshes)', () => {
    const missingGeomInst = 0x8111222233334444n;
    const disabledGeomInst = 0x8222333344445555n;
    const eaBaseGeomInst = 0x1111222233334444n;

    // 1. Recolor referencing a completely missing custom GEOM (group 0x80000000)
    fs.writeFileSync(
      path.join(modsDir, 'Recolor_MissingMesh.package'),
      buildDbpfPackage([
        {
          type: 0x034aeecb,
          group: 0x80000000,
          instance: 0x9000000000000001n,
          data: makeSyntheticCaspPayload([{ group: 0x80000000, instance: missingGeomInst }]),
        },
      ])
    );

    // 2. Recolor referencing a custom GEOM whose parent mesh is currently disabled (*OFF)
    fs.writeFileSync(
      path.join(modsDir, 'Recolor_DisabledMesh.package'),
      buildDbpfPackage([
        {
          type: 0x034aeecb,
          group: 0x80000000,
          instance: 0x9000000000000002n,
          data: makeSyntheticCaspPayload([{ group: 0x80000000, instance: disabledGeomInst }]),
        },
      ])
    );
    fs.writeFileSync(
      path.join(modsDir, 'Parent_Mesh.packageOFF'),
      buildDbpfPackage([
        { type: 0x015a1849, group: 0x80000000, instance: disabledGeomInst, data: Buffer.from('GEOMDATA') },
      ])
    );

    // 3. EA base-game recolor (group 0x00000000) -> MUST NOT trigger a false positive!
    fs.writeFileSync(
      path.join(modsDir, 'Recolor_BaseGame.package'),
      buildDbpfPackage([
        {
          type: 0x034aeecb,
          group: 0x80000000,
          instance: 0x9000000000000003n,
          data: makeSyntheticCaspPayload([{ group: 0x00000000, instance: eaBaseGeomInst }]),
        },
      ])
    );

    // 4. Disabled dependency file for explicit mod requirement check
    fs.writeFileSync(path.join(modsDir, 'XmlInjector_Script.ts4scriptOFF'), Buffer.from('PK'));
    scanModsDirectory(db, modsDir);

    const modFile = db.getModFileByRelPath('Recolor_BaseGame.package')!;
    db.createTrackedMod({
      name: 'Custom Career Mod',
      author: 'GameplayCreator',
      installRelDir: '',
      ownershipMode: 'manifest',
      sourceSite: 'patreon',
      sourceUrl: 'https://www.patreon.com/posts/career-1',
      fileIds: [modFile.id],
      dependencies: [
        { name: 'Lot51 Core Library', url: 'https://lot51.cc/core' },
        { name: 'XmlInjector', url: null },
      ],
    });

    const report = runDependencyAndMeshCheck(db, modsDir);
    expect(report.missingDependencies.length).toBe(2);
    expect(
      report.missingDependencies.find((d) => d.dependencyName === 'Lot51 Core Library')?.status
    ).toBe('missing');
    expect(
      report.missingDependencies.find((d) => d.dependencyName === 'XmlInjector')?.status
    ).toBe('disabled');

    expect(report.missingMeshes.length).toBe(2);
    expect(
      report.missingMeshes.find((m) => m.fileName === 'Recolor_MissingMesh.package')?.status
    ).toBe('missing');
    const disabledMeshIssue = report.missingMeshes.find(
      (m) => m.fileName === 'Recolor_DisabledMesh.package'
    );
    expect(disabledMeshIssue?.status).toBe('disabled');
    expect(disabledMeshIssue?.disabledProviderRelPath).toBe('Parent_Mesh.packageOFF');
    expect(
      report.missingMeshes.some((m) => m.fileName === 'Recolor_BaseGame.package')
    ).toBe(false);
  });

  it('auto-organizes loose root files into existing/new author folders, preserving *OFF and script depth-1', () => {
    fs.mkdirSync(path.join(modsDir, 'Noir'), { recursive: true });
    fs.writeFileSync(path.join(modsDir, 'Noir_Item.packageOFF'), Buffer.from('DBPF'));
    fs.writeFileSync(path.join(modsDir, 'NewAuthor_Mod.ts4script'), Buffer.from('PK'));
    fs.writeFileSync(path.join(modsDir, 'NewAuthor_Mod.package'), Buffer.from('DBPF'));
    fs.writeFileSync(path.join(modsDir, 'UntrackedLoose.package'), Buffer.from('DBPF'));
    scanModsDirectory(db, modsDir);

    const noirFile = db.getModFileByRelPath('Noir_Item.packageOFF')!;
    db.createTrackedMod({
      name: 'Noir Hat',
      author: 'Noir and Dark Sims 4',
      installRelDir: '',
      ownershipMode: 'manifest',
      sourceSite: 'patreon',
      sourceUrl: 'https://www.patreon.com/posts/noir-1',
      fileIds: [noirFile.id],
    });

    const newScript = db.getModFileByRelPath('NewAuthor_Mod.ts4script')!;
    const newPkg = db.getModFileByRelPath('NewAuthor_Mod.package')!;
    db.createTrackedMod({
      name: 'Cool Gameplay',
      author: 'BrandNewCreator',
      installRelDir: '',
      ownershipMode: 'manifest',
      sourceSite: 'curseforge',
      sourceUrl: 'https://www.curseforge.com/sims4/mods/cool',
      fileIds: [newScript.id, newPkg.id],
    });

    const plan = planAutoOrganizeByAuthor(db, modsDir, '');
    expect(plan.skippedNoAuthorCount).toBe(1);
    const noirGroup = plan.groups.find((g) => g.authorName === 'Noir and Dark Sims 4')!;
    expect(noirGroup.existingMatchedFolder).toBe('Noir');
    expect(noirGroup.isNewFolder).toBe(false);
    expect(noirGroup.defaultSelected).toBe(true);

    const newGroup = plan.groups.find((g) => g.authorName === 'BrandNewCreator')!;
    expect(newGroup.isNewFolder).toBe(true);
    expect(newGroup.defaultSelected).toBe(false);
    expect(newGroup.hasScripts).toBe(true);

    // Rejects putting a script mod into a depth-2 path
    const badRes = applyAutoOrganizeByAuthor(db, modsDir, {
      selections: [{ authorKey: newGroup.authorKey, targetFolder: 'Deep/Nested', fileIds: newGroup.fileIds }],
    });
    expect(badRes.movedFilesCount).toBe(0);
    expect(badRes.errors.length).toBe(1);

    // Valid moves preserve *OFF suffix and create confirmed new folder
    const res = applyAutoOrganizeByAuthor(db, modsDir, {
      selections: [
        { authorKey: noirGroup.authorKey, targetFolder: 'Noir', fileIds: noirGroup.fileIds },
        { authorKey: newGroup.authorKey, targetFolder: 'BrandNewCreator', fileIds: newGroup.fileIds },
      ],
    });
    expect(res.movedFilesCount).toBe(3);
    expect(res.createdFolders).toEqual(['BrandNewCreator']);
    expect(fs.existsSync(path.join(modsDir, 'Noir', 'Noir_Item.packageOFF'))).toBe(true);
    expect(fs.existsSync(path.join(modsDir, 'BrandNewCreator', 'NewAuthor_Mod.ts4script'))).toBe(true);
    expect(fs.existsSync(path.join(modsDir, 'BrandNewCreator', 'NewAuthor_Mod.package'))).toBe(true);
  });

  it('backs up saves & mod preferences safely in Fresh Start Wizard (protecting Resource.cfg & mods) and restores losslessly', async () => {
    const savesDir = path.join(gameDataDir, 'saves');
    fs.mkdirSync(path.join(savesDir, 'WickedWhimsMod'), { recursive: true });
    fs.writeFileSync(path.join(savesDir, 'Slot_00000002.save'), 'SAVE_V1', 'utf8');
    fs.writeFileSync(path.join(savesDir, 'WickedWhimsMod', 'settings.wws'), 'WW_SETTINGS', 'utf8');

    fs.mkdirSync(path.join(modsDir, 'MCCC'), { recursive: true });
    fs.writeFileSync(path.join(modsDir, 'MCCC', 'mc_settings.cfg'), '{"mccc":true}', 'utf8');
    fs.writeFileSync(path.join(modsDir, 'MCCC', 'mc_cmd_center.package'), 'PKG_BINARY', 'utf8');
    fs.writeFileSync(path.join(modsDir, 'MCCC', 'mc_cmd_center.ts4script'), 'SCRIPT_ZIP', 'utf8');
    fs.writeFileSync(path.join(gameDataDir, 'localthumbcache.package'), 'CACHE', 'utf8');

    const backupsDir = path.join(tmpRoot, 'CustomBackups');
    const inspect = inspectFreshStart(gameDataDir, modsDir, backupsDir);
    expect(inspect.saves.fileCount).toBe(2);
    // Detects mc_settings.cfg but strictly excludes Resource.cfg, .package, and .ts4script
    expect(inspect.modPreferences.files.map((f) => f.relPath)).toEqual(['MCCC/mc_settings.cfg']);

    const runRes = await runFreshStartWizard(
      gameDataDir,
      modsDir,
      {
        snapshotName: 'Legacy Playthrough',
        backupsRootDir: backupsDir,
        clearSaves: true,
        clearModPreferences: true,
        clearTray: false,
        clearOptionsIni: false,
        clearScreenshots: false,
        clearCaches: true,
      },
      async (target) => {
        fs.rmSync(target, { recursive: true, force: true });
      }
    );

    expect(runRes.manifest.counts.savesFiles).toBe(2);
    expect(runRes.manifest.counts.modPrefFiles).toBe(1);
    // Active saves & mod preferences cleared, while Resource.cfg and mod binaries are untouched!
    expect(fs.existsSync(path.join(savesDir, 'Slot_00000002.save'))).toBe(false);
    expect(fs.existsSync(path.join(modsDir, 'MCCC', 'mc_settings.cfg'))).toBe(false);
    expect(fs.existsSync(path.join(modsDir, 'Resource.cfg'))).toBe(true);
    expect(fs.existsSync(path.join(modsDir, 'MCCC', 'mc_cmd_center.package'))).toBe(true);
    expect(fs.existsSync(path.join(modsDir, 'MCCC', 'mc_cmd_center.ts4script'))).toBe(true);

    // Create a brand-new save in the fresh playthrough, then 1-click restore the first snapshot
    fs.writeFileSync(path.join(savesDir, 'Slot_00000003.save'), 'FRESH_SAVE_V2', 'utf8');
    const restoreRes = restoreFreshStartSnapshot(
      gameDataDir,
      modsDir,
      runRes.manifest.snapshotDir,
      backupsDir
    );
    expect(restoreRes.safetyBackupManifest).not.toBeNull();
    expect(fs.readFileSync(path.join(savesDir, 'Slot_00000002.save'), 'utf8')).toBe('SAVE_V1');
    expect(fs.readFileSync(path.join(modsDir, 'MCCC', 'mc_settings.cfg'), 'utf8')).toBe(
      '{"mccc":true}'
    );
    expect(fs.existsSync(path.join(savesDir, 'Slot_00000003.save'))).toBe(false);

    // Both snapshots exist in backupsDir (original + automatic pre-restore safety snapshot!)
    const snaps = listFreshStartSnapshots(gameDataDir, backupsDir);
    expect(snaps.length).toBe(2);
  });

  it('exports/compares portable mod lists, backs up & restores full vault metadata, and compares creator collections with HD/SD awareness', () => {
    fs.writeFileSync(path.join(modsDir, 'CreatorX_KitchenSet_SD.package'), Buffer.from('DBPF'));
    fs.writeFileSync(path.join(modsDir, 'CreatorX_LivingRoom.package'), Buffer.from('DBPF'));
    scanModsDirectory(db, modsDir);

    const kitchenFile = db.getModFileByRelPath('CreatorX_KitchenSet_SD.package')!;
    db.createTrackedMod({
      name: 'Kitchen Set (SD)',
      author: 'CreatorX',
      installRelDir: '',
      ownershipMode: 'manifest',
      sourceSite: 'patreon',
      sourceUrl: 'https://www.patreon.com/posts/kitchen-set-111',
      fileIds: [kitchenFile.id],
    });

    // Creator Collection Compare handles HD/SD variants, untracked local files, missing & ignored items
    const cmp1 = compareCreatorCatalogItems(db, {
      authorName: 'CreatorX',
      pageUrl: 'https://www.patreon.com/creatorx/collections',
      items: [
        { title: 'Kitchen Set (HD)', url: 'https://www.patreon.com/posts/kitchen-set-hd-222' },
        { title: 'Living Room', url: 'https://www.patreon.com/posts/living-room-333' },
        { title: 'Bedroom Pack', url: 'https://www.patreon.com/posts/bedroom-444' },
      ],
    });
    expect(cmp1.installedTrackedCount).toBe(1);
    expect(cmp1.installedUntrackedCount).toBe(1);
    expect(cmp1.missingCount).toBe(1);

    // Ignoring a missing item moves it into ignored bucket
    const missingEntry = cmp1.entries.find((e) => e.status === 'missing')!;
    db.toggleCreatorIgnoredItem('CreatorX', missingEntry.itemKey, true);
    const cmp2 = compareCreatorCatalogItems(db, {
      authorName: 'CreatorX',
      pageUrl: 'https://www.patreon.com/creatorx/collections',
      items: [{ title: 'Bedroom Pack', url: 'https://www.patreon.com/posts/bedroom-444' }],
    });
    expect(cmp2.ignoredCount).toBe(1);
    expect(cmp2.missingCount).toBe(0);

    // Portable Mod List Export + Markdown/HTML formatting + Import Comparison
    const modList = buildPortableModList(db);
    expect(modList.modCount).toBe(1);
    expect(formatPortableModListMarkdown(modList)).toContain('Kitchen Set (SD)');
    expect(formatPortableModListHtml(modList)).toContain('Kitchen Set (SD)');

    const importCmp = compareImportedModList(db, 'friend.pvlist.json', {
      ...modList,
      mods: [
        ...modList.mods,
        {
          name: 'Brand New Mod',
          author: 'Other',
          sourceSite: 'curseforge',
          sourceUrl: 'https://www.curseforge.com/sims4/mods/brand-new',
        },
      ],
    });
    expect(importCmp.alreadyTrackedCount).toBe(1);
    expect(importCmp.missingCount).toBe(1);

    // Full Vault Backup & Restore into a fresh DB
    const backup = buildVaultBackupBundle(db);
    expect(backup.trackedMods.length).toBe(1);
    expect(backup.creatorCollections.length).toBe(1);

    db.deleteTrackedMod(db.listTrackedMods()[0].id);
    expect(db.listTrackedMods().length).toBe(0);

    const restored = restoreVaultBackupBundle(db, 'backup.pvbackup.json', backup);
    expect(restored.restoredTrackedMods).toBe(1);
    expect(restored.restoredCreatorCollections).toBe(1);
    expect(db.listTrackedMods().length).toBe(1);
  });
});
