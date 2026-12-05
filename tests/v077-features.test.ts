import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import AdmZip from 'adm-zip';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkTrackedModUpdate,
  clearSessionUrlCache,
  fetchSimFileShareMetadata,
  parseGenericHtml,
  parsePatreonHtml,
  probeModSourceUrl,
} from '../src/main/adapters';
import { BrowserAdBlocker } from '../src/main/adblocker';
import { AppDatabase } from '../src/main/db';
import { runHealthScan } from '../src/main/health';
import { detectInstalledSims4Packs } from '../src/main/packs';
import { scanModsDirectory } from '../src/main/scanner';
import {
  checkRequirementInstalled,
  deriveDownloadPatternStem,
} from '../src/shared/normalize';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeFakePyc(timestampSeed: number, bytecodePayload: string): Buffer {
  const header = Buffer.alloc(16, 0);
  header.writeUInt32LE(0x0a0d0d42, 0); // Python 3.7 magic
  header.writeUInt32LE(timestampSeed, 8); // compile timestamp (differs across builds)
  return Buffer.concat([header, Buffer.from(bytecodePayload, 'utf8')]);
}

afterEach(() => {
  clearSessionUrlCache();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('v0.7.7 — Patreon Ignore-Until-Subscribed, Mirrors, Pattern Stems, Dynamic Packs, SFS HEAD, Tumblr & Script Conflicts', () => {
  it('excludes ignored paywalled Patreon mods from updatesAvailable and auto-unignores them when unlocked', async () => {
    const tmpRoot = makeTempDir('pv-v077-ignore-');
    const modsDir = path.join(tmpRoot, 'Mods');
    fs.mkdirSync(path.join(modsDir, 'Creator'), { recursive: true });
    const pkgPath = path.join(modsDir, 'Creator', 'Addon.package');
    fs.writeFileSync(pkgPath, Buffer.from('OLD'));
    // Backdate file mtime so the remote post date counts as an update
    const oldTime = new Date('2025-01-01T12:00:00Z');
    fs.utimesSync(pkgPath, oldTime, oldTime);

    const db = await AppDatabase.open(path.join(tmpRoot, 'vault.sqlite'));
    db.updateSettings({ modsDir });
    scanModsDirectory(db, modsDir);

    const mod = db.createTrackedMod({
      name: 'Locked Patreon Addon',
      author: 'Creator',
      installRelDir: 'Creator',
      ownershipMode: 'manifest',
      sourceSite: 'patreon',
      sourceUrl: 'https://www.patreon.com/posts/locked-addon-99999',
      fileIds: db.listModFiles().map((f) => f.id),
    });

    const lockedHtml = `
      <html>
        <head><meta property="og:title" content="Locked Patreon Addon | Creator on Patreon" /></head>
        <body>
          <time datetime="2026-10-09T12:00:00Z">Oct 9, 2026</time>
          <button>Upgrade to unlock</button>
        </body>
      </html>
    `;
    const lockedFetch: typeof fetch = async () =>
      new Response(lockedHtml, { status: 200, headers: { 'content-type': 'text/html' } });

    await checkTrackedModUpdate(db, mod.id, lockedFetch);
    expect(db.getTrackedMod(mod.id)?.isPaywalled).toBe(true);
    expect(db.getTrackedMod(mod.id)?.updateStatus).toBe('update_available');

    // Before ignoring: counts toward updatesAvailable
    expect(scanModsDirectory(db, modsDir).stats.updatesAvailable).toBe(1);

    // Mark ignored while paywalled: excluded from updatesAvailable badge count
    db.updateTrackedMod(mod.id, { ignoreWhilePaywalled: true });
    expect(scanModsDirectory(db, modsDir).stats.updatesAvailable).toBe(0);

    // Once subscription unlocks the post, next check automatically clears ignoreWhilePaywalled!
    const unlockedHtml = `
      <html>
        <head><meta property="og:title" content="Locked Patreon Addon | Creator on Patreon" /></head>
        <body>
          <time datetime="2026-10-09T12:00:00Z">Oct 9, 2026</time>
          <a href="https://www.patreon.com/file?h=1&i=2">Creator_Addon_2026-10-09.zip</a>
        </body>
      </html>
    `;
    const unlockedFetch: typeof fetch = async () =>
      new Response(unlockedHtml, { status: 200, headers: { 'content-type': 'text/html' } });

    await checkTrackedModUpdate(db, mod.id, unlockedFetch);
    const updated = db.getTrackedMod(mod.id)!;
    expect(updated.isPaywalled).toBe(false);
    expect(updated.ignoreWhilePaywalled).toBe(false);
    expect(scanModsDirectory(db, modsDir).stats.updatesAvailable).toBe(1);
    db.close();
  });

  it('allows WeTransfer & MediaFire CDN downloads through AdBlocker while still surfacing unknown popups', () => {
    const blocker = new BrowserAdBlocker({ enabled: true });

    const weTransfer = blocker.evaluatePopup(
      'https://we.tl/t-AbCdEf1234',
      'https://www.patreon.com/posts/mega-download-123'
    );
    expect(weTransfer.action).toBe('allow');
    expect(weTransfer.reason).toBe('trusted_host');

    const mediaFireCdn = blocker.shouldBlockRequest({
      url: 'https://download2391.mediafire.com/xyz123/ModFile.package',
      sourceUrl: 'https://www.mediafire.com/file/xyz123/ModFile.package/file',
      resourceType: 'other',
    });
    expect(mediaFireCdn.block).toBe(false);

    const unknownPopup = blocker.evaluatePopup(
      'https://random-unknown-host.example/dl',
      'https://www.patreon.com/posts/123'
    );
    expect(unknownPopup.action).toBe('block_unknown');
    expect(blocker.getStatus().lastBlockedPopup?.host).toBe('random-unknown-host.example');
  });

  it('preserves trailing pack/volume numbers (_03) while stripping genuine versions and dates from filename patterns', () => {
    expect(deriveDownloadPatternStem('Creator_ArtPack_Set_03.package')).toBe(
      'Creator_ArtPack_Set_03'
    );
    expect(deriveDownloadPatternStem('HairBundle_01.zip')).toBe('HairBundle_01');
    expect(deriveDownloadPatternStem('AWE-Core 1.2.1.zip')).toBe('AWE-Core');
    expect(deriveDownloadPatternStem('ModName_v185k.zip')).toBe('ModName');
    expect(deriveDownloadPatternStem('ModName_2026-07-04.zip')).toBe('ModName');
  });

  it('self-discovers future EA packs and 3-digit Kits from installerdata.xml and persists them in SQLite', async () => {
    const fakeInstall = makeTempDir('pv-v077-kits-');
    fs.mkdirSync(path.join(fakeInstall, 'EP21', '__Installer'), { recursive: true });
    fs.writeFileSync(
      path.join(fakeInstall, 'EP21', '__Installer', 'installerdata.xml'),
      '<DiPManifest><gameTitles><gameTitle locale="en_US">The Sims&#8482; 4 Future World</gameTitle></gameTitles></DiPManifest>'
    );
    fs.mkdirSync(path.join(fakeInstall, 'SP102', '__Installer'), { recursive: true });
    fs.writeFileSync(
      path.join(fakeInstall, 'SP102', '__Installer', 'installerdata.xml'),
      '<DiPManifest><gameTitles><gameTitle locale="en_US">The Sims 4 Cozy Study Kit</gameTitle></gameTitles></DiPManifest>'
    );

    const res = detectInstalledSims4Packs(fakeInstall);
    expect(res.detectedPackCodes).toEqual(['EP21', 'SP102']);
    expect(res.discoveredPacks).toEqual([
      { code: 'EP21', name: 'Future World' },
      { code: 'SP102', name: 'Cozy Study Kit' },
    ]);

    const kitCheck = checkRequirementInstalled(
      { name: 'Cozy Study Kit' },
      [],
      [],
      res.detectedPackCodes,
      res.discoveredPacks
    );
    expect(kitCheck.installed).toBe(true);
    expect(kitCheck.kind).toBe('pack');
    expect(kitCheck.packCode).toBe('SP102');

    const dbPath = path.join(makeTempDir('pv-v077-packs-db-'), 'vault.sqlite');
    let db = await AppDatabase.open(dbPath);
    db.updateSettings({
      discoveredPacks: res.discoveredPacks,
      autoDetectPacksOnLaunch: false,
    });
    db.close();

    db = await AppDatabase.open(dbPath);
    const loaded = db.getSettings();
    expect(loaded.discoveredPacks).toEqual(res.discoveredPacks);
    expect(loaded.autoDetectPacksOnLaunch).toBe(false);
    db.close();
  });

  it('reads Sim File Share direct-link metadata via zero-body HEAD and parses Tumblr SSR JSON dates', async () => {
    const sfsHeadFetch: typeof fetch = async (_url, init) => {
      if (init?.method === 'HEAD') {
        return new Response(null, {
          status: 200,
          headers: {
            'content-type': 'application/octet-stream',
            'content-disposition': 'attachment; filename="Creator_CameraTweaks.package"',
            'last-modified': 'Fri, 01 Sep 2023 11:59:00 GMT',
          },
        });
      }
      return new Response('should-not-download-body', { status: 500 });
    };

    const sfsMeta = await fetchSimFileShareMetadata(
      'https://simfileshare.net/download/4140313/',
      sfsHeadFetch
    );
    expect(sfsMeta?.site).toBe('simfileshare');
    expect(sfsMeta?.title).toBe('Creator CameraTweaks');
    expect(sfsMeta?.version).toBe('2023-09-01');
    expect(sfsMeta?.remoteFiles?.[0]?.fileName).toBe('Creator_CameraTweaks.package');

    const sfsProbe = await probeModSourceUrl(
      'https://simfileshare.net/download/4140313/',
      '',
      sfsHeadFetch,
      sfsHeadFetch,
      true
    );
    expect(sfsProbe.ok).toBe(true);
    expect(sfsProbe.version).toBe('2023-09-01');

    // Tumblr SSR JSON date & author extraction
    const tumblrHtml = `
      <html>
        <head><title>Adjusted Camera Settings | Tumblr</title></head>
        <body>
          <script id="___INITIAL_STATE___">
            {"post":{"date":"2023-09-01 11:59:00 GMT","content":[{"type":"text","text":"Last updated: Oct 14, 2025"}]}}
          </script>
        </body>
      </html>
    `;
    const tumblrMeta = parseGenericHtml(
      tumblrHtml,
      'https://www.tumblr.com/creatorblog/727261103465349120/adjusted-camera-settings'
    );
    expect(tumblrMeta.author).toBe('creatorblog');
    expect(tumblrMeta.updatedAt).toBe('2025-10-14');
    expect(tumblrMeta.version).toBe('2025-10-14');
  });

  it('skips Install Instructions prose filenames and truncated suffixes (Official.zip) when structured Patreon attachments exist', () => {
    const patreonHtml = `
      <html>
        <head><meta property="og:title" content="More Rentals v1.5 | CreatorX on Patreon" /></head>
        <body>
          <script>{"file_name":"CreatorX's More Rentals v1.5 Official.zip","created_at":"2026-05-24T12:00:00Z"}</script>
          <p>Install Instructions:</p>
          <p>1. Open the zip file below and drag the CreatorX-MoreRentals.package to your Mods folder.</p>
          <a href="https://www.patreon.com/file?h=123&i=456">CreatorX's More Rentals v1.5 Official.zip</a>
        </body>
      </html>
    `;
    const parsed = parsePatreonHtml(
      patreonHtml,
      'https://www.patreon.com/CreatorX/posts/more-rentals-12345'
    );
    expect(parsed.remoteFiles?.map((f) => f.fileName)).toEqual([
      "CreatorX's More Rentals v1.5 Official.zip",
    ]);
  });

  it('detects colliding Python modules across active .ts4script variants while ignoring identical shared helpers', async () => {
    const tmpRoot = makeTempDir('pv-v077-script-conflicts-');
    const modsDir = path.join(tmpRoot, 'Mods');
    const authorDir = path.join(modsDir, 'CreatorScripts');
    fs.mkdirSync(authorDir, { recursive: true });

    const zipA = new AdmZip();
    zipA.addFile('creator_lifetimeskills.pyc', makeFakePyc(1000, 'BYTECODE_WITH_PERK'));
    zipA.addFile('injector.pyc', makeFakePyc(1111, 'SHARED_INJECTOR_BODY'));
    zipA.writeZip(path.join(authorDir, 'Creator-LifetimeSkills.ts4script'));

    const zipB = new AdmZip();
    zipB.addFile('creator_lifetimeskills.pyc', makeFakePyc(2000, 'BYTECODE_NO_PERK'));
    zipB.addFile('injector.pyc', makeFakePyc(9999, 'SHARED_INJECTOR_BODY'));
    zipB.writeZip(path.join(authorDir, 'Creator-LifetimeSkills-NoPerk.ts4script'));

    const db = await AppDatabase.open(path.join(tmpRoot, 'vault.sqlite'));
    db.updateSettings({ modsDir });
    const report = runHealthScan(db, modsDir);

    const modOverride = report.conflictGroups.find(
      (g) => g.resourceKey === 'SCRIPT:creator_lifetimeskills'
    );
    expect(modOverride).toBeDefined();
    expect(modOverride?.conflictKind).toBe('override');
    expect(modOverride?.sameFolder).toBe(true);
    expect(modOverride?.typeHex).toBe('SCRIPT');
    expect(modOverride?.files.length).toBe(2);

    const sharedHelper = report.conflictGroups.find((g) => g.resourceKey === 'SCRIPT:injector');
    expect(sharedHelper).toBeDefined();
    expect(sharedHelper?.conflictKind).toBe('identical_shared');
    db.close();
  });

  it('builds a self-contained scan-worker.cjs that runs scan and .ts4script health checks with zero node_modules', async () => {
    const repoRoot = path.resolve(__dirname, '..');
    execFileSync(process.execPath, [path.join(repoRoot, 'scripts', 'build-electron.mjs')], {
      cwd: repoRoot,
      stdio: 'pipe',
    });

    const tmpRoot = makeTempDir('pv-v078-isolated-worker-');
    const isolatedDir = path.join(tmpRoot, 'app.asar.unpacked', 'dist-electron');
    fs.mkdirSync(isolatedDir, { recursive: true });
    const isolatedWorkerPath = path.join(isolatedDir, 'scan-worker.cjs');
    fs.copyFileSync(
      path.join(repoRoot, 'dist-electron', 'scan-worker.cjs'),
      isolatedWorkerPath
    );

    const modsDir = path.join(tmpRoot, 'Mods');
    const authorDir = path.join(modsDir, 'CreatorScripts');
    fs.mkdirSync(authorDir, { recursive: true });

    const zipA = new AdmZip();
    zipA.addFile('creator_mod.pyc', makeFakePyc(100, 'VARIANT_A'));
    zipA.writeZip(path.join(authorDir, 'Creator-Mod.ts4script'));

    const zipB = new AdmZip();
    zipB.addFile('creator_mod.pyc', makeFakePyc(200, 'VARIANT_B'));
    zipB.writeZip(path.join(authorDir, 'Creator-Mod-Alt.ts4script'));

    const runIsolated = <T,>(payload: unknown): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        const worker = new Worker(isolatedWorkerPath);
        worker.on('message', (msg: { kind: string; data?: T; error?: string }) => {
          if (msg.kind === 'result') {
            void worker.terminate();
            resolve(msg.data as T);
          } else if (msg.kind === 'error') {
            void worker.terminate();
            reject(new Error(msg.error));
          }
        });
        worker.on('error', (err) => {
          void worker.terminate();
          reject(err);
        });
        worker.postMessage(payload);
      });

    const scanOut = await runIsolated<{
      discovered: Array<{ relPath: string; fileType: string; sizeBytes: number; mtimeMs: number; depth: number; depthExceeded: boolean; folderRelPath: string; fileName: string; canonicalName: string; activeRelPath: string; isDisabled: boolean; detectedCategory: string }>;
    }>({
      type: 'scan',
      modsDir,
      existingMeta: [],
    });
    expect(scanOut.discovered).toHaveLength(2);

    const healthOut = await runIsolated<{
      conflictGroups: Array<{ resourceKey: string; conflictKind: string; typeHex: string }>;
    }>({
      type: 'health',
      modsDir,
      maxScriptDepth: 1,
      maxPackageDepth: 5,
      files: scanOut.discovered.map((d, idx) => ({
        id: idx + 1,
        relPath: d.relPath,
        activeRelPath: d.activeRelPath,
        fileName: d.fileName,
        canonicalName: d.canonicalName,
        folderRelPath: d.folderRelPath,
        fileType: d.fileType,
        isDisabled: d.isDisabled,
        sizeBytes: d.sizeBytes,
        mtimeMs: d.mtimeMs,
        depth: d.depth,
        depthExceeded: d.depthExceeded,
        category: d.detectedCategory,
        categoryOverridden: false,
        sha256: null,
        cfFingerprint: null,
        trackedModId: null,
        trackedModName: null,
      })),
    });

    const conflict = healthOut.conflictGroups.find((g) => g.resourceKey === 'SCRIPT:creator_mod');
    expect(conflict).toBeDefined();
    expect(conflict?.conflictKind).toBe('override');
    expect(conflict?.typeHex).toBe('SCRIPT');
  });
});
