import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AppDatabase } from '../src/main/db';
import { scanModsDirectory } from '../src/main/scanner';
import {
  cacheBrowserPageMetadata,
  checkTrackedModUpdate,
  clearSessionUrlCache,
  getCachedUrlProbe,
  parsePatreonHtml,
  probeModSourceUrl,
} from '../src/main/adapters';
import { evaluateModUpdate, parseFlexibleDateToMs } from '../src/shared/normalize';
import type { BrowserPageMetadata } from '../src/shared/types';

const tempDirs: string[] = [];

afterEach(() => {
  clearSessionUrlCache();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('v0.7.2 — Date-on-Disk Comparison, Patreon Multi-File & Session URL Cache', () => {
  it('parses ISO, explicit, relative, and LoversLab year-less dates cleanly', () => {
    const refNow = Date.UTC(2026, 10, 30, 12, 0, 0); // 2026-11-30
    expect(parseFlexibleDateToMs('2026-09-29T15:00:00Z', refNow)).toBe(
      Date.parse('2026-09-29T15:00:00Z')
    );
    expect(parseFlexibleDateToMs('September 29', refNow)).toBe(Date.UTC(2026, 8, 29, 12, 0, 0));
    // A month/day in the future relative to refNow belongs to the previous calendar year
    expect(parseFlexibleDateToMs('December 15', refNow)).toBe(Date.UTC(2025, 11, 15, 12, 0, 0));
    expect(parseFlexibleDateToMs('yesterday', refNow)).toBe(refNow - 24 * 3600 * 1000);
    expect(parseFlexibleDateToMs('3 hours ago', refNow)).toBe(refNow - 3 * 3600 * 1000);
  });

  it('compares on-disk file mtime against remote upload date across unset versions and silent hotfixes', () => {
    const oct01 = Date.UTC(2026, 9, 1, 12, 0, 0);
    const oct15 = Date.UTC(2026, 9, 15, 12, 0, 0);

    // 1. Unset installedVersion, but local file on disk (Oct 15) is newer than remote upload (Oct 1) -> up_to_date!
    const freshLocal = evaluateModUpdate({
      installedVersion: null,
      remoteVersion: '3.2.0',
      localMtimeMs: oct15,
      remoteUpdatedAt: '2026-10-01',
    });
    expect(freshLocal.status).toBe('up_to_date');
    expect(freshLocal.reason).toBe('up_to_date_date');

    // 2. Unset installedVersion, remote upload (Oct 15) is newer than local file (Oct 1) -> update_available!
    const staleLocal = evaluateModUpdate({
      installedVersion: null,
      remoteVersion: '3.2.0',
      localMtimeMs: oct01,
      remoteUpdatedAt: '2026-10-15',
    });
    expect(staleLocal.status).toBe('update_available');
    expect(staleLocal.reason).toBe('remote_file_newer');

    // 3. Same semver (3.2.0 == 3.2.0), but creator silently re-uploaded a hotfix 14 days after local file -> update_available!
    const silentHotfix = evaluateModUpdate({
      installedVersion: '3.2.0',
      remoteVersion: '3.2.0',
      localMtimeMs: oct01,
      remoteUpdatedAt: '2026-10-15',
    });
    expect(silentHotfix.status).toBe('update_available');
    expect(silentHotfix.reason).toBe('remote_file_newer');

    // 4. Same semver within 48h grace window -> up_to_date (no false positives from archive mtime)
    const withinGrace = evaluateModUpdate({
      installedVersion: '3.2.0',
      remoteVersion: '3.2.0',
      localMtimeMs: oct01,
      remoteUpdatedAt: '2026-10-02',
    });
    expect(withinGrace.status).toBe('up_to_date');
    expect(withinGrace.reason).toBe('up_to_date_version');
  });

  it('extracts multiple Patreon attachment files with dates and flags locked paywalled posts', () => {
    const multiPatreonHtml = `
      <html>
        <head>
          <meta property="og:title" content="Big Gameplay Pack | AwesomeCreator on Patreon" />
        </head>
        <body>
          <script id="__NEXT_DATA__" type="application/json">
            {
              "attachments": [
                {"file_name": "Creator_Core_v2.1.zip", "created_at": "2026-08-10T10:00:00Z"},
                {"file_name": "Creator_Addon_v1.4.zip", "created_at": "2026-09-12T10:00:00Z"}
              ]
            }
          </script>
          <a data-tag="post-attachment-link" href="https://www.patreon.com/file?h=1&i=3">Creator_Optional_Tuning.package</a>
        </body>
      </html>
    `;
    const meta = parsePatreonHtml(multiPatreonHtml, 'https://www.patreon.com/posts/big-pack-123');
    expect(meta.site).toBe('patreon');
    expect(meta.isPaywalled).toBe(false);
    expect(meta.remoteFiles?.map((f) => f.fileName)).toEqual([
      'Creator_Core_v2.1.zip',
      'Creator_Addon_v1.4.zip',
      'Creator_Optional_Tuning.package',
    ]);
    expect(meta.remoteFiles?.[0].updatedAt).toBe('2026-08-10T10:00:00Z');
    expect(meta.remoteFiles?.[1].updatedAt).toBe('2026-09-12T10:00:00Z');

    const lockedPatreonHtml = `
      <html>
        <head><meta property="og:title" content="Early Access Mod | SomeCreator on Patreon" /></head>
        <body>
          <script>{"current_user_can_view":false}</script>
          <div>Join to unlock this post</div>
        </body>
      </html>
    `;
    const lockedMeta = parsePatreonHtml(
      lockedPatreonHtml,
      'https://www.patreon.com/posts/early-access-999'
    );
    expect(lockedMeta.isPaywalled).toBe(true);
    expect(lockedMeta.remoteFiles).toBeUndefined();
  });

  it('caches scraped URL metadata for the session, supports forceRefresh, and deduplicates batch checks', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pv-v072-cache-'));
    tempDirs.push(tmpRoot);
    const modsDir = path.join(tmpRoot, 'Mods');
    fs.mkdirSync(path.join(modsDir, 'Pack'), { recursive: true });

    const fileCore = path.join(modsDir, 'Pack', 'Pack-Core.package');
    const fileSub = path.join(modsDir, 'Pack', 'Pack-Sub.package');
    fs.writeFileSync(fileCore, Buffer.from('core'));
    fs.writeFileSync(fileSub, Buffer.from('sub'));
    // Set older on-disk mtime (2026-05-01) so 2026-09-29 upload flags update even without installedVersion!
    const oldTime = new Date('2026-05-01T12:00:00Z');
    fs.utimesSync(fileCore, oldTime, oldTime);
    const freshTime = new Date('2026-10-20T12:00:00Z');
    fs.utimesSync(fileSub, freshTime, freshTime);

    const db = await AppDatabase.open(path.join(tmpRoot, 'vault.sqlite'));
    db.updateSettings({ modsDir });
    scanModsDirectory(db, modsDir);

    const llUrl = 'https://www.loverslab.com/files/file/77777-multi-pack/';
    let mainPageFetches = 0;
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('do=download')) {
        return new Response(
          `<div class="ipsDialog">
            <li class="ipsDataItem"><h4>Pack-Core.zip</h4><span>12 kB / September 29</span></li>
            <li class="ipsDataItem"><h4>Pack-Sub.zip</h4><span>8 kB / June 14</span></li>
          </div>`,
          { status: 200 }
        );
      }
      mainPageFetches += 1;
      return new Response(
        `<html><body><h1 class="ipsType_pageTitle">Multi Pack</h1></body></html>`,
        { status: 200 }
      );
    };

    // 1. First probe hits the network and populates session cache
    const first = await probeModSourceUrl(llUrl, '', mockFetch, mockFetch);
    expect(first.ok).toBe(true);
    expect(first.fromCache).toBeUndefined();
    expect(first.remoteFiles?.length).toBe(2);
    expect(mainPageFetches).toBe(1);

    // 2. Second probe & getCachedUrlProbe return cached entry with ZERO additional fetches
    const cachedImmediate = getCachedUrlProbe(llUrl);
    expect(cachedImmediate?.fromCache).toBe(true);
    expect(cachedImmediate?.remoteFiles?.length).toBe(2);

    const second = await probeModSourceUrl(llUrl, '', mockFetch, mockFetch);
    expect(second.fromCache).toBe(true);
    expect(mainPageFetches).toBe(1);

    // 3. forceRefresh = true bypasses cache and re-fetches
    const forced = await probeModSourceUrl(llUrl, '', mockFetch, mockFetch, true);
    expect(forced.fromCache).toBeUndefined();
    expect(mainPageFetches).toBe(2);

    // 4. Batch check across two tracked mods sharing the same URL only fetches the page ONCE
    //    and evaluates both purely via on-disk file date vs per-file upload date (installedVersion unset!)
    const coreMod = db.createTrackedMod({
      name: 'Pack Core',
      author: 'Author',
      installRelDir: 'Pack',
      ownershipMode: 'manifest',
      sourceSite: 'loverslab',
      sourceUrl: llUrl,
      sourceFilePattern: 'Pack-Core',
      installedVersion: null,
      fileIds: [db.listModFiles().find((f) => f.fileName === 'Pack-Core.package')!.id],
    });
    const subMod = db.createTrackedMod({
      name: 'Pack Sub',
      author: 'Author',
      installRelDir: 'Pack',
      ownershipMode: 'manifest',
      sourceSite: 'loverslab',
      sourceUrl: llUrl,
      sourceFilePattern: 'Pack-Sub',
      installedVersion: null,
      fileIds: [db.listModFiles().find((f) => f.fileName === 'Pack-Sub.package')!.id],
    });

    const batchCache = new Map<string, BrowserPageMetadata>();
    const fetchesBeforeBatch = mainPageFetches;
    const resCore = await checkTrackedModUpdate(db, coreMod.id, mockFetch, batchCache);
    const resSub = await checkTrackedModUpdate(db, subMod.id, mockFetch, batchCache);
    expect(mainPageFetches - fetchesBeforeBatch).toBe(1);
    expect(resCore.status).toBe('update_available'); // May 1 on disk vs Sep 29 uploaded
    expect(resSub.status).toBe('up_to_date'); // Oct 20 on disk vs Jun 14 uploaded

    // 5. cacheBrowserPageMetadata preserves cached remoteFiles when main page is inspected later
    cacheBrowserPageMetadata({
      url: llUrl,
      site: 'loverslab',
      title: 'Multi Pack',
      author: 'Author',
      version: '2.0',
      updatedAt: '2026-09-29',
      isAuthOrChallengePage: false,
    });
    expect(getCachedUrlProbe(llUrl)?.remoteFiles?.length).toBe(2);

    db.close();
  });
});
