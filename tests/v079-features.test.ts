import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BROWSER_PAGE_INSPECT_SCRIPT,
  extractRequirementsFromHtml,
  parseGenericHtml,
  parseLoversLabHtml,
  parseTsrHtml,
  parseWickedCcHtml,
  probeModSourceUrl,
  clearSessionUrlCache,
} from '../src/main/adapters';
import { AppDatabase } from '../src/main/db';
import { runHealthScan } from '../src/main/health';
import { moveFilesToFolderOnDisk } from '../src/main/phase6';
import { scanModsDirectory } from '../src/main/scanner';
import { UpdateEngine } from '../src/main/updater';
import {
  checkRequirementInstalled,
  detectSourceSite,
  extractVersionFromText,
  isTransientDownloadPageUrl,
  normalizeModSourceUrl,
  parseDateVersionToIso,
  pickBestTrackedModForDownload,
  scoreFileNameForTrackedMod,
} from '../src/shared/normalize';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeFakePyc(timestampInt: number, bodyText: string): Buffer {
  const header = Buffer.alloc(16, 0);
  header.writeUInt32LE(0x0d0d4242, 0);
  header.writeUInt32LE(timestampInt >>> 0, 8);
  return Buffer.concat([header, Buffer.from(bodyText, 'utf8')]);
}

afterEach(() => {
  clearSessionUrlCache();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('v0.7.9 — Script Helpers, Relocate/Reinstall, Flatten Depth, TSR, LoversLab, wicked.cc & Generic Parsers', () => {
  it('classifies PublicUnlock and identical creator utilities bundled across distinct mods as harmless shared helpers while still catching variant/duplicate conflicts', async () => {
    const tmpRoot = makeTempDir('pv-v079-script-helpers-');
    const modsDir = path.join(tmpRoot, 'Mods');
    const dir = path.join(modsDir, 'CreatorScripts');
    fs.mkdirSync(dir, { recursive: true });

    const modA = new AdmZip();
    modA.addFile('mod_alpha.pyc', makeFakePyc(100, 'ALPHA_CODE'));
    modA.addFile('PublicUnlock.pyc', makeFakePyc(100, 'PUBLIC_UNLOCK_V1'));
    modA.addFile('creator_shared_util.pyc', makeFakePyc(100, 'IDENTICAL_HELPER'));
    modA.writeZip(path.join(dir, 'Creator-Alpha.ts4script'));

    const modB = new AdmZip();
    modB.addFile('mod_beta.pyc', makeFakePyc(200, 'BETA_CODE'));
    modB.addFile('PublicUnlock.pyc', makeFakePyc(200, 'PUBLIC_UNLOCK_V2'));
    modB.addFile('creator_shared_util.pyc', makeFakePyc(999, 'IDENTICAL_HELPER'));
    modB.writeZip(path.join(dir, 'Creator-Beta.ts4script'));

    // Also install an actual duplicate script copy with identical bytecode and NO unique module
    const dupA = new AdmZip();
    dupA.addFile('solo_mod.pyc', makeFakePyc(10, 'SOLO_CODE'));
    dupA.writeZip(path.join(dir, 'SoloMod_v1.ts4script'));
    const dupB = new AdmZip();
    dupB.addFile('solo_mod.pyc', makeFakePyc(20, 'SOLO_CODE'));
    dupB.writeZip(path.join(dir, 'SoloMod_v1_copy.ts4script'));

    const db = await AppDatabase.open(path.join(tmpRoot, 'vault.sqlite'));
    db.updateSettings({ modsDir });
    const report = runHealthScan(db, modsDir);

    const sharedGroup = report.conflictGroups.find(
      (g) => g.resourceKey === 'SCRIPT:creator_shared_util' || g.resourceKey === 'SCRIPT:publicunlock'
    );
    expect(sharedGroup).toBeDefined();
    expect(sharedGroup?.conflictKind).toBe('identical_shared');

    const dupConflict = report.conflictGroups.find((g) => g.resourceKey === 'SCRIPT:solo_mod');
    expect(dupConflict).toBeDefined();
    expect(dupConflict?.conflictKind).toBe('override');
    db.close();
  });

  it('relocates a multi-subfolder tracked mod preserving nested folders, *OFF states, and synced installRelDir', async () => {
    const tmpRoot = makeTempDir('pv-v079-relocate-');
    const modsDir = path.join(tmpRoot, 'Mods');
    const nestedRoot = path.join(modsDir, 'CreatorA', 'BigPack', 'ExtraWrongDir');
    fs.mkdirSync(path.join(nestedRoot, 'Body Hair'), { recursive: true });
    fs.mkdirSync(path.join(nestedRoot, 'Default'), { recursive: true });

    fs.writeFileSync(path.join(nestedRoot, 'Body Hair', 'Hair1.package'), 'DBPF_A');
    fs.writeFileSync(path.join(nestedRoot, 'Default', 'Mesh1.packageOFF'), 'DBPF_B');

    const db = await AppDatabase.open(path.join(tmpRoot, 'vault.sqlite'));
    db.updateSettings({ modsDir });
    const scan1 = scanModsDirectory(db, modsDir);
    const mod = db.createTrackedMod({
      name: 'Big Pack',
      author: 'CreatorA',
      installRelDir: 'CreatorA/BigPack/ExtraWrongDir',
      ownershipMode: 'folder',
      sourceSite: 'wickedcc',
      sourceUrl: 'https://wicked.cc/mods/creatora/big-pack',
      fileIds: scan1.files.map((f) => f.id),
    });

    const moveRes = moveFilesToFolderOnDisk(
      db,
      modsDir,
      scan1.files.map((f) => f.id),
      'CreatorA/BigPack',
      {
        cleanEmptySourceFolders: true,
        preserveSubfolders: true,
        sourceBaseFolderRelPath: 'CreatorA/BigPack/ExtraWrongDir',
        trackedModId: mod.id,
      }
    );

    expect(moveRes.movedCount).toBe(2);
    expect(fs.existsSync(path.join(modsDir, 'CreatorA', 'BigPack', 'Body Hair', 'Hair1.package'))).toBe(true);
    expect(fs.existsSync(path.join(modsDir, 'CreatorA', 'BigPack', 'Default', 'Mesh1.packageOFF'))).toBe(true);
    expect(fs.existsSync(nestedRoot)).toBe(false);

    const updatedMod = db.getTrackedMod(mod.id)!;
    expect(updatedMod.installRelDir).toBe('CreatorA/BigPack');
    expect(updatedMod.ownershipMode).toBe('folder');
    expect(updatedMod.disabledFilesCount).toBe(1);
    db.close();
  });

  it('persists lastArchivePath on update apply and supports flattenDeepScripts for nested .ts4script add-ons', async () => {
    const tmpRoot = makeTempDir('pv-v079-flatten-reinstall-');
    const modsDir = path.join(tmpRoot, 'Mods');
    const stagingRoot = path.join(tmpRoot, 'staging');
    fs.mkdirSync(modsDir, { recursive: true });

    const archivePath = path.join(tmpRoot, 'Creator_Mod_1.2.1.zip');
    const zip = new AdmZip();
    zip.addFile('Creator_Mod_1.2.1/Core.package', Buffer.from('CORE_PKG'));
    zip.addFile('Creator_Mod_1.2.1/Core.ts4script', Buffer.from('CORE_SCRIPT'));
    zip.addFile('Creator_Mod_1.2.1/AddOnSub/AddOn.package', Buffer.from('ADDON_PKG'));
    zip.addFile('Creator_Mod_1.2.1/AddOnSub/AddOn.ts4script', Buffer.from('ADDON_SCRIPT'));
    zip.writeZip(archivePath);

    const db = await AppDatabase.open(path.join(tmpRoot, 'vault.sqlite'));
    db.updateSettings({ modsDir });
    const updater = new UpdateEngine(db);

    const preview = await updater.preparePreview(modsDir, archivePath, null, 'CreatorMod');
    expect(preview.summary.depthWarnings).toBe(1);

    const { trackedMod } = updater.applyPreview(modsDir, {
      previewId: preview.previewId,
      targetRelDir: 'CreatorMod',
      modName: 'Creator Mod',
      author: 'Creator',
      flattenDeepScripts: true,
    });

    // Deep script + paired package from AddOnSub/ were flattened straight into CreatorMod/ (depth 1)
    expect(fs.existsSync(path.join(modsDir, 'CreatorMod', 'AddOn.ts4script'))).toBe(true);
    expect(fs.existsSync(path.join(modsDir, 'CreatorMod', 'AddOn.package'))).toBe(true);
    expect(fs.existsSync(path.join(modsDir, 'CreatorMod', 'AddOnSub', 'AddOn.ts4script'))).toBe(false);

    // lastArchivePath persisted for 1-click Reinstall
    expect(trackedMod.lastArchivePath).toBe(archivePath);
    expect(trackedMod.lastArchiveExists).toBe(true);
    db.close();
  });

  it('strips colon-prefixed sub-mod labels and tolerates 1-char creator typos in Requirements checks', () => {
    const html = `
      <div>
        <strong>Requirements</strong>:
        Sub-Mod Core: Wicked Whims, Lot 51's Core Library,
        Sub-Mod Add-On: Lot 51's Core Library, Vampires.
        Bonus Trait: Lumpinou's Mood Pack!
      </div>
    `;
    const reqs = extractRequirementsFromHtml(html);
    const names = reqs.map((r) => r.name);
    expect(names).toContain('Wicked Whims');
    expect(names).toContain("Lot 51's Core Library");
    expect(names).toContain("Lumpinou's Mood Pack");
    // Deduplicated Lot 51's Core Library
    expect(names.filter((n) => n === "Lot 51's Core Library")).toHaveLength(1);

    const tracked = [
      { name: 'WickedWhims', sourceUrl: 'https://wickedwhimsmod.com/', installRelDir: 'WickedWhimsMod' },
      { name: "Lot 51's Core Library", sourceUrl: '', installRelDir: 'Lot51' },
    ];
    // 1-char typo ("Whicked Whims") still matches installed WickedWhims
    expect(
      checkRequirementInstalled({ name: 'Whicked Whims', url: null }, tracked, []).installed
    ).toBe(true);
    // Colon-prefixed requirement matches cleanly even if passed directly
    expect(
      checkRequirementInstalled(
        { name: "Bonus Add-On: Lot 51's Core Library", url: null },
        tracked,
        []
      ).installed
    ).toBe(true);
  });

  it('stops greedy multi-file pattern matching so WW_Creator_Animations never steals Group or SpecialGift variants', () => {
    const baseMod = {
      id: 1,
      name: 'Creator Animations',
      sourceFilePattern: 'WW_Creator_Animations',
      ownedFileNames: ['WW_Creator_Animations.package'],
    };
    const groupMod = {
      id: 2,
      name: 'Creator Animations | Group',
      sourceFilePattern: 'WW_Creator_Group_Animations',
      ownedFileNames: ['WW_Creator_Group_Animations.package'],
    };
    const giftMod = {
      id: 3,
      name: 'Creator Animations | Special Gift',
      sourceFilePattern: 'WW_Creator_SpecialGift_Animations',
      ownedFileNames: ['WW_Creator_SpecialGift_Animations.package'],
    };

    expect(scoreFileNameForTrackedMod('WW_Creator_Group_Animations.package', baseMod)).toBe(-1);
    expect(scoreFileNameForTrackedMod('WW_Creator_SpecialGift_Animations.package', baseMod)).toBe(-1);
    expect(scoreFileNameForTrackedMod('WW_Creator_Animations.package', baseMod)).toBeGreaterThan(1000);
    expect(scoreFileNameForTrackedMod('WW_Creator_Animations_v2.zip', baseMod)).toBeGreaterThan(1000);

    const all = [baseMod, groupMod, giftMod];
    expect(pickBestTrackedModForDownload('WW_Creator_Animations.package', all)).toBe(1);
    expect(pickBestTrackedModForDownload('WW_Creator_Group_Animations.package', all)).toBe(2);
    expect(pickBestTrackedModForDownload('WW_Creator_SpecialGift_Animations.package', all)).toBe(3);
  });

  it('preserves LoversLab slash dates (8/2/26), parses plain-text File Information dates, ignores Other files widgets, and rejects wicked.cc instruction bullets', () => {
    expect(extractVersionFromText('Creator Set 8/2/26')).toBe('8/2/26');
    expect(parseDateVersionToIso('8/2/26')).toBe('2026-08-02');

    const llSlashHtml = `
      <html>
        <head><title>Creator Pack 8/2/26 - LoversLab</title></head>
        <body>
          <h1 class="ipsType_pageTitle">Creator Pack 8/2/26</h1>
          <h2>What's New in Version 8/2/26</h2>
          <section class="ipsWidget">
            <li class="ipsDataItem"><a class="ipsDataItem_title">framed_picture.package</a></li>
          </section>
        </body>
      </html>
    `;
    const llSlash = parseLoversLabHtml(llSlashHtml, 'https://www.loverslab.com/files/file/10-pack/');
    expect(llSlash.version).toBe('8/2/26');
    expect(llSlash.updatedAt).toBe('2026-08-02');
    expect(llSlash.remoteFiles).toBeUndefined();

    // Version-less LoversLab page with plain-text sidebar Updated date
    const llPlainDateHtml = `
      <html>
        <head><title>Old Object Set - LoversLab</title></head>
        <body>
          <h1 class="ipsType_pageTitle">Old Object Set</h1>
          <div>By <a href="/profile/1-creator">CreatorName</a></div>
          <div class="fileInfo">
            <div>Submitted</div><div>May 14, 2017</div>
            <div>Updated</div><div>May 14, 2017</div>
          </div>
          <div class="otherFiles"><span>framed_picture.package</span></div>
        </body>
      </html>
    `;
    const llPlain = parseLoversLabHtml(llPlainDateHtml, 'https://www.loverslab.com/files/file/4089-set/');
    expect(llPlain.updatedAt).toBe('2017-05-14');
    expect(llPlain.remoteFiles).toBeUndefined();

    // wicked.cc page with "unzip mod.package" bullet alongside real WW_Mod.zip download card
    const wccHtml = `
      <html>
        <head><title>Creator Animations - wicked.cc</title></head>
        <body>
          <h3>Requirements and Usage:</h3>
          <ul>
            <li>Download the .zip file</li>
            <li>unzip ww_creator.package</li>
            <li>place ww_creator in your mod folder</li>
          </ul>
          <div class="download-row"><div>WW_Creator.zip</div><button>Download</button></div>
        </body>
      </html>
    `;
    const wcc = parseWickedCcHtml(wccHtml, 'https://wicked.cc/animations/creator/pack');
    expect(wcc.remoteFiles?.map((f) => f.fileName)).toEqual(['WW_Creator.zip']);
  });

  it('parses The Sims Resource (TSR) pages cleanly and extracts <a href> downloads + Last-Modified on static generic creator sites', async () => {
    expect(detectSourceSite('https://www.thesimsresource.com/downloads/details/id/1512345/')).toBe('tsr');
    expect(
      normalizeModSourceUrl('https://www.thesimsresource.com/downloads/download/itemId/1512345')
    ).toBe('https://www.thesimsresource.com/downloads/details/id/1512345/');
    expect(
      isTransientDownloadPageUrl('https://www.thesimsresource.com/downloads/download/itemId/1512345')
    ).toBe(true);

    const tsrHtml = `
      <html>
        <head>
          <meta property="og:title" content="Severinka_'s [Boho garden] - guitar" />
          <meta name="author" content="The Sims Resource" />
          <script type="application/ld+json">{"@type":"CreativeWork","datePublished":"2020-11-16T08:00:00Z"}</script>
        </head>
        <body>
          <h1>Severinka_'s [Boho garden] - guitar</h1>
          <a href="/artists/Severinka_">Severinka_</a>
          <div>Published: Nov 16, 2020</div>
        </body>
      </html>
    `;
    const tsr = parseTsrHtml(
      tsrHtml,
      'https://www.thesimsresource.com/downloads/details/category/sims4-objects/title/boho-garden-guitar/id/1512345/'
    );
    expect(tsr.site).toBe('tsr');
    expect(tsr.author).toBe('Severinka_');
    expect(tsr.title).toBe('[Boho garden] - guitar');
    expect(tsr.updatedAt).toBe('2020-11-16');
    expect(tsr.version).toBe('2020-11-16');

    // Static creator pack page (e.g. Around The Sims 4) with icon links (<a href="...zip">) and HTTP Last-Modified
    const staticPackHtml = `
      <html>
        <head><title>Boho Kitchen Set - Around The Sims 4</title></head>
        <body>
          <h1>Boho Kitchen Set</h1>
          <a href="../downloads/objects/ATS4_object_kitchen_blender.zip"><img src="dl.png" /></a>
          <a href="../downloads/objects/ATS4_object_kitchen_toaster.zip"><img src="dl.png" /></a>
        </body>
      </html>
    `;
    const staticParsed = parseGenericHtml(
      staticPackHtml,
      'https://aroundthesims4.com/objects/room_kitchen_01.shtml',
      'Thu, 03 Dec 2026 14:00:00 GMT'
    );
    expect(staticParsed.remoteFiles?.map((f) => f.fileName)).toEqual([
      'ATS4_object_kitchen_blender.zip',
      'ATS4_object_kitchen_toaster.zip',
    ]);
    expect(staticParsed.updatedAt).toBe('2026-12-03');

    // Verify probeModSourceUrl forwards HTTP Last-Modified header and TSR parsing end-to-end
    const fakeFetch: typeof fetch = async () =>
      new Response(staticPackHtml, {
        status: 200,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'last-modified': 'Thu, 03 Dec 2026 14:00:00 GMT',
        },
      });
    const probe = await probeModSourceUrl(
      'https://aroundthesims4.com/objects/room_kitchen_01.shtml',
      '',
      fakeFetch,
      fakeFetch,
      true
    );
    expect(probe.ok).toBe(true);
    expect(probe.updatedAt).toBe('2026-12-03');
    expect(probe.remoteFiles?.length).toBe(2);

    // Verify BROWSER_PAGE_INSPECT_SCRIPT detects TSR cleanly and skips instruction bullets
    const mockWin = {
      location: {
        href: 'https://www.thesimsresource.com/downloads/details/id/1512345/',
        hostname: 'www.thesimsresource.com',
      },
    };
    const mockDoc = {
      title: "Severinka_'s [Boho garden] - guitar - The Sims Resource",
      body: { innerText: "Severinka_'s [Boho garden] - guitar\nPublished: Nov 16, 2020" },
      querySelector: (sel: string) => {
        if (sel === 'h1') return { innerText: "Severinka_'s [Boho garden] - guitar" };
        if (sel.includes('/artists/')) return { innerText: 'Severinka_', textContent: 'Severinka_' };
        return null;
      },
      querySelectorAll: () => [],
    };
    const inspected = new Function(
      'window',
      'document',
      `return ${BROWSER_PAGE_INSPECT_SCRIPT};`
    )(mockWin, mockDoc) as { site: string; author: string; updatedAt: string };
    expect(inspected.site).toBe('tsr');
    expect(inspected.author).toBe('Severinka_');
    expect(inspected.updatedAt).toBe('2020-11-16');
  });
});
