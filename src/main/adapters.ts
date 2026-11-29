import type {
  BrowserPageMetadata,
  DirectDownloadStatus,
  ModRequirement,
  RemoteFileCandidate,
  SiteCheckResult,
  TrackedModRecord,
  UrlProbeResult,
} from '../shared/types';
import {
  canonicalSourceUrlKey,
  detectSourceSite,
  extractNewestDateFromText,
  extractVersionFromText,
  isVersionDifferent,
  normalizeModSourceUrl,
  parseDateVersionToIso,
  pickBestRemoteFileForMod,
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

const NON_MOD_REQ_HOST_RE =
  /(?:discord\.gg|discord\.com|twitter\.com|x\.com|instagram\.com|youtube\.com|youtu\.be|ko-fi\.com|paypal\.me|buymeacoffee\.com|paypal\.com)/i;

/**
 * Extract mod requirements/dependencies declared in mod description HTML, e.g.:
 *   "Requirements: <a href="...">Lot51 core library</a>, <a href="...">AWE Pornography Career</a>, and <a href="...">WickedWhims</a>"
 */
export function extractRequirementsFromHtml(html: string): ModRequirement[] {
  const results: ModRequirement[] = [];
  const seen = new Set<string>();

  const pushReq = (rawName: string, rawUrl?: string | null) => {
    const clean = stripHtml(rawName)
      .replace(/^[\s,;•*\-–]+|[\s,;•*\-–.]+$/g, '')
      .replace(/^(?:and|or)\s+/i, '')
      .trim();
    if (!clean || clean.length < 2 || clean.length > 90) return;
    if (/^(?:here|link|click here|download|patreon|discord|none|n\/a)$/i.test(clean)) return;
    const url = rawUrl && /^https?:\/\//i.test(rawUrl) && !NON_MOD_REQ_HOST_RE.test(rawUrl)
      ? rawUrl
      : null;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    results.push({ name: clean, url });
  };

  for (const m of html.matchAll(
    /(?:requirements?|requires|required\s+mods?|dependencies)\s*:?\s*(?:<\/(?:strong|b|u|span|em|h[1-6])>\s*)*([\s\S]{1,900}?)(?:<\/p>|<\/div>|<\/ul>|<\/ol>|<hr|translations?\s*:|thanks\s+to|changelog|credits?\s*:)/gi
  )) {
    const block = m[1];
    let foundLink = false;
    for (const a of block.matchAll(/<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
      const href = a[1];
      if (NON_MOD_REQ_HOST_RE.test(href) || /\/profile\//i.test(href)) continue;
      const label = stripHtml(a[2]);
      if (label) {
        pushReq(label, href);
        foundLink = true;
      }
    }
    if (!foundLink) {
      const plain = stripHtml(block);
      for (const part of plain.split(/,|;|\band\b|\n/i)) {
        pushReq(part, null);
      }
    }
    if (results.length >= 10) break;
  }

  return results.slice(0, 10);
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
    lower.includes('enable javascript and cookies to continue') ||
    lower.includes('sign in to continue') ||
    lower.includes('you must be logged in');

  const h1Match =
    /<h1[^>]*class="[^"]*ipsType_pageTitle[^"]*"[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
  const titleMatch =
    h1Match ??
    /<meta[^>]+property="og:title"[^>]+content="([^"]+)"/i.exec(html) ??
    /<title>([\s\S]*?)<\/title>/i.exec(html);

  const rawTitle = titleMatch ? stripHtml(titleMatch[1]).replace(/\s*-\s*LoversLab.*$/i, '').trim() : null;

  // 1. Authoritative IPS Downloads header version badge inside <h1> (e.g. <span class="ipsType_light">3.2.0</span>)
  let ipsHeaderVersion: string | null = null;
  if (h1Match) {
    const badgeMatch =
      /<span[^>]*class="[^"]*ipsType_light[^"]*"[^>]*>([\s\S]{1,80}?)<\/span>/i.exec(h1Match[1]);
    if (badgeMatch) {
      const candidate = stripHtml(badgeMatch[1]).trim();
      if (candidate && candidate.length <= 40 && /\d/.test(candidate)) {
        ipsHeaderVersion = candidate;
      }
    }
  }

  // 2. Authoritative IPS Downloads "What's New in Version X.Y.Z" heading
  const whatsNewMatch =
    /what(?:'|&#39;|&rsquo;|’)s\s+new\s+in\s+version\s+([a-z0-9._-]*\d[a-z0-9._-]*)/i.exec(
      stripHtml(html)
    );

  // 3. Version inside the page title itself (e.g. "Adult Work Enterprises - Pornography Career 3.2.0")
  const titleVersion = rawTitle ? extractVersionFromText(rawTitle) : null;

  // 4. IPS File Information sidebar fallback (only if none of the authoritative sources matched)
  const sidebarVersionMatch =
    /(?:File\s+Version|Version)\s*<\/strong>\s*(?:<[^>]+>)*\s*([^<\n]{1,40})/i.exec(html);
  const sidebarVersion = sidebarVersionMatch ? stripHtml(sidebarVersionMatch[1]).trim() : null;

  const updatedMatch =
    /(?:Updated|Last\s+Updated)[\s\S]{0,160}?<time[^>]+datetime="([^"]+)"/i.exec(html) ??
    /<time[^>]+datetime="([^"]+)"[^>]*title="[^"]*"/i.exec(html);

  const authorMatch =
    /(?:By|Submitted\s+by)\s*[\s\S]{0,120}?<a[^>]*>([^<]{1,80})<\/a>/i.exec(html);

  const version =
    ipsHeaderVersion ??
    (whatsNewMatch ? whatsNewMatch[1].trim() : null) ??
    titleVersion ??
    (sidebarVersion && /\d/.test(sidebarVersion) ? sidebarVersion : null);

  const remoteFiles = parseLoversLabDownloadFilesHtml(html);
  const requirements = extractRequirementsFromHtml(html);

  return {
    url,
    site: 'loverslab',
    title: rawTitle,
    author: authorMatch ? stripHtml(authorMatch[1]).trim() : null,
    version: version || null,
    updatedAt: updatedMatch ? updatedMatch[1] : null,
    remoteFiles: remoteFiles.length > 0 ? remoteFiles : undefined,
    requirements: requirements.length > 0 ? requirements : undefined,
    isAuthOrChallengePage,
  };
}

/**
 * Parse LoversLab's "?do=download" multi-file modal HTML (or embedded download list)
 * into individual downloadable files + extracted versions (e.g. "AWE-Core 1.2.1.zip",
 * "AWE-ActorAndProducerCareers 3.2.0.zip").
 */
export function parseLoversLabDownloadFilesHtml(html: string): RemoteFileCandidate[] {
  const seen = new Set<string>();
  const out: RemoteFileCandidate[] = [];

  const addCandidate = (rawName: string) => {
    const clean = stripHtml(rawName).trim();
    if (!clean || clean.length > 160) return;
    if (!/\.(zip|rar|7z|package|ts4script)$/i.test(clean)) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);

    const rawVer = extractVersionFromText(clean);
    const iso = rawVer ? parseDateVersionToIso(rawVer) : null;
    out.push({
      fileName: clean,
      version: iso ?? rawVer ?? null,
    });
  };

  for (const m of html.matchAll(
    />\s*([^<>\r\n]{2,150}\.(?:zip|rar|7z|package|ts4script))\s*</gi
  )) {
    addCandidate(m[1]);
  }
  return out;
}

async function fetchLoversLabDownloadFiles(
  sourceUrl: string,
  pageFetchImpl: typeof fetch
): Promise<RemoteFileCandidate[]> {
  try {
    const u = new URL(normalizeModSourceUrl(sourceUrl));
    u.searchParams.set('do', 'download');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8_000);
    const resp = await pageFetchImpl(u.toString(), {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'X-Requested-With': 'XMLHttpRequest',
      },
    });
    clearTimeout(timer);
    if (!resp.ok) return [];
    const dlHtml = await resp.text();
    return parseLoversLabDownloadFilesHtml(dlHtml);
  } catch {
    return [];
  }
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
  trackedModId: number,
  pageFetchImpl: typeof fetch = globalThis.fetch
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
          assets?: Array<{ name?: string; updated_at?: string }>;
        };
        const version =
          (rel.tag_name && (extractVersionFromText(rel.tag_name) ?? rel.tag_name.trim())) ||
          (rel.name && extractVersionFromText(rel.name)) ||
          rel.tag_name ||
          null;
        const remoteFiles: RemoteFileCandidate[] = (rel.assets ?? [])
          .filter((a) => a.name && /\.(zip|rar|7z|package|ts4script)$/i.test(a.name))
          .map((a) => {
            const fname = a.name!.trim();
            const rawV = extractVersionFromText(fname);
            const iso = rawV ? parseDateVersionToIso(rawV) : null;
            return {
              fileName: fname,
              version: iso ?? rawV ?? version,
              updatedAt: a.updated_at ?? rel.published_at ?? null,
            };
          });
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
            remoteFiles: remoteFiles.length > 0 ? remoteFiles : undefined,
            isAuthOrChallengePage: false,
          },
          now
        );
      }
    } catch {
      // Fall through to generic HTML fetch
    }
  }

  // 3. Polite HTTP metadata fetch for LoversLab / wicked.cc / Patreon / CurseForge (no key) / Generic
  //    Uses the authenticated In-App Browser session (persist:mod-browser) when available so
  //    existing sign-in cookies & Cloudflare clearance are respected cleanly.
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    const resp = await pageFetchImpl(mod.sourceUrl, {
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
        lastError: `Cloudflare or sign-in verification required (HTTP ${resp.status}). Open in In-App Browser or use Browser Queue to check.`,
      });
      return {
        trackedModId: mod.id,
        status: 'needs_browser_check',
        remoteVersion: mod.remoteVersion,
        remoteUpdatedAt: mod.remoteUpdatedAt,
        message: `HTTP ${resp.status} — click "Open in Browser" (or Browser Queue) to check via your signed-in session.`,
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
          : site === 'patreon'
            ? parsePatreonHtml(html, mod.sourceUrl)
            : parseGenericHtml(html, mod.sourceUrl);

    // For multi-file / shared-URL LoversLab mods, also inspect the "?do=download" file list
    // using the same signed-in session so each tracked mod checks its own individual download file
    if (site === 'loverslab' && !meta.isAuthOrChallengePage) {
      const modKey = canonicalSourceUrlKey(mod.sourceUrl);
      const siblings = db
        .listTrackedMods()
        .filter((m) => m.sourceUrl && canonicalSourceUrlKey(m.sourceUrl) === modKey);
      if (mod.sourceFilePattern || siblings.length > 1) {
        const dlFiles = await fetchLoversLabDownloadFiles(mod.sourceUrl, pageFetchImpl);
        if (dlFiles.length > 0) {
          meta.remoteFiles = dlFiles;
        }
      }
    }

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

  const remoteFiles = meta.remoteFiles ?? [];
  const modKey = mod.sourceUrl ? canonicalSourceUrlKey(mod.sourceUrl) : '';
  const isSharedUrl = Boolean(
    modKey &&
      db
        .listTrackedMods()
        .filter((m) => m.sourceUrl && canonicalSourceUrlKey(m.sourceUrl) === modKey).length > 1
  );
  const ownedFileNames = db.listFilesForTrackedMod(mod.id).map((f) => f.fileName);

  let matchedRemoteFile: RemoteFileCandidate | null = null;
  if (remoteFiles.length > 0 && (mod.sourceFilePattern || isSharedUrl || remoteFiles.length > 1)) {
    matchedRemoteFile = pickBestRemoteFileForMod(
      remoteFiles,
      {
        name: mod.name,
        sourceFilePattern: mod.sourceFilePattern,
        ownedFileNames,
      },
      isSharedUrl
    );
  }

  // If the user explicitly linked this tracked mod to a specific download file pattern
  // (e.g. "AWE-Core") on a multi-file page, never overwrite its version with the main page's
  // unrelated version when the individual file list wasn't visible yet!
  if (mod.sourceFilePattern && !matchedRemoteFile) {
    const hint =
      meta.site === 'loverslab'
        ? `File matching "${mod.sourceFilePattern}" wasn't visible on the main page — click "Download this file" to open the file list popup, then click "Read Version from Page".`
        : `No download attachment matching "${mod.sourceFilePattern}" was found on this page.`;
    db.updateTrackedMod(mod.id, {
      lastCheckedAt: now,
      updateStatus: 'needs_browser_check',
      lastError: hint,
    });
    return {
      trackedModId: mod.id,
      status: 'needs_browser_check',
      remoteVersion: mod.remoteVersion,
      remoteUpdatedAt: meta.updatedAt ?? mod.remoteUpdatedAt,
      detectedTitle: meta.title,
      message: hint,
    };
  }

  const remoteVersion = matchedRemoteFile?.version ?? meta.version ?? meta.updatedAt ?? null;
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
  const effectiveUpdatedAt = matchedRemoteFile?.updatedAt ?? meta.updatedAt ?? mod.remoteUpdatedAt;

  db.updateTrackedMod(mod.id, {
    remoteVersion,
    remoteUpdatedAt: effectiveUpdatedAt,
    lastCheckedAt: now,
    updateStatus: status,
    lastError: null,
  });

  const fileTag = matchedRemoteFile ? ` [${matchedRemoteFile.fileName}]` : '';
  return {
    trackedModId: mod.id,
    status,
    remoteVersion,
    remoteUpdatedAt: effectiveUpdatedAt,
    detectedTitle: meta.title,
    message: hasUpdate
      ? `Update available: ${remoteVersion}${fileTag} (installed: ${mod.installedVersion ?? 'unset'})`
      : `Up to date (${remoteVersion})${fileTag}`,
  };
}

/**
 * Apply live In-App Browser page inspection metadata to the active tracked mod AND—when
 * multiple tracked mods share the exact same source page URL and individual download files
 * are visible (e.g. LoversLab "Download your files" modal or Patreon Attachments)—update
 * every sibling tracked mod on that page with its own matching file's version in one shot!
 */
export function applyBrowserMetadataToMatchingMods(
  db: AppDatabase,
  primaryModId: number,
  meta: BrowserPageMetadata,
  now = new Date().toISOString()
): SiteCheckResult {
  const primary = db.getTrackedMod(primaryModId);
  if (!primary) throw new Error(`Tracked mod ${primaryModId} not found`);

  const primaryRes = applyMetadataToMod(db, primary, meta, now);
  if (meta.isAuthOrChallengePage || !meta.remoteFiles || meta.remoteFiles.length === 0) {
    return primaryRes;
  }

  const primaryKey = primary.sourceUrl
    ? canonicalSourceUrlKey(primary.sourceUrl)
    : canonicalSourceUrlKey(meta.url);
  if (!primaryKey) return primaryRes;

  const siblings = db
    .listTrackedMods()
    .filter(
      (m) =>
        m.id !== primary.id &&
        m.sourceUrl &&
        canonicalSourceUrlKey(m.sourceUrl) === primaryKey
    );

  if (siblings.length === 0) return primaryRes;

  const summaryParts = [
    `${primary.name}: ${primaryRes.remoteVersion ?? primaryRes.status}`,
  ];
  for (const sib of siblings) {
    const r = applyMetadataToMod(db, sib, meta, now);
    if (r.status === 'up_to_date' || r.status === 'update_available') {
      summaryParts.push(`${sib.name}: ${r.remoteVersion ?? r.status}`);
    }
  }

  if (summaryParts.length > 1) {
    return {
      ...primaryRes,
      message: `Checked ${summaryParts.length} mods on this page — ${summaryParts.join(' · ')}`,
    };
  }
  return primaryRes;
}

/**
 * Parse Patreon post HTML (including embedded __NEXT_DATA__/JSON attachments, edited_at,
 * and post body UPDATES/changelog dates) so edited master posts reflect their true latest
 * attachment or changelog date instead of their original publish date.
 */
export function parsePatreonHtml(html: string, url: string): BrowserPageMetadata {
  const lower = html.toLowerCase();
  const isAuthOrChallengePage =
    lower.includes('cf-browser-verification') ||
    lower.includes('just a moment...') ||
    lower.includes('challenges.cloudflare.com');

  const titleMatch =
    /<meta[^>]+property="og:title"[^>]+content="([^"]+)"/i.exec(html) ??
    /<meta[^>]+name="twitter:title"[^>]+content="([^"]+)"/i.exec(html) ??
    /<title>([\s\S]*?)<\/title>/i.exec(html);

  let rawTitle = titleMatch ? stripHtml(titleMatch[1]) : null;
  let author: string | null = null;
  if (rawTitle) {
    const patreonTitleParts = /^(.+?)\s*\|\s*([^|]+?)\s+on\s+Patreon$/i.exec(rawTitle);
    if (patreonTitleParts) {
      rawTitle = patreonTitleParts[1].trim();
      author = patreonTitleParts[2].trim();
    } else {
      rawTitle = rawTitle.replace(/\s*[|\-–]\s*Patreon.*$/i, '').trim();
    }
  }

  // 1. Scan attachment filenames embedded in HTML or Patreon SSR JSON (e.g. "file_name":"..._03_21_2026.zip")
  const attachmentNames: string[] = [];
  for (const m of html.matchAll(
    /"(?:file_name|filename|name)"\s*:\s*"([^"\\]{3,160}\.(?:zip|rar|7z|package|ts4script))"/gi
  )) {
    attachmentNames.push(m[1].trim());
  }
  for (const m of html.matchAll(
    />\s*([^<>\r\n]{3,140}\.(?:zip|rar|7z|package|ts4script))\s*</gi
  )) {
    attachmentNames.push(stripHtml(m[1]));
  }
  const textWithLines = stripHtmlPreserveLines(html);
  for (const m of textWithLines.matchAll(
    /(?:^|[\s"'<>|(])([A-Za-z0-9[\]()_.-]{3,140}\.(?:zip|rar|7z|package|ts4script))(?=$|[\s"'<>|),])/gi
  )) {
    attachmentNames.push(m[1].trim());
  }

  let bestAttachmentVersion: string | null = null;
  let newestAttachmentDate: string | null = null;
  const seenAtt = new Set<string>();
  const remoteFiles: RemoteFileCandidate[] = [];
  for (const fname of attachmentNames) {
    const cleanName = fname.trim();
    const key = cleanName.toLowerCase();
    const v = extractVersionFromText(cleanName);
    const iso = v ? parseDateVersionToIso(v) : null;
    if (cleanName && !seenAtt.has(key)) {
      seenAtt.add(key);
      remoteFiles.push({
        fileName: cleanName,
        version: iso ?? v ?? null,
      });
    }
    if (!v) continue;
    if (iso) {
      if (!newestAttachmentDate || iso > newestAttachmentDate) {
        newestAttachmentDate = iso;
      }
    } else if (!bestAttachmentVersion) {
      bestAttachmentVersion = v;
    }
  }

  // 2. Scan ALL heading-style UPDATES / CHANGELOG / LAST UPDATED blocks in post text
  //    (so casual prose like "this mod updates the occult system" never masks the real UPDATES: section)
  let newestChangelogDate: string | null = null;
  const considerChangelog = (iso: string | null) => {
    if (iso && (!newestChangelogDate || iso > newestChangelogDate)) {
      newestChangelogDate = iso;
    }
  };
  for (const m of textWithLines.matchAll(
    /(?:^|\n)\s*(?:updates?|changelog|patch\s+notes?|release\s+notes?|what'?s\s+new)\s*(?:[:\-–]|\n)([\s\S]{0,3500})/gi
  )) {
    considerChangelog(extractNewestDateFromText(m[1]));
  }
  for (const m of textWithLines.matchAll(
    /\b(?:last\s+updated|updated\s+on|updated)\s*[:\-–]?\s*([^\n]{0,120})/gi
  )) {
    considerChangelog(extractNewestDateFromText(m[1]));
  }

  // 3. Extract edited_at / article:modified_time separately from original published_at / <time>
  let newestEditedIso: string | null = null;
  let newestFallbackTsIso: string | null = null;
  let newestFallbackTsRaw: string | null = null;
  const considerEdited = (ts: string | null | undefined) => {
    if (!ts) return;
    const iso = parseDateVersionToIso(ts);
    if (iso && (!newestEditedIso || iso > newestEditedIso)) {
      newestEditedIso = iso;
    }
  };
  const considerFallbackTs = (ts: string | null | undefined) => {
    if (!ts) return;
    const iso = parseDateVersionToIso(ts);
    if (iso && (!newestFallbackTsIso || iso > newestFallbackTsIso)) {
      newestFallbackTsIso = iso;
      newestFallbackTsRaw = ts;
    }
  };
  for (const m of html.matchAll(/"edited_at"\s*:\s*"(20\d{2}-\d{2}-\d{2}[^"]*)"/gi)) {
    considerEdited(m[1]);
  }
  for (const m of html.matchAll(/<meta[^>]+property="article:modified_time"[^>]+content="([^"]+)"/gi)) {
    considerEdited(m[1]);
  }
  for (const m of html.matchAll(/"published_at"\s*:\s*"(20\d{2}-\d{2}-\d{2}[^"]*)"/gi)) {
    considerFallbackTs(m[1]);
  }
  for (const m of html.matchAll(/<time[^>]+datetime="([^"]+)"/gi)) {
    considerFallbackTs(m[1]);
  }

  // Prefer creator-authored dates (attachment filename, UPDATES/changelog, edited_at) over original publish timestamps
  const primaryDates = [newestAttachmentDate, newestChangelogDate, newestEditedIso].filter(
    Boolean
  ) as string[];
  primaryDates.sort();
  const newestDate =
    primaryDates.length > 0 ? primaryDates[primaryDates.length - 1] : newestFallbackTsIso;

  // Prefer explicit semver/vX.Y from attachment or title; otherwise use newest detected date (YYYY-MM-DD)
  const titleVer = rawTitle ? extractVersionFromText(rawTitle) : null;
  const titleVerIsNonDate = titleVer && !parseDateVersionToIso(titleVer);
  const version =
    bestAttachmentVersion ??
    (titleVerIsNonDate ? titleVer : null) ??
    newestDate ??
    null;

  const requirements = extractRequirementsFromHtml(html);

  return {
    url,
    site: 'patreon',
    title: rawTitle,
    author,
    version,
    updatedAt: newestDate ?? newestFallbackTsRaw,
    remoteFiles: remoteFiles.length > 0 ? remoteFiles : undefined,
    requirements: requirements.length > 0 ? requirements : undefined,
    isAuthOrChallengePage,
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
  fetchImpl: typeof fetch = globalThis.fetch,
  pageFetchImpl: typeof fetch = fetchImpl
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
    const timer = setTimeout(() => controller.abort(), 12_000);
    const resp = await pageFetchImpl(normalized, {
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
          : site === 'patreon'
            ? parsePatreonHtml(html, normalized)
            : parseGenericHtml(html, normalized);

    if (site === 'loverslab' && !meta.isAuthOrChallengePage) {
      const dlFiles = await fetchLoversLabDownloadFiles(normalized, pageFetchImpl);
      if (dlFiles.length > 0) {
        meta.remoteFiles = dlFiles;
      }
    }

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
      remoteFiles: meta.remoteFiles,
      directDownloadStatus: 'unknown',
      requiresBrowser: false,
      message: meta.title
        ? `Fetched metadata for "${meta.title}"${meta.version ? ` (${meta.version})` : ''}${
            meta.remoteFiles && meta.remoteFiles.length > 1
              ? ` — ${meta.remoteFiles.length} download files detected`
              : ''
          }.`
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

function stripHtmlPreserveLines(raw: string): string {
  return raw
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<(?:br\s*\/?|\/(?:p|div|li|tr|h[1-6]|section|article))>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .normalize('NFKC')
    .replace(/[\u200B-\u200D\uFEFF\uFE0E\uFE0F]/g, '')
    .replace(/[\p{Extended_Pictographic}]/gu, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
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
  else if (host.includes('patreon.com')) site = 'patreon';

  // Read enough of long creator posts (e.g. Patreon changelogs & bottom Attachments) without cutting off early
  const bodyText = (document.body?.innerText || '').slice(0, 80000);
  const lower = bodyText.toLowerCase();
  const isAuthOrChallengePage =
    !!document.querySelector('#challenge-running, #cf-wrapper') ||
    document.title.toLowerCase().includes('just a moment') ||
    lower.includes('enable javascript and cookies to continue') ||
    (site === 'wickedcc' && lower.includes('18+') && lower.includes('age') && !lower.includes('download'));

  const h1El = document.querySelector('h1.ipsType_pageTitle') || document.querySelector('h1');
  const h1 = h1El ? (h1El.innerText || '').trim() : null;
  const ogTitle = document.querySelector('meta[property="og:title"]')?.getAttribute('content')?.trim() || null;
  let rawTitle = (h1 || ogTitle || document.title || '')
    .replace(/\\s*[-|–]\\s*(LoversLab|Wicked\\.?CC|CurseForge|Patreon).*$/i, '')
    .trim();
  let patreonTitleAuthor = null;
  if (site === 'patreon' && ogTitle) {
    const pm = /^(.+?)\\s*\\|\\s*([^|]+?)\\s+on\\s+Patreon$/i.exec(ogTitle);
    if (pm) {
      if (!h1) rawTitle = pm[1].trim();
      patreonTitleAuthor = pm[2].trim();
    }
  }
  const title = cleanMetaText(rawTitle);

  const monthMap = {
    jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
    may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
    sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12
  };
  const fmtIso = (y, m, d) => {
    if (y < 2014 || y > 2038 || m < 1 || m > 12 || d < 1 || d > 31) return null;
    return y + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0');
  };
  const findNewestDate = (txt) => {
    if (!txt) return null;
    let best = null;
    const put = (iso) => { if (iso && (!best || iso > best)) best = iso; };
    for (const m of txt.matchAll(/\\b(20\\d{2})[-_./](0[1-9]|1[0-2])[-_./](0[1-9]|[12]\\d|3[01])\\b/g)) {
      put(fmtIso(Number(m[1]), Number(m[2]), Number(m[3])));
    }
    for (const m of txt.matchAll(/(?:^|[^\\d])(0?[1-9]|1[0-2])[-_./](0?[1-9]|[12]\\d|3[01])[-_./](20\\d{2})(?=$|[^\\d])/g)) {
      put(fmtIso(Number(m[3]), Number(m[1]), Number(m[2])));
    }
    for (const m of txt.matchAll(/\\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?\\s+(0?[1-9]|[12]\\d|3[01])(?:st|nd|rd|th)?,?\\s+(20\\d{2})\\b/gi)) {
      const mon = monthMap[m[1].toLowerCase()];
      if (mon) put(fmtIso(Number(m[3]), mon, Number(m[2])));
    }
    return best;
  };
  const compareSemverDesc = (a, b) => {
    const pa = String(a).replace(/^v/i, '').split('.').map((x) => parseInt(x, 10));
    const pb = String(b).replace(/^v/i, '').split('.').map((x) => parseInt(x, 10));
    if (pa.some(Number.isNaN) || pb.some(Number.isNaN)) return 0;
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i++) {
      const diff = (pb[i] || 0) - (pa[i] || 0);
      if (diff !== 0) return diff;
    }
    return 0;
  };

  // 0. LoversLab (Invision Community / IPS Downloads) authoritative version sources:
  //    (a) <h1> version badge (.ipsType_light), (b) "What's New in Version X.Y.Z" heading,
  //    (c) explicit semver/vX.Y in <h1> title (e.g. "Pornography Career 3.2.0").
  let loversLabVer = null;
  if (site === 'loverslab') {
    const llBadgeEl =
      document.querySelector('h1.ipsType_pageTitle .ipsType_light') ||
      document.querySelector('.ipsPageHeader h1 .ipsType_light') ||
      document.querySelector('h1 .ipsType_light');
    const badgeTxt = cleanMetaText(llBadgeEl?.innerText || llBadgeEl?.textContent || '');
    if (badgeTxt && badgeTxt.length <= 40 && /\\d/.test(badgeTxt)) {
      loversLabVer = badgeTxt;
    }
    if (!loversLabVer) {
      const wn = /what['’]s\\s+new\\s+in\\s+version\\s+([a-z0-9._-]*\\d[a-z0-9._-]*)/i.exec(bodyText);
      if (wn) loversLabVer = cleanMetaText(wn[1]);
    }
  }

  // 1. Inspect downloadable attachment links (.zip/.rar/.7z/.package/.ts4script) — highest accuracy on Patreon/LoversLab/wicked.cc!
  const attachmentTexts = [];
  document.querySelectorAll('a, button, [role="button"], [data-tag*="attachment"], .ipsDataItem_title, .ipsDialog h4, .ipsDialog .ipsType_break').forEach((el) => {
    const t = (el.innerText || el.textContent || '').trim();
    if (t && t.length <= 180 && /\\.(zip|rar|7z|package|ts4script)\\b/i.test(t)) {
      attachmentTexts.push(t);
    }
  });
  // Capture full standalone filename lines (preserving spaces like "AWE-Core 1.2.1.zip")
  for (const m of bodyText.matchAll(/^[ \\t]*([^\\r\\n]{3,140}\\.(?:zip|rar|7z|package|ts4script))[ \\t]*$/gim)) {
    attachmentTexts.push(m[1].trim());
  }
  const seenFullLower = attachmentTexts.map((x) => x.split(/\\r?\\n/)[0].trim().toLowerCase());
  for (const m of bodyText.matchAll(/(?:^|[\\s"'<>|(])([A-Za-z0-9[\\]()_.-]{3,140}\\.(?:zip|rar|7z|package|ts4script))(?=$|[\\s"'<>|),])/gi)) {
    const tok = m[1].trim();
    const tokLower = tok.toLowerCase();
    // Avoid adding truncated suffix like "1.2.1.zip" if "awe-core 1.2.1.zip" was already captured
    if (!seenFullLower.some((full) => full === tokLower || full.endsWith(' ' + tokLower))) {
      attachmentTexts.push(tok);
    }
  }
  const attachmentVers = [];
  const remoteFiles = [];
  const seenRemoteFiles = new Set();
  let attachmentDate = null;
  for (const at of attachmentTexts) {
    const cleanAt = at.split(/\\r?\\n/)[0].trim();
    const vm = /(?:^|[\\s._(\\[-])(v(?:er(?:sion)?)?[\\s._-]*\\d+(?:\\.\\d+)*[a-z]?)(?=$|[\\s._)\\]-])/i.exec(cleanAt)
      || /(?:^|[\\s._(\\[-])(\\d+\\.\\d+(?:\\.\\d+)*[a-z]?)(?=$|[\\s._)\\]-])/i.exec(cleanAt.replace(/\\.(zip|rar|7z|package|ts4script)$/i, ''));
    const ad = findNewestDate(cleanAt);
    const extractedVer = (vm && !findNewestDate(vm[1])) ? cleanMetaText(vm[1]) : (ad || null);
    if (vm && !findNewestDate(vm[1])) {
      const cleanedV = cleanMetaText(vm[1]);
      if (cleanedV) attachmentVers.push(cleanedV);
    }
    if (ad && (!attachmentDate || ad > attachmentDate)) attachmentDate = ad;
    if (cleanAt && /\\.(zip|rar|7z|package|ts4script)$/i.test(cleanAt)) {
      const k = cleanAt.toLowerCase();
      if (!seenRemoteFiles.has(k)) {
        seenRemoteFiles.add(k);
        remoteFiles.push({ fileName: cleanAt, version: extractedVer });
      }
    }
  }
  // When multiple files exist (e.g. AWE-Core 1.2.1.zip + AWE-ActorAndProducerCareers 3.2.0.zip), prefer highest version
  let attachmentVer = null;
  if (attachmentVers.length > 0) {
    attachmentVers.sort(compareSemverDesc);
    attachmentVer = attachmentVers[0];
  }

  // 2. Inspect Title version first (including bare semver like "3.2.0"), then explicit Version / vX.Y tags in body
  let titleVer = null;
  if (title) {
    const tm =
      /(?:^|[\\s._(\\[-])(v(?:er(?:sion)?)?[\\s._-]*\\d+(?:\\.\\d+)*[a-z]?)(?=$|[\\s._)\\]-])/i.exec(title) ||
      /(?:^|[\\s._(\\[-])(\\d+\\.\\d+(?:\\.\\d+)*[a-z]?)(?=$|[\\s._)\\]-])/i.exec(title);
    if (tm && !findNewestDate(tm[1])) {
      titleVer = cleanMetaText(tm[1]);
    }
  }

  let explicitVer = titleVer;
  if (!explicitVer) {
    const versionRegexes = [
      /(?:File\\s+Version|Latest\\s+Version|Version)\\s*[:#]?\\s*(v?\\d+(?:\\.\\d+)*[a-z]?)/i,
      /\\b(v\\d+(?:\\.\\d+)*[a-z]?)\\b/i
    ];
    for (const rx of versionRegexes) {
      const m = rx.exec(bodyText.slice(0, 12000));
      if (m) { explicitVer = cleanMetaText(m[1]); break; }
    }
  }

  // 3. Inspect ALL heading-style UPDATES / CHANGELOG / LAST UPDATED blocks for newest release date (e.g. "*03/21/2026")
  let changelogDate = null;
  const putChangelog = (iso) => {
    if (iso && (!changelogDate || iso > changelogDate)) changelogDate = iso;
  };
  for (const m of bodyText.matchAll(/(?:^|\\n)\\s*(?:updates?|changelog|patch\\s+notes?|release\\s+notes?|what'?s\\s+new)\\s*(?:[:\\-–]|\\n)([\\s\\S]{0,3500})/gi)) {
    putChangelog(findNewestDate(m[1]));
  }
  for (const m of bodyText.matchAll(/\\b(?:last\\s+updated|updated\\s+on|updated)\\s*[:\\-–]?\\s*([^\\n]{0,120})/gi)) {
    putChangelog(findNewestDate(m[1]));
  }

  // 4. Inspect post-level <time datetime> elements (ignoring comments!) and pick the newest valid date
  let newestTimeDate = null;
  let newestTimeRaw = null;
  document.querySelectorAll('time[datetime]').forEach((el) => {
    if (el.closest('[data-tag*="comment"], [id*="comment" i], [class*="comment" i]')) return;
    const dt = el.getAttribute('datetime');
    const iso = findNewestDate(dt || '');
    if (iso && (!newestTimeDate || iso > newestTimeDate)) {
      newestTimeDate = iso;
      newestTimeRaw = dt;
    }
  });

  // On Patreon, prefer creator-authored attachment/changelog dates over generic <time> tags
  const primaryDates = [attachmentDate, changelogDate].filter(Boolean).sort();
  const fallbackDates = [attachmentDate, changelogDate, newestTimeDate].filter(Boolean).sort();
  const chosenDates = site === 'patreon' && primaryDates.length > 0 ? primaryDates : fallbackDates;
  const newestDate = chosenDates.length > 0 ? chosenDates[chosenDates.length - 1] : null;

  // Prefer authoritative site-specific version:
  // - LoversLab: IPS header badge / "What's New in Version" / title version -> attachment -> date
  // - Patreon: attachment version / newest date -> explicit version
  // - Other sites: title/explicit version -> attachment -> newest date
  const version = site === 'patreon'
    ? (attachmentVer || newestDate || explicitVer)
    : site === 'loverslab'
      ? (loversLabVer || titleVer || attachmentVer || explicitVer || newestDate)
      : (explicitVer || attachmentVer || newestDate);
  const updatedAt = newestDate || newestTimeRaw;

  let rawAuthor = document.querySelector('meta[name="author"]')?.getAttribute('content')?.trim() || null;
  if (!rawAuthor && site === 'patreon') {
    const patEl =
      document.querySelector('a[data-tag="creator-public-page-link"]') ||
      document.querySelector('[data-tag="campaign-name"]');
    rawAuthor = (patEl?.innerText || patEl?.textContent || patreonTitleAuthor || '').trim() || null;
  }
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

  // 5. Detect mod Requirements / Dependencies listed on the page (e.g. "Requirements: Lot51 core library, AWE Pornography Career, and WickedWhims")
  const requirements = [];
  const seenReq = new Set();
  const nonModReqRe = /(?:discord\\.gg|discord\\.com|twitter\\.com|x\\.com|instagram\\.com|youtube\\.com|youtu\\.be|ko-fi\\.com|paypal\\.|buymeacoffee\\.com|\\/profile\\/)/i;
  const addReq = (rawName, rawUrl) => {
    const clean = cleanMetaText(String(rawName || '')
      .replace(/^[\\s,;•*\\-–]+|[\\s,;•*\\-–.]+$/g, '')
      .replace(/^(?:and|or)\\s+/i, ''));
    if (!clean || clean.length < 2 || clean.length > 90) return;
    if (/^(?:here|link|click here|download|patreon|discord|none|n\\/a)$/i.test(clean)) return;
    const key = clean.toLowerCase();
    if (seenReq.has(key)) return;
    seenReq.add(key);
    const urlOut = rawUrl && /^https?:\\/\\//i.test(rawUrl) && !nonModReqRe.test(rawUrl) ? rawUrl : null;
    requirements.push({ name: clean, url: urlOut });
  };
  document.querySelectorAll('p, li, div').forEach((el) => {
    if (requirements.length >= 10) return;
    const txt = (el.innerText || '').trim();
    if (!txt || txt.length > 500) return;
    if (!/^(?:requirements?|requires|required\\s+mods?|dependencies)\\s*[:\\-–]?/i.test(txt)) return;
    // Skip huge container divs that wrap an entire post
    if (el.children && el.querySelectorAll('p, div').length > 4) return;
    let foundLink = false;
    el.querySelectorAll('a[href]').forEach((a) => {
      const href = a.href || a.getAttribute('href') || '';
      if (nonModReqRe.test(href)) return;
      const lbl = (a.innerText || a.textContent || '').trim();
      if (lbl) {
        addReq(lbl, href);
        foundLink = true;
      }
    });
    if (!foundLink) {
      const nextEl = el.nextElementSibling;
      if (nextEl && (nextEl.tagName === 'UL' || nextEl.tagName === 'OL')) {
        nextEl.querySelectorAll('a[href]').forEach((a) => {
          const href = a.href || a.getAttribute('href') || '';
          if (nonModReqRe.test(href)) return;
          const lbl = (a.innerText || a.textContent || '').trim();
          if (lbl) {
            addReq(lbl, href);
            foundLink = true;
          }
        });
      }
    }
    if (!foundLink) {
      const afterLabel = txt.replace(/^(?:requirements?|requires|required\\s+mods?|dependencies)\\s*[:\\-–]?\\s*/i, '');
      for (const part of afterLabel.split(/,|;|\\band\\b|\\n/i)) {
        addReq(part, null);
      }
    }
  });

  return {
    url,
    site,
    title,
    author,
    version,
    updatedAt,
    remoteFiles: remoteFiles.length > 0 ? remoteFiles : undefined,
    requirements: requirements.length > 0 ? requirements : undefined,
    isAuthOrChallengePage
  };
})()`;
