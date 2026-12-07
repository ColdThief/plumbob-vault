import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  extractMediaFireTarget,
  extractRequirementsFromHtml,
  parseGenericHtml,
} from '../src/main/adapters';
import { assertSafeExtractPath, extractModArchive } from '../src/main/archive';
import { readPackDisplayNameFromInstallDir } from '../src/main/packs';
import { formatPortableModListMarkdown } from '../src/main/phase8-analyzers';

describe('Security hardening (CodeQL fixes)', () => {
  let tmpRoot: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'plumbob-vault-sec-'));
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('blocks Zip Slip traversal, absolute paths, drive prefixes, dot root, and null bytes', async () => {
    const outDir = path.join(tmpRoot, 'out');
    fs.mkdirSync(outDir, { recursive: true });

    expect(assertSafeExtractPath(outDir, 'MyMod/safe.package')).toBe(
      path.resolve(outDir, 'MyMod', 'safe.package')
    );

    for (const badPath of [
      '../escape.package',
      'sub/../../escape.package',
      '..\\escape.package',
      '/etc/passwd',
      'C:\\Windows\\evil.package',
      '.',
      '',
      'bad\0name.package',
    ]) {
      expect(() => assertSafeExtractPath(outDir, badPath)).toThrow(/Blocked unsafe archive path/);
    }

    // Craft a real ZIP with a raw "../escape.package" entry name
    const zip = new AdmZip();
    zip.addFile('placeholder.package', Buffer.from('DBPF'));
    zip.getEntries()[0].entryName = '../escape.package';
    const zipPath = path.join(tmpRoot, 'zipslip.zip');
    zip.writeZip(zipPath);

    await expect(extractModArchive(zipPath, path.join(tmpRoot, 'staging'))).rejects.toThrow(
      /Blocked unsafe archive path/
    );
    expect(fs.existsSync(path.join(tmpRoot, 'staging', 'escape.package'))).toBe(false);
  });

  it('escapes backslashes before pipes in Markdown mod list exports', () => {
    const md = formatPortableModListMarkdown({
      format: 'plumbob-vault-modlist-v1',
      appVersion: '0.8.2',
      exportedAt: '2026-12-06T00:00:00.000Z',
      modCount: 1,
      mods: [
        {
          name: 'Cool \\| Mod\nLine2',
          author: 'A\\B|C',
          sourceSite: 'generic',
          sourceUrl: 'https://example.test/mod',
          installedVersion: '1.0',
        },
      ],
    });
    expect(md).toContain('| Cool \\\\\\| Mod Line2 | A\\\\B\\|C |');
  });

  it('validates exact MediaFire hostnames and exact Cloudflare challenge script hosts', () => {
    expect(
      extractMediaFireTarget('https://www.mediafire.com/file/abc1234567/MyMod.zip/file')?.key
    ).toBe('abc1234567');
    expect(extractMediaFireTarget('https://mediafire.com/folder/abc12345/Skins')?.key).toBe(
      'abc12345'
    );
    expect(
      extractMediaFireTarget('https://evil-mediafire.com/file/abc1234567/MyMod.zip/file')
    ).toBeNull();
    expect(
      extractMediaFireTarget('https://mediafire.com.evil.example/file/abc1234567/MyMod.zip/file')
    ).toBeNull();

    const realChallenge = parseGenericHtml(
      '<html><head><script src="https://challenges.cloudflare.com/turnstile/v0/api.js"></script></head></html>',
      'https://example.test/mod'
    );
    expect(realChallenge.isAuthOrChallengePage).toBe(true);

    const protoRelativeChallenge = parseGenericHtml(
      '<html><head><script src="//challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b"></script></head></html>',
      'https://example.test/mod'
    );
    expect(protoRelativeChallenge.isAuthOrChallengePage).toBe(true);

    const spoofedHost = parseGenericHtml(
      '<html><head><title>Real Mod</title><script src="https://challenges.cloudflare.com.evil.example/a.js"></script></head><body><a href="https://evil.example/challenges.cloudflare.com">link</a></body></html>',
      'https://example.test/mod'
    );
    expect(spoofedHost.isAuthOrChallengePage).toBe(false);
  });

  it('strips script/style/noscript blocks even with whitespace/attributes in closing tags', () => {
    const html = `
      <html>
        <head>
          <script type="text/javascript">Requirements: EvilScriptFakeMod</script >
          <style>Requirements: EvilStyleFakeMod</style\t>
        </head>
        <body>
          <p>Requirements: <a href="https://scumbumbomods.com/xml-injector">XML Injector</a></p>
        </body>
      </html>
    `;
    const reqs = extractRequirementsFromHtml(html);
    expect(reqs.some((r) => /EvilScript|EvilStyle/i.test(r.name))).toBe(false);
    expect(reqs.some((r) => /XML Injector/i.test(r.name))).toBe(true);
  });

  it('decodes installerdata.xml entities in a single pass without double-unescaping', () => {
    const packDir = path.join(tmpRoot, 'SP99', '__Installer');
    fs.mkdirSync(packDir, { recursive: true });
    fs.writeFileSync(
      path.join(packDir, 'installerdata.xml'),
      '<manifest><gameTitles><gameTitle locale="en_US">The Sims 4 Cats &amp;quot;Dogs&amp;apos;</gameTitle></gameTitles></manifest>',
      'utf8'
    );
    expect(readPackDisplayNameFromInstallDir(tmpRoot, 'SP99')).toBe('Cats &quot;Dogs&apos;');
  });
});
