import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AppDatabase } from '../src/main/db';
import {
  calculateCurseForgeFingerprintBuffer,
  calculateCurseForgeFingerprintFile,
} from '../src/main/curseforge-hash';
import {
  applyCurseForgeMatches,
  buildCurseForgeWebDownloadUrl,
  downloadCurseForgeByProtocolIds,
  downloadCurseForgeLatestUpdate,
  matchInstalledModsOnCurseForge,
  parseCurseForgeInstallUrl,
  searchCurseForgeMods,
  testCurseForgeApiConnection,
} from '../src/main/curseforge-matcher';
import {
  BROWSER_PAGE_INSPECT_SCRIPT,
  extractCurseForgeSlug,
  parsePatreonHtml,
  probeModSourceUrl,
} from '../src/main/adapters';
import { generateSandboxEnvironment } from '../src/main/sandbox';
import { scanModsDirectory } from '../src/main/scanner';
import { UpdateEngine } from '../src/main/updater';

describe('Vault Isolation & CurseForge MurmurHash2 Auto-Matcher', () => {
  let tmpRoot: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'plumbob-vault-cf-'));
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('isolates tracked mods, files, and category overrides cleanly between Sandbox and Live Mods folders', async () => {
    const db = await AppDatabase.open(path.join(tmpRoot, 'vault.sqlite'));
    try {
      // 1. Create Sandbox vault (seeds 3 tracked mods)
      const sb = generateSandboxEnvironment(path.join(tmpRoot, 'sandbox'), db);
      expect(db.listTrackedMods().length).toBe(3);

      const sandboxHair = db.getModFileByRelPath('Noir/Hair/Noir_WavyHair_01.package')!;
      db.setFilesCategoryOverride([sandboxHair.id], 'overrides');

      // 2. Switch to a separate Live Mods folder
      const liveModsDir = path.join(tmpRoot, 'LiveMods');
      fs.mkdirSync(path.join(liveModsDir, 'Basemental'), { recursive: true });
      fs.writeFileSync(path.join(liveModsDir, 'Basemental', 'Drugs.package'), Buffer.from('DRUGS'));

      db.updateSettings({ modsDir: liveModsDir, sandboxMode: false });
      const liveScan = scanModsDirectory(db, liveModsDir);

      // Sandbox tracked mods MUST NOT leak into the live Mods folder!
      expect(liveScan.trackedMods.length).toBe(0);
      expect(liveScan.files.length).toBe(1);

      const liveMod = db.createTrackedMod({
        name: 'Basemental Drugs',
        author: 'Basemental',
        installRelDir: 'Basemental',
        ownershipMode: 'folder',
        sourceSite: 'generic',
        sourceUrl: 'https://basementalcc.com/',
        installedVersion: '7.17',
      });
      expect(db.listTrackedMods().map((m) => m.name)).toEqual(['Basemental Drugs']);

      // 3. Switch back to Sandbox -> all 3 sandbox mods & category overrides are still intact!
      db.updateSettings({ modsDir: sb.modsDir, sandboxMode: true });
      const backToSb = scanModsDirectory(db, sb.modsDir);
      expect(backToSb.trackedMods.length).toBe(3);
      expect(
        db.getModFileByRelPath('Noir/Hair/Noir_WavyHair_01.package')?.category
      ).toBe('overrides');

      // 4. Switch back to Live -> Basemental Drugs is still intact!
      db.updateSettings({ modsDir: liveModsDir, sandboxMode: false });
      expect(db.listTrackedMods().map((m) => m.id)).toEqual([liveMod.id]);
    } finally {
      db.close();
    }
  });

  it('computes identical CurseForge MurmurHash2 fingerprints via streaming file reader and ignores whitespace bytes', () => {
    // 160KB buffer spanning multiple 64KB chunks with whitespace bytes at boundaries
    const rawParts: Buffer[] = [];
    for (let i = 0; i < 4000; i++) {
      rawParts.push(Buffer.from(`Chunk_${i}_Sims4_ModData_XYZ`, 'utf8'));
    }
    const cleanBuf = Buffer.concat(rawParts);
    const withWhitespace = Buffer.concat([
      Buffer.from(' \t\r\n'),
      cleanBuf.subarray(0, 65534),
      Buffer.from('  \n\t '),
      cleanBuf.subarray(65534),
      Buffer.from('\r\n '),
    ]);

    const cleanFile = path.join(tmpRoot, 'clean.package');
    const wsFile = path.join(tmpRoot, 'whitespace.package');
    fs.writeFileSync(cleanFile, cleanBuf);
    fs.writeFileSync(wsFile, withWhitespace);

    const bufHash = calculateCurseForgeFingerprintBuffer(cleanBuf);
    const wsBufHash = calculateCurseForgeFingerprintBuffer(withWhitespace);
    const fileHash = calculateCurseForgeFingerprintFile(cleanFile);
    const wsFileHash = calculateCurseForgeFingerprintFile(wsFile);

    expect(bufHash).toBeGreaterThan(0);
    expect(wsBufHash).toBe(bufHash);
    expect(fileHash).toBe(bufHash);
    expect(wsFileHash).toBe(bufHash);
  });

  it('matches both standalone exact files and multi-file zip modules against CurseForge API and caches fingerprints', async () => {
    const modsDir = path.join(tmpRoot, 'Mods');
    fs.mkdirSync(path.join(modsDir, 'LittleMsSam'), { recursive: true });
    fs.mkdirSync(path.join(modsDir, 'MCCC'), { recursive: true });

    const lmsBuf = Buffer.from('LMS_BETTER_BUTLER_V2_4_BINARY_PAYLOAD');
    const lmsOtherBuf = Buffer.from('LMS_UNRELATED_SIBLING_MOD');
    const mcccScriptBuf = Buffer.from('MCCC_MAIN_SCRIPT_V2026_1');
    const mcccPkgBuf = Buffer.from('MCCC_MAIN_PACKAGE_V2026_1');

    fs.writeFileSync(path.join(modsDir, 'LittleMsSam', 'LMS_BetterButler.package'), lmsBuf);
    fs.writeFileSync(path.join(modsDir, 'LittleMsSam', 'LMS_OtherMod.package'), lmsOtherBuf);
    fs.writeFileSync(path.join(modsDir, 'MCCC', 'mc_cmd_center.ts4script'), mcccScriptBuf);
    fs.writeFileSync(path.join(modsDir, 'MCCC', 'mc_cmd_center.package'), mcccPkgBuf);

    const fpLms = calculateCurseForgeFingerprintBuffer(lmsBuf);
    const fpMcccScript = calculateCurseForgeFingerprintBuffer(mcccScriptBuf);
    const fpMcccPkg = calculateCurseForgeFingerprintBuffer(mcccPkgBuf);

    const db = await AppDatabase.open(path.join(tmpRoot, 'cf.sqlite'));
    try {
      db.updateSettings({ modsDir, sandboxMode: false, curseforgeApiKey: 'test-key-123' });
      scanModsDirectory(db, modsDir);

      const mockFetch = (async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('/v1/fingerprints/78062')) {
          return new Response(
            JSON.stringify({
              data: {
                exactMatches: [
                  {
                    id: 710001,
                    file: {
                      id: 5001,
                      modId: 710001,
                      displayName: 'Better Butler v2.4',
                      fileName: 'LMS_BetterButler.package',
                      fileDate: '2026-10-01T00:00:00Z',
                      fileFingerprint: fpLms,
                    },
                    latestFiles: [
                      {
                        id: 5099,
                        modId: 710001,
                        displayName: 'Better Butler v2.6',
                        fileName: 'LMS_BetterButler_v2.6.package',
                        fileDate: '2026-11-20T00:00:00Z',
                        downloadUrl: 'https://edge.forgecdn.net/files/5099/LMS_BetterButler.package',
                      },
                    ],
                  },
                ],
                partialMatches: [
                  {
                    id: 720002,
                    file: {
                      id: 6001,
                      modId: 720002,
                      displayName: 'MC Command Center 2026.1.0',
                      fileName: 'MCCC_2026_1_0.zip',
                      fileDate: '2026-11-15T00:00:00Z',
                      modules: [
                        { name: 'mc_cmd_center.ts4script', fingerprint: fpMcccScript },
                        { name: 'mc_cmd_center.package', fingerprint: fpMcccPkg },
                      ],
                    },
                    latestFiles: [
                      {
                        id: 6001,
                        modId: 720002,
                        displayName: 'MC Command Center 2026.1.0',
                        fileName: 'MCCC_2026_1_0.zip',
                        fileDate: '2026-11-15T00:00:00Z',
                      },
                    ],
                  },
                ],
                partialMatchFingerprints: {
                  '720002': [fpMcccScript, fpMcccPkg],
                },
              },
            }),
            { status: 200 }
          );
        }

        if (url.includes('/v1/mods')) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: 710001,
                  name: 'Better Butler',
                  slug: 'better-butler',
                  authors: [{ name: 'LittleMsSam' }],
                  links: { websiteUrl: 'https://www.curseforge.com/sims4/mods/better-butler' },
                },
                {
                  id: 720002,
                  name: 'MC Command Center',
                  slug: 'mc-command-center',
                  authors: [{ name: 'Deaderpool' }],
                  links: { websiteUrl: 'https://www.curseforge.com/sims4/mods/mc-command-center' },
                },
              ],
            }),
            { status: 200 }
          );
        }

        return new Response('Not found', { status: 404 });
      }) as typeof fetch;

      // First scan computes all 4 fingerprints and finds both CurseForge mods
      const res1 = await matchInstalledModsOnCurseForge(
        db,
        modsDir,
        'test-key-123',
        undefined,
        mockFetch
      );
      expect(res1.scannedFiles).toBe(4);
      expect(res1.fingerprintedNow).toBe(4);
      expect(res1.matches.length).toBe(2);
      expect(res1.unmatchedCount).toBe(1); // LMS_OtherMod.package

      const butler = res1.matches.find((m) => m.cfModId === 710001)!;
      expect(butler.hasUpdate).toBe(true);
      expect(butler.installedVersion).toBe('v2.4');
      expect(butler.remoteVersion).toBe('v2.6');
      // Shared folder with LMS_OtherMod -> automatically uses safe manifest mode!
      expect(butler.ownershipMode).toBe('manifest');

      const mccc = res1.matches.find((m) => m.cfModId === 720002)!;
      expect(mccc.hasUpdate).toBe(false);
      expect(mccc.matchedFiles.length).toBe(2);
      // Owns all files in MCCC/ -> dedicated folder mode!
      expect(mccc.ownershipMode).toBe('folder');

      // Apply matches to tracked_mods
      const tracked = applyCurseForgeMatches(db, res1.matches);
      expect(tracked.length).toBe(2);
      expect(db.listTrackedMods().length).toBe(2);

      // Second scan reuses cached SQLite fingerprints (0 re-hashed) and marks both alreadyTracked!
      const res2 = await matchInstalledModsOnCurseForge(
        db,
        modsDir,
        'test-key-123',
        undefined,
        mockFetch
      );
      expect(res2.fingerprintedNow).toBe(0);
      expect(res2.matches.every((m) => m.alreadyTrackedModId !== null)).toBe(true);
    } finally {
      db.close();
    }
  });

  it('downloads CurseForge latest updates directly via API and preserves .packageOFF state on preview', async () => {
    const modsDir = path.join(tmpRoot, 'Mods');
    const downloadsDir = path.join(tmpRoot, 'Downloads');
    fs.mkdirSync(path.join(modsDir, 'LittleMsSam'), { recursive: true });
    // User intentionally disabled this optional mod on disk (.packageOFF)
    fs.writeFileSync(
      path.join(modsDir, 'LittleMsSam', 'LMS_BetterButler.packageOFF'),
      Buffer.from('OLD_BUTLER_V2_4')
    );

    const db = await AppDatabase.open(path.join(tmpRoot, 'cf-direct.sqlite'));
    try {
      db.updateSettings({ modsDir, sandboxMode: false, curseforgeApiKey: 'valid-key' });
      scanModsDirectory(db, modsDir);
      const localFile = db.getModFileByRelPath('LittleMsSam/LMS_BetterButler.packageOFF')!;

      const tracked = db.createTrackedMod({
        name: 'Better Butler',
        author: 'LittleMsSam',
        installRelDir: 'LittleMsSam',
        ownershipMode: 'manifest',
        sourceSite: 'curseforge',
        sourceUrl: 'https://www.curseforge.com/sims4/mods/better-butler',
        installedVersion: 'v2.4',
        fileIds: [localFile.id],
      });
      db.updateTrackedMod(tracked.id, {
        sourceExternalId: '710001',
        remoteVersion: 'v2.6',
        updateStatus: 'update_available',
      });

      const updatedPayload = Buffer.from('NEW_BUTLER_V2_6_BINARY');
      const mockFetch = (async (input: string | URL | Request) => {
        const url = String(input);
        if (url === 'https://api.curseforge.com/v1/mods/710001') {
          return new Response(
            JSON.stringify({
              data: {
                id: 710001,
                name: 'Better Butler',
                slug: 'better-butler',
                links: { websiteUrl: 'https://www.curseforge.com/sims4/mods/better-butler' },
                latestFiles: [
                  {
                    id: 5099,
                    modId: 710001,
                    displayName: 'Better Butler v2.6',
                    fileName: 'LMS_BetterButler.package',
                    fileDate: '2026-11-25T00:00:00Z',
                    downloadUrl: 'https://edge.forgecdn.net/files/5099/LMS_BetterButler.package',
                  },
                ],
              },
            }),
            { status: 200 }
          );
        }
        if (url === 'https://edge.forgecdn.net/files/5099/LMS_BetterButler.package') {
          return new Response(updatedPayload, { status: 200 });
        }
        return new Response('Not found', { status: 404 });
      }) as typeof fetch;

      const dl = await downloadCurseForgeLatestUpdate(
        db,
        tracked.id,
        downloadsDir,
        'valid-key',
        mockFetch
      );

      expect(dl.status).toBe('downloaded');
      expect(dl.fileName).toBe('LMS_BetterButler.package');
      expect(dl.version).toBe('v2.6');
      expect(dl.savePath).toBeTruthy();
      // Preserves clean original filename inside an isolated UUID subfolder (no timestamp prefix)
      expect(path.basename(dl.savePath!)).toBe('LMS_BetterButler.package');
      expect(fs.readFileSync(dl.savePath!)).toEqual(updatedPayload);

      // Verify seamless staging through UpdateEngine preserves the .packageOFF disabled state!
      const engine = new UpdateEngine(db);
      const preview = await engine.preparePreview(modsDir, dl.savePath!, tracked.id);
      expect(preview.items.length).toBe(1);
      expect(preview.items[0].action).toBe('keep_disabled');
      expect(preview.items[0].willBeDisabled).toBe(true);
      expect(preview.items[0].finalRelPath).toBe('LittleMsSam/LMS_BetterButler.packageOFF');
      engine.discardPreview(preview.previewId);
    } finally {
      db.close();
    }
  });

  it('returns author_opt_out gracefully when a CurseForge creator blocks 3rd-party API downloads', async () => {
    const modsDir = path.join(tmpRoot, 'ModsOptOut');
    fs.mkdirSync(modsDir, { recursive: true });

    const db = await AppDatabase.open(path.join(tmpRoot, 'cf-optout.sqlite'));
    try {
      db.updateSettings({ modsDir, sandboxMode: false, curseforgeApiKey: 'valid-key' });
      const tracked = db.createTrackedMod({
        name: 'Opted-Out Mod',
        author: 'SomeCreator',
        installRelDir: 'SomeCreator',
        ownershipMode: 'folder',
        sourceSite: 'curseforge',
        sourceUrl: 'https://www.curseforge.com/sims4/mods/opted-out-mod',
        installedVersion: 'v1.0',
      });
      db.updateTrackedMod(tracked.id, { sourceExternalId: '999888' });

      const mockFetch = (async (input: string | URL | Request) => {
        const url = String(input);
        if (url === 'https://api.curseforge.com/v1/mods/999888') {
          return new Response(
            JSON.stringify({
              data: {
                id: 999888,
                name: 'Opted-Out Mod',
                slug: 'opted-out-mod',
                links: { websiteUrl: 'https://www.curseforge.com/sims4/mods/opted-out-mod' },
                latestFiles: [
                  {
                    id: 777,
                    modId: 999888,
                    displayName: 'Opted-Out Mod v1.1',
                    fileName: 'OptedOut_v1.1.zip',
                    fileDate: '2026-11-26T00:00:00Z',
                    downloadUrl: null,
                  },
                ],
              },
            }),
            { status: 200 }
          );
        }
        if (url === 'https://api.curseforge.com/v1/mods/999888/files/777/download-url') {
          return new Response(JSON.stringify({ data: null }), { status: 403 });
        }
        return new Response('Not found', { status: 404 });
      }) as typeof fetch;

      const dl = await downloadCurseForgeLatestUpdate(
        db,
        tracked.id,
        path.join(tmpRoot, 'Downloads'),
        'valid-key',
        mockFetch
      );

      expect(dl.status).toBe('author_opt_out');
      expect(dl.websiteUrl).toBe('https://www.curseforge.com/sims4/mods/opted-out-mod');
      expect(dl.savePath).toBeUndefined();
      // Persists opt_out status onto tracked_mods so UI badges it as Browser Only
      expect(db.getTrackedMod(tracked.id)?.directDownloadStatus).toBe('opt_out');
    } finally {
      db.close();
    }
  });

  it('tests CurseForge API key validity and batch-refreshes Direct API vs Creator Opt-Out status', async () => {
    const modsDir = path.join(tmpRoot, 'ModsApiTest');
    fs.mkdirSync(modsDir, { recursive: true });

    const db = await AppDatabase.open(path.join(tmpRoot, 'cf-apitest.sqlite'));
    try {
      db.updateSettings({ modsDir, sandboxMode: false, curseforgeApiKey: 'good-key' });
      const allowedMod = db.createTrackedMod({
        name: 'Direct Enabled Mod',
        author: 'CreatorA',
        installRelDir: 'CreatorA',
        ownershipMode: 'folder',
        sourceSite: 'curseforge',
        sourceUrl: 'https://www.curseforge.com/sims4/mods/direct-enabled',
      });
      db.updateTrackedMod(allowedMod.id, { sourceExternalId: '1001' });

      const optOutMod = db.createTrackedMod({
        name: 'Blocked Distribution Mod',
        author: 'CreatorB',
        installRelDir: 'CreatorB',
        ownershipMode: 'folder',
        sourceSite: 'curseforge',
        sourceUrl: 'https://www.curseforge.com/sims4/create-a-sim/blocked-hair',
      });
      db.updateTrackedMod(optOutMod.id, { sourceExternalId: '1002' });

      // Verify slug extraction works across Sims 4 CurseForge categories (not just /mods/)
      expect(extractCurseForgeSlug('https://www.curseforge.com/sims4/mods/mc-command-center')).toBe(
        'mc-command-center'
      );
      expect(
        extractCurseForgeSlug('https://www.curseforge.com/sims4/create-a-sim/my-wavy-hair/files')
      ).toBe('my-wavy-hair');
      expect(extractCurseForgeSlug('https://www.curseforge.com/sims4/build-buy/cozy-sofa')).toBe(
        'cozy-sofa'
      );

      // 1. Invalid key returns ok: false with HTTP 403
      const badFetch = (async () => new Response('Forbidden', { status: 403 })) as typeof fetch;
      const badRes = await testCurseForgeApiConnection(db, 'wrong-key', badFetch);
      expect(badRes.ok).toBe(false);
      expect(badRes.statusCode).toBe(403);

      // 2. Valid key verifies game 78062 and classifies tracked mods
      const goodFetch = (async (input: string | URL | Request) => {
        const url = String(input);
        if (url === 'https://api.curseforge.com/v1/games/78062') {
          return new Response(JSON.stringify({ data: { id: 78062, name: 'The Sims 4' } }), {
            status: 200,
          });
        }
        if (url === 'https://api.curseforge.com/v1/mods') {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: 1001,
                  name: 'Direct Enabled Mod',
                  slug: 'direct-enabled',
                  allowModDistribution: true,
                  latestFiles: [
                    {
                      id: 1,
                      modId: 1001,
                      fileDate: '2026-11-20T00:00:00Z',
                      downloadUrl: 'https://edge.forgecdn.net/files/1001/mod.zip',
                    },
                  ],
                },
                {
                  id: 1002,
                  name: 'Blocked Distribution Mod',
                  slug: 'blocked-hair',
                  allowModDistribution: false,
                  latestFiles: [
                    {
                      id: 2,
                      modId: 1002,
                      fileDate: '2026-11-20T00:00:00Z',
                      downloadUrl: null,
                    },
                  ],
                },
              ],
            }),
            { status: 200 }
          );
        }
        return new Response('Not found', { status: 404 });
      }) as typeof fetch;

      const goodRes = await testCurseForgeApiConnection(db, 'good-key', goodFetch);
      expect(goodRes.ok).toBe(true);
      expect(goodRes.gameName).toBe('The Sims 4');
      expect(goodRes.trackedChecked).toBe(2);
      expect(goodRes.directAllowedCount).toBe(1);
      expect(goodRes.optOutCount).toBe(1);
      expect(goodRes.sampleDirectAllowedNames).toEqual(['Direct Enabled Mod']);

      expect(db.getTrackedMod(allowedMod.id)?.directDownloadStatus).toBe('allowed');
      expect(db.getTrackedMod(optOutMod.id)?.directDownloadStatus).toBe('opt_out');
    } finally {
      db.close();
    }
  });

  it('unlinks wrong matches safely without rescan re-attaching and reassigns files across mods', async () => {
    const modsDir = path.join(tmpRoot, 'ModsFixMatch');
    fs.mkdirSync(path.join(modsDir, 'SharedCreator'), { recursive: true });
    fs.writeFileSync(
      path.join(modsDir, 'SharedCreator', 'ModA_Core.package'),
      Buffer.from('MOD_A_CORE')
    );
    fs.writeFileSync(
      path.join(modsDir, 'SharedCreator', 'ModB_WronglyGrouped.packageOFF'),
      Buffer.from('MOD_B_FILE')
    );

    const db = await AppDatabase.open(path.join(tmpRoot, 'fix-match.sqlite'));
    try {
      db.updateSettings({ modsDir, sandboxMode: false });
      scanModsDirectory(db, modsDir);

      // Initially matched as a folder-owned mod that accidentally grabbed both files
      const modA = db.createTrackedMod({
        name: 'Mod A',
        author: 'SharedCreator',
        installRelDir: 'SharedCreator',
        ownershipMode: 'folder',
        sourceSite: 'curseforge',
        sourceUrl: 'https://www.curseforge.com/sims4/mods/mod-a',
      });
      expect(modA.filesCount).toBe(2);

      const wrongFile = db.getModFileByRelPath('SharedCreator/ModB_WronglyGrouped.packageOFF')!;
      expect(wrongFile.trackedModId).toBe(modA.id);

      // 1. Unlink the wrongly matched file -> modA automatically switches to manifest mode!
      const unlinkedCount = db.unassignFilesFromTrackedMod([wrongFile.id]);
      expect(unlinkedCount).toBe(1);
      expect(db.getModFile(wrongFile.id)?.trackedModId).toBeNull();
      expect(db.getTrackedMod(modA.id)?.ownershipMode).toBe('manifest');
      expect(db.getTrackedMod(modA.id)?.filesCount).toBe(1);

      // 2. Rescan Mods/ -> unlinked file MUST remain untracked (not re-grabbed!)
      scanModsDirectory(db, modsDir);
      expect(db.getModFile(wrongFile.id)?.trackedModId).toBeNull();
      expect(db.getTrackedMod(modA.id)?.filesCount).toBe(1);

      // 3. Assign the unlinked file to a LoversLab / wicked.cc match instead
      const modB = db.createTrackedMod({
        name: 'Mod B (LoversLab)',
        author: 'OtherAuthor',
        installRelDir: 'SharedCreator',
        ownershipMode: 'manifest',
        sourceSite: 'loverslab',
        sourceUrl: 'https://www.loverslab.com/files/file/99999-mod-b/',
        fileIds: [wrongFile.id],
      });
      expect(modB.filesCount).toBe(1);
      expect(modB.disabledFilesCount).toBe(1);
      expect(modB.isDisabled).toBe(true);

      // 4. Reassign Mod A's core file directly to Mod B via attachFilesToTrackedMod
      const modACore = db.getModFileByRelPath('SharedCreator/ModA_Core.package')!;
      const updatedB = db.attachFilesToTrackedMod(modB.id, [modACore.id]);
      expect(updatedB.filesCount).toBe(2);
      expect(updatedB.isDisabled).toBe(false); // 1 enabled, 1 disabled
      expect(db.getTrackedMod(modA.id)?.filesCount).toBe(0);
    } finally {
      db.close();
    }
  });

  it('searches CurseForge mods and probes multi-site URLs (CurseForge, GitHub, wicked.cc, LoversLab)', async () => {
    const mockFetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/v1/mods/search?gameId=78062&searchFilter=butler')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 710001,
                name: 'Better Butler',
                slug: 'better-butler',
                summary: 'Improves butler AI',
                allowModDistribution: true,
                authors: [{ name: 'LittleMsSam' }],
                links: { websiteUrl: 'https://www.curseforge.com/sims4/mods/better-butler' },
                latestFiles: [
                  {
                    id: 9001,
                    modId: 710001,
                    displayName: 'Better Butler v2.6',
                    fileName: 'LMS_BetterButler_v2.6.zip',
                    fileDate: '2026-11-22T00:00:00Z',
                    downloadUrl: 'https://edge.forgecdn.net/files/9001/LMS_BetterButler_v2.6.zip',
                  },
                ],
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url === 'https://api.github.com/repos/CreatorX/Sims4Tool/releases/latest') {
        return new Response(
          JSON.stringify({
            tag_name: 'v3.2.1',
            name: 'Sims4Tool v3.2.1',
            published_at: '2026-11-25T10:00:00Z',
          }),
          { status: 200 }
        );
      }
      if (url === 'https://wicked.cc/mod/sample-anim') {
        return new Response(
          `<html><head><meta property="og:title" content="Sample Anim Pack | Wicked.cc"><meta name="author" content="CreatorW"></head><body><h1>Sample Anim Pack</h1><p>Version: v1.8</p><time datetime="2026-11-24T00:00:00Z">Nov 24</time><a href="/download">Download</a></body></html>`,
          { status: 200 }
        );
      }
      if (url === 'https://www.loverslab.com/files/file/12345-gated/') {
        return new Response('Forbidden', { status: 403 });
      }
      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    const results = await searchCurseForgeMods('butler', 'valid-key', mockFetch);
    expect(results.length).toBe(1);
    expect(results[0].cfModId).toBe(710001);
    expect(results[0].directDownloadStatus).toBe('allowed');
    expect(results[0].latestVersion).toBe('v2.6');

    const ghProbe = await probeModSourceUrl(
      'https://github.com/CreatorX/Sims4Tool/releases',
      'valid-key',
      mockFetch
    );
    expect(ghProbe.ok).toBe(true);
    expect(ghProbe.version).toBe('v3.2.1');
    expect(ghProbe.author).toBe('CreatorX');

    const wccProbe = await probeModSourceUrl(
      'https://wicked.cc/mod/sample-anim',
      'valid-key',
      mockFetch
    );
    expect(wccProbe.ok).toBe(true);
    expect(wccProbe.sourceSite).toBe('wickedcc');
    expect(wccProbe.title).toBe('Sample Anim Pack');
    expect(wccProbe.version).toBe('v1.8');

    const llProbe = await probeModSourceUrl(
      'https://www.loverslab.com/files/file/12345-gated/?do=download&csrfKey=abc',
      'valid-key',
      mockFetch
    );
    expect(llProbe.ok).toBe(false);
    expect(llProbe.requiresBrowser).toBe(true);
    expect(llProbe.canonicalUrl).toBe('https://www.loverslab.com/files/file/12345-gated/');
  });

  it('filters out CurseForge Sim/Tray projects, Tray-only files, and weak CC-bundle partial collisions', async () => {
    const modsDir = path.join(tmpRoot, 'ModsTrayFilter');
    fs.mkdirSync(path.join(modsDir, 'WickedWhimsMod', 'Animations', 'CC for animations'), {
      recursive: true,
    });
    fs.mkdirSync(path.join(modsDir, 'LegitCreator'), { recursive: true });

    const ccBytes = Buffer.from('AZMODAN_CC_PACKAGE_BYTES');
    const legitBytes = Buffer.from('LEGIT_MOD_PACKAGE_BYTES');
    const ccFp = calculateCurseForgeFingerprintBuffer(ccBytes);
    const legitFp = calculateCurseForgeFingerprintBuffer(legitBytes);

    fs.writeFileSync(
      path.join(
        modsDir,
        'WickedWhimsMod',
        'Animations',
        'CC for animations',
        'Azmodan22_Female_Strapon.package'
      ),
      ccBytes
    );
    fs.writeFileSync(path.join(modsDir, 'LegitCreator', 'LegitMod.package'), legitBytes);

    const db = await AppDatabase.open(path.join(tmpRoot, 'tray-filter.sqlite'));
    try {
      db.updateSettings({ modsDir, sandboxMode: false, curseforgeApiKey: 'valid-key' });
      scanModsDirectory(db, modsDir);

      const mockFetch = (async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('/v1/fingerprints/78062')) {
          return new Response(
            JSON.stringify({
              data: {
                exactMatches: [
                  {
                    id: 880001,
                    file: {
                      id: 5001,
                      modId: 880001,
                      displayName: 'Legit Mod v1.0',
                      fileName: 'LegitMod_v1.0.package',
                      fileDate: '2026-11-01T00:00:00Z',
                      fileFingerprint: legitFp,
                    },
                    latestFiles: [
                      {
                        id: 5002,
                        modId: 880001,
                        displayName: 'Legit Mod v1.2',
                        fileName: 'LegitMod_v1.2.package',
                        fileDate: '2026-11-20T00:00:00Z',
                        downloadUrl: 'https://edge.forgecdn.net/files/5002/LegitMod_v1.2.package',
                        modules: [{ name: 'LegitMod_v1.2.package', fingerprint: 9999 }],
                      },
                      {
                        id: 5003,
                        modId: 880001,
                        displayName: 'Bonus Lot (tray files).zip',
                        fileName: 'BonusLot (tray files).zip',
                        fileDate: '2026-11-25T00:00:00Z',
                        downloadUrl: 'https://edge.forgecdn.net/files/5003/tray.zip',
                        modules: [
                          { name: '0x00000001!0x0001.trayitem', fingerprint: 111 },
                          { name: '0x00000001!0x0002.blueprint', fingerprint: 222 },
                        ],
                      },
                    ],
                  },
                ],
                partialMatches: [
                  {
                    id: 990001,
                    file: {
                      id: 6001,
                      modId: 990001,
                      displayName: '[KaylaArise-sims]JulleanSatana.zip',
                      fileName: '[KaylaArise-sims]JulleanSatana.zip',
                      fileDate: '2026-11-10T00:00:00Z',
                      modules: [
                        { name: 'Azmodan22_Female_Strapon.package', fingerprint: ccFp },
                        { name: 'OtherCC_1.package', fingerprint: 1 },
                        { name: 'OtherCC_2.package', fingerprint: 2 },
                        { name: 'OtherCC_3.package', fingerprint: 3 },
                        { name: 'OtherCC_4.package', fingerprint: 4 },
                        { name: 'OtherCC_5.package', fingerprint: 5 },
                        { name: 'OtherCC_6.package', fingerprint: 6 },
                      ],
                    },
                    latestFiles: [
                      {
                        id: 6002,
                        modId: 990001,
                        displayName: '[KaylaArise-sims]JulleanSatana (tray files).zip',
                        fileName: '[KaylaArise-sims]JulleanSatana (tray files).zip',
                        fileDate: '2026-11-15T00:00:00Z',
                        modules: [{ name: '0x0000!0x001.householdbinary', fingerprint: 333 }],
                      },
                    ],
                  },
                ],
                partialMatchFingerprints: {
                  '990001': [ccFp],
                },
              },
            }),
            { status: 200 }
          );
        }
        if (url === 'https://api.curseforge.com/v1/mods') {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: 880001,
                  name: 'Legit Mod',
                  slug: 'legit-mod',
                  allowModDistribution: true,
                  authors: [{ name: 'LegitCreator' }],
                  links: { websiteUrl: 'https://www.curseforge.com/sims4/mods/legit-mod' },
                  latestFiles: [
                    {
                      id: 5002,
                      modId: 880001,
                      displayName: 'Legit Mod v1.2',
                      fileName: 'LegitMod_v1.2.package',
                      fileDate: '2026-11-20T00:00:00Z',
                      downloadUrl: 'https://edge.forgecdn.net/files/5002/LegitMod_v1.2.package',
                      modules: [{ name: 'LegitMod_v1.2.package', fingerprint: 9999 }],
                    },
                    {
                      id: 5003,
                      modId: 880001,
                      displayName: 'Bonus Lot (tray files).zip',
                      fileName: 'BonusLot (tray files).zip',
                      fileDate: '2026-11-25T00:00:00Z',
                      downloadUrl: 'https://edge.forgecdn.net/files/5003/tray.zip',
                      modules: [
                        { name: '0x00000001!0x0001.trayitem', fingerprint: 111 },
                        { name: '0x00000001!0x0002.blueprint', fingerprint: 222 },
                      ],
                    },
                  ],
                },
                {
                  id: 990001,
                  name: 'Jullean | sim(gothic/alt/pagan)',
                  slug: 'jullean-sim',
                  allowModDistribution: true,
                  authors: [{ name: 'KaylaArise' }],
                  categories: [{ slug: 'sims', name: 'Sims' }],
                  links: { websiteUrl: 'https://www.curseforge.com/sims4/sims/jullean-sim' },
                  latestFiles: [
                    {
                      id: 6002,
                      modId: 990001,
                      displayName: '[KaylaArise-sims]JulleanSatana (tray files).zip',
                      fileName: '[KaylaArise-sims]JulleanSatana (tray files).zip',
                      fileDate: '2026-11-15T00:00:00Z',
                      modules: [{ name: '0x0000!0x001.householdbinary', fingerprint: 333 }],
                    },
                  ],
                },
              ],
            }),
            { status: 200 }
          );
        }
        return new Response('Not found', { status: 404 });
      }) as typeof fetch;

      const scanRes = await matchInstalledModsOnCurseForge(
        db,
        modsDir,
        'valid-key',
        undefined,
        mockFetch
      );

      // The Sim/Tray CC bundle match MUST be filtered out!
      expect(scanRes.filteredFalseMatches).toBe(1);
      expect(scanRes.matches.length).toBe(1);
      expect(scanRes.matches[0].cfModId).toBe(880001);
      // And on the legitimate mod, pickNewestFile skips the newer (tray files).zip in favor of v1.2!
      expect(scanRes.matches[0].remoteVersion).toBe('v1.2');
    } finally {
      db.close();
    }
  });

  it('filters out deleted/taken-down CurseForge re-uploads and flags existing 404 matches on API test', async () => {
    const modsDir = path.join(tmpRoot, 'ModsDeletedCf');
    fs.mkdirSync(path.join(modsDir, 'SpinningPlumbobs'), { recursive: true });
    const fvwBytes = Buffer.from('SPINNING_PLUMBOBS_FAIRIES_VS_WITCHES');
    const fvwFp = calculateCurseForgeFingerprintBuffer(fvwBytes);
    fs.writeFileSync(
      path.join(modsDir, 'SpinningPlumbobs', 'FairiesVsWitches.package'),
      fvwBytes
    );

    const db = await AppDatabase.open(path.join(tmpRoot, 'deleted-cf.sqlite'));
    try {
      db.updateSettings({ modsDir, sandboxMode: false, curseforgeApiKey: 'valid-key' });
      scanModsDirectory(db, modsDir);

      const mockFetch = (async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('/v1/fingerprints/78062')) {
          return new Response(
            JSON.stringify({
              data: {
                exactMatches: [
                  {
                    id: 777001,
                    file: {
                      id: 4001,
                      modId: 777001,
                      displayName: 'Fairies Vs Witches 08_17_2024',
                      fileName: 'FvW_08_17_2024.zip',
                      fileDate: '2024-08-17T00:00:00Z',
                      fileFingerprint: fvwFp,
                    },
                    latestFiles: [],
                  },
                ],
              },
            }),
            { status: 200 }
          );
        }
        if (url === 'https://api.curseforge.com/v1/games/78062') {
          return new Response(JSON.stringify({ data: { id: 78062, name: 'The Sims 4' } }), {
            status: 200,
          });
        }
        if (url === 'https://api.curseforge.com/v1/mods') {
          // CurseForge returns status 9 (Deleted) / isAvailable: false / empty latestFiles
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: 777001,
                  name: 'Fairies Vs Witches(English Version)',
                  slug: 'fairies-vs-witches-english-version',
                  status: 9,
                  isAvailable: false,
                  authors: [{ name: 'princzabellegacha' }],
                  dateModified: '2024-08-29T23:42:02.097Z',
                  latestFiles: [],
                },
              ],
            }),
            { status: 200 }
          );
        }
        return new Response('Not found', { status: 404 });
      }) as typeof fetch;

      // 1. Fresh Match CurseForge scan ignores the deleted/taken-down re-upload!
      const scanRes = await matchInstalledModsOnCurseForge(
        db,
        modsDir,
        'valid-key',
        undefined,
        mockFetch
      );
      expect(scanRes.matches.length).toBe(0);
      expect(scanRes.filteredFalseMatches).toBe(1);

      // 2. If it was already tracked from an earlier scan, testCurseForgeApiConnection flags it as removed/404!
      const existing = db.createTrackedMod({
        name: 'Fairies Vs Witches(English Version)',
        author: 'princzabellegacha',
        installRelDir: 'SpinningPlumbobs',
        ownershipMode: 'manifest',
        sourceSite: 'curseforge',
        sourceUrl: 'https://www.curseforge.com/sims4/mods/fairies-vs-witches-english-version',
        sourceExternalId: '777001',
      });
      const apiTest = await testCurseForgeApiConnection(db, 'valid-key', mockFetch);
      expect(apiTest.ok).toBe(true);
      expect(apiTest.message).toContain('1 removed/404');
      const updated = db.getTrackedMod(existing.id)!;
      expect(updated.updateStatus).toBe('error');
      expect(updated.lastError).toMatch(/404|deleted re-upload/i);
    } finally {
      db.close();
    }
  });

  it('extracts newest Patreon attachment/changelog date instead of stale publish time and migrates legacy generic Patreon links', async () => {
    const patreonUrl = 'https://www.patreon.com/posts/sims-4-fairies-52330299';
    const html = `
      <html>
        <head>
          <meta property="og:title" content="Fairies vs. Witches Mod | SpinningPlumbobs on Patreon" />
        </head>
        <body>
          <time datetime="2025-07-31T11:50:19.601Z">Jul 31, 2025</time>
          <p>This mod updates the occult system for fairies and witches in The Sims 4.</p>
          <h3>UPDATES:</h3>
          <p>*03/21/2026</p>
          <ul><li>Made some minor adjustments for the public release of the Divine Ascension Mod.</li></ul>
          <p>11/08/2025</p>
          <ul><li>Fixed spellbook UI bug.</li></ul>
          <div>Attachments</div>
          <a href="/file?h=1">SpinningPlumbobs_FairiesVSWitches_03_21_2026.zip</a>
          <script id="__NEXT_DATA__" type="application/json">
            {"published_at":"2025-07-31T11:50:19.601Z","file_name":"SpinningPlumbobs_FairiesVSWitches_03_21_2026.zip"}
          </script>
        </body>
      </html>
    `;

    const parsed = parsePatreonHtml(html, patreonUrl);
    expect(parsed.site).toBe('patreon');
    expect(parsed.title).toBe('Fairies vs. Witches Mod');
    expect(parsed.author).toBe('SpinningPlumbobs');
    expect(parsed.version).toBe('2026-03-21');
    expect(parsed.updatedAt).toBe('2026-03-21');

    // Also validate and execute the live In-App Browser inspect script against a simulated Patreon DOM
    // (including a newer commenter <time> that MUST NOT override the creator's 03/21/2026 release)
    const introPadding = 'This mod updates fairies and witches. '.repeat(400); // > 14k chars to verify >12k cutoff
    const fullBodyText = `${introPadding}\nUPDATES:\n*03/21/2026\n- Divine Ascension adjustments\n11/08/2025\n- Bug fix\nAttachments\nSpinningPlumbobs_FairiesVSWitches_03_21_2026.zip`;
    const mockTimeEls = [
      { getAttribute: () => '2025-07-31T11:50:19.601Z', closest: () => null },
      { getAttribute: () => '2026-11-28T10:00:00.000Z', closest: () => ({}) }, // inside comment container -> ignored!
    ];
    const mockAttachmentEls = [
      { innerText: 'SpinningPlumbobs_FairiesVSWitches_03_21_2026.zip', textContent: 'SpinningPlumbobs_FairiesVSWitches_03_21_2026.zip' },
    ];
    const mockDoc = {
      title: 'Fairies vs. Witches Mod | SpinningPlumbobs on Patreon',
      body: { innerText: fullBodyText },
      querySelector: (sel: string) => {
        if (sel === 'h1') return { innerText: 'Fairies vs. Witches Mod' };
        if (sel === 'meta[property="og:title"]') {
          return { getAttribute: () => 'Fairies vs. Witches Mod | SpinningPlumbobs on Patreon' };
        }
        return null;
      },
      querySelectorAll: (sel: string) => {
        if (sel.includes('attachment')) return mockAttachmentEls;
        if (sel === 'time[datetime]') return mockTimeEls;
        return [];
      },
    };
    const mockWin = {
      location: { href: patreonUrl, hostname: 'www.patreon.com' },
    };
    const inspectResult = new Function(
      'window',
      'document',
      `return ${BROWSER_PAGE_INSPECT_SCRIPT};`
    )(mockWin, mockDoc) as {
      site: string;
      title: string;
      author: string;
      version: string;
      updatedAt: string;
    };
    expect(inspectResult.site).toBe('patreon');
    expect(inspectResult.title).toBe('Fairies vs. Witches Mod');
    expect(inspectResult.author).toBe('SpinningPlumbobs');
    expect(inspectResult.version).toBe('2026-03-21');
    expect(inspectResult.updatedAt).toBe('2026-03-21');

    // Verify startup DB migration upgrades previously saved 'generic' Patreon links to 'patreon'
    const dbPath = path.join(tmpRoot, 'patreon-migrate.sqlite');
    const db1 = await AppDatabase.open(dbPath);
    db1.updateSettings({ modsDir: tmpRoot, sandboxMode: false });
    const legacy = db1.createTrackedMod({
      name: 'Fairies vs. Witches Mod',
      author: 'SpinningPlumbobs',
      installRelDir: 'SpinningPlumbobs',
      ownershipMode: 'manifest',
      sourceSite: 'generic',
      sourceUrl: patreonUrl,
      installedVersion: '08_17_2024',
    });
    expect(legacy.sourceSite).toBe('generic');
    db1.close();

    const db2 = await AppDatabase.open(dbPath);
    try {
      const migrated = db2.getTrackedMod(legacy.id)!;
      expect(migrated.sourceSite).toBe('patreon');
    } finally {
      db2.close();
    }
  });

  it('intercepts curseforge://install protocol links via official API and respects creator opt-outs and gameId safety', async () => {
    expect(
      parseCurseForgeInstallUrl('curseforge://install?addonId=710001&fileId=5099')
    ).toEqual({ addonId: 710001, fileId: 5099 });
    expect(parseCurseForgeInstallUrl('curseforge://install/?addonId=710001')).toEqual({
      addonId: 710001,
      fileId: null,
    });
    expect(parseCurseForgeInstallUrl('cf://install?modId=888111')).toEqual({
      addonId: 888111,
      fileId: null,
    });
    expect(parseCurseForgeInstallUrl('https://www.curseforge.com/sims4/mods/foo')).toBeNull();

    expect(
      buildCurseForgeWebDownloadUrl('https://www.curseforge.com/sims4/mods/better-butler', 5099)
    ).toBe('https://www.curseforge.com/sims4/mods/better-butler/download/5099');

    const downloadsDir = path.join(tmpRoot, 'cf-proto-dl');
    const db = await AppDatabase.open(path.join(tmpRoot, 'cf-proto.sqlite'));
    try {
      db.updateSettings({ modsDir: tmpRoot, sandboxMode: false, curseforgeApiKey: 'valid-key' });
      const tracked = db.createTrackedMod({
        name: 'Better Butler',
        author: 'LittleMsSam',
        installRelDir: 'LittleMsSam',
        ownershipMode: 'manifest',
        sourceSite: 'curseforge',
        sourceUrl: 'https://www.curseforge.com/sims4/mods/better-butler',
        sourceExternalId: '710001',
      });

      const payload = Buffer.from('CF_PROTOCOL_DIRECT_PAYLOAD');
      const mockFetch = (async (input: string | URL | Request) => {
        const url = String(input);
        if (url === 'https://api.curseforge.com/v1/mods/710001') {
          return new Response(
            JSON.stringify({
              data: {
                id: 710001,
                gameId: 78062,
                name: 'Better Butler',
                slug: 'better-butler',
                allowModDistribution: true,
                authors: [{ name: 'LittleMsSam' }],
                links: { websiteUrl: 'https://www.curseforge.com/sims4/mods/better-butler' },
                latestFiles: [
                  {
                    id: 5099,
                    modId: 710001,
                    displayName: 'Better Butler v2.7',
                    fileName: 'LMS_BetterButler_v2.7.package',
                    fileDate: '2026-11-28T00:00:00Z',
                    downloadUrl: 'https://edge.forgecdn.net/files/5099/LMS_BetterButler_v2.7.package',
                  },
                ],
              },
            }),
            { status: 200 }
          );
        }
        if (url === 'https://edge.forgecdn.net/files/5099/LMS_BetterButler_v2.7.package') {
          return new Response(payload, { status: 200 });
        }
        if (url === 'https://api.curseforge.com/v1/mods/720002') {
          return new Response(
            JSON.stringify({
              data: {
                id: 720002,
                gameId: 78062,
                name: 'Opted-Out Mod',
                slug: 'opted-out-mod',
                allowModDistribution: false,
                authors: [{ name: 'CreatorX' }],
                links: { websiteUrl: 'https://www.curseforge.com/sims4/mods/opted-out-mod' },
                latestFiles: [],
              },
            }),
            { status: 200 }
          );
        }
        if (url === 'https://api.curseforge.com/v1/mods/999000') {
          return new Response(
            JSON.stringify({
              data: {
                id: 999000,
                gameId: 432, // Minecraft — must be rejected!
                name: 'JEI Minecraft',
                slug: 'jei',
                allowModDistribution: true,
                latestFiles: [],
              },
            }),
            { status: 200 }
          );
        }
        return new Response('Not found', { status: 404 });
      }) as typeof fetch;

      // 1. Direct API download when creator allows distribution
      const direct = await downloadCurseForgeByProtocolIds(
        db,
        downloadsDir,
        'valid-key',
        710001,
        5099,
        'https://www.curseforge.com/sims4/mods/better-butler',
        mockFetch
      );
      expect(direct.status).toBe('downloaded');
      expect(direct.matchedTrackedModId).toBe(tracked.id);
      expect(direct.fileName).toBe('LMS_BetterButler_v2.7.package');
      expect(direct.version).toBe('v2.7');
      expect(fs.readFileSync(direct.savePath!)).toEqual(payload);

      // 2. Creator opt-out -> cleanly opens official web download URL instead of bypassing
      const optOut = await downloadCurseForgeByProtocolIds(
        db,
        downloadsDir,
        'valid-key',
        720002,
        8844,
        'https://www.curseforge.com/sims4/mods/opted-out-mod',
        mockFetch
      );
      expect(optOut.status).toBe('open_web_download');
      expect(optOut.webDownloadUrl).toBe(
        'https://www.curseforge.com/sims4/mods/opted-out-mod/download/8844'
      );

      // 3. Wrong game (non-Sims 4) -> safely rejected
      const wrongGame = await downloadCurseForgeByProtocolIds(
        db,
        downloadsDir,
        'valid-key',
        999000,
        null,
        '',
        mockFetch
      );
      expect(wrongGame.status).toBe('error');
      expect(wrongGame.message).toMatch(/not a Sims 4 mod/i);

      // 4. Missing API key -> falls back cleanly to official web download URL
      const noKey = await downloadCurseForgeByProtocolIds(
        db,
        downloadsDir,
        '',
        710001,
        5099,
        'https://www.curseforge.com/sims4/mods/better-butler',
        mockFetch
      );
      expect(noKey.status).toBe('open_web_download');
      expect(noKey.webDownloadUrl).toBe(
        'https://www.curseforge.com/sims4/mods/better-butler/download/5099'
      );
    } finally {
      db.close();
    }
  });
});
