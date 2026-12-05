import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AppDatabase } from '../src/main/db';
import { buildDbpfPackage } from '../src/main/dbpf';
import { scanModsDirectory } from '../src/main/scanner';
import {
  BROWSER_CATALOG_EXTRACT_SCRIPT,
  extractRequirementsFromHtml,
  resolveCurseForgeRequiredDependencies,
} from '../src/main/adapters';
import { searchCurseForgeModsByAuthor } from '../src/main/curseforge-matcher';
import {
  buildVaultBackupBundle,
  extractTrayThumbnailDataUrl,
  inspectTrayItems,
  parseTrayItemMetadata,
  restoreVaultBackupBundle,
} from '../src/main/phase8-analyzers';
import { inspectGamePatchStatus, readInstalledSims4Version } from '../src/main/phase8-tools';
import {
  compareGameVersionStrings,
  isValidModDependencyName,
  sanitizeModDependencyName,
} from '../src/shared/normalize';
import type { BrowserCatalogExtract, DependencyCheckReport } from '../src/shared/types';

function encodeVarint(val: bigint): Buffer {
  const bytes: number[] = [];
  let n = BigInt.asUintN(64, val);
  while (n >= 0x80n) {
    bytes.push(Number((n & 0x7fn) | 0x80n));
    n >>= 7n;
  }
  bytes.push(Number(n));
  return Buffer.from(bytes);
}

function encodeTagVarint(fieldNum: number, val: bigint | number): Buffer {
  return Buffer.concat([
    encodeVarint(BigInt((fieldNum << 3) | 0)),
    encodeVarint(BigInt(val)),
  ]);
}

function encodeTagBytes(fieldNum: number, payload: Buffer): Buffer {
  return Buffer.concat([
    encodeVarint(BigInt((fieldNum << 3) | 2)),
    encodeVarint(BigInt(payload.length)),
    payload,
  ]);
}

function encodeTagString(fieldNum: number, str: string): Buffer {
  return encodeTagBytes(fieldNum, Buffer.from(str, 'utf8'));
}

interface MockEl {
  tag: string;
  attrs: Record<string, string>;
  innerText: string;
  textContent: string;
  href?: string;
  parentElement: MockEl | null;
  children: MockEl[];
  getAttribute: (name: string) => string | null;
  querySelector: (sel: string) => MockEl | null;
  querySelectorAll: (sel: string) => MockEl[];
  closest: (sel: string) => MockEl | null;
}

function makeMockEl(
  tag: string,
  opts: {
    attrs?: Record<string, string>;
    text?: string;
    children?: MockEl[];
  } = {}
): MockEl {
  const attrs = opts.attrs ?? {};
  const el: MockEl = {
    tag: tag.toLowerCase(),
    attrs,
    innerText: opts.text ?? '',
    textContent: opts.text ?? '',
    href: attrs.href,
    parentElement: null,
    children: opts.children ?? [],
    getAttribute(name: string) {
      return this.attrs[name] ?? null;
    },
    querySelector(sel: string) {
      return this.querySelectorAll(sel)[0] ?? null;
    },
    querySelectorAll(sel: string) {
      const parts = sel.split(',').map((s) => s.trim()).filter(Boolean);
      const out: MockEl[] = [];
      const walk = (node: MockEl) => {
        for (const child of node.children) {
          if (parts.some((p) => matchesSimpleSelector(child, p))) {
            out.push(child);
          }
          walk(child);
        }
      };
      walk(this);
      return out;
    },
    closest(sel: string) {
      const parts = sel.split(',').map((s) => s.trim()).filter(Boolean);
      let cur: MockEl | null = this;
      while (cur) {
        if (parts.some((p) => matchesSimpleSelector(cur!, p))) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
  };
  for (const child of el.children) {
    child.parentElement = el;
  }
  if (!opts.text && el.children.length > 0) {
    const combined = el.children
      .map((c) => c.innerText)
      .filter(Boolean)
      .join('\n');
    el.innerText = combined;
    el.textContent = combined;
  }
  return el;
}

function matchesSimpleSelector(el: MockEl, rawSel: string): boolean {
  const sel = rawSel.trim();
  if (!sel) return false;
  // Handle simple descendant chains like "article a[href]" or "h2 a[href]"
  if (sel.includes(' ') && !sel.includes('[')) {
    const segs = sel.split(/\s+/);
    const tail = segs[segs.length - 1];
    if (!matchesSimpleSelector(el, tail)) return false;
    let cur = el.parentElement;
    for (let i = segs.length - 2; i >= 0; i -= 1) {
      let found = false;
      while (cur) {
        if (matchesSimpleSelector(cur, segs[i])) {
          found = true;
          cur = cur.parentElement;
          break;
        }
        cur = cur.parentElement;
      }
      if (!found) return false;
    }
    return true;
  }
  // Tag prefix
  const tagMatch = /^([a-z0-9]+)/i.exec(sel);
  if (tagMatch && el.tag !== tagMatch[1].toLowerCase()) return false;
  // Class matcher (.foo)
  for (const cm of sel.matchAll(/\.([a-zA-Z0-9_-]+)/g)) {
    const cls = (el.attrs.class || '').split(/\s+/);
    if (!cls.includes(cm[1])) return false;
  }
  // Attribute substring/exact/presence matchers
  for (const am of sel.matchAll(/\[([a-zA-Z0-9_-]+)(?:(\*?=)"([^"]+)"(?:\s*i)?)?\]/g)) {
    const attrName = am[1];
    const op = am[2];
    const expected = am[3];
    const actual = el.attrs[attrName];
    if (actual === undefined) return false;
    if (op === '=' && actual.toLowerCase() !== expected.toLowerCase()) return false;
    if (op === '*=' && !actual.toLowerCase().includes(expected.toLowerCase())) return false;
  }
  return true;
}

function runCatalogScript(pageUrl: string, body: MockEl, title = ''): BrowserCatalogExtract {
  const u = new URL(pageUrl);
  const doc = {
    title,
    body,
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
  };
  const win = {
    location: { href: pageUrl, hostname: u.hostname, pathname: u.pathname },
  };
  return vm.runInNewContext(BROWSER_CATALOG_EXTRACT_SCRIPT, {
    window: win,
    document: doc,
    URL,
  }) as BrowserCatalogExtract;
}

describe('v0.8.1 — Pre-Launch Patch Detection, Requirements Hardening, Tray Metadata/Thumbnails, Multi-Link Creators, CF Pagination/Relations & Report Cache', () => {
  let tmpRoot: string;
  let gameDataDir: string;
  let gameInstallDir: string;
  let modsDir: string;
  let db: AppDatabase;

  beforeEach(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'plumbob-vault-v081-'));
    gameDataDir = path.join(tmpRoot, 'Documents', 'The Sims 4');
    gameInstallDir = path.join(tmpRoot, 'ProgramFiles', 'The Sims 4');
    modsDir = path.join(gameDataDir, 'Mods');
    fs.mkdirSync(modsDir, { recursive: true });
    fs.mkdirSync(path.join(gameInstallDir, 'Game', 'Bin'), { recursive: true });
    fs.writeFileSync(
      path.join(modsDir, 'Resource.cfg'),
      'Priority 500\nPackedFile *.package\nPackedFile */*.package\n',
      'utf8'
    );
    db = await AppDatabase.open(path.join(tmpRoot, 'vault.sqlite'));
    db.updateSettings({ modsDir, gameDataDir, gameInstallDir, sandboxMode: false });
  });

  afterEach(() => {
    db.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('detects pre-launch Sims 4 patches from Game/Bin/Default.ini and installerdata.xml before GameVersion.txt updates', () => {
    expect(compareGameVersionStrings('1.130.105.1030', '1.128.90.1030')).toBeGreaterThan(0);
    expect(compareGameVersionStrings('1.128.90.1030', '1.128.90.1030')).toBe(0);

    // Initially player launched 1.128.90.1030 and Default.ini matches 1.128.90.1030
    fs.writeFileSync(path.join(gameDataDir, 'GameVersion.txt'), '1.128.90.1030', 'utf8');
    fs.writeFileSync(
      path.join(gameInstallDir, 'Game', 'Bin', 'Default.ini'),
      '[Version]\ngameversion = 1.128.90.1030\n',
      'utf8'
    );
    expect(readInstalledSims4Version(gameInstallDir)).toBe('1.128.90.1030');

    const baseline = inspectGamePatchStatus(db, gameDataDir, gameInstallDir);
    expect(baseline.patchDetected).toBe(false);
    expect(baseline.currentGameVersion).toBe('1.128.90.1030');

    // Now EA App patches Default.ini to 1.130.105.1030 BEFORE player launches the game
    // (Documents/The Sims 4/GameVersion.txt is STILL 1.128.90.1030!)
    fs.writeFileSync(
      path.join(gameInstallDir, 'Game', 'Bin', 'Default.ini'),
      '[Version]\ngameversion = 1.130.105.1030\n',
      'utf8'
    );
    const preLaunch = inspectGamePatchStatus(db, gameDataDir, gameInstallDir);
    expect(preLaunch.patchDetected).toBe(true);
    expect(preLaunch.installedGameVersion).toBe('1.130.105.1030');
    expect(preLaunch.launchedGameVersion).toBe('1.128.90.1030');
    expect(preLaunch.currentGameVersion).toBe('1.130.105.1030');
    expect(preLaunch.versionSource).toBe('install_dir');

    // Also verify __Installer/installerdata.xml fallback when Default.ini is absent
    fs.unlinkSync(path.join(gameInstallDir, 'Game', 'Bin', 'Default.ini'));
    fs.mkdirSync(path.join(gameInstallDir, '__Installer'), { recursive: true });
    fs.writeFileSync(
      path.join(gameInstallDir, '__Installer', 'installerdata.xml'),
      '<DiPManifest><gameVersion version="1.131.12.1030" /></DiPManifest>',
      'utf8'
    );
    expect(readInstalledSims4Version(gameInstallDir)).toBe('1.131.12.1030');
  });

  it('rejects JSON-LD escapes and prose noise in requirements, auto-cleans legacy DB rows, and supports 1-click dependency removal', async () => {
    expect(sanitizeModDependencyName('\\u00a0WickedWhims\\n\\n/r/test')).toContain('WickedWhims');
    expect(isValidModDependencyName('too')).toBe(false);
    expect(isValidModDependencyName("but it's not necessary")).toBe(false);
    expect(isValidModDependencyName('being on a lot with the')).toBe(false);
    expect(isValidModDependencyName('Fitness level 3) in Sulani')).toBe(false);
    expect(isValidModDependencyName('This mod only requires Island Living')).toBe(false);
    expect(isValidModDependencyName('Without it, animations will be missing')).toBe(false);
    expect(isValidModDependencyName('Lot 51 Core Library')).toBe(true);
    expect(isValidModDependencyName("Lumpinou's Toolbox (Script Library)")).toBe(true);

    const noisyHtml = `
      <html>
        <head>
          <script type="application/ld+json">
            {"description": "Requirements: \\u00a0WickedWhims\\n\\n/r/junk and too"}
          </script>
        </head>
        <body>
          <p>To unlock the special interaction, your Sim requires being on a lot with the ocean, too, and Fitness level 3) in Sulani, but it's not necessary.</p>
          <div><strong>Requirements:</strong> <a href="https://lot51.cc/core">Lot51 Core Library</a>, <a href="https://scumbumbomods.com/xml-injector">XML Injector</a>. Without it, animations will be missing!</div>
        </body>
      </html>
    `;
    const extracted = extractRequirementsFromHtml(noisyHtml);
    const names = extracted.map((r) => r.name);
    expect(names).toEqual(['Lot51 Core Library', 'XML Injector']);

    // Verify startup auto-cleanup + 1-click removeTrackedModDependency
    const mod = db.createTrackedMod({
      name: 'Test Mod',
      author: 'CreatorX',
      installRelDir: 'CreatorX',
      ownershipMode: 'folder',
      sourceSite: 'curseforge',
      sourceUrl: 'https://www.curseforge.com/sims4/mods/test-mod',
      dependencies: [
        { name: 'XML Injector', url: 'https://scumbumbomods.com/xml-injector' },
        { name: 'Lot51 Core Library', url: 'https://lot51.cc/core' },
      ],
    });
    // Inject legacy noisy dependency straight via raw update to simulate pre-v0.8.1 DB row
    db.updateTrackedMod(mod.id, {
      dependencies: [
        { name: 'too', url: null },
        { name: 'being on a lot with the', url: null },
        { name: 'XML Injector', url: 'https://scumbumbomods.com/xml-injector' },
        { name: 'Lot51 Core Library', url: 'https://lot51.cc/core' },
      ],
    });
    db.close();

    // Reopening AppDatabase runs idempotent startup dependency cleanup
    db = await AppDatabase.open(path.join(tmpRoot, 'vault.sqlite'));
    const cleaned = db.getTrackedMod(mod.id)!;
    expect((cleaned.dependencies ?? []).map((d) => d.name)).toEqual([
      'XML Injector',
      'Lot51 Core Library',
    ]);

    // 1-click remove dependency
    db.removeTrackedModDependency(mod.id, 'XML Injector');
    expect((db.getTrackedMod(mod.id)!.dependencies ?? []).map((d) => d.name)).toEqual([
      'Lot51 Core Library',
    ]);
  });

  it('decodes modern v15 .trayitem metadata, unifies cross-prefix Tray companions, and extracts embedded JPEG thumbnails', () => {
    const customHairInstance = 0x8123456789abcdefn;
    fs.writeFileSync(
      path.join(modsDir, 'Creator_Hair.package'),
      buildDbpfPackage([
        { type: 0x034aeecb, group: 0x80000000, instance: customHairInstance, data: Buffer.from('HAIR') },
      ])
    );
    scanModsDirectory(db, modsDir);

    // Build real-world modern Sims 4 v15 .trayitem:
    //   header: uint32 version = 15, uint32 protoLength
    //   field 2 = type (1 = Household)
    //   field 4 = name
    //   field 5 = description
    //   field 7 = creator_name (field 6 is uint64 creator_id!)
    //   field 10 = SpecificData (field 1 = hh_metadata, field 5 = is_modded_content)
    const sim1 = Buffer.concat([encodeTagString(4, 'Bella'), encodeTagString(5, 'Goth')]);
    const sim2 = Buffer.concat([encodeTagString(4, 'Mortimer'), encodeTagString(5, 'Goth')]);
    const hhSpecific = Buffer.concat([
      encodeTagVarint(1, 2),
      encodeTagBytes(3, sim1),
      encodeTagBytes(3, sim2),
      encodeTagVarint(4, 52000),
    ]);
    const specificWrapper = Buffer.concat([
      encodeTagBytes(1, hhSpecific),
      encodeTagVarint(5, 1),
    ]);
    const proto = Buffer.concat([
      encodeTagVarint(2, 1),
      encodeTagString(4, 'Modern Goth Household'),
      encodeTagString(5, 'Refreshed with custom hair'),
      encodeTagVarint(6, 123456789n),
      encodeTagString(7, 'GalleryBuilder'),
      encodeTagBytes(10, specificWrapper),
    ]);
    const hdr = Buffer.alloc(8);
    hdr.writeUInt32LE(15, 0);
    hdr.writeUInt32LE(proto.length, 4);
    const trayItemBuf = Buffer.concat([hdr, proto]);

    const parsed = parseTrayItemMetadata(trayItemBuf, 'unknown');
    expect(parsed.kind).toBe('household');
    expect(parsed.name).toBe('Modern Goth Household');
    expect(parsed.creatorName).toBe('GalleryBuilder');
    expect(parsed.usesModdedContent).toBe(true);
    expect(parsed.simCount).toBe(2);
    expect(parsed.householdFunds).toBe(52000);
    expect(parsed.simNames).toEqual(['Bella Goth', 'Mortimer Goth']);

    // Write cross-prefix companion files sharing the same 16-hex idHex + an orphan .sgi group
    const trayDir = path.join(gameDataDir, 'Tray');
    fs.mkdirSync(trayDir, { recursive: true });
    const idHex = '0011223344556677';
    fs.writeFileSync(path.join(trayDir, `0x00000001!0x${idHex}.trayitem`), trayItemBuf);
    const hhBin = Buffer.alloc(24);
    hhBin.writeBigUInt64LE(customHairInstance, 8);
    fs.writeFileSync(path.join(trayDir, `0x00000000!0x${idHex}.householdbinary`), hhBin);

    // Synthetic .hhi thumbnail with 16-byte header + valid JPEG SOI (FF D8 FF) ... EOI (FF D9)
    const fakeJpeg = Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
      Buffer.alloc(48, 0x42),
      Buffer.from([0xff, 0xd9]),
    ]);
    const hhiPath = path.join(trayDir, `0x00000002!0x${idHex}.hhi`);
    fs.writeFileSync(hhiPath, Buffer.concat([Buffer.alloc(16, 0x01), fakeJpeg]));

    // Orphan standalone .sgi without any .trayitem / .householdbinary -> must be skipped!
    fs.writeFileSync(
      path.join(trayDir, '0x00000003!0x9999999999999999.sgi'),
      Buffer.concat([Buffer.alloc(16, 0x00), fakeJpeg])
    );

    const thumbUrl = extractTrayThumbnailDataUrl(hhiPath);
    expect(thumbUrl).toMatch(/^data:image\/jpeg;base64,/);

    const report = inspectTrayItems(db, modsDir, gameDataDir);
    expect(report.items.length).toBe(1);
    const item = report.items[0];
    expect(item.name).toBe('Modern Goth Household');
    expect(item.creatorName).toBe('GalleryBuilder');
    expect(item.usesModdedContent).toBe(true);
    expect(item.simNames).toEqual(['Bella Goth', 'Mortimer Goth']);
    expect(item.thumbnailDataUrl).toMatch(/^data:image\/jpeg;base64,/);
    expect(item.matchedCc.length).toBe(1);
    expect(item.matchedCc[0].fileName).toBe('Creator_Hair.package');
  });

  it('supports multiple catalogUrls per creator, Vault Backup round-trip, and 1-click author rename/merge', () => {
    const m1 = db.createTrackedMod({
      name: 'Mod One',
      author: 'Noir and Dark Sims',
      installRelDir: 'Noir',
      ownershipMode: 'folder',
      sourceSite: 'patreon',
      sourceUrl: 'https://www.patreon.com/posts/mod-one-1',
    });
    const m2 = db.createTrackedMod({
      name: 'Mod Two',
      author: 'Noir',
      installRelDir: 'Noir',
      ownershipMode: 'folder',
      sourceSite: 'loverslab',
      sourceUrl: 'https://www.loverslab.com/files/file/2-mod-two/',
    });

    db.upsertCreatorCollection({
      authorName: 'Noir and Dark Sims',
      catalogUrls: [
        { url: 'https://www.patreon.com/cw/noiranddark/collections', label: 'Patreon', platform: 'patreon' },
        { url: 'https://www.loverslab.com/profile/999-noir/content/', label: 'LoversLab', platform: 'loverslab' },
      ],
      notes: 'Main creator pages',
      ignoredItems: ['old-item-1'],
    });
    db.upsertCreatorCollection({
      authorName: 'Noir',
      catalogUrls: [
        { url: 'https://wicked.cc/author/noir/', label: 'wicked.cc', platform: 'wickedcc' },
      ],
      ignoredItems: ['old-item-2'],
    });

    // Merge "Noir and Dark Sims" into "Noir"
    const mergeRes = db.renameOrMergeAuthor('Noir and Dark Sims', 'Noir');
    expect(mergeRes.updatedMods).toBe(1);
    expect(db.getTrackedMod(m1.id)!.author).toBe('Noir');
    expect(db.getTrackedMod(m2.id)!.author).toBe('Noir');

    const collections = db.listCreatorCollections();
    expect(collections.length).toBe(1);
    expect(collections[0].catalogUrls.map((l) => l.url)).toEqual([
      'https://wicked.cc/author/noir/',
      'https://www.patreon.com/cw/noiranddark/collections',
      'https://www.loverslab.com/profile/999-noir/content/',
    ]);
    expect(collections[0].ignoredItems).toEqual(['old-item-2', 'old-item-1']);

    // Verify Vault Backup & Restore preserves all catalogUrls
    const backup = buildVaultBackupBundle(db);
    expect(backup.creatorCollections[0].catalogUrls).toHaveLength(3);
    db.deleteCreatorCollection('noir');
    expect(db.listCreatorCollections()).toHaveLength(0);
    restoreVaultBackupBundle(db, 'backup.json', backup);
    expect(db.listCreatorCollections()[0].catalogUrls).toHaveLength(3);
  });

  it('extracts wicked.cc multi-page catalogs (excluding /page/2/ links), Patreon /collections hubs, locked badges, and universal main cards', () => {
    // 1. wicked.cc author page with pagination
    const wickedBody = makeMockEl('body', {
      children: [
        makeMockEl('h1', { text: 'CreatorOne' }),
        makeMockEl('article', {
          children: [
            makeMockEl('h2', {
              children: [
                makeMockEl('a', {
                  attrs: { href: '/mods/cool-gameplay-overhaul/' },
                  text: 'Cool Gameplay Overhaul',
                }),
              ],
            }),
          ],
        }),
        makeMockEl('article', {
          children: [
            makeMockEl('h2', {
              children: [
                makeMockEl('a', {
                  attrs: { href: '/animations/sweet-animations-pack/' },
                  text: 'Sweet Animations Pack',
                }),
              ],
            }),
          ],
        }),
        // Pagination link inside generic div (Tailwind-style, no .pagination class or rel="next")
        makeMockEl('div', {
          children: [
            makeMockEl('a', { attrs: { href: '/author/creatorone/page/2/' }, text: '2' }),
          ],
        }),
      ],
    });
    const wickedRes = runCatalogScript('https://wicked.cc/author/creatorone/', wickedBody);
    expect(wickedRes.site).toBe('wickedcc');
    expect(wickedRes.author).toBe('CreatorOne');
    expect(wickedRes.items.map((i) => i.title)).toEqual([
      'Cool Gameplay Overhaul',
      'Sweet Animations Pack',
    ]);
    expect(wickedRes.nextPageUrl).toBe('https://wicked.cc/author/creatorone/page/2/');

    // 2. Patreon /collections hub
    const patreonColBody = makeMockEl('body', {
      children: [
        makeMockEl('h1', { text: 'Collections' }),
        makeMockEl('main', {
          children: [
            makeMockEl('a', {
              attrs: { href: '/collection/1001' },
              text: 'Body Mods\n7',
            }),
            makeMockEl('a', {
              attrs: { href: '/collection/1002' },
              text: 'Poses\n4',
            }),
          ],
        }),
      ],
    });
    const patreonColRes = runCatalogScript(
      'https://www.patreon.com/cw/noiranddark/collections',
      patreonColBody
    );
    expect(patreonColRes.patreonPostsUrl).toBe('https://www.patreon.com/cw/noiranddark/posts');
    expect(patreonColRes.patreonCollections).toHaveLength(2);
    expect(patreonColRes.patreonCollections?.[0]).toEqual({
      title: 'Body Mods',
      url: 'https://www.patreon.com/collection/1001',
      countText: '7',
    });

    // 3. Patreon /posts page with locked vs unlocked cards
    const patreonPostsBody = makeMockEl('body', {
      children: [
        makeMockEl('div', {
          attrs: { 'data-tag': 'post-card' },
          children: [
            makeMockEl('a', {
              attrs: { href: '/posts/free-public-mod-101' },
              text: 'Free Public Mod',
            }),
          ],
        }),
        makeMockEl('div', {
          attrs: { 'data-tag': 'post-card' },
          text: 'Early Access Mod\nJoin to unlock',
          children: [
            makeMockEl('a', {
              attrs: { href: '/posts/early-access-mod-202' },
              text: 'Early Access Mod',
            }),
          ],
        }),
      ],
    });
    const patreonPostsRes = runCatalogScript(
      'https://www.patreon.com/cw/noiranddark/posts',
      patreonPostsBody
    );
    expect(patreonPostsRes.items).toHaveLength(2);
    expect(patreonPostsRes.items[0].isLocked).toBe(false);
    expect(patreonPostsRes.items[1].isLocked).toBe(true);
  });

  it('paginates ALL CurseForge mods by official authorId (past 12-item cap) and never dumps unrelated translators', async () => {
    const makeCfPage = (startId: number, count: number) =>
      Array.from({ length: count }, (_, idx) => ({
        id: startId + idx,
        name: `Official Mod #${startId + idx}`,
        slug: `official-mod-${startId + idx}`,
        authors: [{ id: 777001, name: 'LittleMsSam' }],
        links: { websiteUrl: `https://www.curseforge.com/sims4/mods/official-mod-${startId + idx}` },
        latestFiles: [{ id: 9000 + idx, fileName: `LMS_${idx}.zip`, fileDate: '2026-11-01T00:00:00Z' }],
      }));

    const calls: string[] = [];
    const mockFetch: typeof fetch = (async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      calls.push(url);
      if (url.includes('/v1/mods/500001')) {
        return new Response(
          JSON.stringify({
            data: { id: 500001, name: 'Seed Mod', slug: 'seed-mod', authors: [{ id: 777001, name: 'LittleMsSam' }] },
          }),
          { status: 200 }
        );
      }
      if (url.includes('authorId=777001') && url.includes('index=0')) {
        return new Response(
          JSON.stringify({ data: makeCfPage(1, 50), pagination: { totalCount: 75, resultCount: 50 } }),
          { status: 200 }
        );
      }
      if (url.includes('authorId=777001') && url.includes('index=50')) {
        return new Response(
          JSON.stringify({ data: makeCfPage(51, 25), pagination: { totalCount: 75, resultCount: 25 } }),
          { status: 200 }
        );
      }
      // Search for a creator who is NOT on CurseForge (returns only third-party translator mods)
      if (url.includes('searchFilter=NotOnCF')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 9991,
                name: 'French Translation for NotOnCF Mod',
                slug: 'fr-trans',
                authors: [{ id: 888, name: 'RandomTranslator99' }],
                links: { websiteUrl: 'https://www.curseforge.com/sims4/mods/fr-trans' },
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    }) as typeof fetch;

    const fullRes = await searchCurseForgeModsByAuthor(
      { authorName: 'LittleMsSam', knownCfModIds: ['500001'] },
      'fake-cf-key',
      mockFetch
    );
    expect(fullRes.authorId).toBe(777001);
    expect(fullRes.totalCount).toBe(75);
    expect(fullRes.items).toHaveLength(75);

    // Creator not on CF -> returns 0 items, NOT RandomTranslator99!
    const emptyRes = await searchCurseForgeModsByAuthor(
      { authorName: 'NotOnCF' },
      'fake-cf-key',
      mockFetch
    );
    expect(emptyRes.authorId).toBeNull();
    expect(emptyRes.items).toHaveLength(0);
  });

  it('resolves CurseForge Relations Required Dependencies (relationType === 3) into tracked mod dependencies', async () => {
    const mockFetch: typeof fetch = (async (
      _input: Parameters<typeof fetch>[0],
      init?: RequestInit
    ) => {
      const body = JSON.parse(String(init?.body || '{}')) as { modIds?: number[] };
      expect(body.modIds).toEqual([901234]);
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 901234,
              name: "Lumpinou's Toolbox (Script Library)",
              links: { websiteUrl: 'https://www.curseforge.com/sims4/mods/lumpinous-toolbox-library-mod' },
            },
          ],
        }),
        { status: 200 }
      );
    }) as typeof fetch;

    const deps = await resolveCurseForgeRequiredDependencies(
      {
        id: 801111,
        name: 'LGBTQIA+ / Gender & Orientation Overhaul',
        latestFiles: [
          {
            displayName: 'LGBTQIA_v2.zip',
            fileName: 'LGBTQIA_v2.zip',
            fileDate: '2026-11-20T00:00:00Z',
            dependencies: [
              { modId: 901234, relationType: 3 }, // RequiredDependency -> KEEP
              { modId: 909999, relationType: 2 }, // OptionalDependency -> IGNORE
            ],
          },
        ],
      },
      undefined,
      'fake-cf-key',
      mockFetch
    );

    expect(deps).toEqual([
      {
        name: "Lumpinou's Toolbox (Script Library)",
        url: 'https://www.curseforge.com/sims4/mods/lumpinous-toolbox-library-mod',
      },
    ]);
  });

  it('persists cached diagnostic reports per vault across restarts and isolates Sandbox vs Live vaults', async () => {
    const depReport: DependencyCheckReport = {
      missingDependencies: [
        {
          trackedModId: 1,
          trackedModName: 'Overhaul Mod',
          trackedModAuthor: 'CreatorA',
          dependencyName: 'Core Library',
          dependencyUrl: 'https://example.com/core',
          status: 'missing',
          matchedRelPath: null,
          matchedFileId: null,
        },
      ],
      missingMeshes: [],
      checkedTrackedMods: 12,
      checkedPackages: 45,
      scannedAt: '2026-12-05T22:00:00.000Z',
    };

    db.saveCachedReport('dependencies', depReport);
    db.close();

    // Reopen DB -> cached report survives app restart!
    db = await AppDatabase.open(path.join(tmpRoot, 'vault.sqlite'));
    const liveBundle = db.getAllCachedReports();
    expect(liveBundle.dependencies?.checkedTrackedMods).toBe(12);
    expect(liveBundle.dependencies?.missingDependencies[0].dependencyName).toBe('Core Library');
    expect(liveBundle.tray).toBeNull();

    // Switch to a separate Sandbox vault -> isolated cache!
    const sandboxDir = path.join(tmpRoot, 'SandboxMods');
    fs.mkdirSync(sandboxDir, { recursive: true });
    db.updateSettings({ modsDir: sandboxDir, sandboxMode: true });
    expect(db.getAllCachedReports().dependencies).toBeNull();

    // Switch back to Live vault -> Live cached report is still intact!
    db.updateSettings({ modsDir, sandboxMode: false });
    expect(db.getAllCachedReports().dependencies?.checkedPackages).toBe(45);
  });
});
