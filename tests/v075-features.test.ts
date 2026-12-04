import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkTrackedModUpdate,
  clearSessionUrlCache,
  extractMediaFireTarget,
  fetchMediaFireMetadata,
  parsePatreonHtml,
  parseSimFileShareHtml,
  parseWickedCcHtml,
  probeModSourceUrl,
} from '../src/main/adapters';
import { AppDatabase } from '../src/main/db';
import { detectInstalledSims4Packs } from '../src/main/packs';
import { scanModsDirectory } from '../src/main/scanner';
import {
  checkRequirementInstalled,
  computeCommonFolderRelPath,
  detectSourceSite,
  evaluateModUpdate,
  normalizeModSourceUrl,
} from '../src/shared/normalize';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  clearSessionUrlCache();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('v0.7.5 — Shared Parent Folders, Owned Packs, Patreon Paywall, wicked.cc Dates, SFS & MediaFire', () => {
  it('computes shared parent folder across multi-subfolder selections cleanly', () => {
    expect(
      computeCommonFolderRelPath(['CreatorA/CAS', 'CreatorA/Objects', 'CreatorA/Scripts'])
    ).toBe('CreatorA');
    expect(computeCommonFolderRelPath(['CreatorA/Set1/Sub', 'CreatorA/Set1'])).toBe(
      'CreatorA/Set1'
    );
    expect(computeCommonFolderRelPath(['CreatorA/CAS', 'CreatorB/CAS'])).toBe('');
    expect(computeCommonFolderRelPath(['CreatorA/CAS', ''])).toBe('');
    expect(computeCommonFolderRelPath(['OnlyFolder/Sub'])).toBe('OnlyFolder/Sub');
    expect(computeCommonFolderRelPath([])).toBe('');
  });

  it('recognizes Sims 4 Base Game automatically and checks owned DLC packs in requirements', async () => {
    // Base Game variants are always marked installed regardless of Mods/ contents or ownedPackCodes
    for (const label of ['TS4 Base Game', 'The Sims 4 Base Game', 'Base Game Compatible', 'BGC']) {
      const res = checkRequirementInstalled({ name: label }, [], [], []);
      expect(res.installed).toBe(true);
      expect(res.kind).toBe('base_game');
    }

    // DLC pack requirements resolve against ownedPackCodes
    const notOwned = checkRequirementInstalled({ name: 'City Living' }, [], [], ['EP01']);
    expect(notOwned.installed).toBe(false);
    expect(notOwned.kind).toBe('pack');
    expect(notOwned.packCode).toBe('EP03');

    const owned = checkRequirementInstalled({ name: 'City Living' }, [], [], ['EP01', 'EP03']);
    expect(owned.installed).toBe(true);
    expect(owned.kind).toBe('pack');
    expect(owned.packCode).toBe('EP03');

    const byCode = checkRequirementInstalled({ name: 'GP04 Vampires' }, [], [], ['GP04']);
    expect(byCode.installed).toBe(true);
    expect(byCode.kind).toBe('pack');
    expect(byCode.packCode).toBe('GP04');

    // Auto-detects installed EP/GP/SP folders inside a Sims 4 install directory
    const fakeInstall = makeTempDir('pv-s4-install-');
    fs.mkdirSync(path.join(fakeInstall, 'Game', 'Bin'), { recursive: true });
    fs.mkdirSync(path.join(fakeInstall, 'EP03'));
    fs.mkdirSync(path.join(fakeInstall, 'EP01'));
    fs.mkdirSync(path.join(fakeInstall, 'GP04'));
    fs.mkdirSync(path.join(fakeInstall, 'SP18'));
    fs.mkdirSync(path.join(fakeInstall, 'Data'));

    const detected = detectInstalledSims4Packs(fakeInstall);
    expect(detected.installDir).toBe(fakeInstall);
    expect(detected.detectedPackCodes).toEqual(['EP01', 'EP03', 'GP04', 'SP18']);

    // Persists gameInstallDir & ownedPackCodes in SQLite across DB reopen
    const tmpRoot = makeTempDir('pv-v075-packs-db-');
    const dbPath = path.join(tmpRoot, 'vault.sqlite');
    let db = await AppDatabase.open(dbPath);
    db.updateSettings({
      gameInstallDir: fakeInstall,
      ownedPackCodes: ['EP01', 'EP03', 'GP04'],
    });
    db.close();

    db = await AppDatabase.open(dbPath);
    const loaded = db.getSettings();
    expect(loaded.gameInstallDir).toBe(fakeInstall);
    expect(loaded.ownedPackCodes).toEqual(['EP01', 'EP03', 'GP04']);
    db.close();
  });

  it('prefers explicit release dates over bare edition tags (V7) on wicked.cc and avoids false date-vs-tag updates', () => {
    const htmlWithDateAndEdition = `
      <html>
        <head><title>Sample Mod V7 [2026-09-29] - Wicked.CC</title></head>
        <body>
          <h1>Sample Mod V7 [2026-09-29]</h1>
          <a href="/dl/1">[Creator] Sample_Mod_V7_-_2026-09-29.zip</a>
        </body>
      </html>
    `;
    const parsedDateWins = parseWickedCcHtml(
      htmlWithDateAndEdition,
      'https://wicked.cc/mods/creator/sample-mod'
    );
    expect(parsedDateWins.version).toBe('2026-09-29');
    expect(parsedDateWins.updatedAt).toBe('2026-09-29');
    expect(parsedDateWins.remoteFiles?.[0]?.version).toBe('2026-09-29');

    // Multi-segment version like V10.2 should STILL win even when a date is also present
    const htmlWithSemver = `
      <html>
        <body>
          <h1>Body Overhaul V10.2 2026-02-24 UPDATE</h1>
          <a href="/dl/2">Creator_BodyOverhaul_V10.2.zip</a>
        </body>
      </html>
    `;
    const parsedSemverWins = parseWickedCcHtml(
      htmlWithSemver,
      'https://wicked.cc/mods/creator/body-overhaul'
    );
    expect(parsedSemverWins.version).toBe('V10.2');

    // Explicit Current Version label still wins
    const htmlWithExplicit = `
      <html>
        <body>
          <h1>Legacy Mod V2 [2025-11-01]</h1>
          <p>Current Version: LL.4.0</p>
        </body>
      </html>
    `;
    const parsedExplicit = parseWickedCcHtml(
      htmlWithExplicit,
      'https://wicked.cc/mods/creator/legacy-mod'
    );
    expect(parsedExplicit.version).toBe('LL.4.0');

    // Date-vs-tag mismatch fallback in evaluateModUpdate: installed 2026-09-29, remote V7 uploaded Sep 29 2026, disk Dec 2 2026
    const dec2 = Date.UTC(2026, 11, 2, 12, 0, 0);
    const sameOrOlder = evaluateModUpdate({
      installedVersion: '2026-09-29',
      remoteVersion: 'V7',
      localMtimeMs: dec2,
      remoteUpdatedAt: '2026-09-29T12:00:00Z',
    });
    expect(sameOrOlder.status).toBe('up_to_date');
    expect(sameOrOlder.hasUpdate).toBe(false);

    // If remote upload is genuinely newer than both installed date and on-disk date -> update available
    const newer = evaluateModUpdate({
      installedVersion: '2026-09-29',
      remoteVersion: 'V7',
      localMtimeMs: dec2,
      remoteUpdatedAt: '2026-12-10T12:00:00Z',
    });
    expect(newer.status).toBe('update_available');
    expect(newer.hasUpdate).toBe(true);
  });

  it('detects Patreon "Upgrade to unlock" paywalls and persists/clears isPaywalled in SQLite', async () => {
    const lockedHtml = `
      <html>
        <head><meta property="og:title" content="Exclusive Video Pack | CreatorName on Patreon" /></head>
        <body>
          <h1>Exclusive Video Pack</h1>
          <time datetime="2026-10-09T12:00:00Z">Oct 9, 2026</time>
          <button>Upgrade to unlock</button>
          <p>Upgrade your membership to access this post.</p>
        </body>
      </html>
    `;
    const parsedLocked = parsePatreonHtml(
      lockedHtml,
      'https://www.patreon.com/posts/exclusive-video-pack-123456'
    );
    expect(parsedLocked.isPaywalled).toBe(true);

    const tmpRoot = makeTempDir('pv-v075-paywall-');
    const modsDir = path.join(tmpRoot, 'Mods');
    fs.mkdirSync(path.join(modsDir, 'CreatorName'), { recursive: true });
    fs.writeFileSync(
      path.join(modsDir, 'CreatorName', 'Pack_v1.package'),
      Buffer.from('PACK')
    );

    const db = await AppDatabase.open(path.join(tmpRoot, 'vault.sqlite'));
    db.updateSettings({ modsDir });
    scanModsDirectory(db, modsDir);

    const mod = db.createTrackedMod({
      name: 'Exclusive Video Pack',
      author: 'CreatorName',
      installRelDir: 'CreatorName',
      ownershipMode: 'manifest',
      sourceSite: 'patreon',
      sourceUrl: 'https://www.patreon.com/posts/exclusive-video-pack-123456',
      fileIds: db.listModFiles().map((f) => f.id),
    });

    const lockedFetch: typeof fetch = async () =>
      new Response(lockedHtml, { status: 200, headers: { 'content-type': 'text/html' } });
    const resLocked = await checkTrackedModUpdate(db, mod.id, lockedFetch);
    expect(resLocked.isPaywalled).toBe(true);
    expect(db.getTrackedMod(mod.id)?.isPaywalled).toBe(true);

    // Once unlocked with a real attachment, isPaywalled clears back to false
    const unlockedHtml = `
      <html>
        <head><meta property="og:title" content="Exclusive Video Pack | CreatorName on Patreon" /></head>
        <body>
          <h1>Exclusive Video Pack</h1>
          <time datetime="2026-10-09T12:00:00Z">Oct 9, 2026</time>
          <a href="https://www.patreon.com/file?h=123&i=456">CreatorName_VideoPack_2026-10-09.zip</a>
        </body>
      </html>
    `;
    const unlockedFetch: typeof fetch = async () =>
      new Response(unlockedHtml, { status: 200, headers: { 'content-type': 'text/html' } });
    const resUnlocked = await checkTrackedModUpdate(db, mod.id, unlockedFetch);
    expect(resUnlocked.isPaywalled).toBe(false);
    expect(db.getTrackedMod(mod.id)?.isPaywalled).toBe(false);
    db.close();
  });

  it('normalizes Sim File Share URLs, parses single-file and folder HTML, and guards against binary downloads', async () => {
    expect(detectSourceSite('https://simfileshare.net/download/4145526/')).toBe('simfileshare');
    expect(detectSourceSite('https://simfileshare.net/downloads/4145526/')).toBe('simfileshare');
    expect(normalizeModSourceUrl('https://simfileshare.net/downloads/4145526/')).toBe(
      'https://simfileshare.net/download/4145526/'
    );
    expect(normalizeModSourceUrl('https://simfileshare.net/download/4145526/?dl')).toBe(
      'https://simfileshare.net/download/4145526/'
    );

    const sfsFileHtml = `
      <html>
        <head><title>Sim File Share - Filehousing for Simmers</title></head>
        <body>
          <h3>SimplyAnjuta_AdjustedCameraSettings_ShorterTeens.package (3.4 kB)</h3>
          <table>
            <tr><th>Shared by:</th><td>SimplyAnjuta</td></tr>
            <tr><th>Uploaded:</th><td>Sept. 1, 2023, 11:59 a.m.</td></tr>
            <tr><th>Updated:</th><td>Oct. 14, 2024, 3:20 p.m.</td></tr>
          </table>
          <a href="/downloads/4145526/">SimplyAnjuta_AdjustedCameraSettings_ShorterTeens.package</a>
        </body>
      </html>
    `;
    const parsedFile = parseSimFileShareHtml(
      sfsFileHtml,
      'https://simfileshare.net/download/4145526/'
    );
    expect(parsedFile.site).toBe('simfileshare');
    expect(parsedFile.author).toBe('SimplyAnjuta');
    expect(parsedFile.updatedAt).toBe('2024-10-14');
    expect(parsedFile.version).toBe('2024-10-14');
    expect(parsedFile.title).toContain('AdjustedCameraSettings');
    expect(parsedFile.remoteFiles?.[0]?.fileName).toBe(
      'SimplyAnjuta_AdjustedCameraSettings_ShorterTeens.package'
    );

    const sfsFolderHtml = `
      <html>
        <head><title>Camera Mods - Sim File Share</title></head>
        <body>
          <h1>Camera Mods</h1>
          <table>
            <tr><th>Shared by:</th><td>SimplyAnjuta</td></tr>
          </table>
          <table>
            <tr>
              <td><a href="/download/4145526/">Camera_1a.package</a></td>
              <td>Sept. 1, 2023</td>
            </tr>
            <tr>
              <td><a href="/download/4145527/">Camera_1b.package</a></td>
              <td>Nov. 2, 2025</td>
            </tr>
          </table>
        </body>
      </html>
    `;
    const parsedFolder = parseSimFileShareHtml(
      sfsFolderHtml,
      'https://simfileshare.net/folder/99887/'
    );
    expect(parsedFolder.title).toBe('Camera Mods');
    expect(parsedFolder.author).toBe('SimplyAnjuta');
    expect(parsedFolder.remoteFiles?.length).toBe(2);
    expect(parsedFolder.remoteFiles?.[1]?.updatedAt).toBe('2025-11-02');
    expect(parsedFolder.updatedAt).toBe('2025-11-02');

    // Binary content-type guard prevents scraping raw binary files
    const binaryFetch: typeof fetch = async () =>
      new Response('PK\x03\x04binary-zip-bytes', {
        status: 200,
        headers: { 'content-type': 'application/octet-stream' },
      });
    const probeBinary = await probeModSourceUrl(
      'https://example.com/files/mod.package',
      '',
      binaryFetch,
      binaryFetch,
      true
    );
    expect(probeBinary.ok).toBe(false);
    expect(probeBinary.message.toLowerCase()).toContain('direct binary download');
  });

  it('parses MediaFire folders and single files via public JSON API without falling back to "MediaFire"', async () => {
    const folderUrl = 'https://www.mediafire.com/folder/oyp1iqkwcajwq/Creator_Skins_Set';
    expect(detectSourceSite(folderUrl)).toBe('mediafire');
    expect(extractMediaFireTarget(folderUrl)).toEqual({
      kind: 'folder',
      key: 'oyp1iqkwcajwq',
      slugName: 'Creator Skins Set',
    });

    const mockMfFetch: typeof fetch = async (input) => {
      const u = String(input);
      if (u.includes('folder/get_info.php')) {
        return new Response(
          JSON.stringify({
            response: {
              folder_info: {
                name: 'Creator Skins Set',
                created: '2025-04-12 09:30:00',
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (u.includes('folder/get_content.php')) {
        return new Response(
          JSON.stringify({
            response: {
              folder_content: {
                files: [
                  {
                    quickkey: 'aaa111',
                    filename: 'Creator_Skin1_Merged.package',
                    created: '2026-02-10 14:20:00',
                  },
                  {
                    quickkey: 'bbb222',
                    filename: 'Creator_Skin1_HQ.package',
                    created: '2026-05-18 18:45:00',
                  },
                ],
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (u.includes('file/get_info.php')) {
        return new Response(
          JSON.stringify({
            response: {
              file_info: {
                quickkey: 'xyz987654321',
                filename: 'Creator_Addon_v2.3.zip',
                created: '2026-07-04 10:00:00',
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('Not Found', { status: 404 });
    };

    const probeFolder = await probeModSourceUrl(folderUrl, '', mockMfFetch, mockMfFetch, true);
    expect(probeFolder.ok).toBe(true);
    expect(probeFolder.sourceSite).toBe('mediafire');
    expect(probeFolder.title).toBe('Creator Skins Set');
    expect(probeFolder.author).toBeNull();
    expect(probeFolder.version).toBe('2026-05-18');
    expect(probeFolder.remoteFiles?.length).toBe(2);
    expect(probeFolder.remoteFiles?.[1]?.fileName).toBe('Creator_Skin1_HQ.package');

    const singleMeta = await fetchMediaFireMetadata(
      'https://www.mediafire.com/file/xyz987654321/Creator_Addon_v2.3.zip/file',
      mockMfFetch
    );
    expect(singleMeta?.site).toBe('mediafire');
    expect(singleMeta?.title).toBe('Creator Addon v2.3');
    expect(singleMeta?.author).toBeNull();
    expect(singleMeta?.version).toBe('v2.3');
    expect(singleMeta?.updatedAt).toBe('2026-07-04T10:00:00Z');
  });
});
