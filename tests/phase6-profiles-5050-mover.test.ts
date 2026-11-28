import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AppDatabase } from '../src/main/db';
import { analyzeDbpfConflicts, buildDbpfPackage } from '../src/main/dbpf';
import {
  applyProfileOnDisk,
  applyQuickPresetOnDisk,
  finishTroubleshootSessionOnDisk,
  moveFilesToFolderOnDisk,
  recordTroubleshootOutcomeOnDisk,
  saveProfileFromCurrentState,
  startTroubleshootSessionOnDisk,
  undoTroubleshootStepOnDisk,
} from '../src/main/phase6';
import { scanModsDirectory } from '../src/main/scanner';

describe('Phase 6 — Mod Profiles, 50/50 Troubleshooter, File Mover, and Conflict Load Order/Dismiss', () => {
  let tmpRoot: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'plumbob-vault-p6-'));
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('saves, switches, updates, and isolates Mod Profiles while preserving newly added files', async () => {
    const modsDir = path.join(tmpRoot, 'Mods');
    fs.mkdirSync(path.join(modsDir, 'Core'), { recursive: true });
    fs.mkdirSync(path.join(modsDir, 'CAS'), { recursive: true });

    fs.writeFileSync(path.join(modsDir, 'Core', 'MCCC.ts4script'), Buffer.from('SCRIPT'));
    fs.writeFileSync(path.join(modsDir, 'Core', 'MCCC.package'), Buffer.from('PKG'));
    fs.writeFileSync(path.join(modsDir, 'CAS', 'Hair01.package'), Buffer.from('HAIR1'));
    fs.writeFileSync(path.join(modsDir, 'CAS', 'Optional.packageOFF'), Buffer.from('OPT'));

    const db = await AppDatabase.open(path.join(tmpRoot, 'profiles.sqlite'));
    try {
      db.updateSettings({ modsDir, sandboxMode: false });
      scanModsDirectory(db, modsDir);

      // 1. Save baseline profile ("Full Setup": 3 ON, 1 OFF)
      const fullProfile = saveProfileFromCurrentState(db, {
        name: 'Full Setup',
        description: 'Main save loadout',
      });
      expect(fullProfile.enabledCount).toBe(3);
      expect(fullProfile.disabledCount).toBe(1);

      // 2. Apply Quick Preset: Disable All Scripts (Patch Day)
      const patchDay = applyQuickPresetOnDisk(db, modsDir, 'disable_scripts_only');
      expect(patchDay.disabledNow).toBe(1);
      expect(fs.existsSync(path.join(modsDir, 'Core', 'MCCC.ts4scriptOFF'))).toBe(true);
      expect(fs.existsSync(path.join(modsDir, 'CAS', 'Hair01.package'))).toBe(true);

      // 3. Save a second profile ("Patch Day Safe": 2 ON, 2 OFF)
      const safeProfile = saveProfileFromCurrentState(db, { name: 'Patch Day Safe' });
      expect(safeProfile.enabledCount).toBe(2);
      expect(safeProfile.disabledCount).toBe(2);

      // 4. Add a brand-new CC file after both profiles were saved
      fs.writeFileSync(path.join(modsDir, 'CAS', 'BrandNewShirt.package'), Buffer.from('NEW'));
      scanModsDirectory(db, modsDir);

      // 5. Switch back to "Full Setup" -> MCCC.ts4script re-enabled, Optional stays OFF, BrandNewShirt untouched!
      const applied = applyProfileOnDisk(db, modsDir, fullProfile.id);
      expect(applied.enabledNow).toBe(1);
      expect(applied.disabledNow).toBe(0);
      expect(applied.newFilesUntouched).toBe(1);
      expect(fs.existsSync(path.join(modsDir, 'Core', 'MCCC.ts4script'))).toBe(true);
      expect(fs.existsSync(path.join(modsDir, 'CAS', 'Optional.packageOFF'))).toBe(true);
      expect(fs.existsSync(path.join(modsDir, 'CAS', 'BrandNewShirt.package'))).toBe(true);

      // 6. Vault isolation: switching to a different vault folder hides first vault's profiles
      const otherDir = path.join(tmpRoot, 'OtherMods');
      fs.mkdirSync(otherDir, { recursive: true });
      db.updateSettings({ modsDir: otherDir, sandboxMode: true });
      expect(db.listProfiles().length).toBe(0);

      // Switching back restores both profiles
      db.updateSettings({ modsDir, sandboxMode: false });
      expect(db.listProfiles().length).toBe(2);
    } finally {
      db.close();
    }
  });

  it('runs a complete 50/50 binary search, supports Undo, blocks profile swaps mid-session, and keeps culprit OFF on restore', async () => {
    const modsDir = path.join(tmpRoot, 'Mods5050');
    fs.mkdirSync(path.join(modsDir, 'Pack'), { recursive: true });

    // 8 enabled suspects + 2 baseline pre-disabled (*OFF) files
    for (let i = 1; i <= 8; i++) {
      fs.writeFileSync(path.join(modsDir, 'Pack', `Mod_${i}.package`), Buffer.from(`MOD_${i}`));
    }
    fs.writeFileSync(
      path.join(modsDir, 'Pack', 'PreDisabled_A.packageOFF'),
      Buffer.from('BASELINE_OFF_A')
    );
    fs.writeFileSync(
      path.join(modsDir, 'Pack', 'PreDisabled_B.packageOFF'),
      Buffer.from('BASELINE_OFF_B')
    );

    const db = await AppDatabase.open(path.join(tmpRoot, 't5050.sqlite'));
    try {
      db.updateSettings({ modsDir, sandboxMode: false });
      scanModsDirectory(db, modsDir);
      const savedProfile = saveProfileFromCurrentState(db, { name: 'Main' });

      // Culprit is Pack/Mod_6.package (index 5 in sorted order 1..8)
      const culpritRel = 'Pack/Mod_6.package';

      // Start 50/50 -> Round 1: Active = Mod_1..4, Parked = Mod_5..8
      const r1 = startTroubleshootSessionOnDisk(db, modsDir, { scope: 'all_enabled' });
      expect(r1.status).toBe('active');
      expect(r1.roundNumber).toBe(1);
      expect(r1.activeHalf.length).toBe(4);
      expect(r1.parkedHalf.length).toBe(4);
      expect(r1.baselineDisabledPaths.length).toBe(2);
      expect(fs.existsSync(path.join(modsDir, 'Pack', 'Mod_1.package'))).toBe(true);
      expect(fs.existsSync(path.join(modsDir, 'Pack', 'Mod_6.packageOFF'))).toBe(true);

      // Profile switching MUST be blocked while 50/50 is active
      expect(() => applyProfileOnDisk(db, modsDir, savedProfile.id)).toThrow(/50\/50/);

      // Round 1 test: Mod_6 is parked -> bug is GONE ('fixed')!
      const r2 = recordTroubleshootOutcomeOnDisk(db, modsDir, 'fixed');
      expect(r2.roundNumber).toBe(2);
      expect(r2.suspects).toEqual([
        'Pack/Mod_5.package',
        'Pack/Mod_6.package',
        'Pack/Mod_7.package',
        'Pack/Mod_8.package',
      ]);
      expect(r2.activeHalf).toEqual(['Pack/Mod_5.package', 'Pack/Mod_6.package']);
      expect(fs.existsSync(path.join(modsDir, 'Pack', 'Mod_1.packageOFF'))).toBe(true);
      expect(fs.existsSync(path.join(modsDir, 'Pack', 'Mod_6.package'))).toBe(true);
      expect(fs.existsSync(path.join(modsDir, 'Pack', 'Mod_7.packageOFF'))).toBe(true);

      // Accidental misclick: user hits 'fixed' instead of 'broken' -> Undo recovers Round 2 cleanly!
      const wrongR3 = recordTroubleshootOutcomeOnDisk(db, modsDir, 'fixed');
      expect(wrongR3.roundNumber).toBe(3);
      const undone = undoTroubleshootStepOnDisk(db, modsDir);
      expect(undone.roundNumber).toBe(2);
      expect(undone.activeHalf).toEqual(['Pack/Mod_5.package', 'Pack/Mod_6.package']);
      expect(fs.existsSync(path.join(modsDir, 'Pack', 'Mod_6.package'))).toBe(true);

      // Correct Round 2 test: Mod_6 is in activeHalf -> Still Broken ('broken')!
      const r3 = recordTroubleshootOutcomeOnDisk(db, modsDir, 'broken');
      expect(r3.roundNumber).toBe(3);
      expect(r3.activeHalf).toEqual(['Pack/Mod_5.package']);
      expect(r3.parkedHalf).toEqual(['Pack/Mod_6.package']);

      // Round 3 test: Mod_5 active, Mod_6 parked -> Bug is GONE ('fixed') -> Culprit isolated!
      const found = recordTroubleshootOutcomeOnDisk(db, modsDir, 'fixed');
      expect(found.status).toBe('found');
      expect(found.culpritPath).toBe(culpritRel);

      // Finish with "Restore All Other Mods (Keep Culprit OFF)"
      const finish = finishTroubleshootSessionOnDisk(db, modsDir, 'keep_culprit_off');
      expect(finish.culpritPath).toBe(culpritRel);
      expect(db.getActiveTroubleshootSession()).toBeNull();

      // Verify exact disk state:
      // - Mod_1..5, Mod_7..8 are ON
      // - Mod_6 (culprit) is OFF
      // - PreDisabled_A and PreDisabled_B are STILL OFF (baseline preserved!)
      for (const n of [1, 2, 3, 4, 5, 7, 8]) {
        expect(fs.existsSync(path.join(modsDir, 'Pack', `Mod_${n}.package`))).toBe(true);
      }
      expect(fs.existsSync(path.join(modsDir, 'Pack', 'Mod_6.packageOFF'))).toBe(true);
      expect(fs.existsSync(path.join(modsDir, 'Pack', 'PreDisabled_A.packageOFF'))).toBe(true);
      expect(fs.existsSync(path.join(modsDir, 'Pack', 'PreDisabled_B.packageOFF'))).toBe(true);
    } finally {
      db.close();
    }
  });

  it('moves files safely inside Mods/, preserves *OFF states, updates tracked_mods, flags depth warnings, and prunes empty folders', async () => {
    const modsDir = path.join(tmpRoot, 'ModsMover');
    fs.mkdirSync(path.join(modsDir, 'OldCreator', 'Sub'), { recursive: true });
    fs.mkdirSync(path.join(modsDir, 'SharedFolder'), { recursive: true });

    fs.writeFileSync(
      path.join(modsDir, 'OldCreator', 'Sub', 'Main.ts4script'),
      Buffer.from('SCRIPT')
    );
    fs.writeFileSync(
      path.join(modsDir, 'OldCreator', 'Sub', 'Optional.packageOFF'),
      Buffer.from('OPT_OFF')
    );
    fs.writeFileSync(
      path.join(modsDir, 'SharedFolder', 'Unrelated.package'),
      Buffer.from('OTHER')
    );

    const db = await AppDatabase.open(path.join(tmpRoot, 'mover.sqlite'));
    try {
      db.updateSettings({ modsDir, sandboxMode: false });
      scanModsDirectory(db, modsDir);

      const scriptRec = db.getModFileByRelPath('OldCreator/Sub/Main.ts4script')!;
      const optRec = db.getModFileByRelPath('OldCreator/Sub/Optional.packageOFF')!;

      const tracked = db.createTrackedMod({
        name: 'Creator Mod',
        author: 'OldCreator',
        installRelDir: 'OldCreator/Sub',
        ownershipMode: 'folder',
        sourceSite: 'patreon',
        sourceUrl: 'https://www.patreon.com/posts/123',
        fileIds: [scriptRec.id, optRec.id],
      });

      // Rejects path traversal outside Mods/
      expect(() =>
        moveFilesToFolderOnDisk(db, modsDir, [scriptRec.id], '../Outside')
      ).toThrow(/\.\./);

      // Move both files into SharedFolder (contains Unrelated.package -> must switch ownership to 'manifest'!)
      const moveRes = moveFilesToFolderOnDisk(
        db,
        modsDir,
        [scriptRec.id, optRec.id],
        'SharedFolder',
        true
      );
      expect(moveRes.movedCount).toBe(2);
      expect(moveRes.depthWarnings.length).toBe(0);
      expect(fs.existsSync(path.join(modsDir, 'SharedFolder', 'Main.ts4script'))).toBe(true);
      expect(fs.existsSync(path.join(modsDir, 'SharedFolder', 'Optional.packageOFF'))).toBe(true);
      // Empty source folder chain was pruned cleanly!
      expect(fs.existsSync(path.join(modsDir, 'OldCreator'))).toBe(false);
      expect(moveRes.cleanedEmptyFolders.length).toBeGreaterThanOrEqual(1);

      const updatedMod = db.getTrackedMod(tracked.id)!;
      expect(updatedMod.installRelDir).toBe('SharedFolder');
      expect(updatedMod.ownershipMode).toBe('manifest');

      // Moving a .ts4script to depth 2 succeeds if requested but reports a depth warning
      const movedScript = db.getModFileByRelPath('SharedFolder/Main.ts4script')!;
      const deepRes = moveFilesToFolderOnDisk(db, modsDir, [movedScript.id], 'Too/Deep', false);
      expect(deepRes.movedCount).toBe(1);
      expect(deepRes.depthWarnings.length).toBe(1);
      expect(db.getModFileByRelPath('Too/Deep/Main.ts4script')?.depthExceeded).toBe(true);
    } finally {
      db.close();
    }
  });

  it('marks Sims 4 alphabetical Load Order Winner on DBPF override conflicts and persists dismissed overrides per vault', async () => {
    const modsDir = path.join(tmpRoot, 'ModsConflicts');
    fs.mkdirSync(path.join(modsDir, 'Cumshine'), { recursive: true });
    fs.mkdirSync(path.join(modsDir, 'WickedWhimsMod'), { recursive: true });
    fs.mkdirSync(path.join(modsDir, 'SharedPack'), { recursive: true });

    const buffKey = { type: 0x6017e896, group: 0x0, instance: 0xabcdef1234567890n };
    const sharedKey = { type: 0x034aeecb, group: 0x0, instance: 0x1111222233334444n };

    fs.writeFileSync(
      path.join(modsDir, 'Cumshine', 'Cumshine.package'),
      buildDbpfPackage([{ ...buffKey, data: Buffer.from('<buff>cumshine</buff>') }])
    );
    fs.writeFileSync(
      path.join(modsDir, 'WickedWhimsMod', 'TURBODRIVER_WickedWhims_Tuning.package'),
      buildDbpfPackage([{ ...buffKey, data: Buffer.from('<buff>wickedwhims</buff>') }])
    );
    fs.writeFileSync(
      path.join(modsDir, 'SharedPack', 'A.package'),
      buildDbpfPackage([
        { ...sharedKey, data: Buffer.from('SAME_BYTES') },
        { type: 0x034aeecb, group: 0, instance: 0x9999n, data: Buffer.from('DIFF_A') },
      ])
    );
    fs.writeFileSync(
      path.join(modsDir, 'SharedPack', 'B.package'),
      buildDbpfPackage([
        { ...sharedKey, data: Buffer.from('SAME_BYTES') },
        { type: 0x034aeecb, group: 0, instance: 0x8888n, data: Buffer.from('DIFF_B') },
      ])
    );

    const db = await AppDatabase.open(path.join(tmpRoot, 'conflicts.sqlite'));
    try {
      db.updateSettings({ modsDir, sandboxMode: false });
      const scan = scanModsDirectory(db, modsDir);
      const conflicts = analyzeDbpfConflicts(
        modsDir,
        scan.files.filter((f) => f.fileType === 'package' && !f.isDisabled)
      );

      const overrideGroup = conflicts.find((c) => c.conflictKind === 'override')!;
      expect(overrideGroup).toBeDefined();
      // Sorted in alphabetical load order: Cumshine loads first, WickedWhimsMod loads last & WINS!
      expect(overrideGroup.files[0].relPath).toBe('Cumshine/Cumshine.package');
      expect(overrideGroup.files[0].isLoadOrderWinner).toBe(false);
      expect(overrideGroup.files[1].relPath).toBe(
        'WickedWhimsMod/TURBODRIVER_WickedWhims_Tuning.package'
      );
      expect(overrideGroup.files[1].isLoadOrderWinner).toBe(true);
      expect(overrideGroup.winnerFileId).toBe(overrideGroup.files[1].fileId);

      // Identical shared resource has NO load-order winner
      const sharedGroup = conflicts.find((c) => c.conflictKind === 'identical_shared')!;
      expect(sharedGroup).toBeDefined();
      expect(sharedGroup.winnerFileId).toBeNull();
      expect(sharedGroup.files.every((f) => !f.isLoadOrderWinner)).toBe(true);

      // Dismiss & restore expected override
      db.dismissConflict(overrideGroup.resourceKey, 'Intentional Cumshine buff patch');
      expect(db.listDismissedConflicts().map((d) => d.resourceKey)).toEqual([
        overrideGroup.resourceKey,
      ]);

      db.restoreDismissedConflict(overrideGroup.resourceKey);
      expect(db.listDismissedConflicts()).toEqual([]);

      db.dismissConflict(overrideGroup.resourceKey);
      expect(db.clearDismissedConflicts()).toBe(1);
      expect(db.listDismissedConflicts()).toEqual([]);
    } finally {
      db.close();
    }
  });
});
