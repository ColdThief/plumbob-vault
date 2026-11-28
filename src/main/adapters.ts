import type {
  BrowserPageMetadata,
  DirectDownloadStatus,
  SiteCheckResult,
  TrackedModRecord,
  UrlProbeResult,
} from '../shared/types';
import {
  detectSourceSite,
  extractVersionFromText,
  isVersionDifferent,
  normalizeModSourceUrl,
} from '../shared/normalize';
import { APP_VERSION } from '../shared/version';
import type { AppDatabase } from './db';

const SIMS4_CURSEFORGE_GAME_ID = 78062;
const TRAY_FILE_NAME_RE = /\btray(?:\s+files?|\s+only|files?)?\b/i;
const TRAY_EXT_RE = /\.(trayitem|blueprint|bpi|householdbinary|hhi|sgi|room|rmi)$/i;
const MOD_EXT_RE = /\.(package|ts4script)$/i;

function isTrayOnlyCfFile(file: {
  displayName?: string;
  fileName?: string;
  modules?: Array<{ name?: string }>;
}): boolean {
  const mods = file.modules ?? [];
  if (mods.length > 0) {
    const hasModFile = mods.some((m) => m.name && MOD_EXT_RE.test(m.name));
    const hasTrayFile = mods.some((m) => m.name && TRAY_EXT_RE.test(m.name));
    if (!hasModFile && hasTrayFile) return true;
    if (!hasModFile && TRAY_FILE_NAME_RE.test(`${file.displayName ?? ''} ${file.fileName ?? ''}`)) {
      return true;
    }
    return false;
  }
  return TRAY_FILE_NAME_RE.test(`${file.displayName ?? ''} ${file.fileName ?? ''}`);
}

/**
 * Parse LoversLab (Invision Community / IPS) HTML for mod title, version, and last-updated timestamp.
 */
export function parseLoversLabHtml(html: string, url: string): BrowserPageMetadata {
  const lower = html.toLowerCase();
  const isAuthOrChallengePage =
    lower.includes('cf-browser-verification') ||
    lower.includes('just a moment...') ||
    lower.includes('challenges.cloudflare.com') ||
    lower.includes('sign in to continue') ||
    lower.includes('you must be logged in');

  const titleMatch =
    /<h1[^>]*class="[^"]*ipsType_pageTitle[^"]*"[^>]*>([\s\S]*?)<\/h1>/i.exec(html) ??
    /<meta[^>]+property="og:title"[^>]+content="([^"]+)"/i.exec(html) ??
    /<title>([\s\S]*?)<\/title>/i.exec(html);

  const rawTitle = titleMatch ? stripHtml(titleMatch[1]).replace(/\s*-\s*LoversLab.*$/i, '').trim() : null;

  // IPS Downloads typically display "Version X.Y" in a badge, title, or info sidebar
  const versionMatch =
    /<span[^>]*class="[^"]*ipsType_light[^"]*"[^>]*>\s*([^<]{1,40})\s*<\/span>\s*<\/h1>/i.exec(html) ??
    /(?:File\s+Version|Version)\s*<\/strong>\s*(?:<[^>]+>)*\s*([^<\n]{1,40})/i.exec(html) ??
    /(?:Version|v)\s*[:#]?\s*(\d+(?:\.\d+)*[a-z]?)/i.exec(rawTitle ?? '');

  const updatedMatch =
    /(?:Updated|Last\s+Updated)[\s\S]{0,160}?<time[^>]+datetime="([^"]+)"/i.exec(html) ??
    /<time[^>]+datetime="([^"]+)"[^>]*title="[^"]*"/i.exec(html);

  const authorMatch =
    /(?:By|Submitted\s+by)\s*[\s\S]{0,120}?<a[^>]*>([^<]{1,80})<\/a>/i.exec(html);

  const version = versionMatch
    ? stripHtml(versionMatch[1]).trim()
    : rawTitle
      ? extractVersionFromText(rawTitle)
      : null;

  return {
    url,
    site: 'loverslab',
    title: rawTitle,
    author: authorMatch ? stripHtml(authorMatch[1]).trim() : null,
    version: version || null,
    updatedAt: updatedMatch ? updatedMatch[1] : null,
    isAuthOrChallengePage,
  };
}

/**
 * Parse wicked.cc HTML for mod title, version, and last-updated timestamp.
 */
export function parseWickedCcHtml(html: string, url: string): BrowserPageMetadata {
  const lower = html.toLowerCase();
  const isAuthOrChallengePage =
    lower.includes('cf-browser-verification') ||
    lower.includes('just a moment...') ||
    lower.includes('challenges.cloudflare.com') ||
    (lower.includes('18+') && lower.includes('enter') && !lower.includes('download')) ||
    lower.includes('age verification');

  const titleMatch =
    /<meta[^>]+property="og:title"[^>]+content="([^"]+)"/i.exec(html) ??
    /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html) ??
    /<title>([\s\S]*?)<\/title>/i.exec(html);

  const rawTitle = titleMatch
    ? stripHtml(titleMatch[1]).replace(/\s*[|\-–]\s*Wicked\.?CC.*$/i, '').trim()
    : null;

  const versionMatch =
    /(?:Version|Build|Release)\s*[:#]?\s*(?:<[^>]+>\s*)*(v?\d+(?:\.\d+)*[a-z]?)/i.exec(html) ??
    (rawTitle ? /(v\d+(?:\.\d+)*[a-z]?)/i.exec(rawTitle) : null);

  const updatedMatch =
    /(?:Updated|Modified|Released)[\s\S]{0,120}?<time[^>]+datetime="([^"]+)"/i.exec(html) ??
    /<meta[^>]+property="article:modified_time"[^>]+content="([^"]+)"/i.exec(html) ??
    /<time[^>]+datetime="([^"]+)"/i.exec(html);

  const authorMatch =
    /<meta[^>]+name="author"[^>]+content="([^"]+)"/i.exec(html) ??
    /(?:Creator|Author|By)\s*[:]\s*(?:<[^>]+>\s*)*([^<\n]{2,60})/i.exec(html);

  return {
    url,
    site: 'wickedcc',
    title: rawTitle,
    author: authorMatch ? stripHtml(authorMatch[1]).trim() : null,
    version: versionMatch ? stripHtml(versionMatch[1]).trim() : null,
    updatedAt: updatedMatch ? updatedMatch[1] : null,
    isAuthOrChallengePage,
  };
}

/**
 * Extract CurseForge slug from any Sims 4 CurseForge URL:
 *   https://www.curseforge.com/sims4/mods/mc-command-center
 *   https://www.curseforge.com/sims4/create-a-sim/my-hair
 *   https://www.curseforge.com/sims4/build-buy/my-chair
 *   https://www.curseforge.com/sims4/rooms-lots/my-lot
 */
export function extractCurseForgeSlug(url: string): string | null {
  try {
    const parsed = new URL(url);
    const parts = parsed.pathname.split('/').filter(Boolean);
    const simsIdx = parts.findIndex((p) => p.toLowerCase() === 'sims4');
    if (simsIdx !== -1) {
      // /sims4/<category>/<slug>[/files/...]
      const cat = parts[simsIdx + 1]?.toLowerCase();
      const slug = parts[simsIdx + 2];
      if (cat && slug && cat !== 'search' && cat !== 'download') {
        return slug;
      }
    }
    const modsIdx = parts.findIndex((p) => p.toLowerCase() === 'mods');
    if (modsIdx !== -1 && parts[modsIdx + 1]) {
      return parts[modsIdx + 1];
    }
  } catch {
    // ignore
  }
  return null;
}

/**
 * Extract GitHub owner/repo from URLs like https://github.com/Owner/Repo(/releases/...)
 */
export function extractGitHubRepo(url: string): { owner: string; repo: string } | null {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (host !== 'github.com' && host !== 'www.github.com') return null;
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts.length >= 2) {
      return { owner: parts[0], repo: parts[1].replace(/\.git$/i, '') };
    }
  } catch {
    // ignore
  }
  return null;
}

/**
 * Passive background update check for a tracked mod:
 * - CurseForge (when user configured a personal x-api-key): queries CurseForge Core API cleanly
 * - GitHub repo/release URLs: queries public GitHub Releases API cleanly
 * - LoversLab / wicked.cc / Patreon / Itch.io / Generic: tries a polite HTTP GET first; if blocked
 *   by auth, age gate, or Cloudflare verification, marks status as `needs_browser_check` so the
 *   user can check it in 1 click using the authenticated In-App Browser (no anti-bot bypassing!).
 */
export async function checkTrackedModUpdate(
  db: AppDatabase,
  trackedModId: number
): Promise<SiteCheckResult> {
  const mod = db.getTrackedMod(trackedModId);
  if (!mod) throw new Error(`Tracked mod ${trackedModId} not found`);

  const now = new Date().toISOString();

  if (!mod.sourceUrl) {
    return {
      trackedModId: mod.id,
      status: 'unknown',
      remoteVersion: mod.remoteVersion,
      remoteUpdatedAt: mod.remoteUpdatedAt,
      message: 'No source URL linked to this mod yet.',
    };
  }

  const site = mod.sourceSite || detectSourceSite(mod.sourceUrl);
  const settings = db.getSettings();

  // 1. CurseForge Core API (optional personal x-api-key — zero ads required)
  if (site === 'curseforge' && settings.curseforgeApiKey.trim()) {
    return checkCurseForgeApi(db, mod, settings.curseforgeApiKey.trim(), now);
  }

  // 2. GitHub Releases public API for GitHub-hosted Sims 4 mods
  const ghRepo = extractGitHubRepo(mod.sourceUrl);
  if (ghRepo) {
    try {
      const r = await fetch(
        `https://api.github.com/repos/${encodeURIComponent(ghRepo.owner)}/${encodeURIComponent(ghRepo.repo)}/releases/latest`,
        {
          headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': `PlumbobVault/${APP_VERSION}`,
          },
        }
      );
      if (r.ok) {
        const rel = (await r.json()) as {
          tag_name?: string;
          name?: string;
          published_at?: string;
        };
        const version =
          (rel.tag_name && (extractVersionFromText(rel.tag_name) ?? rel.tag_name.trim())) ||
          (rel.name && extractVersionFromText(rel.name)) ||
          rel.tag_name ||
          null;
        return applyMetadataToMod(
          db,
          mod,
          {
            url: mod.sourceUrl,
            site: 'generic',
            title: rel.name || ghRepo.repo,
            author: ghRepo.owner,
            version,
            updatedAt: rel.published_at ?? null,
            isAuthOrChallengePage: false,
          },
          now
        );
      }
    } catch {
      // Fall through to generic HTML fetch
    }
  }

  // 2. Polite HTTP metadata fetch for LoversLab / wicked.cc / CurseForge (no key) / Generic
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    const resp = await fetch(mod.sourceUrl, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    });
    clearTimeout(timer);

    if (resp.status === 401 || resp.status === 403 || resp.status === 429 || resp.status === 503) {
      db.updateTrackedMod(mod.id, {
        lastCheckedAt: now,
        updateStatus: 'needs_browser_check',
        lastError: `Site requires sign-in or browser verification (HTTP ${resp.status}). Open in In-App Browser to check.`,
      });
      return {
        trackedModId: mod.id,
        status: 'needs_browser_check',
        remoteVersion: mod.remoteVersion,
        remoteUpdatedAt: mod.remoteUpdatedAt,
        message: `HTTP ${resp.status} — click "Open in Browser" to check via your signed-in session.`,
      };
    }

    if (!resp.ok) {
      db.updateTrackedMod(mod.id, {
        lastCheckedAt: now,
        updateStatus: 'error',
        lastError: `HTTP ${resp.status} ${resp.statusText}`,
      });
      return {
        trackedModId: mod.id,
        status: 'error',
        remoteVersion: mod.remoteVersion,
        remoteUpdatedAt: mod.remoteUpdatedAt,
        message: `Request failed: HTTP ${resp.status}`,
      };
    }

    const html = await resp.text();
    const meta =
      site === 'loverslab'
        ? parseLoversLabHtml(html, mod.sourceUrl)
        : site === 'wickedcc'
          ? parseWickedCcHtml(html, mod.sourceUrl)
          : parseGenericHtml(html, mod.sourceUrl);

    return applyMetadataToMod(db, mod, meta, now);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    db.updateTrackedMod(mod.id, {
      lastCheckedAt: now,
      updateStatus: 'needs_browser_check',
      lastError: msg,
    });
    return {
      trackedModId: mod.id,
      status: 'needs_browser_check',
      remoteVersion: mod.remoteVersion,
      remoteUpdatedAt: mod.remoteUpdatedAt,
      message: `Background check could not read page (${msg}). Open in In-App Browser to check.`,
    };
  }
}

interface CurseForgeModDto {
  id: number;
  name: string;
  status?: number; // 4 = Approved, 5 = Rejected, 9 = Deleted
  isAvailable?: boolean;
  allowModDistribution?: boolean | null;
  dateModified?: string;
  latestFiles?: Array<{
    displayName?: string;
    fileName?: string;
    fileDate?: string;
    isAvailable?: boolean;
    downloadUrl?: string | null;
    modules?: Array<{ name?: string }>;
  }>;
}

async function checkCurseForgeApi(
  db: AppDatabase,
  mod: TrackedModRecord,
  apiKey: string,
  now: string
): Promise<SiteCheckResult> {
  try {
    const slug = extractCurseForgeSlug(mod.sourceUrl);
    if (!slug && !mod.sourceExternalId) {
      return {
        trackedModId: mod.id,
        status: 'needs_browser_check',
        remoteVersion: mod.remoteVersion,
        remoteUpdatedAt: mod.remoteUpdatedAt,
        message: 'Could not extract CurseForge mod slug from URL. Use In-App Browser.',
      };
    }

    const headers = {
      Accept: 'application/json',
      'x-api-key': apiKey,
    };

    let cfMod: CurseForgeModDto | null = null;

    if (mod.sourceExternalId) {
      const r = await fetch(`https://api.curseforge.com/v1/mods/${mod.sourceExternalId}`, {
        headers,
      });
      if (r.status === 401 || r.status === 403) {
        throw new Error(
          `CurseForge API rejected your API key (HTTP ${r.status}). Verify x-api-key in Settings.`
        );
      }
      if (r.ok) {
        const json = (await r.json()) as { data?: CurseForgeModDto };
        cfMod = json.data ?? null;
      }
    }

    if (!cfMod && slug) {
      const searchUrl = `https://api.curseforge.com/v1/mods/search?gameId=${SIMS4_CURSEFORGE_GAME_ID}&slug=${encodeURIComponent(slug)}`;
      const r = await fetch(searchUrl, { headers });
      if (r.status === 401 || r.status === 403) {
        throw new Error(
          `CurseForge API rejected your API key (HTTP ${r.status}). Verify x-api-key in Settings.`
        );
      }
      if (!r.ok) {
        throw new Error(`CurseForge API returned HTTP ${r.status}`);
      }
      const json = (await r.json()) as { data?: CurseForgeModDto[] };
      cfMod = json.data?.[0] ?? null;
    }

    if (!cfMod) {
      db.updateTrackedMod(mod.id, {
        lastCheckedAt: now,
        updateStatus: 'needs_browser_check',
        lastError: 'Mod not found via CurseForge API.',
      });
      return {
        trackedModId: mod.id,
        status: 'needs_browser_check',
        remoteVersion: mod.remoteVersion,
        remoteUpdatedAt: mod.remoteUpdatedAt,
        message: 'Mod not found via CurseForge API — open in In-App Browser instead.',
      };
    }

    const availableFiles = (cfMod.latestFiles ?? []).filter((f) => f.isAvailable !== false);
    if (
      cfMod.isAvailable === false ||
      (cfMod.status !== undefined && cfMod.status !== 4) ||
      availableFiles.length === 0
    ) {
      const msg =
        'Removed / unavailable on CurseForge (404 — may have been a deleted re-upload). Click Fix Match to link the real creator page or Unmatch.';
      db.updateTrackedMod(mod.id, {
        lastCheckedAt: now,
        updateStatus: 'error',
        directDownloadStatus: 'opt_out',
        lastError: msg,
      });
      return {
        trackedModId: mod.id,
        status: 'error',
        remoteVersion: mod.remoteVersion,
        remoteUpdatedAt: mod.remoteUpdatedAt,
        message: msg,
      };
    }

    const nonTrayFiles = availableFiles.filter((f) => !isTrayOnlyCfFile(f));
    const pool =
      nonTrayFiles.length > 0
        ? nonTrayFiles
        : availableFiles.length > 0
          ? availableFiles
          : (cfMod.latestFiles ?? []);
    const latestFile = [...pool].sort((a, b) => {
      const ta = a.fileDate ? Date.parse(a.fileDate) : 0;
      const tb = b.fileDate ? Date.parse(b.fileDate) : 0;
      return tb - ta;
    })[0];

    const remoteVersion =
      (latestFile?.displayName && extractVersionFromText(latestFile.displayName)) ??
      (latestFile?.fileName && extractVersionFromText(latestFile.fileName)) ??
      latestFile?.displayName ??
      latestFile?.fileName ??
      cfMod.dateModified ??
      null;
    const remoteUpdatedAt = latestFile?.fileDate ?? cfMod.dateModified ?? null;
    const hasUpdate = isVersionDifferent(mod.installedVersion, remoteVersion);
    const status = remoteVersion ? (hasUpdate ? 'update_available' : 'up_to_date') : 'unknown';

    const directDownloadStatus =
      cfMod.allowModDistribution === false
        ? 'opt_out'
        : latestFile?.downloadUrl
          ? 'allowed'
          : latestFile && latestFile.downloadUrl === null
            ? 'opt_out'
            : 'unknown';

    db.updateTrackedMod(mod.id, {
      sourceExternalId: String(cfMod.id),
      remoteVersion,
      remoteUpdatedAt,
      lastCheckedAt: now,
      updateStatus: status,
      directDownloadStatus,
      lastError: null,
    });

    const optOutNote =
      directDownloadStatus === 'opt_out'
        ? ' (Creator disabled 3rd-party API downloads — use Open in Browser.)'
        : '';

    return {
      trackedModId: mod.id,
      status,
      remoteVersion,
      remoteUpdatedAt,
      detectedTitle: cfMod.name,
      directDownloadUrl: latestFile?.downloadUrl ?? null,
      message: hasUpdate
        ? `Update available: ${remoteVersion}${optOutNote}`
        : `Up to date (${remoteVersion ?? 'checked'}).${optOutNote}`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    db.updateTrackedMod(mod.id, {
      lastCheckedAt: now,
      updateStatus: 'error',
      lastError: msg,
    });
    return {
      trackedModId: mod.id,
      status: 'error',
      remoteVersion: mod.remoteVersion,
      remoteUpdatedAt: mod.remoteUpdatedAt,
      message: msg,
    };
  }
}

export function applyMetadataToMod(
  db: AppDatabase,
  mod: TrackedModRecord,
  meta: BrowserPageMetadata,
  now = new Date().toISOString()
): SiteCheckResult {
  if (meta.isAuthOrChallengePage) {
    db.updateTrackedMod(mod.id, {
      lastCheckedAt: now,
      updateStatus: 'needs_browser_check',
      lastError: 'Page requires sign-in, 18+ age verification, or Cloudflare check in the In-App Browser.',
    });
    return {
      trackedModId: mod.id,
      status: 'needs_browser_check',
      remoteVersion: mod.remoteVersion,
      remoteUpdatedAt: mod.remoteUpdatedAt,
      message: 'Sign-in or age gate detected — complete it in the In-App Browser, then click "Read Version".',
    };
  }

  const remoteVersion = meta.version ?? meta.updatedAt ?? null;
  if (!remoteVersion) {
    db.updateTrackedMod(mod.id, {
      lastCheckedAt: now,
      updateStatus: 'needs_browser_check',
      lastError: 'No version or update date detected automatically on page.',
    });
    return {
      trackedModId: mod.id,
      status: 'needs_browser_check',
      remoteVersion: mod.remoteVersion,
      remoteUpdatedAt: meta.updatedAt ?? mod.remoteUpdatedAt,
      detectedTitle: meta.title,
      message: 'Opened page cleanly, but no explicit version string was detected.',
    };
  }

  const hasUpdate = isVersionDifferent(mod.installedVersion, remoteVersion);
  const status = hasUpdate ? 'update_available' : 'up_to_date';

  db.updateTrackedMod(mod.id, {
    remoteVersion,
    remoteUpdatedAt: meta.updatedAt ?? mod.remoteUpdatedAt,
    lastCheckedAt: now,
    updateStatus: status,
    lastError: null,
  });

  return {
    trackedModId: mod.id,
    status,
    remoteVersion,
    remoteUpdatedAt: meta.updatedAt,
    detectedTitle: meta.title,
    message: hasUpdate
      ? `Update available: ${remoteVersion} (installed: ${mod.installedVersion ?? 'unset'})`
      : `Up to date (${remoteVersion})`,
  };
}

function parseGenericHtml(html: string, url: string): BrowserPageMetadata {
  const lower = html.toLowerCase();
  const isAuthOrChallengePage =
    lower.includes('cf-browser-verification') ||
    lower.includes('just a moment...') ||
    lower.includes('challenges.cloudflare.com');

  const titleMatch =
    /<meta[^>]+property="og:title"[^>]+content="([^"]+)"/i.exec(html) ??
    /<meta[^>]+name="twitter:title"[^>]+content="([^"]+)"/i.exec(html) ??
    /<title>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleMatch
    ? stripHtml(titleMatch[1])
        .replace(/\s*[|\-–]\s*(Patreon|itch\.io|Tumblr|GitHub|CurseForge).*$/i, '')
        .trim()
    : null;
  const authorMatch =
    /<meta[^>]+name="author"[^>]+content="([^"]+)"/i.exec(html) ??
    /<meta[^>]+property="og:site_name"[^>]+content="([^"]+)"/i.exec(html);
  const rawAuthor = authorMatch ? stripHtml(authorMatch[1]).trim() : null;
  const author =
    rawAuthor && !/^(patreon|itch\.io|tumblr|github|curseforge)$/i.test(rawAuthor)
      ? rawAuthor
      : null;

  const versionMatch =
    /(?:Latest\s+Version|Version)\s*[:#]?\s*(?:<[^>]+>\s*)*(v?\d+(?:\.\d+)*[a-z]?)/i.exec(html);
  const version =
    (title && extractVersionFromText(title)) ??
    (versionMatch ? stripHtml(versionMatch[1]).trim() : null);

  const updatedMatch =
    /<meta[^>]+property="article:modified_time"[^>]+content="([^"]+)"/i.exec(html) ??
    /<time[^>]+datetime="([^"]+)"/i.exec(html);

  return {
    url,
    site: detectSourceSite(url),
    title,
    author,
    version,
    updatedAt: updatedMatch ? updatedMatch[1] : null,
    isAuthOrChallengePage,
  };
}

/**
 * Probe any mod source URL (CurseForge, LoversLab, wicked.cc, GitHub, Patreon, Itch.io, etc.)
 * to auto-fill Name, Author, Platform, Version, and external ID when manually assigning or fixing a match.
 */
export async function probeModSourceUrl(
  rawUrl: string,
  curseforgeApiKey: string,
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<UrlProbeResult> {
  const trimmed = rawUrl.trim();
  const normalized = normalizeModSourceUrl(
    /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  );
  const site = detectSourceSite(normalized);

  // 1. CurseForge API lookup by slug when key is configured
  if (site === 'curseforge' && curseforgeApiKey.trim()) {
    const slug = extractCurseForgeSlug(normalized);
    if (slug) {
      const r = await fetchImpl(
        `https://api.curseforge.com/v1/mods/search?gameId=${SIMS4_CURSEFORGE_GAME_ID}&slug=${encodeURIComponent(slug)}`,
        {
          headers: {
            Accept: 'application/json',
            'x-api-key': curseforgeApiKey.trim(),
          },
        }
      );
      if (r.status === 401 || r.status === 403) {
        return {
          ok: false,
          canonicalUrl: normalized,
          sourceSite: 'curseforge',
          sourceExternalId: null,
          title: null,
          author: null,
          version: null,
          updatedAt: null,
          directDownloadStatus: 'unknown',
          requiresBrowser: false,
          message: `CurseForge API rejected your API key (HTTP ${r.status}).`,
        };
      }
      if (r.ok) {
        const json = (await r.json()) as {
          data?: Array<
            CurseForgeModDto & {
              authors?: Array<{ name?: string }>;
              links?: { websiteUrl?: string };
            }
          >;
        };
        const cfMod = json.data?.[0];
        if (cfMod) {
          const availableFiles = (cfMod.latestFiles ?? []).filter((f) => f.isAvailable !== false);
          const nonTrayFiles = availableFiles.filter((f) => !isTrayOnlyCfFile(f));
          const pool =
            nonTrayFiles.length > 0
              ? nonTrayFiles
              : availableFiles.length > 0
                ? availableFiles
                : (cfMod.latestFiles ?? []);
          const latestFile = [...pool].sort((a, b) => {
            const ta = a.fileDate ? Date.parse(a.fileDate) : 0;
            const tb = b.fileDate ? Date.parse(b.fileDate) : 0;
            return tb - ta;
          })[0];
          const version =
            (latestFile?.displayName && extractVersionFromText(latestFile.displayName)) ??
            (latestFile?.fileName && extractVersionFromText(latestFile.fileName)) ??
            latestFile?.displayName ??
            null;
          const directDownloadStatus: DirectDownloadStatus =
            cfMod.allowModDistribution === false
              ? 'opt_out'
              : latestFile?.downloadUrl
                ? 'allowed'
                : latestFile && latestFile.downloadUrl === null
                  ? 'opt_out'
                  : 'unknown';
          return {
            ok: true,
            canonicalUrl: cfMod.links?.websiteUrl || normalized,
            sourceSite: 'curseforge',
            sourceExternalId: String(cfMod.id),
            title: cfMod.name,
            author: cfMod.authors?.[0]?.name || null,
            version,
            updatedAt: latestFile?.fileDate ?? cfMod.dateModified ?? null,
            directDownloadStatus,
            requiresBrowser: false,
            message: `Fetched "${cfMod.name}" from CurseForge API.`,
          };
        }
      }
    }
  }

  // 2. GitHub Releases public API
  const gh = extractGitHubRepo(normalized);
  if (gh) {
    try {
      const r = await fetchImpl(
        `https://api.github.com/repos/${encodeURIComponent(gh.owner)}/${encodeURIComponent(gh.repo)}/releases/latest`,
        {
          headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': `PlumbobVault/${APP_VERSION}`,
          },
        }
      );
      if (r.ok) {
        const rel = (await r.json()) as {
          tag_name?: string;
          name?: string;
          published_at?: string;
        };
        const version =
          (rel.tag_name && (extractVersionFromText(rel.tag_name) ?? rel.tag_name.trim())) ||
          (rel.name && extractVersionFromText(rel.name)) ||
          rel.tag_name ||
          null;
        return {
          ok: true,
          canonicalUrl: normalized,
          sourceSite: 'generic',
          sourceExternalId: null,
          title: gh.repo,
          author: gh.owner,
          version,
          updatedAt: rel.published_at ?? null,
          directDownloadStatus: 'unknown',
          requiresBrowser: false,
          message: `Fetched latest GitHub release (${version ?? 'unversioned'}) for ${gh.owner}/${gh.repo}.`,
        };
      }
    } catch {
      // fall through to HTML fetch
    }
  }

  // 3. Polite HTTP GET for LoversLab, wicked.cc, Patreon, Itch.io, Tumblr, creator blogs
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    const resp = await fetchImpl(normalized, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    });
    clearTimeout(timer);

    if (resp.status === 401 || resp.status === 403 || resp.status === 429 || resp.status === 503) {
      return {
        ok: false,
        canonicalUrl: normalized,
        sourceSite: site,
        sourceExternalId: null,
        title: null,
        author: null,
        version: null,
        updatedAt: null,
        directDownloadStatus: 'unknown',
        requiresBrowser: true,
        message: `Page requires sign-in or browser verification (HTTP ${resp.status}). Open it in the In-App Browser and click "Link Page to Local Mod" instead.`,
      };
    }

    if (!resp.ok) {
      return {
        ok: false,
        canonicalUrl: normalized,
        sourceSite: site,
        sourceExternalId: null,
        title: null,
        author: null,
        version: null,
        updatedAt: null,
        directDownloadStatus: 'unknown',
        requiresBrowser: false,
        message: `Could not fetch URL (HTTP ${resp.status} ${resp.statusText}).`,
      };
    }

    const html = await resp.text();
    const meta =
      site === 'loverslab'
        ? parseLoversLabHtml(html, normalized)
        : site === 'wickedcc'
          ? parseWickedCcHtml(html, normalized)
          : parseGenericHtml(html, normalized);

    if (meta.isAuthOrChallengePage) {
      return {
        ok: false,
        canonicalUrl: normalized,
        sourceSite: site,
        sourceExternalId: null,
        title: meta.title,
        author: meta.author,
        version: null,
        updatedAt: null,
        directDownloadStatus: 'unknown',
        requiresBrowser: true,
        message:
          'Page is behind a login or age gate. Open it in the In-App Browser and click "Link Page to Local Mod" to read details from your signed-in session.',
      };
    }

    return {
      ok: true,
      canonicalUrl: normalized,
      sourceSite: site,
      sourceExternalId: null,
      title: meta.title,
      author: meta.author,
      version: meta.version,
      updatedAt: meta.updatedAt,
      directDownloadStatus: 'unknown',
      requiresBrowser: false,
      message: meta.title
        ? `Fetched metadata for "${meta.title}"${meta.version ? ` (${meta.version})` : ''}.`
        : 'Page reached cleanly — fill in any missing fields below.',
    };
  } catch (err) {
    return {
      ok: false,
      canonicalUrl: normalized,
      sourceSite: site,
      sourceExternalId: null,
      title: null,
      author: null,
      version: null,
      updatedAt: null,
      directDownloadStatus: 'unknown',
      requiresBrowser: true,
      message: `Could not reach URL in background (${err instanceof Error ? err.message : String(err)}). You can still save the URL or link it from the In-App Browser.`,
    };
  }
}

function stripHtml(raw: string): string {
  return raw
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .normalize('NFKC')
    .replace(/[\u200B-\u200D\uFEFF\uFE0E\uFE0F]/g, '')
    .replace(/[\p{Extended_Pictographic}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * JavaScript snippet evaluated inside the live Electron In-App Browser (<webview>)
 * when reading metadata from an authenticated LoversLab / wicked.cc / CurseForge tab.
 * Uses innerText (ignoring embedded <style>/<script> tags) and NFKC normalization so
 * fancy Unicode fonts, inline CSS, and decorative emojis are never injected into metadata.
 */
export const BROWSER_PAGE_INSPECT_SCRIPT = `(() => {
  const cleanMetaText = (raw) => {
    if (!raw) return null;
    const cleaned = String(raw)
      .normalize('NFKC')
      .replace(/[\\u200B-\\u200D\\uFEFF\\uFE0E\\uFE0F]/g, '')
      .replace(/[^\\p{L}\\p{N}\\p{P}\\p{Zs}+&#/@_-]/gu, '')
      .replace(/\\s+/g, ' ')
      .trim();
    return cleaned || null;
  };

  const url = window.location.href;
  const host = window.location.hostname.toLowerCase();
  let site = 'generic';
  if (host.includes('loverslab.com')) site = 'loverslab';
  else if (host.includes('wicked.cc')) site = 'wickedcc';
  else if (host.includes('curseforge.com')) site = 'curseforge';

  const bodyText = (document.body?.innerText || '').slice(0, 12000);
  const lower = bodyText.toLowerCase();
  const isAuthOrChallengePage =
    !!document.querySelector('#challenge-running, #cf-wrapper') ||
    document.title.toLowerCase().includes('just a moment') ||
    (site === 'wickedcc' && lower.includes('18+') && lower.includes('age') && !lower.includes('download'));

  const h1El = document.querySelector('h1');
  const h1 = h1El ? (h1El.innerText || '').trim() : null;
  const ogTitle = document.querySelector('meta[property="og:title"]')?.getAttribute('content')?.trim() || null;
  const rawTitle = (h1 || ogTitle || document.title || '')
    .replace(/\\s*[-|–]\\s*(LoversLab|Wicked\\.?CC|CurseForge).*$/i, '')
    .trim();
  const title = cleanMetaText(rawTitle);

  let version = null;
  const versionRegexes = [
    /(?:File\\s+Version|Latest\\s+Version|Version)\\s*[:#]?\\s*(v?\\d+(?:\\.\\d+)*[a-z]?)/i,
    /\\b(v\\d+(?:\\.\\d+)*[a-z]?)\\b/i
  ];
  for (const rx of versionRegexes) {
    const m = rx.exec(title || '') || rx.exec(bodyText);
    if (m) { version = cleanMetaText(m[1]); break; }
  }

  const timeEl = document.querySelector('time[datetime]');
  const updatedAt = timeEl ? timeEl.getAttribute('datetime') : null;

  let rawAuthor = document.querySelector('meta[name="author"]')?.getAttribute('content')?.trim() || null;
  if (!rawAuthor && site === 'loverslab') {
    const llAuthorEl =
      document.querySelector('.ipsPhotoPanel .ipsType_blendLinks a[href*="/profile/"]') ||
      document.querySelector('.ipsPageHeader a[href*="/profile/"]') ||
      document.querySelector('[data-role="fileAuthor"] a') ||
      document.querySelector('a[href*="/profile/"][data-ipshover]');
    rawAuthor = (llAuthorEl?.innerText || llAuthorEl?.textContent || '').trim() || null;
  }
  if (!rawAuthor && site === 'wickedcc') {
    const wccAuthorEl =
      document.querySelector('a[href*="/creator/"], a[href*="/author/"], a[href*="/user/"], .creator-name, .author-name');
    rawAuthor = (wccAuthorEl?.innerText || wccAuthorEl?.textContent || '').trim() || null;
  }
  if (!rawAuthor && site === 'curseforge') {
    const cfAuthorEl = document.querySelector('a[href*="/members/"]');
    rawAuthor = (cfAuthorEl?.innerText || cfAuthorEl?.textContent || '').trim() || null;
  }
  const author = cleanMetaText(rawAuthor);

  return {
    url,
    site,
    title,
    author,
    version,
    updatedAt,
    isAuthOrChallengePage
  };
})()`;
