import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AppBuildFlavor,
  AppReleaseAsset,
  AppUpdateCheckResult,
  AppUpdateDownloadProgress,
} from '../shared/types';
import { APP_VERSION } from '../shared/version';

export const DEFAULT_APP_UPDATE_REPO_URL = 'https://github.com/plumbob-vault/plumbob-vault';

export interface ParsedGiteaRepo {
  origin: string;
  owner: string;
  repo: string;
  apiReleasesUrl: string;
  releasesPageUrl: string;
}

export type ParsedReleaseRepo = ParsedGiteaRepo;

interface GiteaReleaseAssetDto {
  id?: number;
  name?: string;
  size?: number;
  browser_download_url?: string;
}

interface GiteaReleaseDto {
  id?: number;
  tag_name?: string;
  name?: string;
  body?: string;
  html_url?: string;
  published_at?: string;
  created_at?: string;
  draft?: boolean;
  prerelease?: boolean;
  assets?: GiteaReleaseAssetDto[];
}

export function parseGiteaRepoUrl(rawUrl: string): ParsedGiteaRepo | null {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return null;
  try {
    const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const u = new URL(withScheme);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const segments = u.pathname
      .replace(/\.git$/i, '')
      .split('/')
      .filter(Boolean);
    if (segments.length < 2) return null;
    const owner = segments[0];
    const repo = segments[1];
    const hostLower = u.hostname.toLowerCase();
    const isGitHub = hostLower === 'github.com' || hostLower === 'www.github.com';
    return {
      origin: u.origin,
      owner,
      repo,
      apiReleasesUrl: isGitHub
        ? `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases?per_page=15`
        : `${u.origin}/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases?limit=15`,
      releasesPageUrl: `${u.origin}/${owner}/${repo}/releases`,
    };
  } catch {
    return null;
  }
}

export const parseReleaseRepoUrl = parseGiteaRepoUrl;

interface ParsedSemver {
  parts: number[];
  prerelease: string | null;
}

function parseSemver(raw: string): ParsedSemver | null {
  const cleaned = (raw || '').trim().replace(/^v/i, '');
  const m = /^(\d+(?:\.\d+){1,3})(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(cleaned);
  if (!m) return null;
  return {
    parts: m[1].split('.').map((n) => Number.parseInt(n, 10)),
    prerelease: m[2] ?? null,
  };
}

/**
 * Compares two version strings (`a` vs `b`).
 * Returns > 0 if `a > b`, < 0 if `a < b`, 0 if equal.
 */
export function compareAppVersions(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    return a.trim().replace(/^v/i, '').localeCompare(b.trim().replace(/^v/i, ''), undefined, {
      numeric: true,
      sensitivity: 'base',
    });
  }
  const len = Math.max(pa.parts.length, pb.parts.length);
  for (let i = 0; i < len; i++) {
    const na = pa.parts[i] ?? 0;
    const nb = pb.parts[i] ?? 0;
    if (na !== nb) return na - nb;
  }
  // Stable release > prerelease (e.g. 0.8.0 > 0.8.0-beta.1)
  if (!pa.prerelease && pb.prerelease) return 1;
  if (pa.prerelease && !pb.prerelease) return -1;
  if (pa.prerelease && pb.prerelease) {
    return pa.prerelease.localeCompare(pb.prerelease, undefined, {
      numeric: true,
      sensitivity: 'base',
    });
  }
  return 0;
}

export function detectAppBuildFlavor(opts?: {
  platform?: NodeJS.Platform;
  arch?: string;
  isPackaged?: boolean;
  env?: NodeJS.ProcessEnv;
}): AppBuildFlavor {
  const platform = opts?.platform ?? process.platform;
  const arch = opts?.arch ?? process.arch;
  const env = opts?.env ?? process.env;
  const isPackaged = opts?.isPackaged ?? false;

  if (platform === 'win32') {
    if (env.PORTABLE_EXECUTABLE_FILE || env.PORTABLE_EXECUTABLE_DIR) {
      return 'win-portable';
    }
    return isPackaged ? 'win-installer' : 'dev';
  }
  if (platform === 'darwin') {
    if (!isPackaged) return 'dev';
    return arch === 'arm64' ? 'mac-arm64' : 'mac-x64';
  }
  return 'dev';
}

export function parseSha256Sums(text: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const rawLine of (text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^([a-f0-9]{64})\s+\*?(.+)$/i.exec(line);
    if (m) {
      map.set(path.basename(m[2].trim()).toLowerCase(), m[1].toLowerCase());
    }
  }
  return map;
}

function isDownloadableInstallerAsset(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower === 'sha256sums.txt' || lower.endsWith('.blockmap') || lower.endsWith('.yml')) {
    return false;
  }
  return (
    lower.endsWith('.exe') ||
    lower.endsWith('.dmg') ||
    lower.endsWith('.zip') ||
    lower.endsWith('.msi') ||
    lower.endsWith('.appimage') ||
    lower.endsWith('.deb')
  );
}

/**
 * Picks the best release asset for the user's current OS, CPU architecture, and build flavor
 * (Windows NSIS Installer, Windows Portable, macOS Apple Silicon, macOS Intel, or Dev).
 */
export function pickRecommendedAsset(
  assets: AppReleaseAsset[],
  flavor: AppBuildFlavor,
  platform: string = process.platform,
  arch: string = process.arch
): AppReleaseAsset | null {
  const candidates = assets.filter((a) => isDownloadableInstallerAsset(a.name));
  if (candidates.length === 0) return null;

  const find = (pred: (lower: string) => boolean) =>
    candidates.find((a) => pred(a.name.toLowerCase())) ?? null;

  if (flavor === 'win-portable') {
    return (
      find((n) => n.endsWith('.exe') && n.includes('portable')) ??
      find((n) => n.endsWith('.exe'))
    );
  }

  if (flavor === 'win-installer' || (flavor === 'dev' && platform === 'win32')) {
    return (
      find((n) => n.endsWith('.exe') && n.includes('setup') && !n.includes('portable')) ??
      find((n) => n.endsWith('.exe') && !n.includes('portable')) ??
      find((n) => n.endsWith('.exe'))
    );
  }

  if (flavor === 'mac-arm64' || (flavor === 'dev' && platform === 'darwin' && arch === 'arm64')) {
    return (
      find((n) => n.endsWith('.dmg') && n.includes('arm64')) ??
      find((n) => n.endsWith('.zip') && n.includes('arm64')) ??
      find((n) => n.endsWith('.dmg') && n.includes('universal')) ??
      find((n) => n.endsWith('.dmg'))
    );
  }

  if (flavor === 'mac-x64' || (flavor === 'dev' && platform === 'darwin')) {
    return (
      find((n) => n.endsWith('.dmg') && (n.includes('x64') || n.includes('intel'))) ??
      find((n) => n.endsWith('.zip') && (n.includes('x64') || n.includes('intel'))) ??
      find((n) => n.endsWith('.dmg') && !n.includes('arm64')) ??
      find((n) => n.endsWith('.dmg'))
    );
  }

  return candidates[0] ?? null;
}

export interface CheckAppUpdatesOptions {
  repoUrl?: string;
  token?: string;
  currentVersion?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  isPackaged?: boolean;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
}

export async function checkForAppUpdates(
  options: CheckAppUpdatesOptions = {}
): Promise<AppUpdateCheckResult> {
  const checkedAt = new Date().toISOString();
  const currentVersion = (options.currentVersion ?? APP_VERSION).replace(/^v/i, '');
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const buildFlavor = detectAppBuildFlavor({
    platform,
    arch,
    isPackaged: options.isPackaged,
    env: options.env,
  });

  const rawRepoUrl = (options.repoUrl || DEFAULT_APP_UPDATE_REPO_URL).trim();
  const parsedRepo = parseGiteaRepoUrl(rawRepoUrl);
  if (!parsedRepo) {
    return {
      status: 'error',
      currentVersion,
      latestVersion: null,
      tagName: null,
      releaseName: null,
      releaseNotes: null,
      releaseUrl: null,
      publishedAt: null,
      platform,
      arch,
      buildFlavor,
      recommendedAsset: null,
      allAssets: [],
      checkedAt,
      errorMessage:
        'Invalid release repository URL. Expected format: https://github.com/owner/repo',
    };
  }

  const isGitHubApi = parsedRepo.apiReleasesUrl.startsWith('https://api.github.com/');
  const doFetch = options.fetchImpl ?? fetch;
  const token = (options.token || '').trim();
  const headers: Record<string, string> = {
    Accept: isGitHubApi ? 'application/vnd.github+json' : 'application/json',
    'User-Agent': `Plumbob-Vault/${currentVersion}`,
  };
  if (token) {
    headers.Authorization = isGitHubApi ? `Bearer ${token}` : `token ${token}`;
  }

  try {
    const res = await doFetch(parsedRepo.apiReleasesUrl, {
      headers,
      signal: AbortSignal.timeout(15000),
    });

    if (res.status === 401 || res.status === 403 || res.status === 404) {
      const providerName = isGitHubApi ? 'GitHub' : 'Gitea';
      const hint = !token
        ? isGitHubApi
          ? res.status === 403
            ? 'GitHub API rate limit reached — please try checking again in a few minutes, or open Releases on GitHub.'
            : `Could not access GitHub releases (HTTP ${res.status}). Check that the repository is public and has published releases.`
          : `Could not access Gitea releases (HTTP ${res.status}). If this repository is private, add a read-only Personal Access Token in Settings → App Updates.`
        : `${providerName} rejected the request (HTTP ${res.status}). Verify the repository URL and access token.`;
      return {
        status: 'error',
        currentVersion,
        latestVersion: null,
        tagName: null,
        releaseName: null,
        releaseNotes: null,
        releaseUrl: parsedRepo.releasesPageUrl,
        publishedAt: null,
        platform,
        arch,
        buildFlavor,
        recommendedAsset: null,
        allAssets: [],
        checkedAt,
        errorMessage: hint,
      };
    }

    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText}`);
    }

    const rawList = (await res.json()) as GiteaReleaseDto[];
    const stableReleases = (Array.isArray(rawList) ? rawList : []).filter(
      (r) => !r.draft && !r.prerelease && typeof r.tag_name === 'string' && r.tag_name.trim() !== ''
    );

    if (stableReleases.length === 0) {
      return {
        status: 'up_to_date',
        currentVersion,
        latestVersion: currentVersion,
        tagName: `v${currentVersion}`,
        releaseName: null,
        releaseNotes: null,
        releaseUrl: parsedRepo.releasesPageUrl,
        publishedAt: null,
        platform,
        arch,
        buildFlavor,
        recommendedAsset: null,
        allAssets: [],
        checkedAt,
        errorMessage: null,
      };
    }

    // Pick the highest semantic version among published stable releases
    stableReleases.sort((a, b) => compareAppVersions(b.tag_name || '', a.tag_name || ''));
    const latest = stableReleases[0];
    const tagName = (latest.tag_name || '').trim();
    const latestVersion = tagName.replace(/^v/i, '');

    const rawAssets = Array.isArray(latest.assets) ? latest.assets : [];

    // Fetch SHA256SUMS.txt if attached to the release so downloads are cryptographically verified
    let checksumMap = new Map<string, string>();
    const sumsAsset = rawAssets.find(
      (a) => typeof a.name === 'string' && a.name.toUpperCase() === 'SHA256SUMS.TXT'
    );
    if (sumsAsset?.browser_download_url) {
      try {
        const sumsUrl = new URL(sumsAsset.browser_download_url);
        const sumsHeaders: Record<string, string> = {
          'User-Agent': `Plumbob-Vault/${currentVersion}`,
        };
        if (token && sumsUrl.origin === parsedRepo.origin) {
          sumsHeaders.Authorization = `token ${token}`;
        }
        const sumsRes = await doFetch(sumsAsset.browser_download_url, {
          headers: sumsHeaders,
          signal: AbortSignal.timeout(10000),
        });
        if (sumsRes.ok) {
          checksumMap = parseSha256Sums(await sumsRes.text());
        }
      } catch {
        // non-fatal: proceed without checksum map
      }
    }

    const allAssets: AppReleaseAsset[] = rawAssets
      .filter(
        (a): a is Required<Pick<GiteaReleaseAssetDto, 'name' | 'browser_download_url'>> &
          GiteaReleaseAssetDto =>
          typeof a.name === 'string' &&
          typeof a.browser_download_url === 'string' &&
          isDownloadableInstallerAsset(a.name)
      )
      .map((a) => ({
        id: Number(a.id ?? 0),
        name: a.name,
        size: Number(a.size ?? 0),
        downloadUrl: a.browser_download_url,
        sha256: checksumMap.get(a.name.toLowerCase()) ?? null,
      }));

    const recommendedAsset = pickRecommendedAsset(allAssets, buildFlavor, platform, arch);
    const hasUpdate = compareAppVersions(latestVersion, currentVersion) > 0;

    return {
      status: hasUpdate ? 'update_available' : 'up_to_date',
      currentVersion,
      latestVersion,
      tagName,
      releaseName: (latest.name || `Plumbob Vault ${tagName}`).trim(),
      releaseNotes: typeof latest.body === 'string' ? latest.body.trim() : null,
      releaseUrl: latest.html_url || `${parsedRepo.releasesPageUrl}/tag/${encodeURIComponent(tagName)}`,
      publishedAt: latest.published_at || latest.created_at || null,
      platform,
      arch,
      buildFlavor,
      recommendedAsset,
      allAssets,
      checkedAt,
      errorMessage: null,
    };
  } catch (err) {
    return {
      status: 'error',
      currentVersion,
      latestVersion: null,
      tagName: null,
      releaseName: null,
      releaseNotes: null,
      releaseUrl: parsedRepo.releasesPageUrl,
      publishedAt: null,
      platform,
      arch,
      buildFlavor,
      recommendedAsset: null,
      allAssets: [],
      checkedAt,
      errorMessage: `Update check failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export interface DownloadAppUpdateOptions {
  targetDir: string;
  repoUrl?: string;
  token?: string;
  onProgress?: (evt: AppUpdateDownloadProgress) => void;
  fetchImpl?: typeof fetch;
}

export async function downloadAppUpdateAsset(
  asset: AppReleaseAsset,
  options: DownloadAppUpdateOptions
): Promise<{ savedPath: string; sha256Verified: boolean }> {
  const safeName = path.basename(asset.name).replace(/[<>:"/\\|?*]+/g, '_');
  if (!safeName) {
    throw new Error('Invalid release asset filename.');
  }

  fs.mkdirSync(options.targetDir, { recursive: true });
  const finalPath = path.join(options.targetDir, safeName);
  const partPath = `${finalPath}.part`;

  const doFetch = options.fetchImpl ?? fetch;
  const parsedRepo = parseGiteaRepoUrl(options.repoUrl || DEFAULT_APP_UPDATE_REPO_URL);
  const token = (options.token || '').trim();

  const headers: Record<string, string> = {
    'User-Agent': `Plumbob-Vault/${APP_VERSION}`,
  };
  try {
    const assetOrigin = new URL(asset.downloadUrl).origin;
    if (token && parsedRepo && assetOrigin === parsedRepo.origin) {
      headers.Authorization = `token ${token}`;
    }
  } catch {
    throw new Error('Invalid download URL on release asset.');
  }

  const res = await doFetch(asset.downloadUrl, { headers });
  if (!res.ok || !res.body) {
    const msg = `Failed to download ${safeName}: HTTP ${res.status}`;
    options.onProgress?.({
      state: 'error',
      fileName: safeName,
      receivedBytes: 0,
      totalBytes: asset.size || 0,
      errorMessage: msg,
    });
    throw new Error(msg);
  }

  const contentLengthHeader = res.headers.get('content-length');
  const totalBytes =
    contentLengthHeader && Number.isFinite(Number(contentLengthHeader))
      ? Number(contentLengthHeader)
      : asset.size || 0;

  const hash = crypto.createHash('sha256');
  const fileStream = fs.createWriteStream(partPath);
  const reader = res.body.getReader();

  let receivedBytes = 0;
  let lastEmitMs = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;

      const buf = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
      hash.update(buf);
      if (!fileStream.write(buf)) {
        await new Promise<void>((resolve) => fileStream.once('drain', resolve));
      }

      receivedBytes += buf.length;
      const now = Date.now();
      if (now - lastEmitMs >= 120 || receivedBytes === totalBytes) {
        lastEmitMs = now;
        options.onProgress?.({
          state: 'downloading',
          fileName: safeName,
          receivedBytes,
          totalBytes,
        });
      }
    }

    await new Promise<void>((resolve, reject) => {
      fileStream.end(() => resolve());
      fileStream.on('error', reject);
    });

    options.onProgress?.({
      state: 'verifying',
      fileName: safeName,
      receivedBytes,
      totalBytes: totalBytes || receivedBytes,
    });

    const actualSha256 = hash.digest('hex').toLowerCase();
    let sha256Verified = false;
    if (asset.sha256) {
      if (actualSha256 !== asset.sha256.toLowerCase()) {
        throw new Error(
          `SHA-256 verification failed for ${safeName}. Expected ${asset.sha256.slice(0, 12)}..., got ${actualSha256.slice(0, 12)}...`
        );
      }
      sha256Verified = true;
    }

    if (fs.existsSync(finalPath)) {
      fs.rmSync(finalPath, { force: true });
    }
    fs.renameSync(partPath, finalPath);

    options.onProgress?.({
      state: 'ready',
      fileName: safeName,
      receivedBytes,
      totalBytes: totalBytes || receivedBytes,
      savedPath: finalPath,
      sha256Verified,
    });

    return { savedPath: finalPath, sha256Verified };
  } catch (err) {
    try {
      fileStream.destroy();
    } catch {
      // ignore
    }
    try {
      if (fs.existsSync(partPath)) fs.rmSync(partPath, { force: true });
    } catch {
      // ignore
    }
    const errMsg = err instanceof Error ? err.message : String(err);
    options.onProgress?.({
      state: 'error',
      fileName: safeName,
      receivedBytes,
      totalBytes,
      errorMessage: errMsg,
    });
    throw err;
  }
}
