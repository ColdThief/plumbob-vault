import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import AdmZip from 'adm-zip';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AppDatabase } from '../src/main/db';
import { analyzeDbpfConflicts, buildDbpfPackage } from '../src/main/dbpf';
import { scanModsDirectory } from '../src/main/scanner';
import { runHealthScan } from '../src/main/health';
import { UpdateEngine, mergeJsonConfigSafe } from '../src/main/updater';
import {
  BROWSER_CATALOG_EXTRACT_SCRIPT,
  BROWSER_CLICK_NEXT_PAGE_SCRIPT,
  BROWSER_PAGE_INSPECT_SCRIPT,
  parseSimFileShareHtml,
} from '../src/main/adapters';
import { BrowserAdBlocker } from '../src/main/adblocker';
import {
  checkForAppUpdates,
  DEFAULT_APP_UPDATE_REPO_URL,
  parseGiteaRepoUrl,
} from '../src/main/app-updater';
import {
  buildCommunitySubmissionIssueUrl,
  CommunityDatabaseManager,
  PUBLIC_GITHUB_REPO_URL,
} from '../src/main/community-db';
import {
  evaluateArchiveCompatibilityWarnings,
  evaluateCompatibilityAdvisories,
} from '../src/main/compatibility';
import type { BrowserCatalogExtract, BrowserPageMetadata } from '../src/shared/types';

interface MockEl {
  tag: string;
  tagName: string;
  attrs: Record<string, string>;
  innerText: string;
  textContent: string;
  href?: string;
  disabled?: boolean;
  clicked?: boolean;
  parentElement: MockEl | null;
  children: MockEl[];
  click: () => void;
  getAttribute: (name: string) => string | null;
  querySelector: (sel: string) => MockEl | null;
  querySelectorAll: (sel: string) => MockEl[];
  closest: (sel: string) => MockEl | null;
}

function makeMockEl(
  tag: string,
  opts: { attrs?: Record<string, string>; text?: string; disabled?: boolean; children?: MockEl[] } = {}
): MockEl {
  const attrs = opts.attrs ?? {};
  const el: MockEl = {
    tag: tag.toLowerCase(),
    tagName: tag.toUpperCase(),
    attrs,
    innerText: opts.text ?? '',
    textContent: opts.text ?? '',
    href: attrs.href,
    disabled: Boolean(opts.disabled || 'disabled' in attrs),
    clicked: false,
    parentElement: null,
    children: opts.children ?? [],
    click() {
      this.clicked = true;
    },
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
          if (parts.some((p) => matchesSimpleSelector(child, p))) out.push(child);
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
  for (const child of el.children) child.parentElement = el;
  if (!opts.text && el.children.length > 0) {
    const combined = el.children.map((c) => c.innerText).filter(Boolean).join('\n');
    el.innerText = combined;
    el.textContent = combined;
  }
  return el;
}

function matchesSimpleSelector(el: MockEl, rawSel: string): boolean {
  let sel = rawSel.trim();
  if (!sel) return false;
  if (sel.includes(' ')) {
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
  for (const nm of sel.matchAll(/:not\(([^)]+)\)/g)) {
    if (matchesSimpleSelector(el, nm[1])) return false;
  }
  sel = sel.replace(/:not\([^)]+\)/g, '');
  const selWithoutAttrs = sel.replace(/\[[^\]]*\]/g, '');
  const tagMatch = /^([a-z0-9]+)/i.exec(selWithoutAttrs);
  if (tagMatch && el.tag !== tagMatch[1].toLowerCase()) return false;
  for (const cm of selWithoutAttrs.matchAll(/\.([a-zA-Z0-9_-]+)/g)) {
    const cls = (el.attrs.class || '').split(/\s+/);
    if (!cls.includes(cm[1])) return false;
  }
  for (const am of sel.matchAll(/\[([a-zA-Z0-9_-]+)(?:([\^*]?=)"([^"]+)"(?:\s*i)?)?\]/g)) {
    const attrName = am[1];
    const op = am[2];
    const expected = am[3];
    const actual = el.attrs[attrName];
    if (actual === undefined) return false;
    if (op === '=' && actual.toLowerCase() !== expected.toLowerCase()) return false;
    if (op === '*=' && !actual.toLowerCase().includes(expected.toLowerCase())) return false;
    if (op === '^=' && !actual.toLowerCase().startsWith(expected.toLowerCase())) return false;
  }
  return true;
}

function runDomScript<T>(script: string, pageUrl: string, root: MockEl, title = ''): T {
  const u = new URL(pageUrl);
  const doc = {
    title,
    body: root,
    querySelector: (sel: string) => root.querySelector(sel),
    querySelectorAll: (sel: string) => root.querySelectorAll(sel),
  };
  const win = {
    location: { href: pageUrl, hostname: u.hostname, pathname: u.pathname },
  };
  return vm.runInNewContext(script, { window: win, document: doc, URL }) as T;
}

describe('v0.8.2 — Sim Rig (_RIG) Conflicts, Bundled Companion Configs/Tray, LoversLab/SFS/Custom-Site Fixes, Persistent Compare Cache, GitHub Updater, 3-Mode Ad Shield & Community DB', () => {
  let tmpRoot: string;
  let gameDataDir: string;
  let modsDir: string;
  let db: AppDatabase;

  beforeEach(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'plumbob-vault-v082-'));
    gameDataDir = path.join(tmpRoot, 'The Sims 4');
    modsDir = path.join(gameDataDir, 'Mods');
    fs.mkdirSync(modsDir, { recursive: true });
    fs.writeFileSync(
      path.join(modsDir, 'Resource.cfg'),
      'Priority 500\nPackedFile *.package\nPackedFile */*.package\n',
      'utf8'
    );
    db = await AppDatabase.open(path.join(tmpRoot, 'vault.sqlite'));
    db.updateSettings({ modsDir, gameDataDir, sandboxMode: false });
  });

  afterEach(() => {
    db.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('detects DBPF Sim Skeleton Rig (_RIG 0x8EAF13DE) overrides and context-gates WickedWhims rig/tongue/script advisories', () => {
    const rigInstance = 0x1122334455667788n;
    const community = new CommunityDatabaseManager();
    const rules = community.getCompatibilityRules();

    // 1. Without WickedWhims active, Snooty Camera Mod MUST NOT trigger the WW rig advisory!
    fs.writeFileSync(
      path.join(modsDir, 'Snootysims - Snooty Camera Mod.package'),
      buildDbpfPackage([{ type: 0x03b33ddf, group: 0, instance: 1n, data: Buffer.from('CAM') }])
    );
    let scan = scanModsDirectory(db, modsDir);
    let advWithoutWw = evaluateCompatibilityAdvisories(scan.files, [], rules);
    expect(advWithoutWw.some((a) => a.ruleId === 'ww_rig_tongue_conflict')).toBe(false);

    // 2. Now enable WickedWhims with a _RIG resource + a conflicting custom _RIG package + pervy_copter.ts4script
    fs.mkdirSync(path.join(modsDir, 'WickedWhimsMod'), { recursive: true });
    fs.writeFileSync(
      path.join(modsDir, 'WickedWhimsMod', 'TURBODRIVER_WickedWhims_Tuning.package'),
      buildDbpfPackage([
        { type: 0x8eaf13de, group: 0, instance: rigInstance, data: Buffer.from('WW_RIG_V185') },
      ])
    );
    fs.writeFileSync(
      path.join(modsDir, 'Renamed_AnimatedHair_Rig.package'),
      buildDbpfPackage([
        { type: 0x8eaf13de, group: 0, instance: rigInstance, data: Buffer.from('OLD_HAIR_RIG') },
      ])
    );
    fs.writeFileSync(path.join(modsDir, 'pervy_copter.ts4script'), Buffer.from('PK\x03\x04'));

    scan = scanModsDirectory(db, modsDir);
    const dbpfConflicts = analyzeDbpfConflicts(
      modsDir,
      scan.files.filter((f) => f.fileType === 'package' && !f.isDisabled)
    );
    expect(
      dbpfConflicts.some((c) => c.typeHex.toLowerCase() === '0x8eaf13de' && c.conflictKind === 'override')
    ).toBe(true);
    expect(
      dbpfConflicts.find((c) => c.typeHex.toLowerCase() === '0x8eaf13de')?.hint
    ).toMatch(/Sim Skeleton Rig/i);

    const health = runHealthScan(db, modsDir);
    const wwAdv = (health.compatibilityAdvisories ?? []).find(
      (a) => a.ruleId === 'ww_rig_tongue_conflict'
    );
    expect(wwAdv).toBeDefined();
    const flaggedNames = wwAdv!.files.map((f) => f.fileName);
    expect(flaggedNames).toContain('Snootysims - Snooty Camera Mod.package');
    expect(flaggedNames).toContain('pervy_copter.ts4script');
    expect(flaggedNames).toContain('Renamed_AnimatedHair_Rig.package');

    // 3. Archive pre-install warning catches Denton47_Rigs.package when WickedWhims is active
    const archiveWarn = evaluateArchiveCompatibilityWarnings(
      ['Denton47_Rigs.package'],
      scan.files,
      rules
    );
    expect(archiveWarn).toHaveLength(1);
    expect(archiveWarn[0].matchedArchiveFiles).toEqual(['Denton47_Rigs.package']);
  });

  it('stages bundled MCCC mc_dresser.cfg & Tray files as safe opt-ins, supports Safe JSON Merge, and rolls back cleanly', async () => {
    // Existing MCCC folder with existing mc_dresser.cfg containing user's custom rules
    const mcccDir = path.join(modsDir, 'Deaderpool');
    fs.mkdirSync(mcccDir, { recursive: true });
    fs.writeFileSync(path.join(mcccDir, 'mc_cmd_center.ts4script'), Buffer.from('PK\x03\x04'));
    const existingCfgPath = path.join(mcccDir, 'mc_dresser.cfg');
    const existingCfg = {
      custom_definitions: [{ name: 'UserExistingRule', slot: 1 }],
      keep_setting: true,
    };
    fs.writeFileSync(existingCfgPath, JSON.stringify(existingCfg, null, 2), 'utf8');
    scanModsDirectory(db, modsDir);

    // Build zip archive containing a mod package + MC Dresser mc_dresser.cfg + a bundled Tray file
    const zipPath = path.join(tmpRoot, 'Creator_FBD_04.04.26.zip');
    const zip = new AdmZip();
    zip.addFile(
      'FBD/BodyDetails.package',
      buildDbpfPackage([{ type: 0x034aeecb, group: 0x80000000, instance: 99n, data: Buffer.from('BD') }])
    );
    zip.addFile(
      'MC Dresser Custom Definitions/mc_dresser.cfg',
      Buffer.from(
        JSON.stringify({
          custom_definitions: [{ name: 'CreatorNewRule', slot: 2 }],
        }),
        'utf8'
      )
    );
    zip.addFile('Tray/0x00000001!0x0011223344556677.trayitem', Buffer.from('TRAYDATA'));
    zip.writeZip(zipPath);

    // Test pure mergeJsonConfigSafe helper
    const mergedUnit = mergeJsonConfigSafe(existingCfg, {
      custom_definitions: [{ name: 'CreatorNewRule', slot: 2 }],
    }) as { custom_definitions: Array<{ name: string }>; keep_setting: boolean };
    expect(mergedUnit.keep_setting).toBe(true);
    expect(mergedUnit.custom_definitions.map((x) => x.name)).toEqual([
      'UserExistingRule',
      'CreatorNewRule',
    ]);

    const engine = new UpdateEngine(db);
    const preview = await engine.preparePreview(modsDir, zipPath, null);
    expect(preview.companionFiles).toHaveLength(2);
    const mcccComp = preview.companionFiles!.find((c) => c.kind === 'mccc_config')!;
    const trayComp = preview.companionFiles!.find((c) => c.kind === 'tray_file')!;
    expect(mcccComp.suggestedTargetRelPath).toBe('Deaderpool/mc_dresser.cfg');
    expect(mcccComp.targetExistsOnDisk).toBe(true);
    expect(mcccComp.canSafeJsonMerge).toBe(true);
    expect(trayComp.targetScope).toBe('tray');

    // Apply update opting into Safe JSON Merge for mc_dresser.cfg and Install for Tray file
    const applied = engine.applyPreview(modsDir, {
      previewId: preview.previewId,
      modName: 'Body Details',
      author: 'CreatorA',
      targetRelDir: 'CreatorA',
      companionActions: {
        [mcccComp.id]: 'merge_json',
        [trayComp.id]: 'install',
      },
    });

    const afterCfg = JSON.parse(fs.readFileSync(existingCfgPath, 'utf8')) as {
      custom_definitions: Array<{ name: string }>;
      keep_setting: boolean;
    };
    expect(afterCfg.keep_setting).toBe(true);
    expect(afterCfg.custom_definitions.map((x) => x.name)).toEqual([
      'UserExistingRule',
      'CreatorNewRule',
    ]);
    const trayDest = path.join(gameDataDir, 'Tray', '0x00000001!0x0011223344556677.trayitem');
    expect(fs.existsSync(trayDest)).toBe(true);

    // 1-Click Rollback restores original mc_dresser.cfg and removes the newly created Tray file!
    engine.rollbackHistory(modsDir, applied.history.id);
    const rolledBackCfg = JSON.parse(fs.readFileSync(existingCfgPath, 'utf8')) as {
      custom_definitions: Array<{ name: string }>;
    };
    expect(rolledBackCfg.custom_definitions.map((x) => x.name)).toEqual(['UserExistingRule']);
    expect(fs.existsSync(trayDest)).toBe(false);
  });

  it('strips LoversLab "More information about" tooltip prefix, fixes SFS "Filehosting for Simmers", and detects custom-site author via og:site_name', () => {
    // 1. LoversLab member Files card with thumbnail-first title="More information about \"...\""
    const llDom = makeMockEl('body', {
      children: [
        makeMockEl('article', {
          attrs: { class: 'ipsStreamItem' },
          children: [
            makeMockEl('a', {
              attrs: {
                href: '/files/file/555-shameless-underwear/',
                title: 'More information about "[Sims 4] Shameless Underwear [03.08.26]"',
              },
              text: '',
            }),
            makeMockEl('h2', {
              attrs: { class: 'ipsStreamItem_title' },
              children: [
                makeMockEl('a', {
                  attrs: { href: '/files/file/555-shameless-underwear/' },
                  text: '[Sims 4] Shameless Underwear [03.08.26]',
                }),
              ],
            }),
          ],
        }),
      ],
    });
    const llExtracted = runDomScript<BrowserCatalogExtract>(
      BROWSER_CATALOG_EXTRACT_SCRIPT,
      'https://www.loverslab.com/profile/100-creator/content/?type=downloads_file',
      llDom
    );
    expect(llExtracted.items).toHaveLength(1);
    expect(llExtracted.items[0].title).toBe('[Sims 4] Shameless Underwear [03.08.26]');
    expect(llExtracted.items[0].title).not.toMatch(/More information about/i);

    // 2. Sim File Share download page with "Sim File Share - Filehosting for Simmers" <title> & <h2> filename
    const sfsHtml = `
      <html>
        <head><title>Sim File Share - Filehosting for Simmers</title></head>
        <body>
          <h1>Sim File Share</h1>
          <h2>LUUMIA_mod_HeightSlider_UpdateJune2022.package (29.1 KB)</h2>
          <p>Shared by: LumiaLoverSims</p>
          <p>Uploaded: June 21, 2022</p>
        </body>
      </html>
    `;
    const sfsParsed = parseSimFileShareHtml(sfsHtml, 'https://simfileshare.net/download/3284000/');
    expect(sfsParsed.title).toBe('LUUMIA mod HeightSlider UpdateJune2022');
    expect(sfsParsed.title).not.toMatch(/filehosting/i);

    const sfsDom = makeMockEl('body', {
      children: [
        makeMockEl('h1', { text: 'Sim File Share' }),
        makeMockEl('h2', { text: 'LUUMIA_mod_HeightSlider_UpdateJune2022.package (29.1 KB)' }),
      ],
    });
    const sfsBrowserMeta = runDomScript<BrowserPageMetadata>(
      BROWSER_PAGE_INSPECT_SCRIPT,
      'https://simfileshare.net/download/3284000/',
      sfsDom,
      'Sim File Share - Filehosting for Simmers'
    );
    expect(sfsBrowserMeta.title).toBe('LUUMIA mod HeightSlider UpdateJune2022');

    // 3. Custom creator site with <h1>Downloads</h1> + og:site_name="Ravasheen"
    const customDom = makeMockEl('body', {
      children: [
        makeMockEl('meta', { attrs: { property: 'og:site_name', content: 'Ravasheen' } }),
        makeMockEl('h1', { text: 'Downloads' }),
        makeMockEl('main', {
          children: [
            makeMockEl('article', {
              children: [
                makeMockEl('h2', {
                  children: [
                    makeMockEl('a', {
                      attrs: { href: '/download/bus-upon-a-time/' },
                      text: 'Bus Upon A Time – Travel Mod',
                    }),
                  ],
                }),
              ],
            }),
          ],
        }),
      ],
    });
    const customExtracted = runDomScript<BrowserCatalogExtract>(
      BROWSER_CATALOG_EXTRACT_SCRIPT,
      'https://ravasheen.com/downloads/page/2/',
      customDom,
      'Downloads – Ravasheen'
    );
    expect(customExtracted.author).toBe('Ravasheen');
    expect(customExtracted.author).not.toBe('Downloads');
  });

  it('persists multi-page Compare Page catalog caches per creator across restarts & vaults', async () => {
    db.saveCreatorCatalogCache({
      authorName: 'Ravasheen',
      originUrl: 'https://ravasheen.com/downloads/',
      items: [
        { title: 'Bus Upon A Time', url: 'https://ravasheen.com/download/bus-upon-a-time/' },
        { title: 'Sims Inventory Management', url: 'https://ravasheen.com/download/sims-inventory/' },
      ],
      pagesScanned: 19,
      nextPageUrl: 'https://ravasheen.com/downloads/page/20/',
    });
    db.dismissAdvisory('compat:ww_rig_tongue_conflict');
    db.close();

    // Reopen SQLite DB -> 19-page scan & dismissed advisory survive restart!
    db = await AppDatabase.open(path.join(tmpRoot, 'vault.sqlite'));
    const restored = db.getCreatorCatalogCache('Ravasheen');
    expect(restored?.pagesScanned).toBe(19);
    expect(restored?.items).toHaveLength(2);
    expect(restored?.originHost).toBe('ravasheen.com');
    expect(db.listDismissedAdvisories()).toEqual(['compat:ww_rig_tongue_conflict']);

    // Sandbox vault isolation
    const sandboxDir = path.join(tmpRoot, 'SandboxMods');
    fs.mkdirSync(sandboxDir, { recursive: true });
    db.updateSettings({ modsDir: sandboxDir, sandboxMode: true });
    expect(db.getCreatorCatalogCache('Ravasheen')).toBeNull();
    expect(db.listDismissedAdvisories()).toEqual([]);
  });

  it('supports GitHub Releases App Updater natively and auto-migrates legacy Gitea default URL', async () => {
    expect(DEFAULT_APP_UPDATE_REPO_URL).toBe('https://github.com/plumbob-vault/plumbob-vault');
    const parsedGh = parseGiteaRepoUrl('https://github.com/plumbob-vault/plumbob-vault');
    expect(parsedGh?.apiReleasesUrl).toBe(
      'https://api.github.com/repos/plumbob-vault/plumbob-vault/releases?per_page=15'
    );

    const mockFetch: typeof fetch = (async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      if (url.includes('api.github.com/repos/plumbob-vault/plumbob-vault/releases')) {
        return new Response(
          JSON.stringify([
            {
              id: 101,
              tag_name: 'v0.9.0',
              name: 'Plumbob Vault v0.9.0',
              body: '## Added\n- Great feature',
              html_url: 'https://github.com/plumbob-vault/plumbob-vault/releases/tag/v0.9.0',
              published_at: '2026-12-10T00:00:00Z',
              draft: false,
              prerelease: false,
              assets: [
                {
                  id: 1,
                  name: 'Plumbob-Vault-Setup-0.9.0.exe',
                  size: 85_000_000,
                  browser_download_url:
                    'https://github.com/plumbob-vault/plumbob-vault/releases/download/v0.9.0/Plumbob-Vault-Setup-0.9.0.exe',
                },
              ],
            },
          ]),
          { status: 200 }
        );
      }
      return new Response('', { status: 404 });
    }) as typeof fetch;

    const update = await checkForAppUpdates({
      repoUrl: DEFAULT_APP_UPDATE_REPO_URL,
      currentVersion: '0.8.2',
      platform: 'win32',
      arch: 'x64',
      isPackaged: true,
      fetchImpl: mockFetch,
    });
    expect(update.status).toBe('update_available');
    expect(update.latestVersion).toBe('0.9.0');
    expect(update.recommendedAsset?.name).toBe('Plumbob-Vault-Setup-0.9.0.exe');

    // Legacy Gitea and personal GitHub defaults migrate to the plumbob-vault org automatically on DB open
    db.updateSettings({ appUpdateRepoUrl: 'https://git.trevorstocks.ca/FaroeGames/plumbob-vault' });
    db.close();
    db = await AppDatabase.open(path.join(tmpRoot, 'vault.sqlite'));
    expect(db.getSettings().appUpdateRepoUrl).toBe('https://github.com/plumbob-vault/plumbob-vault');

    db.updateSettings({ appUpdateRepoUrl: 'https://github.com/ColdThief/plumbob-vault' });
    db.close();
    db = await AppDatabase.open(path.join(tmpRoot, 'vault.sqlite'));
    expect(db.getSettings().appUpdateRepoUrl).toBe('https://github.com/plumbob-vault/plumbob-vault');
  });

  it('enforces creator-friendly 3-mode Ad & Popup Shield and syncs/matches the GitHub Community Database', async () => {
    const community = new CommunityDatabaseManager();
    community.initCacheDir(path.join(tmpRoot, 'community-cache'));

    // 1. Popup & Redirect Shield (default) blocks LoversLab popunders while allowing standard display ads
    const popupShield = new BrowserAdBlocker({
      mode: 'popups_only',
      creatorAllowlistHosts: community.getCreatorAdAllowlistHosts(),
    });
    expect(
      popupShield.shouldBlockRequest({
        url: 'https://a.magsrv.com/ad-provider.js',
        sourceUrl: 'https://www.loverslab.com/login/',
        resourceType: 'script',
      }).block
    ).toBe(true);
    expect(
      popupShield.shouldBlockRequest({
        url: 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js',
        sourceUrl: 'https://www.curseforge.com/sims4',
        resourceType: 'script',
      }).block
    ).toBe(false);
    expect(popupShield.getCosmeticCssForPage('https://www.curseforge.com/sims4')).toBe('');

    // 2. Full Shield blocks standard display ads on ordinary sites, but HONORS Creator Allowlist + User Allowlist
    const fullShield = new BrowserAdBlocker({
      mode: 'full',
      creatorAllowlistHosts: community.getCreatorAdAllowlistHosts(),
      userAllowlistHosts: ['mycustomcreator.org'],
    });
    expect(
      fullShield.shouldBlockRequest({
        url: 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js',
        sourceUrl: 'https://scarletsrealm.com/the-mod-list/',
        resourceType: 'script',
      }).block
    ).toBe(false);
    expect(
      fullShield.shouldBlockRequest({
        url: 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js',
        sourceUrl: 'https://mycustomcreator.org/mods',
        resourceType: 'script',
      }).block
    ).toBe(false);
    expect(
      fullShield.shouldBlockRequest({
        url: 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js',
        sourceUrl: 'https://some-random-news-site.example/',
        resourceType: 'script',
      }).block
    ).toBe(true);

    // 3. Community DB offline auto-match catches non-CurseForge essentials (MCCC + XML Injector)
    fs.mkdirSync(path.join(modsDir, 'Deaderpool'), { recursive: true });
    fs.writeFileSync(path.join(modsDir, 'Deaderpool', 'mc_cmd_center.ts4script'), Buffer.from('PK'));
    fs.writeFileSync(path.join(modsDir, 'XmlInjector_Script_v4.ts4script'), Buffer.from('PK'));
    const scan = scanModsDirectory(db, modsDir);
    const hints = community.matchCommunityModsForFiles(scan.files, scan.trackedMods);
    expect(hints.map((h) => h.entryId)).toContain('mccc');
    expect(hints.map((h) => h.entryId)).toContain('xml_injector');

    // 4. Community DB ETag GitHub sync + privacy-safe submission URL (no local folder paths!)
    const mockSyncFetch: typeof fetch = (async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      if (url.endsWith('creator-allowlist.json')) {
        return new Response(
          JSON.stringify({
            schemaVersion: 1,
            domains: [{ host: 'newcreator.example', label: 'NewCreator' }],
          }),
          { status: 200, headers: { etag: '"etag-1"' } }
        );
      }
      return new Response(null, { status: 304 });
    }) as typeof fetch;

    const synced = await community.syncFromGitHub({
      repoUrl: PUBLIC_GITHUB_REPO_URL,
      fetchImpl: mockSyncFetch,
    });
    expect(synced.source).toBe('github_cached');
    expect(community.getCreatorAdAllowlistHosts()).toContain('newcreator.example');

    const submitUrl = buildCommunitySubmissionIssueUrl(PUBLIC_GITHUB_REPO_URL, {
      kind: 'mod',
      modName: 'Cool Mod',
      author: 'CreatorX',
      sourceUrl: 'https://example.com/cool-mod',
      fileStem: 'C:\\Users\\SecretUser\\Documents\\Mods\\CreatorX_CoolMod.packageOFF',
    });
    expect(submitUrl).toContain('github.com/plumbob-vault/plumbob-vault/issues/new');
    expect(submitUrl).toContain('06-community-db-submission.yml');
    expect(submitUrl).not.toContain('SecretUser');
    expect(submitUrl).toContain('CreatorX_CoolMod.package');

    const posixSubmitUrl = buildCommunitySubmissionIssueUrl(PUBLIC_GITHUB_REPO_URL, {
      kind: 'mod',
      modName: 'Cool Mod',
      fileStem: '/Users/SecretMacUser/Documents/Mods/CreatorX_CoolMod.ts4scriptOFF',
    });
    expect(posixSubmitUrl).not.toContain('SecretMacUser');
    expect(posixSubmitUrl).toContain('CreatorX_CoolMod.ts4script');
  });

  it('detects and clicks SPA/CurseForge button pagination on *.my.curseforge.com storefronts (and stops cleanly on the last page)', () => {
    // 1. Storefront with Tailwind numeric page buttons (no "pagination" class!) and unique active pill style
    const page2Btn = makeMockEl('button', {
      attrs: { class: 'px-3 py-1 bg-zinc-800 text-zinc-300' },
      text: '2',
    });
    const storefrontDom = makeMockEl('body', {
      children: [
        makeMockEl('main', {
          children: [
            makeMockEl('article', {
              children: [
                makeMockEl('a', {
                  attrs: { href: '/projects/live-in-business' },
                  text: 'Live in Business',
                }),
              ],
            }),
            makeMockEl('div', {
              attrs: { class: 'flex items-center gap-2' },
              children: [
                makeMockEl('button', {
                  attrs: { class: 'px-3 py-1 bg-orange-500 text-white' },
                  text: '1',
                }),
                page2Btn,
                makeMockEl('button', {
                  attrs: { class: 'px-3 py-1 bg-zinc-800 text-zinc-300' },
                  text: '3',
                }),
              ],
            }),
          ],
        }),
      ],
    });

    const extracted = runDomScript<BrowserCatalogExtract>(
      BROWSER_CATALOG_EXTRACT_SCRIPT,
      'https://samplecreator.my.curseforge.com/',
      storefrontDom,
      'SampleCreator — CurseForge'
    );
    expect(extracted.site).toBe('curseforge');
    expect(extracted.author).toBe('samplecreator');
    expect(extracted.items).toHaveLength(1);
    expect(extracted.items[0].title).toBe('Live in Business');
    expect(extracted.nextPageUrl).toBeNull();
    expect(extracted.hasNextPageButton).toBe(true);

    const clicked = runDomScript<boolean>(
      BROWSER_CLICK_NEXT_PAGE_SCRIPT,
      'https://samplecreator.my.curseforge.com/',
      storefrontDom
    );
    expect(clicked).toBe(true);
    expect(page2Btn.clicked).toBe(true);

    // 2. On the LAST page (active page 3 of 3, trailing Next button disabled), hasNextPageButton MUST be false
    const lastPageDom = makeMockEl('body', {
      children: [
        makeMockEl('nav', {
          attrs: { 'aria-label': 'Pagination' },
          children: [
            makeMockEl('button', { attrs: { class: 'pg-btn' }, text: '1' }),
            makeMockEl('button', { attrs: { class: 'pg-btn' }, text: '2' }),
            makeMockEl('button', {
              attrs: { class: 'pg-btn active', 'aria-current': 'page' },
              text: '3',
            }),
            makeMockEl('button', {
              attrs: { 'aria-label': 'Next page', disabled: 'true' },
              disabled: true,
              text: '›',
            }),
          ],
        }),
      ],
    });
    const lastExtracted = runDomScript<BrowserCatalogExtract>(
      BROWSER_CATALOG_EXTRACT_SCRIPT,
      'https://samplecreator.my.curseforge.com/',
      lastPageDom
    );
    expect(lastExtracted.hasNextPageButton).toBe(false);
    expect(
      runDomScript<boolean>(
        BROWSER_CLICK_NEXT_PAGE_SCRIPT,
        'https://samplecreator.my.curseforge.com/',
        lastPageDom
      )
    ).toBe(false);
  });

  it('extracts clean mod titles, dates, single-row deduplication, and DataTables pagination from table-based creator catalogs', () => {
    const dtNextLink = makeMockEl('a', {
      attrs: { class: 'paginate_button next' },
      text: 'Next',
    });
    const tableDom = makeMockEl('body', {
      children: [
        makeMockEl('main', {
          children: [
            makeMockEl('table', {
              children: [
                makeMockEl('tbody', {
                  children: [
                    makeMockEl('tr', {
                      children: [
                        makeMockEl('td', {
                          children: [
                            makeMockEl('details', {
                              children: [
                                makeMockEl('summary', { text: '▸ Heat Up Leftovers' }),
                                makeMockEl('a', {
                                  attrs: { href: 'https://www.curseforge.com/sims4/mods/xml-injector' },
                                  text: 'XML Injector',
                                }),
                                makeMockEl('a', {
                                  attrs: { href: 'https://simfileshare.net/download/999/' },
                                  text: 'Click to see all XML used in this Mod',
                                }),
                              ],
                            }),
                          ],
                        }),
                        makeMockEl('td', { text: '01.12.2026' }),
                        makeMockEl('td', { text: 'Base Game' }),
                        makeMockEl('td', {
                          children: [
                            makeMockEl('a', {
                              attrs: { href: 'https://www.curseforge.com/sims4/mods/heat-up-leftovers' },
                              text: 'Download',
                            }),
                          ],
                        }),
                        makeMockEl('td', {
                          children: [
                            makeMockEl('a', {
                              attrs: { href: 'https://www.patreon.com/posts/heat-up-leftovers-12345' },
                              text: 'Download',
                            }),
                          ],
                        }),
                      ],
                    }),
                    // Row 2: DataTables separate chevron control column + non-/posts/ redirect & collection URLs
                    makeMockEl('tr', {
                      children: [
                        makeMockEl('td', { attrs: { class: 'dt-control' }, text: '▸' }),
                        makeMockEl('td', { text: 'Auto Check Toddler & Infants Tweaks' }),
                        makeMockEl('td', { text: '01.12.2026' }),
                        makeMockEl('td', { text: '' }),
                        makeMockEl('td', {
                          children: [
                            makeMockEl('a', {
                              attrs: { href: 'https://samplecreator.my.curseforge.com/projects/auto-check-toddler' },
                              text: 'Download',
                            }),
                          ],
                        }),
                        makeMockEl('td', {
                          children: [
                            makeMockEl('a', {
                              attrs: { href: 'https://www.patreon.com/collection/123456' },
                              text: 'Download',
                            }),
                          ],
                        }),
                      ],
                    }),
                  ],
                }),
              ],
            }),
            makeMockEl('a', {
              attrs: { href: 'https://www.patreon.com/posts/support-me-999' },
              text: 'Support Me',
            }),
            makeMockEl('div', {
              attrs: { class: 'dataTables_paginate paging_simple_numbers' },
              children: [dtNextLink],
            }),
          ],
        }),
      ],
    });

    const extracted = runDomScript<BrowserCatalogExtract>(
      BROWSER_CATALOG_EXTRACT_SCRIPT,
      'https://sample-table-mods.example/',
      tableDom,
      'SampleCreator — Mods'
    );
    expect(extracted.items).toHaveLength(2);
    expect(extracted.items[0].title).toBe('Heat Up Leftovers');
    expect(extracted.items[0].url).toBe('https://www.curseforge.com/sims4/mods/heat-up-leftovers');
    expect(extracted.items[0].dateText).toBe('01.12.2026');
    expect(extracted.items[1].title).toBe('Auto Check Toddler & Infants Tweaks');
    expect(extracted.items[1].url).toBe('https://samplecreator.my.curseforge.com/projects/auto-check-toddler');
    expect(extracted.items[1].dateText).toBe('01.12.2026');
    expect(extracted.hasNextPageButton).toBe(true);

    const clicked = runDomScript<boolean>(
      BROWSER_CLICK_NEXT_PAGE_SCRIPT,
      'https://sample-table-mods.example/',
      tableDom
    );
    expect(clicked).toBe(true);
    expect(dtNextLink.clicked).toBe(true);
  });
});
