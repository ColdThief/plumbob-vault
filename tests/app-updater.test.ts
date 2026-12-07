import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkForAppUpdates,
  compareAppVersions,
  detectAppBuildFlavor,
  downloadAppUpdateAsset,
  parseGiteaRepoUrl,
  parseSha256Sums,
  pickRecommendedAsset,
} from '../src/main/app-updater';
import { extractChangelogSection } from '../scripts/publish-gitea-release.mjs';
import type { AppReleaseAsset } from '../src/shared/types';
import { AppDatabase } from '../src/main/db';

const SAMPLE_ASSETS: AppReleaseAsset[] = [
  {
    id: 1,
    name: 'Plumbob-Vault-Setup-0.8.0.exe',
    size: 95_000_000,
    downloadUrl: 'https://git.trevorstocks.ca/FaroeGames/plumbob-vault/releases/download/v0.8.0/Plumbob-Vault-Setup-0.8.0.exe',
  },
  {
    id: 2,
    name: 'Plumbob-Vault-Portable-0.8.0.exe',
    size: 94_000_000,
    downloadUrl: 'https://git.trevorstocks.ca/FaroeGames/plumbob-vault/releases/download/v0.8.0/Plumbob-Vault-Portable-0.8.0.exe',
  },
  {
    id: 3,
    name: 'Plumbob-Vault-0.8.0-arm64.dmg',
    size: 98_000_000,
    downloadUrl: 'https://git.trevorstocks.ca/FaroeGames/plumbob-vault/releases/download/v0.8.0/Plumbob-Vault-0.8.0-arm64.dmg',
  },
  {
    id: 4,
    name: 'Plumbob-Vault-0.8.0-x64.dmg',
    size: 101_000_000,
    downloadUrl: 'https://git.trevorstocks.ca/FaroeGames/plumbob-vault/releases/download/v0.8.0/Plumbob-Vault-0.8.0-x64.dmg',
  },
];

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Gitea App Update Checker & Release Publisher', () => {
  it('parses Gitea repository URLs cleanly', () => {
    const parsed = parseGiteaRepoUrl('https://git.trevorstocks.ca/FaroeGames/plumbob-vault.git');
    expect(parsed).toEqual({
      origin: 'https://git.trevorstocks.ca',
      owner: 'FaroeGames',
      repo: 'plumbob-vault',
      apiReleasesUrl: 'https://git.trevorstocks.ca/api/v1/repos/FaroeGames/plumbob-vault/releases?limit=15',
      releasesPageUrl: 'https://git.trevorstocks.ca/FaroeGames/plumbob-vault/releases',
    });

    expect(parseGiteaRepoUrl('git.trevorstocks.ca/FaroeGames/plumbob-vault/')).not.toBeNull();
    expect(parseGiteaRepoUrl('https://git.trevorstocks.ca/only-owner')).toBeNull();
  });

  it('compares semantic versions numerically including prereleases', () => {
    expect(compareAppVersions('0.7.1', '0.7.0')).toBeGreaterThan(0);
    expect(compareAppVersions('v0.10.0', 'v0.9.9')).toBeGreaterThan(0);
    expect(compareAppVersions('0.8.0', '0.8.0-beta.1')).toBeGreaterThan(0);
    expect(compareAppVersions('0.7.1', 'v0.7.1')).toBe(0);
    expect(compareAppVersions('0.6.4', '0.7.0')).toBeLessThan(0);
  });

  it('detects build flavors and matches the right asset for every platform and build type', () => {
    expect(
      detectAppBuildFlavor({
        platform: 'win32',
        arch: 'x64',
        isPackaged: true,
        env: { PORTABLE_EXECUTABLE_FILE: 'C:\\Tools\\Plumbob-Vault-Portable.exe' },
      })
    ).toBe('win-portable');
    expect(
      detectAppBuildFlavor({ platform: 'win32', arch: 'x64', isPackaged: true, env: {} })
    ).toBe('win-installer');
    expect(
      detectAppBuildFlavor({ platform: 'darwin', arch: 'arm64', isPackaged: true, env: {} })
    ).toBe('mac-arm64');
    expect(
      detectAppBuildFlavor({ platform: 'darwin', arch: 'x64', isPackaged: true, env: {} })
    ).toBe('mac-x64');

    expect(pickRecommendedAsset(SAMPLE_ASSETS, 'win-installer', 'win32', 'x64')?.name).toBe(
      'Plumbob-Vault-Setup-0.8.0.exe'
    );
    expect(pickRecommendedAsset(SAMPLE_ASSETS, 'win-portable', 'win32', 'x64')?.name).toBe(
      'Plumbob-Vault-Portable-0.8.0.exe'
    );
    expect(pickRecommendedAsset(SAMPLE_ASSETS, 'mac-arm64', 'darwin', 'arm64')?.name).toBe(
      'Plumbob-Vault-0.8.0-arm64.dmg'
    );
    expect(pickRecommendedAsset(SAMPLE_ASSETS, 'mac-x64', 'darwin', 'x64')?.name).toBe(
      'Plumbob-Vault-0.8.0-x64.dmg'
    );
    expect(pickRecommendedAsset(SAMPLE_ASSETS, 'dev', 'win32', 'x64')?.name).toBe(
      'Plumbob-Vault-Setup-0.8.0.exe'
    );

    const labeledAssets: AppReleaseAsset[] = [
      { id: 11, name: 'Plumbob-Vault-0.8.3-Windows-x64-Setup.exe', size: 1, downloadUrl: 'https://example.test/win-setup' },
      { id: 12, name: 'Plumbob-Vault-0.8.3-Windows-x64-Portable.exe', size: 1, downloadUrl: 'https://example.test/win-portable' },
      { id: 13, name: 'Plumbob-Vault-0.8.3-macOS-arm64.dmg', size: 1, downloadUrl: 'https://example.test/mac-arm64' },
      { id: 14, name: 'Plumbob-Vault-0.8.3-macOS-x64.dmg', size: 1, downloadUrl: 'https://example.test/mac-x64' },
    ];
    expect(pickRecommendedAsset(labeledAssets, 'win-installer', 'win32', 'x64')?.name).toBe(
      'Plumbob-Vault-0.8.3-Windows-x64-Setup.exe'
    );
    expect(pickRecommendedAsset(labeledAssets, 'win-portable', 'win32', 'x64')?.name).toBe(
      'Plumbob-Vault-0.8.3-Windows-x64-Portable.exe'
    );
    expect(pickRecommendedAsset(labeledAssets, 'mac-arm64', 'darwin', 'arm64')?.name).toBe(
      'Plumbob-Vault-0.8.3-macOS-arm64.dmg'
    );
    expect(pickRecommendedAsset(labeledAssets, 'mac-x64', 'darwin', 'x64')?.name).toBe(
      'Plumbob-Vault-0.8.3-macOS-x64.dmg'
    );
  });

  it('parses SHA256SUMS.txt entries accurately', () => {
    const hashA = 'a'.repeat(64);
    const hashB = 'b'.repeat(64);
    const map = parseSha256Sums(
      `# comment\n${hashA}  Plumbob-Vault-Setup-0.8.0.exe\n${hashB} *Plumbob-Vault-Portable-0.8.0.exe\n`
    );
    expect(map.get('plumbob-vault-setup-0.8.0.exe')).toBe(hashA);
    expect(map.get('plumbob-vault-portable-0.8.0.exe')).toBe(hashB);
  });

  it('checks Gitea releases, skips drafts/prereleases, attaches SHA-256, and handles private-repo 404s', async () => {
    const expectedPortableSha = '1'.repeat(64);
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/releases?limit=')) {
        return new Response(
          JSON.stringify([
            {
              id: 103,
              tag_name: 'v0.9.0-beta.1',
              name: 'Beta',
              draft: false,
              prerelease: true,
              assets: [],
            },
            {
              id: 102,
              tag_name: 'v0.8.1',
              name: 'Draft',
              draft: true,
              prerelease: false,
              assets: [],
            },
            {
              id: 101,
              tag_name: 'v0.8.0',
              name: 'Plumbob Vault v0.8.0',
              body: '### Added\n- Tray manager',
              html_url: 'https://git.trevorstocks.ca/FaroeGames/plumbob-vault/releases/tag/v0.8.0',
              published_at: '2026-12-01T12:00:00Z',
              draft: false,
              prerelease: false,
              assets: [
                {
                  id: 1,
                  name: 'Plumbob-Vault-Setup-0.8.0.exe',
                  size: 95_000_000,
                  browser_download_url: SAMPLE_ASSETS[0].downloadUrl,
                },
                {
                  id: 2,
                  name: 'Plumbob-Vault-Portable-0.8.0.exe',
                  size: 94_000_000,
                  browser_download_url: SAMPLE_ASSETS[1].downloadUrl,
                },
                {
                  id: 99,
                  name: 'SHA256SUMS.txt',
                  size: 200,
                  browser_download_url:
                    'https://git.trevorstocks.ca/FaroeGames/plumbob-vault/releases/download/v0.8.0/SHA256SUMS.txt',
                },
              ],
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith('SHA256SUMS.txt')) {
        return new Response(`${expectedPortableSha}  Plumbob-Vault-Portable-0.8.0.exe\n`, {
          status: 200,
        });
      }
      return new Response('Not found', { status: 404 });
    };

    const res = await checkForAppUpdates({
      repoUrl: 'https://git.trevorstocks.ca/FaroeGames/plumbob-vault',
      currentVersion: '0.7.1',
      platform: 'win32',
      arch: 'x64',
      isPackaged: true,
      env: { PORTABLE_EXECUTABLE_FILE: 'C:\\Plumbob-Vault-Portable.exe' },
      fetchImpl: mockFetch,
    });

    expect(res.status).toBe('update_available');
    expect(res.latestVersion).toBe('0.8.0');
    expect(res.buildFlavor).toBe('win-portable');
    expect(res.recommendedAsset?.name).toBe('Plumbob-Vault-Portable-0.8.0.exe');
    expect(res.recommendedAsset?.sha256).toBe(expectedPortableSha);
    expect(res.allAssets.length).toBe(2); // SHA256SUMS.txt excluded from installer list

    const upToDate = await checkForAppUpdates({
      repoUrl: 'https://git.trevorstocks.ca/FaroeGames/plumbob-vault',
      currentVersion: '0.8.0',
      fetchImpl: mockFetch,
    });
    expect(upToDate.status).toBe('up_to_date');

    const privateErr = await checkForAppUpdates({
      repoUrl: 'https://git.trevorstocks.ca/FaroeGames/plumbob-vault',
      currentVersion: '0.7.1',
      fetchImpl: async () => new Response('Not Found', { status: 404 }),
    });
    expect(privateErr.status).toBe('error');
    expect(privateErr.errorMessage).toContain('Personal Access Token');
  });

  it('downloads release assets and verifies SHA-256 checksums cleanly', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pv-app-update-test-'));
    tempDirs.push(tmpDir);

    const payload = Buffer.from('synthetic-installer-binary-payload-v0.8.0');
    const validSha = crypto.createHash('sha256').update(payload).digest('hex');

    const mockFetch: typeof fetch = async () =>
      new Response(payload, {
        status: 200,
        headers: { 'Content-Length': String(payload.length) },
      });

    const progressStates: string[] = [];
    const okRes = await downloadAppUpdateAsset(
      {
        id: 1,
        name: 'Plumbob-Vault-Setup-0.8.0.exe',
        size: payload.length,
        downloadUrl: SAMPLE_ASSETS[0].downloadUrl,
        sha256: validSha,
      },
      {
        targetDir: tmpDir,
        fetchImpl: mockFetch,
        onProgress: (evt) => progressStates.push(evt.state),
      }
    );

    expect(okRes.sha256Verified).toBe(true);
    expect(fs.existsSync(okRes.savedPath)).toBe(true);
    expect(progressStates).toContain('verifying');
    expect(progressStates).toContain('ready');

    // Tampered checksum must fail and clean up the partial download
    await expect(
      downloadAppUpdateAsset(
        {
          id: 2,
          name: 'Plumbob-Vault-Bad.exe',
          size: payload.length,
          downloadUrl: SAMPLE_ASSETS[1].downloadUrl,
          sha256: '0'.repeat(64),
        },
        {
          targetDir: tmpDir,
          fetchImpl: mockFetch,
        }
      )
    ).rejects.toThrow(/SHA-256 verification failed/);
    expect(fs.existsSync(path.join(tmpDir, 'Plumbob-Vault-Bad.exe'))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, 'Plumbob-Vault-Bad.exe.part'))).toBe(false);
  });

  it('extracts matching version notes from CHANGELOG.md for Gitea release publishing', () => {
    const changelog = fs.readFileSync(path.resolve('CHANGELOG.md'), 'utf8');
    const notes = extractChangelogSection(changelog, '0.7.0');
    expect(notes).toContain('Standalone Desktop Packaging for Windows & macOS');
    expect(notes).not.toContain('## [0.6.4]');
  });

  it('closes the database idempotently and ignores late window-bounds saves during app quit', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pv-shutdown-test-'));
    tempDirs.push(tmpDir);
    const db = await AppDatabase.open(path.join(tmpDir, 'vault.sqlite'));

    expect(db.isClosed()).toBe(false);
    db.saveWindowBounds({ width: 1400, height: 880, x: 50, y: 50, isMaximized: false });
    db.close();
    expect(db.isClosed()).toBe(true);

    // Must never throw if window close handlers or quit hooks fire after db.close()
    expect(() =>
      db.saveWindowBounds({ width: 1200, height: 800, x: 10, y: 10, isMaximized: true })
    ).not.toThrow();
    expect(() => db.save()).not.toThrow();
    expect(() => db.close()).not.toThrow();
  });
});
