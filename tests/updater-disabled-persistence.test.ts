import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AppDatabase } from '../src/main/db';
import { buildDbpfPackage } from '../src/main/dbpf';
import { generateSandboxEnvironment } from '../src/main/sandbox';
import { scanModsDirectory, toggleTrackedModDisabledOnDisk } from '../src/main/scanner';
import { UpdateEngine } from '../src/main/updater';

describe('Atomic Update Engine — Keep Disabled on Update', () => {
  let tmpRoot: string;
  let db: AppDatabase;
  let modsDir: string;
  let sampleArchivesDir: string;
  let engine: UpdateEngine;

  beforeEach(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'plumbob-vault-test-'));
    db = await AppDatabase.open(path.join(tmpRoot, 'test.sqlite'));
    const sb = generateSandboxEnvironment(tmpRoot, db);
    modsDir = sb.modsDir;
    sampleArchivesDir = sb.sampleArchivesDir;
    engine = new UpdateEngine(db);
  });

  afterEach(() => {
    db.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('preserves disabled .packageOFF files and smart-flattens wrapper folders on WickedWhims update', async () => {
    const wwMod = db.listTrackedMods().find((m) => m.name === 'WickedWhims')!;
    const zipPath = path.join(sampleArchivesDir, 'WickedWhims_v185k_Update.zip');

    const preview = await engine.preparePreview(modsDir, zipPath, wwMod.id);
    expect(preview.flattenedFrom).toBe('WickedWhimsMod_v185k');
    expect(preview.detectedVersion).toBe('v185k');
    expect(preview.summary.keptDisabled).toBe(1);
    expect(preview.summary.replaced).toBe(2);
    expect(preview.summary.added).toBe(1);
    expect(preview.summary.depthWarnings).toBe(0);

    const keptItem = preview.items.find((i) => i.action === 'keep_disabled');
    expect(keptItem?.finalRelPath).toBe('TURBODRIVER/TURBODRIVER_WickedWhims_ExtraVisuals.packageOFF');
    expect(keptItem?.matchReason).toBe('exact_path');

    const { history, trackedMod } = engine.applyPreview(modsDir, {
      previewId: preview.previewId,
    });

    expect(trackedMod.installedVersion).toBe('v185k');
    expect(trackedMod.updateStatus).toBe('up_to_date');
    expect(history.summary.keptDisabled).toBe(1);

    // Verify exact disk state: ExtraVisuals is STILL .packageOFF, and NO active duplicate exists!
    expect(
      fs.existsSync(path.join(modsDir, 'TURBODRIVER/TURBODRIVER_WickedWhims_ExtraVisuals.packageOFF'))
    ).toBe(true);
    expect(
      fs.existsSync(path.join(modsDir, 'TURBODRIVER/TURBODRIVER_WickedWhims_ExtraVisuals.package'))
    ).toBe(false);
    expect(
      fs.existsSync(path.join(modsDir, 'TURBODRIVER/TURBODRIVER_WickedWhims_Scripts.ts4script'))
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(modsDir, 'TURBODRIVER/TURBODRIVER_WickedWhims_NewOptionalAddon.package')
      )
    ).toBe(true);
  });

  it('keeps disabled files disabled across version-bumped filenames (LoversLab Anarcis v4.2 -> v4.5)', async () => {
    const llMod = db.listTrackedMods().find((m) => m.name === 'Anarcis Animations')!;
    const zipPath = path.join(sampleArchivesDir, 'Anarcis_Animations_v4.5.zip');

    const preview = await engine.preparePreview(modsDir, zipPath, llMod.id);
    const keptItem = preview.items.find((i) => i.action === 'keep_disabled');
    expect(keptItem).toBeDefined();
    expect(keptItem?.matchReason).toBe('canonical_name');
    expect(keptItem?.finalRelPath).toBe('Anarcis_Animations/Anarcis_SoloPack_v4.5.packageOFF');

    engine.applyPreview(modsDir, { previewId: preview.previewId });

    // Old v4.2 files cleanly removed; new SoloPack v4.5 stays OFF while MainPack v4.5 stays ON
    expect(
      fs.existsSync(path.join(modsDir, 'Anarcis_Animations/Anarcis_SoloPack_v4.2.packageOFF'))
    ).toBe(false);
    expect(
      fs.existsSync(path.join(modsDir, 'Anarcis_Animations/Anarcis_MainPack_v4.2.package'))
    ).toBe(false);
    expect(
      fs.existsSync(path.join(modsDir, 'Anarcis_Animations/Anarcis_SoloPack_v4.5.packageOFF'))
    ).toBe(true);
    expect(
      fs.existsSync(path.join(modsDir, 'Anarcis_Animations/Anarcis_SoloPack_v4.5.package'))
    ).toBe(false);
    expect(
      fs.existsSync(path.join(modsDir, 'Anarcis_Animations/Anarcis_MainPack_v4.5.package'))
    ).toBe(true);
  });

  it('updates manifest-tracked mod inside shared LittleMsSam/ folder without touching sibling mods', async () => {
    const lmsMod = db.listTrackedMods().find((m) => m.name === 'Better Butler')!;
    const zipPath = path.join(sampleArchivesDir, 'LMS_BetterButler_v2.6.zip');

    const preview = await engine.preparePreview(modsDir, zipPath, lmsMod.id);
    expect(preview.ownershipMode).toBe('manifest');
    expect(preview.summary.keptDisabled).toBe(1);

    engine.applyPreview(modsDir, { previewId: preview.previewId });

    // Better Butler updated cleanly and its disabled addon stayed OFF
    expect(fs.existsSync(path.join(modsDir, 'LittleMsSam/LMS_BetterButler_v2.6.ts4script'))).toBe(
      true
    );
    expect(fs.existsSync(path.join(modsDir, 'LittleMsSam/LMS_BetterButler_v2.4.ts4script'))).toBe(
      false
    );
    expect(
      fs.existsSync(path.join(modsDir, 'LittleMsSam/LMS_BetterButler_NoAutoClean_Addon.packageOFF'))
    ).toBe(true);

    // Sibling mod LiveInBusiness in the EXACT same LittleMsSam/ folder is 100% untouched!
    expect(
      fs.existsSync(path.join(modsDir, 'LittleMsSam/LMS_LiveInBusiness_v3.1.ts4script'))
    ).toBe(true);
    expect(fs.existsSync(path.join(modsDir, 'LittleMsSam/LMS_LiveInBusiness_v3.1.package'))).toBe(
      true
    );
  });

  it('matches completely renamed .package files via DBPF TGI fingerprint and preserves *OFF', async () => {
    const sharedTgiInstance = 0xfeedface00001234n;
    const oldPkg = buildDbpfPackage([
      { type: 0x034aeecb, group: 0, instance: sharedTgiInstance, data: Buffer.from('V1_CASP') },
    ]);
    const folder = path.join(modsDir, 'RenameTest');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'OriginalCreatorFile.packageOFF'), oldPkg);

    scanModsDirectory(db, modsDir);
    const mod = db.createTrackedMod({
      name: 'RenameTestMod',
      author: 'Tester',
      installRelDir: 'RenameTest',
      ownershipMode: 'folder',
      sourceSite: 'generic',
      sourceUrl: '',
      installedVersion: '1.0',
    });

    // Update archive completely renames the package file, but keeps the same Sims 4 CASP TGI key
    const newPkg = buildDbpfPackage([
      { type: 0x034aeecb, group: 0, instance: sharedTgiInstance, data: Buffer.from('V2_CASP_UPDATED') },
    ]);
    const updateZip = new AdmZip();
    updateZip.addFile('CompletelyNewName.package', newPkg);
    const zipPath = path.join(tmpRoot, 'rename-update.zip');
    updateZip.writeZip(zipPath);

    const preview = await engine.preparePreview(modsDir, zipPath, mod.id);
    expect(preview.summary.keptDisabled).toBe(1);
    expect(preview.items[0].matchReason).toBe('dbpf_fingerprint');
    expect(preview.items[0].finalRelPath).toBe('RenameTest/CompletelyNewName.packageOFF');

    engine.applyPreview(modsDir, { previewId: preview.previewId });
    expect(fs.existsSync(path.join(modsDir, 'RenameTest/CompletelyNewName.packageOFF'))).toBe(true);
    expect(fs.existsSync(path.join(modsDir, 'RenameTest/OriginalCreatorFile.packageOFF'))).toBe(
      false
    );
  });

  it('respects external manual *OFF toggles on disk and supports 1-click Rollback', async () => {
    const wwMod = db.listTrackedMods().find((m) => m.name === 'WickedWhims')!;
    // Simulate user manually disabling WickedWhims_Tuning.package in File Explorer
    fs.renameSync(
      path.join(modsDir, 'TURBODRIVER/TURBODRIVER_WickedWhims_Tuning.package'),
      path.join(modsDir, 'TURBODRIVER/TURBODRIVER_WickedWhims_Tuning.packageOFF')
    );

    const zipPath = path.join(sampleArchivesDir, 'WickedWhims_v185k_Update.zip');
    const preview = await engine.preparePreview(modsDir, zipPath, wwMod.id);
    // Both Tuning AND ExtraVisuals should be preserved as OFF!
    expect(preview.summary.keptDisabled).toBe(2);

    const { history } = engine.applyPreview(modsDir, { previewId: preview.previewId });
    expect(
      fs.existsSync(path.join(modsDir, 'TURBODRIVER/TURBODRIVER_WickedWhims_Tuning.packageOFF'))
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(modsDir, 'TURBODRIVER/TURBODRIVER_WickedWhims_NewOptionalAddon.package')
      )
    ).toBe(true);

    // Now trigger 1-click Rollback and verify v184b + original files & *OFF states are restored
    engine.rollbackHistory(modsDir, history.id);
    expect(
      fs.existsSync(
        path.join(modsDir, 'TURBODRIVER/TURBODRIVER_WickedWhims_NewOptionalAddon.package')
      )
    ).toBe(false);
    expect(
      fs.existsSync(path.join(modsDir, 'TURBODRIVER/TURBODRIVER_WickedWhims_Tuning.packageOFF'))
    ).toBe(true);
    expect(
      fs.existsSync(path.join(modsDir, 'TURBODRIVER/TURBODRIVER_WickedWhims_ExtraVisuals.packageOFF'))
    ).toBe(true);
    expect(db.getTrackedMod(wwMod.id)?.installedVersion).toBe('v184b');
  });

  it('keeps newly introduced files disabled when the entire parent mod is disabled', async () => {
    const wwMod = db.listTrackedMods().find((m) => m.name === 'WickedWhims')!;
    toggleTrackedModDisabledOnDisk(db, modsDir, wwMod.id, true);

    const zipPath = path.join(sampleArchivesDir, 'WickedWhims_v185k_Update.zip');
    const preview = await engine.preparePreview(modsDir, zipPath, wwMod.id);

    // Every single incoming file (including NewOptionalAddon) should land as *OFF
    const nonRemoved = preview.items.filter((i) => i.action !== 'remove');
    expect(nonRemoved.every((i) => i.willBeDisabled)).toBe(true);

    engine.applyPreview(modsDir, { previewId: preview.previewId });
    expect(
      fs.existsSync(
        path.join(modsDir, 'TURBODRIVER/TURBODRIVER_WickedWhims_NewOptionalAddon.packageOFF')
      )
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(modsDir, 'TURBODRIVER/TURBODRIVER_WickedWhims_Scripts.ts4scriptOFF')
      )
    ).toBe(true);
  });

  it('protects Remove Old files when user marks them Keep via excludedIds', async () => {
    fs.mkdirSync(path.join(modsDir, 'awe'), { recursive: true });
    fs.writeFileSync(path.join(modsDir, 'awe', 'AWE-Core.ts4script'), Buffer.from('CORE_SCRIPT'));
    scanModsDirectory(db, modsDir);
    const coreFile = db.getModFileByRelPath('awe/AWE-Core.ts4script')!;
    const trackedCore = db.createTrackedMod({
      name: 'Adult Work Enterprises Core',
      author: 'JughandleJones',
      installRelDir: 'awe',
      ownershipMode: 'manifest',
      sourceSite: 'loverslab',
      sourceUrl: 'https://www.loverslab.com/files/file/22222-awe/',
      installedVersion: '1.2.1',
      fileIds: [coreFile.id],
    });

    const escortZipPath = path.join(tmpRoot, 'AWE-EscortCareer 2.0.0.zip');
    const zip = new AdmZip();
    zip.addFile('AWE-EscortCareer.package', Buffer.from('ESCORT_PKG'));
    zip.addFile('AWE-EscortCareer.ts4script', Buffer.from('ESCORT_SCRIPT'));
    zip.writeZip(escortZipPath);

    const preview = await engine.preparePreview(modsDir, escortZipPath, trackedCore.id);
    const removeItem = preview.items.find((i) => i.action === 'remove')!;
    expect(removeItem).toBeDefined();
    expect(removeItem.finalRelPath).toBe('awe/AWE-Core.ts4script');

    // User clicks "Keep File" on Remove Old -> passes removeItem.id in excludedIds
    const applied = await engine.applyPreview(modsDir, {
      previewId: preview.previewId,
      excludedIds: [removeItem.id],
    });

    // AWE-Core.ts4script MUST still exist untouched on disk!
    expect(fs.existsSync(path.join(modsDir, 'awe', 'AWE-Core.ts4script'))).toBe(true);
    expect(fs.existsSync(path.join(modsDir, 'awe', 'AWE-EscortCareer.package'))).toBe(true);
    expect(applied.history.summary.removed).toBe(0);
  });
});
