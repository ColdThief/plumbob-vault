import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AppDatabase } from '../src/main/db';
import {
  buildDbpfPackage,
  classifyModFileCategory,
  extractPackageThumbnail,
  readDbpfIndex,
} from '../src/main/dbpf';
import { generateSandboxEnvironment } from '../src/main/sandbox';
import { cleanEmptyFoldersOnDisk, fixDepthIssueOnDisk, runHealthScan } from '../src/main/health';
import {
  applyBrowserMetadataToMatchingMods,
  BROWSER_PAGE_INSPECT_SCRIPT,
  checkTrackedModUpdate,
  extractRequirementsFromHtml,
  parseLoversLabDownloadFilesHtml,
  parseLoversLabHtml,
  parseWickedCcHtml,
} from '../src/main/adapters';
import { checkRequirementInstalled, pickBestTrackedModForDownload } from '../src/shared/normalize';
import { scanModsDirectory, toggleModFileOnDisk } from '../src/main/scanner';
import { ThumbnailService } from '../src/main/thumbnails';

describe('DBPF Thumbnails, Categories, Health Tools, and Site Parsers', () => {
  let tmpRoot: string;
  let db: AppDatabase;
  let modsDir: string;

  beforeEach(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'plumbob-vault-health-'));
    db = await AppDatabase.open(path.join(tmpRoot, 'test.sqlite'));
    const sb = generateSandboxEnvironment(tmpRoot, db);
    modsDir = sb.modsDir;
  });

  afterEach(() => {
    db.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('reads DBPF entries and extracts cached PNG thumbnails from .package files', () => {
    const pkgPath = path.join(modsDir, 'Noir/Hair/Noir_WavyHair_01.package');
    const entries = readDbpfIndex(pkgPath);
    expect(entries.length).toBe(2);

    const img = extractPackageThumbnail(pkgPath);
    expect(img).not.toBeNull();
    expect(img?.mimeType).toBe('image/png');

    const thumbSvc = new ThumbnailService(db, path.join(tmpRoot, 'thumbs'));
    const fileRec = db.getModFileByRelPath('Noir/Hair/Noir_WavyHair_01.package')!;
    const dataUrl = thumbSvc.getThumbnailDataUrl(modsDir, null, fileRec.id);
    expect(dataUrl).toMatch(/^data:image\/png;base64,/);

    // Second lookup hits SQLite thumbnail cache
    const cachedUrl = thumbSvc.getThumbnailDataUrl(modsDir, null, fileRec.id);
    expect(cachedUrl).toBe(dataUrl);
  });

  it('detects script depth warnings, duplicates, DBPF conflicts, and empty folders — and fixes them', () => {
    const report = runHealthScan(db, modsDir);

    // 1. Script depth guard detects Gameplay/TooDeepMod/DeepUtility.ts4script (depth 2 > 1)
    expect(report.depthIssues.length).toBe(1);
    expect(report.depthIssues[0].relPath).toBe('Gameplay/TooDeepMod/DeepUtility.ts4script');
    expect(report.depthIssues[0].pairedRelPaths).toContain('Gameplay/TooDeepMod/DeepUtility.package');

    // 2. Duplicate finder detects renamed Noir_WavyHair_01_COPY.package
    expect(report.duplicateGroups.length).toBe(1);
    expect(report.duplicateGroups[0].files.map((f) => f.relPath).sort()).toEqual([
      'Noir/Hair/Noir_WavyHair_01.package',
      'Unsorted/Noir_WavyHair_01_COPY.package',
    ]);

    // 3. DBPF conflict scanner detects shared tuning TGI between LMS_BetterButler and DeepUtility
    expect(report.conflictGroups.length).toBe(1);
    expect(report.conflictGroups[0].files.map((f) => f.relPath).sort()).toEqual([
      'Gameplay/TooDeepMod/DeepUtility.package',
      'LittleMsSam/LMS_BetterButler_v2.4.package',
    ]);

    // 4. Empty folder cleaner detects OldDeletedCC/EmptySubfolder
    expect(report.emptyFolders).toContain('OldDeletedCC/EmptySubfolder');

    // Fix depth issue -> moves both .ts4script AND paired .package up into their existing top-level folder Gameplay/ (depth 1)
    expect(report.depthIssues[0].suggestedRelPath).toBe('Gameplay/DeepUtility.ts4script');
    fixDepthIssueOnDisk(db, modsDir, report.depthIssues[0].fileId);
    expect(fs.existsSync(path.join(modsDir, 'Gameplay/DeepUtility.ts4script'))).toBe(true);
    expect(fs.existsSync(path.join(modsDir, 'Gameplay/DeepUtility.package'))).toBe(true);
    expect(fs.existsSync(path.join(modsDir, 'Gameplay/TooDeepMod'))).toBe(false);
    expect(fs.existsSync(path.join(modsDir, 'TooDeepMod'))).toBe(false);

    // Clean empty folders
    const removed = cleanEmptyFoldersOnDisk(modsDir);
    expect(removed).toContain('OldDeletedCC/EmptySubfolder');
    expect(removed).toContain('OldDeletedCC');

    const after = runHealthScan(db, modsDir);
    expect(after.depthIssues.length).toBe(0);
    expect(after.emptyFolders.length).toBe(0);
  });

  it('parses LoversLab and wicked.cc metadata and flags age/challenge gates cleanly', () => {
    const llHtml = `
      <html><head><title>Anarcis Animations - LoversLab</title></head>
      <body>
        <h1 class="ipsType_pageTitle">Anarcis Animations <span class="ipsType_light">v4.5</span></h1>
        <div>Last Updated <time datetime="2026-11-20T14:00:00Z" title="Nov 20">Nov 20</time></div>
      </body></html>
    `;
    const llMeta = parseLoversLabHtml(llHtml, 'https://www.loverslab.com/files/file/1-anarcis/');
    expect(llMeta.site).toBe('loverslab');
    expect(llMeta.version).toBe('v4.5');
    expect(llMeta.updatedAt).toBe('2026-11-20T14:00:00Z');
    expect(llMeta.isAuthOrChallengePage).toBe(false);

    const cfGate = parseLoversLabHtml(
      '<html><title>Just a moment...</title><div id="cf-browser-verification"></div></html>',
      'https://www.loverslab.com/files/file/1-anarcis/'
    );
    expect(cfGate.isAuthOrChallengePage).toBe(true);

    const wcHtml = `
      <html><head><meta property="og:title" content="WickedWhims v185k | Wicked.CC"/></head>
      <body><h1>WickedWhims</h1><div>Version: v185k</div><a href="/download">Download</a>
      <time datetime="2026-11-25T10:00:00Z">Nov 25</time></body></html>
    `;
    const wcMeta = parseWickedCcHtml(wcHtml, 'https://wicked.cc/mods/wickedwhims');
    expect(wcMeta.site).toBe('wickedcc');
    expect(wcMeta.version).toBe('v185k');
    expect(wcMeta.isAuthOrChallengePage).toBe(false);

    const wcAgeGate = parseWickedCcHtml(
      '<html><body><h1>18+ Age Verification</h1><button>Enter</button></body></html>',
      'https://wicked.cc/'
    );
    expect(wcAgeGate.isAuthOrChallengePage).toBe(true);

    // Strips embedded <style> tags, decorative emojis, and Unicode fancy math fonts
    const styledHtml = `
      <html><body>
        <h1><style>.title { font-family: cursive; }</style>💕 𝐒𝐢𝐦𝐩𝐨𝐬𝐬𝐢𝐛𝐥𝐞 Animations v2</h1>
        <a href="/download">Download</a>
      </body></html>
    `;
    const styledMeta = parseWickedCcHtml(styledHtml, 'https://wicked.cc/animations/simpossible');
    expect(styledMeta.title).toBe('Simpossible Animations v2');
    expect(styledMeta.title).not.toContain('font-family');

    // LoversLab IPS Downloads with core dependency mention ("Version 1.5.0") & multi-file modal
    // (AWE-Core 1.2.1.zip + AWE-ActorAndProducerCareers 3.2.0.zip) MUST read official 3.2.0!
    const aweUrl = 'https://www.loverslab.com/files/file/22222-adult-work-enterprises/';
    const aweHtml = `
      <html>
        <head><title>Adult Work Enterprises - Pornography Career - LoversLab</title></head>
        <body>
          <h1 class="ipsType_pageTitle ipsContained_container">
            <span class="ipsType_break ipsContained"><span>Adult Work Enterprises - Pornography Career</span></span>
            <span class="ipsType_large ipsType_light">3.2.0</span>
          </h1>
          <div>By <a href="/profile/1-jughandle">JughandleJones</a></div>
          <p>Requires XML Injector <strong>Version</strong> 1.5.0 and AWE-Core 1.2.1.zip</p>
          <h2>What's New in Version 3.2.0</h2>
          <time datetime="2026-09-29T12:00:00Z" title="Sep 29">Sep 29</time>
        </body>
      </html>
    `;
    const aweMeta = parseLoversLabHtml(aweHtml, aweUrl);
    expect(aweMeta.version).toBe('3.2.0');
    expect(aweMeta.author).toBe('JughandleJones');

    // Execute live BROWSER_PAGE_INSPECT_SCRIPT against simulated LoversLab DOM with both zips & body "Version 1.5.0"
    const mockWin = { location: { href: aweUrl, hostname: 'www.loverslab.com' } };
    const mockDocWithBadge = {
      title: 'Adult Work Enterprises - Pornography Career - LoversLab',
      body: {
        innerText:
          'Adult Work Enterprises - Pornography Career 3.2.0\nRequires Dependency Version 1.5.0\nDownload your files\nAWE-Core 1.2.1.zip\nAWE-ActorAndProducerCareers 3.2.0.zip',
      },
      querySelector: (sel: string) => {
        if (sel.includes('ipsType_light')) return { innerText: '3.2.0', textContent: '3.2.0' };
        if (sel === 'h1.ipsType_pageTitle' || sel === 'h1') {
          return { innerText: 'Adult Work Enterprises - Pornography Career 3.2.0' };
        }
        return null;
      },
      querySelectorAll: (sel: string) => {
        if (sel.includes('attachment') || sel.includes('ipsDataItem_title')) {
          return [
            { innerText: 'AWE-Core 1.2.1.zip', textContent: 'AWE-Core 1.2.1.zip' },
            {
              innerText: 'AWE-ActorAndProducerCareers 3.2.0.zip',
              textContent: 'AWE-ActorAndProducerCareers 3.2.0.zip',
            },
          ];
        }
        return [];
      },
    };
    const inspected = new Function(
      'window',
      'document',
      `return ${BROWSER_PAGE_INSPECT_SCRIPT};`
    )(mockWin, mockDocWithBadge) as { site: string; version: string };
    expect(inspected.site).toBe('loverslab');
    expect(inspected.version).toBe('3.2.0');

    // Even if no badge & no version in title, multi-file modal picks highest version (3.2.0 > 1.2.1)
    const mockDocMultiFileOnly = {
      ...mockDocWithBadge,
      body: {
        innerText:
          'Adult Work Enterprises\nDownload your files\nAWE-Core 1.2.1.zip\nAWE-ActorAndProducerCareers 3.2.0.zip',
      },
      querySelector: (sel: string) => {
        if (sel === 'h1.ipsType_pageTitle' || sel === 'h1') {
          return { innerText: 'Adult Work Enterprises' };
        }
        return null;
      },
    };
    const inspectedMulti = new Function(
      'window',
      'document',
      `return ${BROWSER_PAGE_INSPECT_SCRIPT};`
    )(mockWin, mockDocMultiFileOnly) as { version: string; remoteFiles?: Array<{ fileName: string; version: string | null }> };
    expect(inspectedMulti.version).toBe('3.2.0');
    expect(inspectedMulti.remoteFiles?.map((f) => f.fileName)).toEqual([
      'AWE-Core 1.2.1.zip',
      'AWE-ActorAndProducerCareers 3.2.0.zip',
    ]);
  });

  it('tracks multiple individual downloads sharing the same LoversLab page URL (e.g. AWE Core + Career)', async () => {
    const aweUrl = 'https://www.loverslab.com/files/file/22222-adult-work-enterprises/';
    const mainHtml = `
      <html>
        <head><title>Adult Work Enterprises - Pornography Career - LoversLab</title></head>
        <body>
          <h1 class="ipsType_pageTitle">
            <span>Adult Work Enterprises - Pornography Career</span>
            <span class="ipsType_light">3.2.0</span>
          </h1>
          <div>By <a href="/profile/1-jughandle">JughandleJones</a></div>
        </body>
      </html>
    `;
    const downloadListHtml = `
      <div class="ipsDialog">
        <h3>Download your files</h3>
        <div class="ipsDataItem"><h4>AWE-Core 1.2.1.zip</h4><span>8.51 kB / June 14</span></div>
        <div class="ipsDataItem"><h4>AWE-ActorAndProducerCareers 3.2.0.zip</h4><span>4 MB / September 29</span></div>
      </div>
    `;

    // 1. Parse ?do=download HTML into distinct RemoteFileCandidate entries with per-file upload dates
    const dlFiles = parseLoversLabDownloadFilesHtml(downloadListHtml);
    expect(dlFiles).toHaveLength(2);
    expect(dlFiles[0]).toMatchObject({
      fileName: 'AWE-Core 1.2.1.zip',
      version: '1.2.1',
    });
    expect(dlFiles[0].updatedAt).toMatch(/^\d{4}-06-14$/);
    expect(dlFiles[1]).toMatchObject({
      fileName: 'AWE-ActorAndProducerCareers 3.2.0.zip',
      version: '3.2.0',
    });
    expect(dlFiles[1].updatedAt).toMatch(/^\d{4}-09-29$/);

    // 2. Create two tracked mods pointing to the exact same LoversLab page
    const coreMod = db.createTrackedMod({
      name: 'AWE - Core',
      author: 'JughandleJones',
      installRelDir: 'awe',
      ownershipMode: 'manifest',
      sourceSite: 'loverslab',
      sourceUrl: aweUrl,
      sourceFilePattern: 'AWE-Core',
      installedVersion: '1.2.0',
    });
    const careerMod = db.createTrackedMod({
      name: 'Adult Work Enterprises - Pornography Career',
      author: 'JughandleJones',
      installRelDir: 'awe',
      ownershipMode: 'manifest',
      sourceSite: 'loverslab',
      sourceUrl: aweUrl,
      sourceFilePattern: 'AWE-ActorAndProducerCareers',
      installedVersion: '3.2.0',
    });

    // 3. Background check fetches both main page & ?do=download and checks each mod against its own zip!
    const mockSessionFetch = (async (input: string | URL | Request) => {
      const u = String(input);
      if (u.includes('do=download')) {
        return new Response(downloadListHtml, { status: 200 });
      }
      return new Response(mainHtml, { status: 200 });
    }) as typeof fetch;

    const coreCheck = await checkTrackedModUpdate(db, coreMod.id, mockSessionFetch);
    expect(coreCheck.status).toBe('update_available');
    expect(coreCheck.remoteVersion).toBe('1.2.1');
    expect(coreCheck.message).toContain('AWE-Core 1.2.1.zip');

    const careerCheck = await checkTrackedModUpdate(db, careerMod.id, mockSessionFetch);
    expect(careerCheck.status).toBe('up_to_date');
    expect(careerCheck.remoteVersion).toBe('3.2.0');
    expect(careerCheck.message).toContain('AWE-ActorAndProducerCareers 3.2.0.zip');

    // 4. If user clicks "Read Version from Page" without opening the download modal yet,
    //    AWE-Core MUST NOT be overwritten with Career's 3.2.0!
    const noListRes = applyBrowserMetadataToMatchingMods(db, coreMod.id, {
      url: aweUrl,
      site: 'loverslab',
      title: 'Adult Work Enterprises - Pornography Career 3.2.0',
      author: 'JughandleJones',
      version: '3.2.0',
      updatedAt: null,
      isAuthOrChallengePage: false,
    });
    expect(noListRes.status).toBe('needs_browser_check');
    expect(noListRes.message).toMatch(/Download this file/i);

    // 5. Clicking "Read Version from Page" with the download modal open updates BOTH mods in one shot!
    const bothRes = applyBrowserMetadataToMatchingMods(db, careerMod.id, {
      url: aweUrl,
      site: 'loverslab',
      title: 'Adult Work Enterprises - Pornography Career 3.2.0',
      author: 'JughandleJones',
      version: '3.2.0',
      updatedAt: null,
      remoteFiles: dlFiles,
      isAuthOrChallengePage: false,
    });
    expect(bothRes.message).toContain('Checked 2 mods on this page');
    expect(db.getTrackedMod(coreMod.id)?.remoteVersion).toBe('1.2.1');
    expect(db.getTrackedMod(careerMod.id)?.remoteVersion).toBe('3.2.0');

    // 6. Smart download auto-routing matches each downloaded zip to its exact tracked mod
    //    (both with explicit sourceFilePattern AND automatically from owned filenames!)
    expect(
      pickBestTrackedModForDownload('AWE-Core 1.2.1.zip', [
        { id: coreMod.id, name: coreMod.name, sourceFilePattern: 'AWE-Core', ownedFileNames: [] },
        {
          id: careerMod.id,
          name: careerMod.name,
          sourceFilePattern: 'AWE-ActorAndProducerCareers',
          ownedFileNames: [],
        },
      ])
    ).toBe(coreMod.id);

    expect(
      pickBestTrackedModForDownload('AWE-ActorAndProducerCareers 3.2.0.zip', [
        {
          id: coreMod.id,
          name: 'AWE Core',
          sourceFilePattern: null,
          ownedFileNames: ['AWE_Core.ts4script'],
        },
        {
          id: careerMod.id,
          name: 'Pornography Career',
          sourceFilePattern: null,
          ownedFileNames: ['AWE_ActorAndProducerCareers.package'],
        },
      ])
    ).toBe(careerMod.id);
  });

  it('auto-classifies mods by DBPF resources and persists manual category overrides across toggles & rescans', () => {
    // Verify sandbox auto-categories
    const initialScan = scanModsDirectory(db, modsDir);
    const byRel = new Map(initialScan.files.map((f) => [f.relPath, f]));

    expect(byRel.get('TURBODRIVER/TURBODRIVER_WickedWhims_Scripts.ts4script')?.category).toBe(
      'script'
    );
    expect(byRel.get('TURBODRIVER/TURBODRIVER_WickedWhims_Tuning.package')?.category).toBe(
      'gameplay'
    );
    expect(byRel.get('Noir/Hair/Noir_WavyHair_01.package')?.category).toBe('cas');
    expect(byRel.get('Anarcis_Animations/Anarcis_MainPack_v4.2.package')?.category).toBe(
      'animations'
    );

    // Verify Build/Buy (COBJ) and CLIP animation DBPF classification directly
    const chairPath = path.join(modsDir, 'DecorChair.package');
    fs.writeFileSync(
      chairPath,
      buildDbpfPackage([
        { type: 0x319e4f1d, group: 0, instance: 0x99900001n, data: Buffer.from('CHAIR_COBJ') },
      ])
    );
    expect(classifyModFileCategory(chairPath, 'package', 'DecorChair.package')).toBe('build_buy');

    const clipPath = path.join(modsDir, 'CustomPose.package');
    fs.writeFileSync(
      clipPath,
      buildDbpfPackage([
        { type: 0x6b20c4f3, group: 0, instance: 0x99900002n, data: Buffer.from('CLIP_DATA') },
      ])
    );
    expect(classifyModFileCategory(clipPath, 'package', 'CustomPose.package')).toBe('animations');

    // Manual override persists across .package <-> .packageOFF toggles and full rescans
    const hairFile = byRel.get('Noir/Hair/Noir_WavyHair_01.package')!;
    db.setFilesCategoryOverride([hairFile.id], 'overrides');
    toggleModFileOnDisk(db, modsDir, hairFile.id, true);

    const afterScan = scanModsDirectory(db, modsDir);
    const toggledHair = afterScan.files.find(
      (f) => f.relPath === 'Noir/Hair/Noir_WavyHair_01.packageOFF'
    )!;
    expect(toggledHair.category).toBe('overrides');
    expect(toggledHair.categoryOverridden).toBe(true);

    // Resetting override back to null restores DBPF auto-detected category ("cas")
    db.setFilesCategoryOverride([toggledHair.id], null);
    expect(db.getModFile(toggledHair.id)?.category).toBe('cas');
    expect(db.getModFile(toggledHair.id)?.categoryOverridden).toBe(false);
  });

  it('distinguishes harmless identical shared DBPF resources from real different-byte override conflicts', () => {
    // 1. Two packages sharing the exact same OBJD bytes (e.g. shared art frame across recolor packs) -> identical_shared
    fs.mkdirSync(path.join(modsDir, 'ArtPacks'), { recursive: true });
    const sharedObjdPayload = Buffer.from('IDENTICAL_SHARED_FRAME_OBJD_BYTES');
    fs.writeFileSync(
      path.join(modsDir, 'ArtPacks', 'ArtPack_01.package'),
      buildDbpfPackage([
        { type: 0x319e4f1d, group: 0, instance: 0x00073174n, data: sharedObjdPayload },
        { type: 0x00b2d882, group: 0, instance: 0x00000001n, data: Buffer.from('ART_IMG_1') },
      ])
    );
    fs.writeFileSync(
      path.join(modsDir, 'ArtPacks', 'ArtPack_02.package'),
      buildDbpfPackage([
        { type: 0x319e4f1d, group: 0, instance: 0x00073174n, data: sharedObjdPayload },
        { type: 0x00b2d882, group: 0, instance: 0x00000002n, data: Buffer.from('ART_IMG_2') },
      ])
    );

    // 2. Two Default Replacement CASP packages with DIFFERENT bytes targeting EA slot 0xC5C5 -> real override + Default hint
    fs.mkdirSync(path.join(modsDir, 'Noir', 'Default'), { recursive: true });
    fs.writeFileSync(
      path.join(modsDir, 'Noir', 'Default', 'Werewolf-Small-Default-AF.package'),
      buildDbpfPackage([
        { type: 0x034aeecb, group: 0, instance: 0x0000c5c5n, data: Buffer.from('SMALL_DEFAULT_MESH') },
      ])
    );
    fs.writeFileSync(
      path.join(modsDir, 'Noir', 'Default', 'Werewolf-Big-Default-AF.package'),
      buildDbpfPackage([
        { type: 0x034aeecb, group: 0, instance: 0x0000c5c5n, data: Buffer.from('BIG_DEFAULT_MESH') },
      ])
    );

    scanModsDirectory(db, modsDir);
    const report = runHealthScan(db, modsDir);

    const sharedGroup = report.conflictGroups.find(
      (g) => g.resourceKey === '319E4F1D:00000000:0000000000073174'
    );
    expect(sharedGroup).toBeDefined();
    expect(sharedGroup?.conflictKind).toBe('identical_shared');
    expect(sharedGroup?.sameFolder).toBe(true);
    expect(sharedGroup?.hint).toMatch(/identical/i);

    const defaultGroup = report.conflictGroups.find(
      (g) => g.resourceKey === '034AEECB:00000000:000000000000C5C5'
    );
    expect(defaultGroup).toBeDefined();
    expect(defaultGroup?.conflictKind).toBe('override');
    expect(defaultGroup?.hint).toMatch(/Default Replacement/i);
    expect(defaultGroup?.hint).toMatch(/WickedWhims Body Selector/i);

    // Real override conflicts sort ahead of identical_shared groups
    const defaultIdx = report.conflictGroups.findIndex(
      (g) => g.resourceKey === '034AEECB:00000000:000000000000C5C5'
    );
    const sharedIdx = report.conflictGroups.findIndex(
      (g) => g.resourceKey === '319E4F1D:00000000:0000000000073174'
    );
    expect(defaultIdx).toBeLessThan(sharedIdx);
  });

  it('extracts page Requirements links and checks them against installed mods and *OFF files', () => {
    const escortHtml = `
      <html>
        <body>
          <h3>About This File</h3>
          <p><strong>Requirements:</strong>
            <a href="https://lot51.cc/core">Lot51 core library</a>,
            <a href="https://www.loverslab.com/files/file/22222-awe/">AWE Pornography Career</a>, and
            <a href="https://wicked.cc/mods/wickedwhims">WickedWhims</a>
          </p>
          <p>Thanks to <a href="https://www.loverslab.com/profile/1-ghost">@Ghost</a></p>
        </body>
      </html>
    `;

    const reqs = extractRequirementsFromHtml(escortHtml);
    expect(reqs).toEqual([
      { name: 'Lot51 core library', url: 'https://lot51.cc/core' },
      {
        name: 'AWE Pornography Career',
        url: 'https://www.loverslab.com/files/file/22222-awe/',
      },
      { name: 'WickedWhims', url: 'https://wicked.cc/mods/wickedwhims' },
    ]);

    const trackedMods = [
      {
        name: 'Adult Work Enterprises - Pornography Career',
        sourceUrl: 'https://www.loverslab.com/files/file/22222-awe/',
        installRelDir: 'awe',
      },
    ];
    const installedFiles = [
      {
        fileName: 'TURBODRIVER_WickedWhims_Tuning.package',
        relPath: 'WickedWhimsMod/TURBODRIVER_WickedWhims_Tuning.package',
        isDisabled: false,
      },
      {
        fileName: 'Lot51_Core_Library.ts4scriptOFF',
        relPath: 'Lot51/Lot51_Core_Library.ts4scriptOFF',
        isDisabled: true,
      },
    ];

    expect(checkRequirementInstalled(reqs[1], trackedMods, installedFiles).installed).toBe(true);
    expect(checkRequirementInstalled(reqs[2], trackedMods, installedFiles).installed).toBe(true);
    const lot51Status = checkRequirementInstalled(reqs[0], trackedMods, installedFiles);
    expect(lot51Status.installed).toBe(false);
    expect(lot51Status.disabledOnly).toBe(true);
    const missing = checkRequirementInstalled(
      { name: 'XML Injector', url: 'https://scumbumbomods.com/xml-injector' },
      trackedMods,
      installedFiles
    );
    expect(missing.installed).toBe(false);
    expect(missing.disabledOnly).toBe(false);
  });
});
