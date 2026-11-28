import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ScanProgressEvent } from '../src/shared/types';
import { AppDatabase } from '../src/main/db';
import { buildDbpfPackage, clearLocalThumbCacheIndex, extractPackageThumbnail } from '../src/main/dbpf';
import { cleanGameCache, inspectGameCache } from '../src/main/cache-cleaner';
import { generateSandboxEnvironment } from '../src/main/sandbox';
import {
  previewModsFolderAsync,
  runHealthScanAsync,
  scanModsDirectoryAsync,
} from '../src/main/worker-runner';

describe('Phase 5 — Scale Worker, Dry-Run Preview, DBPF Cache & Safe Game Cache Cleaner', () => {
  let tmpRoot: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'plumbob-vault-p5-'));
  });

  afterEach(() => {
    clearLocalThumbCacheIndex();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('safely cleans Sims 4 cache files and optional exception logs without ever touching saves, Tray, Mods, or Options.ini', async () => {
    const sims4Dir = path.join(tmpRoot, 'The Sims 4');
    fs.mkdirSync(path.join(sims4Dir, 'saves'), { recursive: true });
    fs.mkdirSync(path.join(sims4Dir, 'Tray'), { recursive: true });
    fs.mkdirSync(path.join(sims4Dir, 'Mods', 'Noir'), { recursive: true });
    fs.mkdirSync(path.join(sims4Dir, 'cache'), { recursive: true });
    fs.mkdirSync(path.join(sims4Dir, 'cachestr'), { recursive: true });
    fs.mkdirSync(path.join(sims4Dir, 'onlinethumbnailcache'), { recursive: true });

    // Protected user data (MUST NEVER be touched)
    fs.writeFileSync(path.join(sims4Dir, 'saves', 'Slot_00000001.save'), 'IMPORTANT_SAVE');
    fs.writeFileSync(path.join(sims4Dir, 'Tray', '0x0001.trayitem'), 'TRAY_ITEM');
    fs.writeFileSync(path.join(sims4Dir, 'Mods', 'Noir', 'Hair.package'), 'MOD_DATA');
    fs.writeFileSync(path.join(sims4Dir, 'Options.ini'), '[options]\nfullscreen=1');

    // Safe cache files + exception logs
    fs.writeFileSync(path.join(sims4Dir, 'localthumbcache.package'), Buffer.alloc(4096, 1));
    fs.writeFileSync(path.join(sims4Dir, 'avatarcache.package'), Buffer.alloc(1024, 2));
    fs.writeFileSync(path.join(sims4Dir, 'cache', 'temp1.jpg'), Buffer.alloc(512, 3));
    fs.writeFileSync(path.join(sims4Dir, 'cachestr', 'spotlight.bin'), Buffer.alloc(256, 4));
    fs.writeFileSync(path.join(sims4Dir, 'onlinethumbnailcache', 'thumb.jpg'), Buffer.alloc(256, 5));
    fs.writeFileSync(path.join(sims4Dir, 'lastException_20261127.txt'), 'Traceback...');

    const before = inspectGameCache(sims4Dir);
    expect(before.gameDataDir).toBe(sims4Dir);
    expect(before.totalCacheBytes).toBe(4096 + 1024 + 512 + 256 + 256);
    expect(before.totalExceptionBytes).toBeGreaterThan(0);

    const trashed: string[] = [];
    const mockTrash = async (absPath: string) => {
      trashed.push(absPath);
      fs.rmSync(absPath, { recursive: true, force: true });
    };

    // Pass 1: Clean caches only (leave lastException intact)
    const res1 = await cleanGameCache(sims4Dir, { includeExceptionLogs: false }, mockTrash);
    expect(res1.removedCount).toBe(5);
    expect(res1.report.totalCacheBytes).toBe(0);
    expect(fs.existsSync(path.join(sims4Dir, 'localthumbcache.package'))).toBe(false);
    expect(fs.existsSync(path.join(sims4Dir, 'lastException_20261127.txt'))).toBe(true);

    // Pass 2: Clean exception logs when opted in
    const res2 = await cleanGameCache(sims4Dir, { includeExceptionLogs: true }, mockTrash);
    expect(res2.removedCount).toBe(1);
    expect(fs.existsSync(path.join(sims4Dir, 'lastException_20261127.txt'))).toBe(false);

    // Every protected user file MUST still exist untouched!
    expect(fs.readFileSync(path.join(sims4Dir, 'saves', 'Slot_00000001.save'), 'utf8')).toBe(
      'IMPORTANT_SAVE'
    );
    expect(fs.readFileSync(path.join(sims4Dir, 'Tray', '0x0001.trayitem'), 'utf8')).toBe(
      'TRAY_ITEM'
    );
    expect(fs.readFileSync(path.join(sims4Dir, 'Mods', 'Noir', 'Hair.package'), 'utf8')).toBe(
      'MOD_DATA'
    );
    expect(fs.readFileSync(path.join(sims4Dir, 'Options.ini'), 'utf8')).toContain('fullscreen=1');
  });

  it('produces an accurate read-only dry-run preview and runs async health scan with progress', async () => {
    const sims4Dir = path.join(tmpRoot, 'The Sims 4');
    const modsDir = path.join(sims4Dir, 'Mods');
    fs.mkdirSync(path.join(modsDir, 'Noir', 'Hair'), { recursive: true });
    fs.mkdirSync(path.join(modsDir, 'Deep', 'TooDeep'), { recursive: true });
    fs.writeFileSync(path.join(sims4Dir, 'Options.ini'), 'ok');
    fs.writeFileSync(path.join(modsDir, 'Resource.cfg'), 'PackedFile *.package\nPackedFile */*/*.package\n');
    fs.writeFileSync(path.join(modsDir, 'Noir', 'Hair', 'A.package'), Buffer.alloc(100));
    fs.writeFileSync(path.join(modsDir, 'Noir', 'Hair', 'B.packageOFF'), Buffer.alloc(200));
    fs.writeFileSync(path.join(modsDir, 'Deep', 'TooDeep', 'Bad.ts4script'), Buffer.alloc(300));

    const preview = await previewModsFolderAsync(modsDir);
    expect(preview.gameDataDir).toBe(sims4Dir);
    expect(preview.totalFiles).toBe(3);
    expect(preview.enabledFiles).toBe(2);
    expect(preview.disabledFiles).toBe(1);
    expect(preview.scriptFiles).toBe(1);
    expect(preview.packageFiles).toBe(2);
    expect(preview.depthWarnings).toBe(1);
    expect(preview.hasResourceCfg).toBe(true);
    expect(preview.maxPackageDepth).toBe(2);
    expect(preview.topLevelFolders).toBe(2);

    // Async health scan against sandbox emits progress events and matches full results
    const db = await AppDatabase.open(path.join(tmpRoot, 'health.sqlite'));
    try {
      const sb = generateSandboxEnvironment(path.join(tmpRoot, 'sb'), db);
      const events: ScanProgressEvent[] = [];
      const report = await runHealthScanAsync(db, sb.modsDir, (e) => events.push(e));
      expect(events.length).toBeGreaterThan(0);
      expect(report.depthIssues.length).toBe(1);
      expect(report.duplicateGroups.length).toBe(1);
      expect(report.conflictGroups.length).toBe(1);
      expect(report.emptyFolders).toContain('OldDeletedCC/EmptySubfolder');
    } finally {
      db.close();
    }
  }, 20_000);

  it('scales cleanly across 2,500 synthetic mod files with transactional SQLite upserts and cached rescans', async () => {
    const scaleModsDir = path.join(tmpRoot, 'ScaleMods');
    const sampleCaspPkg = buildDbpfPackage([
      { type: 0x034aeecb, group: 0, instance: 0x55500001n, data: Buffer.from('CASP_DATA') },
    ]);
    const sampleObjPkg = buildDbpfPackage([
      { type: 0x319e4f1d, group: 0, instance: 0x55500002n, data: Buffer.from('COBJ_DATA') },
    ]);

    const authorCount = 25;
    const filesPerAuthor = 100; // 2,500 files total
    for (let a = 0; a < authorCount; a++) {
      const authorDir = path.join(scaleModsDir, `Author_${String(a).padStart(2, '0')}`);
      fs.mkdirSync(authorDir, { recursive: true });
      for (let f = 0; f < filesPerAuthor; f++) {
        const isDisabled = f % 10 === 0;
        const isObj = f % 2 === 0;
        const ext = isDisabled ? '.packageOFF' : '.package';
        fs.writeFileSync(
          path.join(authorDir, `Item_${f}${ext}`),
          isObj ? sampleObjPkg : sampleCaspPkg
        );
      }
    }

    const db = await AppDatabase.open(path.join(tmpRoot, 'scale.sqlite'));
    try {
      const progressEvents: ScanProgressEvent[] = [];
      const t0 = Date.now();
      const firstScan = await scanModsDirectoryAsync(db, scaleModsDir, (e) =>
        progressEvents.push(e)
      );
      const coldMs = Date.now() - t0;

      expect(firstScan.stats.totalFiles).toBe(2500);
      expect(firstScan.stats.disabledFiles).toBe(250);
      expect(firstScan.stats.categoryCounts.cas).toBe(1250);
      expect(firstScan.stats.categoryCounts.build_buy).toBe(1250);
      expect(progressEvents.length).toBeGreaterThan(5);

      // Warm rescan skips DBPF re-classification on unchanged files and stays fast
      const t1 = Date.now();
      const secondScan = await scanModsDirectoryAsync(db, scaleModsDir);
      const warmMs = Date.now() - t1;
      expect(secondScan.stats.totalFiles).toBe(2500);
      expect(secondScan.stats.categoryCounts.cas).toBe(1250);
      expect(coldMs).toBeLessThan(15_000);
      expect(warmMs).toBeLessThan(10_000);
    } finally {
      db.close();
    }
  }, 20_000);

  it('uses O(1) cached localthumbcache.package lookup for fallback thumbnails', () => {
    const sharedInst = 0xabcd123400000077n;
    const pngHeader = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(32, 0x42),
    ]);

    const pkgPath = path.join(tmpRoot, 'NoEmbeddedThumb.package');
    fs.writeFileSync(
      pkgPath,
      buildDbpfPackage([
        { type: 0x034aeecb, group: 0, instance: sharedInst, data: Buffer.from('CASP') },
      ])
    );

    const cachePath = path.join(tmpRoot, 'localthumbcache.package');
    fs.writeFileSync(
      cachePath,
      buildDbpfPackage([{ type: 0x3c1af1f2, group: 0, instance: sharedInst, data: pngHeader }])
    );

    const img1 = extractPackageThumbnail(pkgPath, cachePath);
    expect(img1?.mimeType).toBe('image/png');

    // Second lookup hits in-memory cached index
    const img2 = extractPackageThumbnail(pkgPath, cachePath);
    expect(img2?.mimeType).toBe('image/png');
  });
});
