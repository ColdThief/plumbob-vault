import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { afterEach, describe, expect, it } from 'vitest';
import { BROWSER_PAGE_INSPECT_SCRIPT } from '../src/main/adapters';
import { extractModArchive } from '../src/main/archive';
import { AppDatabase } from '../src/main/db';
import { buildDbpfPackage } from '../src/main/dbpf';
import { scanModsDirectory } from '../src/main/scanner';
import { UpdateEngine } from '../src/main/updater';
import {
  evaluateModUpdate,
  findSmartHistoryTargetIndex,
  isTransientDownloadPageUrl,
  normalizeModSourceUrl,
} from '../src/shared/normalize';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('v0.7.3 — DB Backups, Smart Navigation, Date Fix, ReadMe, Multi-Pass DBPF & Conflicts', () => {
  it('creates rolling pre-upgrade SQLite backups (max 5) only when app version changes', async () => {
    const tmpRoot = makeTempDir('pv-v073-dbbak-');
    const dbPath = path.join(tmpRoot, 'plumbob-vault.sqlite');
    const backupDir = path.join(tmpRoot, 'db-backups');

    // Initial install on v0.7.1 — no existing DB yet, so no backup file created
    let db = await AppDatabase.open(dbPath, '0.7.1');
    db.createTrackedMod({
      name: 'BackupCheckMod',
      author: 'Tester',
      installRelDir: 'BackupCheck',
      ownershipMode: 'folder',
      sourceSite: 'generic',
      sourceUrl: '',
      installedVersion: '1.0',
    });
    db.close();
    expect(fs.existsSync(backupDir)).toBe(false);

    // Upgrade 0.7.1 -> 0.7.2 creates first backup
    db = await AppDatabase.open(dbPath, '0.7.2');
    db.close();
    let backups = fs.readdirSync(backupDir).filter((f) => f.endsWith('.sqlite'));
    expect(backups.length).toBe(1);
    expect(backups[0]).toContain('v0.7.1-to-v0.7.2');
    expect(fs.statSync(path.join(backupDir, backups[0])).size).toBeGreaterThan(0);

    // Re-opening at the exact same version 0.7.2 does NOT create another backup
    db = await AppDatabase.open(dbPath, '0.7.2');
    db.close();
    backups = fs.readdirSync(backupDir).filter((f) => f.endsWith('.sqlite'));
    expect(backups.length).toBe(1);

    // Step through 6 more upgrades -> rolling pruning keeps at most 5 backups
    for (const ver of ['0.7.3', '0.7.4', '0.7.5', '0.7.6', '0.7.7', '0.7.8']) {
      db = await AppDatabase.open(dbPath, ver);
      db.close();
    }
    backups = fs.readdirSync(backupDir).filter((f) => f.endsWith('.sqlite'));
    expect(backups.length).toBe(5);
    expect(backups.some((f) => f.includes('v0.7.7-to-v0.7.8'))).toBe(true);
  });

  it('strips CurseForge /download and /files subpaths and skips transient download pages in history', () => {
    expect(
      normalizeModSourceUrl('https://www.curseforge.com/sims4/build-buy/lift-set/download/5009123')
    ).toBe('https://www.curseforge.com/sims4/build-buy/lift-set');
    expect(
      normalizeModSourceUrl('https://www.curseforge.com/sims4/build-buy/lift-set/files/5009123?tab=files')
    ).toBe('https://www.curseforge.com/sims4/build-buy/lift-set');

    expect(
      isTransientDownloadPageUrl(
        'https://www.curseforge.com/sims4/build-buy/lift-set/download/5009123'
      )
    ).toBe(true);
    expect(isTransientDownloadPageUrl('curseforge://install?addonId=12345&fileId=5009123')).toBe(
      true
    );
    expect(
      isTransientDownloadPageUrl('https://www.loverslab.com/files/file/123-mod/?do=download&r=99')
    ).toBe(true);
    expect(isTransientDownloadPageUrl('https://www.curseforge.com/sims4/build-buy/lift-set')).toBe(
      false
    );

    const history = [
      { url: 'https://www.curseforge.com/sims4/search?search=lift' },
      { url: 'https://www.curseforge.com/sims4/build-buy/lift-set' },
      { url: 'https://www.curseforge.com/sims4/build-buy/lift-set/download/5009123' },
      { url: 'https://www.curseforge.com/sims4/build-buy/lift-set/files' },
    ];
    // Back from index 3 skips index 2 (/download/5009123) and lands on index 1 (project page)
    expect(findSmartHistoryTargetIndex(history, 3, 'back')).toBe(1);
    // Forward from index 1 skips index 2 (/download/5009123) and lands on index 3 (/files)
    expect(findSmartHistoryTargetIndex(history, 1, 'forward')).toBe(3);
    // Back from index 2 (if currently sitting on download countdown) lands on index 1
    expect(findSmartHistoryTargetIndex(history, 2, 'back')).toBe(1);
  });

  it('marks date-versioned mods Up to Date when on-disk files are strictly newer than remote upload date', () => {
    const nov28 = Date.UTC(2026, 10, 28, 16, 0, 0);
    const mar22 = Date.UTC(2026, 2, 22, 12, 0, 0);

    // Fairies vs Witches scenario: installedVersion was old date '03_21_2026', Patreon post edited
    // '2026-07-21', user downloaded fresh files on Nov 28 -> Up to Date!
    const fvwFresh = evaluateModUpdate({
      installedVersion: '03_21_2026',
      remoteVersion: '2026-07-21',
      localMtimeMs: nov28,
      remoteUpdatedAt: '2026-07-21',
    });
    expect(fvwFresh.status).toBe('up_to_date');
    expect(fvwFresh.hasUpdate).toBe(false);
    expect(fvwFresh.reason).toBe('up_to_date_date');

    // Same date versions when on-disk files really ARE old (Mar 22 < Jul 21) -> Update Available!
    const fvwOld = evaluateModUpdate({
      installedVersion: '03_21_2026',
      remoteVersion: '2026-07-21',
      localMtimeMs: mar22,
      remoteUpdatedAt: '2026-07-21',
    });
    expect(fvwOld.status).toBe('update_available');
    expect(fvwOld.hasUpdate).toBe(true);
    expect(fvwOld.reason).toBe('version_newer');

    // Explicit semver bump (v1.0.0 -> v2.0.0) STILL flags Update Available even if local mtime is newer
    const semverBump = evaluateModUpdate({
      installedVersion: '1.0.0',
      remoteVersion: '2.0.0',
      localMtimeMs: nov28,
      remoteUpdatedAt: '2026-07-21',
    });
    expect(semverBump.status).toBe('update_available');
    expect(semverBump.reason).toBe('version_newer');
  });

  it('extracts creator ReadMe files sorted urgent-first without installing them as mod files', async () => {
    const tmpRoot = makeTempDir('pv-v073-readme-');
    const zip = new AdmZip();
    zip.addFile('credits.txt', Buffer.from('Thanks for downloading!\n'));
    zip.addFile(
      'ONLY_ONE_Package_PLEASEREAD.txt',
      Buffer.from('Pick ONLY ONE package file: Inclusive OR Exclusive!\n')
    );
    zip.addFile('Install_Guide.pdf', Buffer.from('%PDF-1.4 fake pdf bytes'));
    zip.addFile('huge_notes.md', Buffer.from('A'.repeat(20 * 1024)));
    zip.addFile('Creator_Mod.package', Buffer.from('DBPF_FAKE'));

    const zipPath = path.join(tmpRoot, 'ModWithReadmes.zip');
    zip.writeZip(zipPath);

    const stagingDir = path.join(tmpRoot, 'staging');
    const extracted = await extractModArchive(zipPath, stagingDir);
    expect(extracted.files.map((f) => f.fileName)).toEqual(['Creator_Mod.package']);
    expect(extracted.readmeFiles.length).toBe(4);
    // Urgent file sorted first
    expect(extracted.readmeFiles[0].fileName).toBe('ONLY_ONE_Package_PLEASEREAD.txt');
    expect(extracted.readmeFiles[0].isUrgent).toBe(true);
    expect(extracted.readmeFiles[0].content).toContain('Pick ONLY ONE package file');
    expect(extracted.readmeFiles[0].truncated).toBe(false);

    const credits = extracted.readmeFiles.find((r) => r.fileName === 'credits.txt')!;
    expect(credits.isUrgent).toBe(false);
    expect(credits.content).toContain('Thanks for downloading');

    const pdf = extracted.readmeFiles.find((r) => r.fileName === 'Install_Guide.pdf')!;
    expect(pdf.content).toBeNull();
    expect(pdf.fileName.endsWith('.pdf')).toBe(true);
    expect(fs.existsSync(pdf.stagedAbsPath)).toBe(true);

    const huge = extracted.readmeFiles.find((r) => r.fileName === 'huge_notes.md')!;
    expect(huge.truncated).toBe(true);
    expect((huge.content ?? '').length).toBeLessThanOrEqual(16 * 1024);
  });

  it('uses global multi-pass DBPF + token tie-breaking and detects mutually exclusive in-archive variants', async () => {
    const tmpRoot = makeTempDir('pv-v073-dbpf-');
    const modsDir = path.join(tmpRoot, 'Mods');
    const authorDir = path.join(modsDir, 'EllaNoir');
    fs.mkdirSync(authorDir, { recursive: true });

    const sharedResources = [
      { type: 0x034aeecb, group: 0, instance: 0x1001n, data: Buffer.from('R1') },
      { type: 0x034aeecb, group: 0, instance: 0x1002n, data: Buffer.from('R2') },
      { type: 0x034aeecb, group: 0, instance: 0x1003n, data: Buffer.from('R3') },
      { type: 0x034aeecb, group: 0, instance: 0x1004n, data: Buffer.from('R4') },
    ];

    fs.writeFileSync(
      path.join(authorDir, 'EllaNoir_FlirtyFetishesBDSiM_7.30.ts4script'),
      Buffer.from('SCRIPT_V1')
    );
    fs.writeFileSync(
      path.join(authorDir, 'EllaNoir_FlirtyFetishesBDSiM_InclusiveTraits_vSept_ForAll.package'),
      buildDbpfPackage(sharedResources)
    );

    const db = await AppDatabase.open(path.join(tmpRoot, 'vault.sqlite'));
    db.updateSettings({ modsDir });
    scanModsDirectory(db, modsDir);

    const tracked = db.createTrackedMod({
      name: 'FlirtyFetishes: BDSiM',
      author: 'EllaNoir',
      installRelDir: 'EllaNoir',
      ownershipMode: 'manifest',
      sourceSite: 'loverslab',
      sourceUrl: 'https://www.loverslab.com/files/file/99999-flirtyfetishes/',
      installedVersion: '2026-09-15',
      fileIds: db.listModFiles().map((f) => f.id),
    });

    // Build update archive with ExclusiveTraits alphabetically BEFORE InclusiveTraits2 + urgent ReadMe
    const zip = new AdmZip();
    zip.addFile('ONLY_ONE_Package_PLEASEREAD.txt', Buffer.from('Only install ONE package file!'));
    zip.addFile('EllaNoir_FlirtyFetishesBDSiM_7.30.ts4script', Buffer.from('SCRIPT_V2'));
    zip.addFile(
      'EllaNoir_FlirtyFetishesBDSiM_ExclusiveTraits_Fixed_Oct.package',
      buildDbpfPackage(sharedResources)
    );
    zip.addFile(
      'EllaNoir_FlirtyFetishesBDSiM_InclusiveTraits2_Fixed_Oct.package',
      buildDbpfPackage(sharedResources)
    );
    const zipPath = path.join(tmpRoot, 'EllaNoir_FlirtyFetishesBDSiM_ForEveryone_Fix_Oct.zip');
    zip.writeZip(zipPath);

    const engine = new UpdateEngine(db);
    const preview = await engine.preparePreview(modsDir, zipPath, tracked.id);

    // 1. InclusiveTraits2 wins the DBPF match against InclusiveTraits_vSept_ForAll (NOT alphabetically earlier ExclusiveTraits!)
    const inclusiveItem = preview.items.find((i) =>
      i.targetActiveRelPath.includes('InclusiveTraits2')
    )!;
    const exclusiveItem = preview.items.find((i) =>
      i.targetActiveRelPath.includes('ExclusiveTraits')
    )!;
    expect(inclusiveItem.action).toBe('replace');
    expect(inclusiveItem.matchReason).toBe('dbpf_fingerprint');
    expect(inclusiveItem.matchedFromRelPath).toBe(
      'EllaNoir/EllaNoir_FlirtyFetishesBDSiM_InclusiveTraits_vSept_ForAll.package'
    );
    expect(exclusiveItem.action).toBe('add');

    // 2. Mutually exclusive flavor conflict group flags BOTH variants
    const conflicts = preview.inArchiveConflicts ?? [];
    expect(conflicts.length).toBe(1);
    expect(conflicts[0].itemIds).toContain(inclusiveItem.id);
    expect(conflicts[0].itemIds).toContain(exclusiveItem.id);
    expect(conflicts[0].sharedResourceCount).toBe(4);

    // 3. Urgent ReadMe surfaced in preview, and NOT installed into Mods/
    const readmes = preview.readmeFiles ?? [];
    expect(readmes.length).toBe(1);
    expect(readmes[0].isUrgent).toBe(true);

    // 4. Applying with ExclusiveTraits set OFF keeps Inclusive ON and Exclusive as .packageOFF
    engine.applyPreview(modsDir, {
      previewId: preview.previewId,
      disabledOverrides: { [exclusiveItem.id]: true },
    });

    expect(
      fs.existsSync(
        path.join(authorDir, 'EllaNoir_FlirtyFetishesBDSiM_InclusiveTraits2_Fixed_Oct.package')
      )
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(authorDir, 'EllaNoir_FlirtyFetishesBDSiM_ExclusiveTraits_Fixed_Oct.packageOFF')
      )
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(authorDir, 'EllaNoir_FlirtyFetishesBDSiM_InclusiveTraits_vSept_ForAll.package')
      )
    ).toBe(false);
    expect(fs.existsSync(path.join(authorDir, 'ONLY_ONE_Package_PLEASEREAD.txt'))).toBe(false);

    db.close();
  });

  it('backs up overwritten untracked files (preserving *OFF), removes extraRemoveRelPaths, and rolls back cleanly', async () => {
    const tmpRoot = makeTempDir('pv-v073-untracked-');
    const modsDir = path.join(tmpRoot, 'Mods');
    const sybDir = path.join(modsDir, 'Syboulette');
    fs.mkdirSync(sybDir, { recursive: true });

    // Pre-existing UNTRACKED files on disk (including one disabled .packageOFF and an old leftover)
    fs.writeFileSync(path.join(sybDir, 'SYB_Lift_A.package'), Buffer.from('OLD_A'));
    fs.writeFileSync(path.join(sybDir, 'SYB_Lift_B.packageOFF'), Buffer.from('OLD_B'));
    fs.writeFileSync(path.join(sybDir, 'SYB_Lift_OldLeftover.package'), Buffer.from('LEFTOVER'));

    const db = await AppDatabase.open(path.join(tmpRoot, 'vault.sqlite'));
    db.updateSettings({ modsDir });
    scanModsDirectory(db, modsDir);

    const zip = new AdmZip();
    zip.addFile('SYB_Lift_A.package', Buffer.from('NEW_A'));
    zip.addFile('SYB_Lift_B.package', Buffer.from('NEW_B'));
    const zipPath = path.join(tmpRoot, 'SYB_Lift_Set.zip');
    zip.writeZip(zipPath);

    const engine = new UpdateEngine(db);
    const preview = await engine.preparePreview(modsDir, zipPath, null);

    // Author must NOT default to the archive stem ('SYB_Lift_Set')
    expect(preview.author).toBe('');

    const { history } = engine.applyPreview(modsDir, {
      previewId: preview.previewId,
      targetRelDir: 'Syboulette',
      modName: 'Lift Set',
      author: 'Syboulette',
      ownershipMode: 'manifest',
      extraRemoveRelPaths: ['Syboulette/SYB_Lift_OldLeftover.package'],
    });

    // SYB_Lift_A updated, SYB_Lift_B automatically stayed .packageOFF with NEW_B bytes, leftover deleted
    expect(fs.readFileSync(path.join(sybDir, 'SYB_Lift_A.package'), 'utf8')).toBe('NEW_A');
    expect(fs.readFileSync(path.join(sybDir, 'SYB_Lift_B.packageOFF'), 'utf8')).toBe('NEW_B');
    expect(fs.existsSync(path.join(sybDir, 'SYB_Lift_B.package'))).toBe(false);
    expect(fs.existsSync(path.join(sybDir, 'SYB_Lift_OldLeftover.package'))).toBe(false);

    // 1-Click Rollback restores original untracked A, B (*OFF), AND the removed leftover!
    engine.rollbackHistory(modsDir, history.id);
    expect(fs.readFileSync(path.join(sybDir, 'SYB_Lift_A.package'), 'utf8')).toBe('OLD_A');
    expect(fs.readFileSync(path.join(sybDir, 'SYB_Lift_B.packageOFF'), 'utf8')).toBe('OLD_B');
    expect(fs.readFileSync(path.join(sybDir, 'SYB_Lift_OldLeftover.package'), 'utf8')).toBe(
      'LEFTOVER'
    );

    db.close();
  });

  it('rejects CurseForge "Downloading..." placeholder <h1> and extracts real title & uploader', () => {
    const mockLink = {
      textContent: 'Syboulette',
      getAttribute: (attr: string) => (attr === 'href' ? '/members/syboulette/projects' : null),
      closest: () => null,
    };
    const mockH1 = { textContent: 'Downloading...' };
    const mockDocument = {
      title: 'Downloading... - Sims 4 Mods - CurseForge',
      body: { innerText: 'Downloading... Your download will begin in 5 seconds. UPLOADER Syboulette' },
      querySelector: (sel: string) => {
        if (sel === 'h1') return mockH1;
        if (sel === 'a[href*="/members/"]') return mockLink;
        return null;
      },
      querySelectorAll: (sel: string) => {
        if (sel === 'a[href*="/members/"]') return [mockLink];
        return [];
      },
    };
    const mockLocation = {
      href: 'https://www.curseforge.com/sims4/build-buy/lift-set/download/5009123',
      hostname: 'www.curseforge.com',
      pathname: '/sims4/build-buy/lift-set/download/5009123',
    };

    const mockWindow = { location: mockLocation };
    const fn = new Function(
      'window',
      'document',
      'location',
      `return (${BROWSER_PAGE_INSPECT_SCRIPT});`
    );
    const result = fn(mockWindow, mockDocument, mockLocation) as {
      title: string | null;
      author: string | null;
    };

    expect(result.title).not.toBe('Downloading...');
    expect(result.title).toBe('Lift Set');
    expect(result.author).toBe('Syboulette');
  });
});
