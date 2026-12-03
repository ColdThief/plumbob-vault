import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkTrackedModUpdate,
  clearSessionUrlCache,
  decodeHtmlEntities,
  parseGenericHtml,
  parseModTheSimsHtml,
  parseWickedCcHtml,
  syncBrowserPageMetadataByUrl,
} from '../src/main/adapters';
import { AppDatabase } from '../src/main/db';
import { scanModsDirectory } from '../src/main/scanner';
import {
  detectSourceSite,
  evaluateModUpdate,
  findSmartHistoryTargetIndex,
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

describe('v0.7.4 — Window Bounds, CurseForge/Ack Date Fix, Browser Auto-Sync, MTS, MCCC & wicked.cc', () => {
  it('persists window size, position, and maximized state in SQLite settings across restarts', async () => {
    const tmpRoot = makeTempDir('pv-v074-win-');
    const dbPath = path.join(tmpRoot, 'vault.sqlite');

    let db = await AppDatabase.open(dbPath);
    expect(db.getWindowBounds()).toBeNull();
    db.saveWindowBounds({ width: 1600, height: 940, x: 120, y: 80, isMaximized: true });
    db.close();

    db = await AppDatabase.open(dbPath);
    expect(db.getWindowBounds()).toEqual({
      width: 1600,
      height: 940,
      x: 120,
      y: 80,
      isMaximized: true,
    });
    db.close();
  });

  it('prevents false updates on backfilled CurseForge files and persists Mark Up to Date across checks', () => {
    const aug2022 = Date.UTC(2022, 7, 7, 12, 0, 0);

    // CurseForge Baysic scenario: 2022 file on disk, uploaded to CF in Oct 2024, versions match
    const cfBackfill = evaluateModUpdate({
      installedVersion: 'BAYSIC_MERGED.zip',
      remoteVersion: 'BAYSIC_MERGED.zip',
      localMtimeMs: aug2022,
      remoteUpdatedAt: '2024-10-14T00:00:00Z',
      allowSilentHotfixDateCheck: false,
    });
    expect(cfBackfill.status).toBe('up_to_date');
    expect(cfBackfill.hasUpdate).toBe(false);

    // User clicked "Mark Up to Date" on Oct 14, 2024 upload -> stays Up to Date even with 2022 mtime
    const acked = evaluateModUpdate({
      installedVersion: null,
      remoteVersion: 'BAYSIC_MERGED.zip',
      localMtimeMs: aug2022,
      remoteUpdatedAt: '2024-10-14T00:00:00Z',
      acknowledgedRemoteUpdatedAt: '2024-10-14T00:00:00Z',
    });
    expect(acked.status).toBe('up_to_date');
    expect(acked.hasUpdate).toBe(false);

    // If creator later uploads a genuinely newer file (Dec 2026) -> flags Update Available again!
    const newerUpload = evaluateModUpdate({
      installedVersion: null,
      remoteVersion: 'BAYSIC_MERGED_v2.zip',
      localMtimeMs: aug2022,
      remoteUpdatedAt: '2026-12-05T00:00:00Z',
      acknowledgedRemoteUpdatedAt: '2024-10-14T00:00:00Z',
    });
    expect(newerUpload.status).toBe('update_available');
    expect(newerUpload.hasUpdate).toBe(true);
  });

  it('auto-syncs visited In-App Browser pages by URL and preserves session check when Check All hits HTTP 403', async () => {
    const tmpRoot = makeTempDir('pv-v074-sync-');
    const modsDir = path.join(tmpRoot, 'Mods');
    fs.mkdirSync(path.join(modsDir, 'awe'), { recursive: true });
    fs.writeFileSync(path.join(modsDir, 'awe', 'AWE-Escort.package'), Buffer.from('AWE'));

    const db = await AppDatabase.open(path.join(tmpRoot, 'vault.sqlite'));
    db.updateSettings({ modsDir });
    scanModsDirectory(db, modsDir);

    const llUrl = 'https://www.loverslab.com/files/file/55555-awe-escort-career/';
    const mod = db.createTrackedMod({
      name: 'Adult Work Enterprises - Escort Career',
      author: 'JughandleJones',
      installRelDir: 'awe',
      ownershipMode: 'manifest',
      sourceSite: 'loverslab',
      sourceUrl: llUrl,
      installedVersion: '2.0.0',
      fileIds: db.listModFiles().map((f) => f.id),
    });

    // 1. Background check gets HTTP 403 before user visits in In-App Browser
    const mock403Fetch: typeof fetch = async () => new Response('Forbidden', { status: 403 });
    const first = await checkTrackedModUpdate(db, mod.id, mock403Fetch);
    expect(first.status).toBe('needs_browser_check');

    // 2. User opens the page in the visible In-App Browser -> auto-sync updates tracked mod & caches session check
    const synced = syncBrowserPageMetadataByUrl(db, {
      url: llUrl,
      site: 'loverslab',
      title: 'Adult Work Enterprises - Escort Career',
      author: 'JughandleJones',
      version: '2.0.0',
      updatedAt: '2026-03-01',
      isAuthOrChallengePage: false,
    });
    expect(synced.length).toBe(1);
    expect(synced[0].status).toBe('up_to_date');
    expect(db.getTrackedMod(mod.id)?.updateStatus).toBe('up_to_date');

    // 3. Running Check All afterwards when background GET still hits HTTP 403 keeps the browser-verified status!
    const afterCheckAll = await checkTrackedModUpdate(db, mod.id, mock403Fetch);
    expect(afterCheckAll.status).toBe('up_to_date');
    expect(db.getTrackedMod(mod.id)?.updateStatus).toBe('up_to_date');
    expect(db.getTrackedMod(mod.id)?.lastError).toBeNull();

    db.close();
  });

  it('respects minIndex boundary in findSmartHistoryTargetIndex for app-wide Back chaining', () => {
    const entries = [
      { url: 'https://www.curseforge.com/sims4/mods/previous-mod' },
      { url: 'https://www.curseforge.com/sims4/mods/current-mod' },
      { url: 'https://www.curseforge.com/sims4/mods/current-mod/download/12345' },
      { url: 'https://www.curseforge.com/sims4/mods/current-mod/files' },
    ];

    // Entered browser at index 1 (current-mod): Back from index 3 skips download countdown -> lands on 1
    expect(findSmartHistoryTargetIndex(entries, 3, 'back', 1)).toBe(1);
    // Back from index 1 hits floor -> returns null so App.tsx steps back to Tracked Updates
    expect(findSmartHistoryTargetIndex(entries, 1, 'back', 1)).toBeNull();
    // Without floor (minIndex = 0), Back from index 1 still goes to index 0
    expect(findSmartHistoryTargetIndex(entries, 1, 'back', 0)).toBe(0);
  });

  it('decodes named, zero-padded decimal, hex, and double-encoded HTML entities cleanly', () => {
    expect(decodeHtmlEntities('Nisa&#039;s Wicked Perversions')).toBe("Nisa's Wicked Perversions");
    expect(decodeHtmlEntities('Nisa&#x27;s &amp; Friends &ndash; Part &#8217;2&#8217;')).toBe(
      "Nisa's & Friends – Part ’2’"
    );
    expect(decodeHtmlEntities('Double&amp;#039;Encoded &apos;Quote&apos;')).toBe(
      "Double'Encoded 'Quote'"
    );
  });

  it('parses Mod The Sims pages cleanly and ignores frontend script versions like Bootstrap v3.5.0', () => {
    const url = 'https://modthesims.info/d/642260/auto-shorter-teens.html';
    expect(detectSourceSite(url)).toBe('modthesims');

    const mtsHtml = `
      <html>
        <head>
          <title>ModTheSims - Auto Shorter Teens</title>
          <meta property="og:site_name" content="Mod The Sims" />
          <script>/* Bootstrap Version: v3.5.0 */</script>
        </head>
        <body>
          <h1>ModTheSims - Auto Shorter Teens</h1>
          <div class="author"><a href="/m/98765">Menaceman44</a></div>
          <div class="details">
            <p>Uploaded: 16th May 2020 at 7:23 AM</p>
            <p>Updated: 10th Aug 2025 at 1:45 PM - Updated Tuning</p>
          </div>
          <div class="files">
            <div>MMautoShorterTeens.zip | Basic mod<br/>Uploaded: 10th Aug 2025, 26.6 KB</div>
            <div>MMautoShorterTeensShortest.zip | Alternate<br/>Uploaded: 10th Aug 2025, 26.5 KB</div>
          </div>
        </body>
      </html>
    `;

    const mts = parseModTheSimsHtml(mtsHtml, url);
    expect(mts.site).toBe('modthesims');
    expect(mts.title).toBe('Auto Shorter Teens');
    expect(mts.author).toBe('Menaceman44');
    expect(mts.version).toBe('2025-08-10');
    expect(mts.updatedAt).toBe('2025-08-10');
    expect(mts.remoteFiles?.map((f) => f.fileName)).toEqual([
      'MMautoShorterTeens.zip',
      'MMautoShorterTeensShortest.zip',
    ]);
    expect(mts.remoteFiles?.[0].updatedAt).toBe('2025-08-10');

    // Generic parser must also strip <script> so Bootstrap v3.5.0 is never scraped
    const genericWithScript = `
      <html>
        <head>
          <title>Custom Creator Mod</title>
          <script>/* jQuery Version: v3.5.0 */</script>
        </head>
        <body><p>Welcome to my mod page.</p></body>
      </html>
    `;
    expect(parseGenericHtml(genericWithScript, 'https://example.com/mod').version).toBeNull();
  });

  it('detects Deaderpool MCCC / MC Woohoo year-based release versions while ignoring Sims 4 patch versions', () => {
    const mcccHtml = `
      <html>
        <head>
          <title>Downloads - MC Command Center</title>
          <meta name="author" content="Deaderpool" />
        </head>
        <body>
          <h2>Public Release 2026.6.0</h2>
          <p>Compatible with Sims 4 Game Version PC: 1.130.60.1030 / Mac: 1.130.60.1230</p>
          <a href="https://example.com/dl">McCmdCenter_AllModules_2026_6_0.zip</a>
          <a href="https://example.com/dl2">MCWoohoo_2026_6_0.zip</a>
        </body>
      </html>
    `;
    const meta = parseGenericHtml(mcccHtml, 'https://deaderpool-mccc.com/downloads.html');
    expect(meta.author).toBe('Deaderpool');
    expect(meta.version).toBe('2026.6.0');
    expect(meta.remoteFiles?.map((f) => f.fileName)).toEqual([
      'McCmdCenter_AllModules_2026_6_0.zip',
      'MCWoohoo_2026_6_0.zip',
    ]);
  });

  it('parses wicked.cc release dates, alphanumeric Current Version (LL.4.0), and multi-file download rows cleanly', () => {
    // 1. Noir page: page edited 2026-02-18, but archive & title are 2025-12-19
    const noirHtml = `
      <html>
        <head><meta property="og:title" content="Aliens From Outer Sex [2025-12-19] [Public] - Wicked.cc" /></head>
        <body>
          <h1>Aliens From Outer Sex [2025-12-19] [Public]</h1>
          <div>Updated: 2026-02-18</div>
          <div>_Noir__Aliens_From_Outer_Sex_-_2025-12-19__Public_.zip</div>
        </body>
      </html>
    `;
    const noir = parseWickedCcHtml(
      noirHtml,
      'https://wicked.cc/body/noir/aliens-from-outer-sex-public-version'
    );
    expect(noir.version).toBe('2025-12-19');
    expect(noir.updatedAt).toBe('2025-12-19');
    expect(noir.author).toBe('Noir');

    // 2. Nisa's Wicked Perversions: HTML entity &#039; + Current Version: LL.4.0 + Updated: 2026-11-07
    const nisaHtml = `
      <html>
        <head><meta property="og:title" content="Nisa&#039;s Wicked Perversions" /></head>
        <body>
          <h1>Nisa&#039;s Wicked Perversions</h1>
          <div>Updated: 2026-11-07</div>
          <div>Current Version: LL.4.0</div>
        </body>
      </html>
    `;
    const nisa = parseWickedCcHtml(
      nisaHtml,
      'https://wicked.cc/mods/nisa-k/nisas-wicked-perversions'
    );
    expect(nisa.title).toBe("Nisa's Wicked Perversions");
    expect(nisa.version).toBe('LL.4.0');
    expect(nisa.updatedAt).toBe('2026-11-07');

    // 3. Multi-download wicked.cc page (e.g. SI7_FemaleStripClubNeon_MERGED.zip)
    const multiWccHtml = `
      <html>
        <head><meta property="og:title" content="Female Strip Club Neon" /></head>
        <body>
          <div>Updated: 2025-06-10</div>
          <div>SI7_KeyholeWomanNeon.zip</div>
          <div>SI7_NakedWomanNeon_Separated.zip</div>
          <div>SI7_FemaleStripClubNeon_MERGED.zip</div>
        </body>
      </html>
    `;
    const multi = parseWickedCcHtml(multiWccHtml, 'https://wicked.cc/objects/si7/strip-club-neon');
    expect(multi.remoteFiles?.map((f) => f.fileName)).toEqual([
      'SI7_KeyholeWomanNeon.zip',
      'SI7_NakedWomanNeon_Separated.zip',
      'SI7_FemaleStripClubNeon_MERGED.zip',
    ]);
    expect(multi.remoteFiles?.[2].updatedAt).toBe('2025-06-10');
  });
});
