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
  evaluateModUpdate,
  extractNewestDateFromText,
  extractVersionFromText,
  isValidModDependencyName,
  normalizeModSourceUrl,
  parseDateVersionToIso,
  parseFlexibleDateToMs,
  pickBestRemoteFileForMod,
  sanitizeModDependencyName,
  stripRequirementScopePrefix,
} from '../shared/normalize';
import { matchSims4PackRequirement } from '../shared/sims4-packs';
import { APP_VERSION } from '../shared/version';
import type { AppDatabase } from './db';

interface SessionUrlCacheEntry {
  probe: UrlProbeResult;
  meta: BrowserPageMetadata;
  source: 'browser' | 'fetch';
  cachedAt: number;
}

const sessionUrlCache = new Map<string, SessionUrlCacheEntry>();

function formatDateYmd(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Returns true if `candidate` is just the trailing space-free suffix of an already-captured
 * spaced filename (e.g. "Official.zip" when "TwistedMexi's Mod v1.0 Official.zip" was already found).
 */
function isTruncatedSuffixOfExisting(candidate: string, existingLowerNames: string[]): boolean {
  const low = candidate.trim().toLowerCase();
  if (!low) return true;
  return existingLowerNames.some(
    (full) => full === low || full.endsWith(` ${low}`) || full.endsWith(`/${low}`)
  );
}

/**
 * Reject install-instruction sentences that happen to end in a mod extension (e.g.
 * "unzip ww_anarcis.package", "delete old_mod.package", "extract file.zip").
 */
function isInstructionProseFilename(candidate: string): boolean {
  return /^(?:unzip|extract|download|delete|remove|place|put|drag|move|copy|install|open|drop|rename|replace|keep|use|select|choose|only|do\s+not|don['’]t|make\s+sure|click|grab|get|find)\s+/i.test(
    candidate.trim()
  );
}

/**
 * Return cached probe metadata for a URL scraped earlier in this app session (zero network traffic).
 */
export function getCachedUrlProbe(rawUrl: string): UrlProbeResult | null {
  const key = canonicalSourceUrlKey(rawUrl);
  if (!key) return null;
  const entry = sessionUrlCache.get(key);
  if (!entry) return null;
  return {
    ...entry.probe,
    fromCache: true,
    message: entry.probe.message.includes('(cached')
      ? entry.probe.message
      : `${entry.probe.message} (cached for this session)`,
  };
}

/**
 * Return cached BrowserPageMetadata for a URL visited/probed earlier in this session
 * (used e.g. to hydrate real item title & author when TSR jumps to /downloads/download/itemId/<id>).
 */
export function getCachedBrowserPageMeta(rawUrl: string): BrowserPageMetadata | null {
  const key = canonicalSourceUrlKey(rawUrl);
  if (!key) return null;
  return sessionUrlCache.get(key)?.meta ?? null;
}

/**
 * Store freshly inspected In-App Browser page metadata in the session cache so linking
 * multiple local mods from the same LoversLab/Patreon page reuses the scraped file list instantly.
 */
export function cacheBrowserPageMetadata(meta: BrowserPageMetadata): void {
  if (!meta.url || meta.isAuthOrChallengePage) return;
  const canonical = normalizeModSourceUrl(meta.url);
  const key = canonicalSourceUrlKey(canonical);
  if (!key) return;

  const existing = sessionUrlCache.get(key);
  const mergedRemoteFiles =
    meta.remoteFiles && meta.remoteFiles.length > 0
      ? meta.remoteFiles
      : existing?.probe.remoteFiles;
  const mergedMeta: BrowserPageMetadata = {
    ...meta,
    url: canonical,
    remoteFiles: mergedRemoteFiles,
  };

  const fileCountNote =
    mergedRemoteFiles && mergedRemoteFiles.length > 1
      ? ` — ${mergedRemoteFiles.length} download files detected`
      : '';
  const paywallNote =
    meta.isPaywalled && (!mergedRemoteFiles || mergedRemoteFiles.length === 0)
      ? ' (Post appears paywalled for non-members — subscribe & open in In-App Browser to see download files)'
      : '';

  const probe: UrlProbeResult = {
    ok: true,
    canonicalUrl: canonical,
    sourceSite: meta.site,
    sourceExternalId: meta.sourceExternalId ?? existing?.probe.sourceExternalId ?? null,
    title: meta.title ?? existing?.probe.title ?? null,
    author: meta.author ?? existing?.probe.author ?? null,
    version: meta.version ?? existing?.probe.version ?? null,
    updatedAt: meta.updatedAt ?? existing?.probe.updatedAt ?? null,
    remoteFiles: mergedRemoteFiles,
    directDownloadStatus: existing?.probe.directDownloadStatus ?? 'unknown',
    requiresBrowser: false,
    fromCache: false,
    isPaywalled: meta.isPaywalled,
    message: meta.title
      ? `Fetched metadata for "${meta.title}"${meta.version ? ` (${meta.version})` : ''}${fileCountNote}.${paywallNote}`
      : `Page metadata captured${fileCountNote}.${paywallNote}`,
  };

  sessionUrlCache.set(key, {
    probe,
    meta: mergedMeta,
    source: 'browser',
    cachedAt: Date.now(),
  });
}

export function clearSessionUrlCache(): void {
  sessionUrlCache.clear();
}

function setSessionUrlProbeCache(probe: UrlProbeResult, meta?: BrowserPageMetadata): void {
  if (!probe.ok || !probe.canonicalUrl) return;
  const key = canonicalSourceUrlKey(probe.canonicalUrl);
  if (!key) return;
  const existing = sessionUrlCache.get(key);
  const mergedRemoteFiles =
    probe.remoteFiles && probe.remoteFiles.length > 0
      ? probe.remoteFiles
      : existing?.probe.remoteFiles;
  const cleanProbe: UrlProbeResult = {
    ...probe,
    remoteFiles: mergedRemoteFiles,
    fromCache: false,
  };
  const cachedMeta: BrowserPageMetadata = meta ?? {
    url: probe.canonicalUrl,
    site: probe.sourceSite,
    title: probe.title,
    author: probe.author,
    version: probe.version,
    updatedAt: probe.updatedAt,
    sourceExternalId: probe.sourceExternalId,
    remoteFiles: mergedRemoteFiles,
    isAuthOrChallengePage: false,
    isPaywalled: probe.isPaywalled,
  };
  sessionUrlCache.set(key, {
    probe: cleanProbe,
    meta: cachedMeta,
    source: existing?.source === 'browser' ? 'browser' : 'fetch',
    cachedAt: Date.now(),
  });
}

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

function stripHtmlTagBlock(html: string, tag: string): string {
  const openNeedle = `<${tag}`;
  const closeNeedle = `</${tag}`;
  const lower = html.toLowerCase();
  let out = '';
  let cursor = 0;
  while (cursor < html.length) {
    const start = lower.indexOf(openNeedle, cursor);
    if (start === -1) {
      out += html.slice(cursor);
      break;
    }
    const nextCh = lower[start + openNeedle.length];
    if (nextCh && !/[\s>/]/.test(nextCh)) {
      out += html.slice(cursor, start + openNeedle.length);
      cursor = start + openNeedle.length;
      continue;
    }
    out += `${html.slice(cursor, start)} `;
    const openEnd = lower.indexOf('>', start + openNeedle.length);
    if (openEnd === -1) break;
    let searchFrom = openEnd + 1;
    let closeEnd = -1;
    while (searchFrom < lower.length) {
      const closeStart = lower.indexOf(closeNeedle, searchFrom);
      if (closeStart === -1) break;
      const afterClose = lower[closeStart + closeNeedle.length];
      if (!afterClose || /[\s>/]/.test(afterClose)) {
        closeEnd = lower.indexOf('>', closeStart + closeNeedle.length);
        break;
      }
      searchFrom = closeStart + closeNeedle.length;
    }
    if (closeEnd === -1) break;
    cursor = closeEnd + 1;
  }
  return out;
}

function hasCloudflareChallengeHtml(html: string, lowerHtml?: string): boolean {
  const lower = lowerHtml ?? html.toLowerCase();
  if (lower.includes('cf-browser-verification') || lower.includes('just a moment...')) {
    return true;
  }
  for (const m of html.matchAll(/(?:https?:)?\/\/[^\s"'<>)]+/gi)) {
    const raw = m[0].startsWith('//') ? `https:${m[0]}` : m[0];
    try {
      const parsed = new URL(raw);
      const host = parsed.hostname.toLowerCase();
      if (host === 'challenges.cloudflare.com') {
        return true;
      }
    } catch {
      // ignore malformed URL fragments inside inline text
    }
  }
  return false;
}

/**
 * Extract mod requirements/dependencies declared in mod description HTML, e.g.:
 *   "Requirements: <a href="...">Lot51 core library</a>, <a href="...">AWE Pornography Career</a>, and <a href="...">WickedWhims</a>"
 */
export function extractRequirementsFromHtml(html: string): ModRequirement[] {
  const results: ModRequirement[] = [];
  const seen = new Set<string>();

  // Strip <script>, <style>, and <noscript> blocks FIRST so JSON-LD / JS strings
  // (like "\u00a0WickedWhims\n \n\n/r/...") can never leak into extracted requirements!
  const cleanHtml = stripHtmlTagBlock(
    stripHtmlTagBlock(stripHtmlTagBlock(html, 'script'), 'style'),
    'noscript'
  );

  const pushReq = (rawName: string, rawUrl?: string | null) => {
    const baseClean = sanitizeModDependencyName(stripHtml(rawName));
    const clean = sanitizeModDependencyName(stripRequirementScopePrefix(baseClean));
    const url =
      rawUrl && /^https?:\/\//i.test(rawUrl) && !NON_MOD_REQ_HOST_RE.test(rawUrl)
        ? rawUrl
        : null;
    if (
      !isValidModDependencyName(clean, {
        hasExplicitLink: Boolean(url),
        allowSims4Packs: true,
      })
    ) {
      return;
    }
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    results.push({ name: clean, url });
  };

  for (const m of cleanHtml.matchAll(
    /(?:(^|>|\n)\s*(?:<(?:strong|b|u|span|em|h[1-6]|p|li|div)[^>]*>\s*)*)?(requirements?|requires|required\s+mods?|dependencies)\s*([:\-–])?\s*(?:<\/(?:strong|b|u|span|em|h[1-6])>\s*)*([\s\S]{1,650}?)(?:<\/p>|<\/div>|<\/ul>|<\/ol>|<hr|translations?\s*:|thanks\s+to|changelog|credits?\s*:)/gi
  )) {
    const atBoundary = Boolean(m[1]);
    const keyword = (m[2] || '').toLowerCase();
    const hasPunctLabel = Boolean(m[3]);
    const block = m[4];
    const isStructuredHeading =
      hasPunctLabel ||
      (atBoundary && keyword !== 'requires') ||
      /^required\s+mods?$|^dependencies$|^requirements?$/i.test(keyword);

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

    // For unlinked plain-text requirements, ONLY parse structured headings ("Requirements:",
    // "Required Mods:", "Dependencies:") and stop at the first sentence terminator so ordinary
    // mid-paragraph prose ("This mod requires ... Without it, animations will be missing...")
    // is never shredded into bogus dependencies.
    if (!foundLink && isStructuredHeading) {
      const plain = stripHtmlPreserveLines(block);
      const sentences = plain.split(/(?<=[.!?])(?:\s+|\n+)(?=[A-Z•\-*])/);
      for (let i = 0; i < sentences.length; i++) {
        const seg = sentences[i].trim();
        if (!seg) continue;
        // Always inspect the first segment; for later segments after a period/exclamation,
        // only keep explicit sub-mod label lines ("Bonus Trait: ...") or bulleted items
        // so explanatory prose ("Without it, animations will be missing...") is skipped.
        const isLabeledOrBulleted =
          /^[•\-*]\s*\S/.test(seg) ||
          /^[A-Za-z0-9][A-Za-z0-9\s/+&-]{1,35}:\s+\S/.test(seg);
        if (i > 0 && !isLabeledOrBulleted) break;
        for (const part of seg.split(/,|;|\band\b|\n/i)) {
          pushReq(part, null);
        }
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
    hasCloudflareChallengeHtml(html, lower) ||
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

  // 2. Authoritative IPS Downloads "What's New in Version X.Y.Z" (including slash dates like "8/2/26")
  const plainText = stripHtmlPreserveLines(html);
  const whatsNewMatch =
    /what(?:'|&#39;|&rsquo;|’)s\s+new\s+in\s+version\s+([a-z0-9._/-]*\d[a-z0-9._/-]*)/i.exec(
      plainText
    );
  const whatsNewVer = whatsNewMatch ? whatsNewMatch[1].replace(/\/+$/, '').trim() : null;

  // 3. Version inside the page title itself (e.g. "Adult Work Enterprises - Pornography Career 3.2.0" or "8/2/26")
  const titleVersion = rawTitle ? extractVersionFromText(rawTitle) : null;

  // 4. IPS File Information sidebar fallback (only if none of the authoritative sources matched)
  const sidebarVersionMatch =
    /(?:File\s+Version|Version)\s*<\/strong>\s*(?:<[^>]+>)*\s*([^<\n]{1,40})/i.exec(html);
  const sidebarVersion = sidebarVersionMatch ? stripHtml(sidebarVersionMatch[1]).trim() : null;

  const updatedTagMatch =
    /(?:Updated|Last\s+Updated)[\s\S]{0,400}?<time[^>]+datetime="([^"]+)"/i.exec(html) ??
    /(?:Published|Submitted)[\s\S]{0,400}?<time[^>]+datetime="([^"]+)"/i.exec(html);
  // Plain-text File Information fallback (e.g. "Updated  May 14, 2017" / "Submitted  May 14, 2017")
  const sidebarDateMatch =
    /(?:^|\n)\s*(?:Last\s+Updated|Updated|Published|Submitted)\s*[:\-–]?\s*([^\n]{4,60})/i.exec(
      plainText
    );
  const sidebarDateIso = sidebarDateMatch ? extractNewestDateFromText(sidebarDateMatch[1]) : null;
  const fallbackTimeMatch = /<time[^>]+datetime="([^"]+)"[^>]*title="[^"]*"/i.exec(html);

  const authorMatch =
    /(?:By|Submitted\s+by)\s*[\s\S]{0,120}?<a[^>]*>([^<]{1,80})<\/a>/i.exec(html);

  const version =
    ipsHeaderVersion ??
    whatsNewVer ??
    titleVersion ??
    (sidebarVersion && /\d/.test(sidebarVersion) ? sidebarVersion : null);
  const versionDateIso = version ? parseDateVersionToIso(version) : null;
  const updatedAt =
    (updatedTagMatch ? updatedTagMatch[1] : null) ??
    sidebarDateIso ??
    (fallbackTimeMatch ? fallbackTimeMatch[1] : null) ??
    versionDateIso ??
    null;

  // Do NOT scan main LoversLab page HTML for download filenames (doing so scrapes unrelated mods
  // from "Other files from <Author>", "Similar Files", and user comments!). Real multi-file
  // downloads are fetched strictly from LoversLab's "?do=download" modal endpoint.
  const requirements = extractRequirementsFromHtml(html);

  return {
    url,
    site: 'loverslab',
    title: rawTitle,
    author: authorMatch ? stripHtml(authorMatch[1]).trim() : null,
    version: version || null,
    updatedAt,
    remoteFiles: undefined,
    requirements: requirements.length > 0 ? requirements : undefined,
    isAuthOrChallengePage,
  };
}

/**
 * Parse LoversLab's "?do=download" multi-file modal HTML (or embedded download list)
 * into individual downloadable files + extracted versions + per-file upload dates
 * (e.g. "AWE-Core 1.2.1.zip" / "8.51 kB / June 14",
 *  "AWE-ActorAndProducerCareers 3.2.0.zip" / "4 MB / September 29").
 */
export function parseLoversLabDownloadFilesHtml(html: string): RemoteFileCandidate[] {
  const seen = new Set<string>();
  const out: RemoteFileCandidate[] = [];

  const extractUploadDateFromSnippet = (snippet: string): string | null => {
    const timeMatch = /<time[^>]+datetime="([^"]+)"/i.exec(snippet);
    if (timeMatch) {
      const ms = parseFlexibleDateToMs(timeMatch[1]);
      if (ms !== null) return timeMatch[1];
    }
    const plain = stripHtml(snippet);
    // Match LoversLab "8.51 kB / June 14" or "4 MB / September 29, 2025" or "120 kB / Yesterday"
    const slashDateMatch =
      /(?:\b\d+(?:\.\d+)?\s*(?:b|kb|mb|gb)\s*\/\s*)([A-Za-z]+\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+\d{4})?|\d{1,2}\s+[A-Za-z]+(?:,?\s+\d{4})?|yesterday|today|\d+\s+(?:minute|hour|day|week)s?\s+ago)/i.exec(
        plain
      );
    if (slashDateMatch) {
      const ms = parseFlexibleDateToMs(slashDateMatch[1]);
      if (ms !== null) return formatDateYmd(ms);
    }
    const explicitDate = extractNewestDateFromText(plain);
    if (explicitDate) return explicitDate;
    return null;
  };

  const addCandidate = (rawName: string, trailingHtml = '') => {
    const clean = stripHtml(rawName).trim();
    if (!clean || clean.length > 160) return;
    if (!/\.(zip|rar|7z|package|ts4script)$/i.test(clean)) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);

    const rawVer = extractVersionFromText(clean);
    const iso = rawVer ? parseDateVersionToIso(rawVer) : null;
    const uploadedAt = extractUploadDateFromSnippet(trailingHtml) ?? iso ?? null;
    out.push({
      fileName: clean,
      version: iso ?? rawVer ?? null,
      updatedAt: uploadedAt,
    });
  };

  // Prefer structured IPS list items so each filename pairs cleanly with its own row's upload date
  const liRegex = /<li[^>]*class="[^"]*ipsDataItem[^"]*"[^>]*>([\s\S]*?)<\/li>/gi;
  for (const li of html.matchAll(liRegex)) {
    const rowHtml = li[1];
    const nameMatch = />\s*([^<>\r\n]{2,150}\.(?:zip|rar|7z|package|ts4script))\s*</i.exec(rowHtml);
    if (nameMatch) {
      addCandidate(nameMatch[1], rowHtml);
    }
  }

  for (const m of html.matchAll(
    />\s*([^<>\r\n]{2,150}\.(?:zip|rar|7z|package|ts4script))\s*</gi
  )) {
    const idx = m.index ?? 0;
    const trailing = html.slice(idx + m[0].length, idx + m[0].length + 450);
    addCandidate(m[1], trailing);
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
    const contentType = (resp.headers?.get?.('content-type') ?? '').toLowerCase();
    const dispHeader = resp.headers?.get?.('content-disposition') ?? '';
    const isBinaryDownload =
      /\battachment\b/i.test(dispHeader) ||
      (Boolean(contentType) &&
        !contentType.includes('text/html') &&
        !contentType.includes('application/xhtml') &&
        !contentType.includes('text/plain'));
    // Single-file LoversLab mods redirect `?do=download` directly to the binary archive instead
    // of an HTML multi-file chooser modal: never buffer binary bytes as text!
    if (isBinaryDownload) {
      try {
        await resp.body?.cancel?.();
      } catch {
        // ignore cancel errors
      }
      const disp = dispHeader;
      const fnStar = /filename\*\s*=\s*(?:UTF-8''|[^']*'')([^;\r\n]+)/i.exec(disp);
      const fnPlain = /filename\s*=\s*(?:"([^"]+)"|([^;\r\n]+))/i.exec(disp);
      let directFileName = (fnStar?.[1] ?? fnPlain?.[1] ?? fnPlain?.[2] ?? '').trim();
      try {
        if (directFileName) directFileName = decodeURIComponent(directFileName);
      } catch {
        // keep raw
      }
      if (directFileName && /\.(zip|rar|7z|package|ts4script)$/i.test(directFileName)) {
        const rawV = extractVersionFromText(directFileName);
        const iso = rawV ? parseDateVersionToIso(rawV) : null;
        const lm = resp.headers?.get?.('last-modified');
        const lmMs = lm ? parseFlexibleDateToMs(lm) : null;
        return [
          {
            fileName: directFileName,
            version: iso ?? rawV ?? null,
            updatedAt: lmMs !== null ? formatDateYmd(lmMs) : iso ?? null,
          },
        ];
      }
      return [];
    }
    const dlHtml = await resp.text();
    return parseLoversLabDownloadFilesHtml(dlHtml);
  } catch {
    return [];
  }
}

/**
 * Parse wicked.cc HTML for mod title, author, explicit version (including alphanumeric builds
 * like "Current Version: LL.4.0"), download attachment filenames/dates (e.g.
 * "_Noir__Aliens_From_Outer_Sex_-_2025-12-19__Public_.zip" or multi-download sets like
 * "SI7_FemaleStripClubNeon_MERGED.zip"), and fallback page-level Updated timestamp.
 */
export function parseWickedCcHtml(html: string, url: string): BrowserPageMetadata {
  const lower = html.toLowerCase();
  const isAuthOrChallengePage =
    hasCloudflareChallengeHtml(html, lower) ||
    (lower.includes('18+') && lower.includes('enter') && !lower.includes('download')) ||
    lower.includes('age verification');

  const titleMatch =
    /<meta[^>]+property="og:title"[^>]+content="([^"]+)"/i.exec(html) ??
    /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html) ??
    /<title>([\s\S]*?)<\/title>/i.exec(html);

  const rawTitle = titleMatch
    ? stripHtml(titleMatch[1]).replace(/\s*[|\-–]\s*Wicked\.?CC.*$/i, '').trim()
    : null;

  const textWithLines = stripHtmlPreserveLines(html);

  const isBareEditionTag = (v: string | null): boolean =>
    Boolean(v && /^v\d{1,2}$/i.test(v.trim()));

  // Extract downloadable filenames (.zip/.rar/.7z/.package/.ts4script) from wicked.cc download rows
  const seenFiles = new Set<string>();
  const remoteFiles: RemoteFileCandidate[] = [];
  let attachmentNonDateVer: string | null = null;
  let newestAttachmentDate: string | null = null;
  const addWccFile = (rawFileName: string) => {
    const clean = stripHtml(rawFileName).trim();
    if (!clean || clean.length > 180 || !/\.(zip|rar|7z|package|ts4script)$/i.test(clean)) return;
    if (isInstructionProseFilename(clean)) return;
    const key = clean.toLowerCase();
    if (seenFiles.has(key)) return;
    seenFiles.add(key);
    const v = extractVersionFromText(clean);
    const dateIso = (v ? parseDateVersionToIso(v) : null) ?? extractNewestDateFromText(clean);
    const rawNonDateVer = v && !parseDateVersionToIso(v) ? v : null;
    const nonDateVer =
      rawNonDateVer && !(dateIso && isBareEditionTag(rawNonDateVer)) ? rawNonDateVer : null;
    if (nonDateVer && !attachmentNonDateVer) attachmentNonDateVer = nonDateVer;
    if (dateIso && (!newestAttachmentDate || dateIso > newestAttachmentDate)) {
      newestAttachmentDate = dateIso;
    }
    remoteFiles.push({
      fileName: clean,
      version: nonDateVer ?? dateIso ?? null,
      updatedAt: dateIso ?? null,
    });
  };
  // First pass: capture filenames outside <li> bullet instructions (real wicked.cc download cards
  // render in <div>/<p>/<a> rows rather than Requirements/Usage <li> bullets).
  const htmlWithoutListItems = html.replace(/<li\b[^>]*>[\s\S]*?<\/li>/gi, ' ');
  for (const m of htmlWithoutListItems.matchAll(
    />\s*([^<>\r\n]{3,160}\.(?:zip|rar|7z|package|ts4script))\s*</gi
  )) {
    addWccFile(m[1]);
  }
  if (remoteFiles.length === 0) {
    for (const m of html.matchAll(
      />\s*([^<>\r\n]{3,160}\.(?:zip|rar|7z|package|ts4script))\s*</gi
    )) {
      addWccFile(m[1]);
    }
  }
  if (remoteFiles.length === 0) {
    const existingLower = Array.from(seenFiles);
    for (const m of textWithLines.matchAll(
      /(?:^|[\s"'<>|(])([A-Za-z0-9[\]()_.-]{3,160}\.(?:zip|rar|7z|package|ts4script))(?=$|[\s"'<>|),])/gi
    )) {
      if (!isTruncatedSuffixOfExisting(m[1], existingLower)) {
        addWccFile(m[1]);
      }
    }
  }

  // Explicit version labels on visible text (supports "Current Version: LL.4.0", "Version: v185k", "Build: 2.1")
  const explicitVerMatch =
    /(?:Current\s+Version|Latest\s+Version|Version|Build|Release)\s*[:#]\s*([a-z0-9._-]*\d[a-z0-9._-]*)/i.exec(
      textWithLines
    );
  const explicitVerCandidate = explicitVerMatch ? explicitVerMatch[1].trim() : null;
  const explicitVer =
    explicitVerCandidate &&
    explicitVerCandidate.length <= 32 &&
    !/^1\.1\d{2}\.\d+\.\d+$/.test(explicitVerCandidate)
      ? explicitVerCandidate
      : null;

  const titleVerRaw = rawTitle ? extractVersionFromText(rawTitle) : null;
  const titleDateIso =
    (titleVerRaw ? parseDateVersionToIso(titleVerRaw) : null) ??
    (rawTitle ? extractNewestDateFromText(rawTitle) : null);
  const titleNonDateVer = titleVerRaw && !parseDateVersionToIso(titleVerRaw) ? titleVerRaw : null;

  // Fallback page-level Updated date ("Updated: 2026-11-07", <time datetime>, article:modified_time)
  const pageUpdatedTextMatch = /\b(?:Updated|Modified|Released)\s*[:\-–]\s*([^\n]{4,60})/i.exec(
    textWithLines
  );
  const pageUpdatedFromText = pageUpdatedTextMatch
    ? extractNewestDateFromText(pageUpdatedTextMatch[1])
    : null;
  const pageUpdatedFromTag =
    /(?:Updated|Modified|Released)[\s\S]{0,120}?<time[^>]+datetime="([^"]+)"/i.exec(html)?.[1] ??
    /<meta[^>]+property="article:modified_time"[^>]+content="([^"]+)"/i.exec(html)?.[1] ??
    /<time[^>]+datetime="([^"]+)"/i.exec(html)?.[1] ??
    null;
  const pageUpdatedAt = pageUpdatedFromText ?? pageUpdatedFromTag;

  // Prefer explicit version ("LL.4.0") or archive/title release date ("2025-12-19") over generic
  // page-edit timestamps ("Updated: 2026-02-18" from tag/description edits) and over bare
  // single-number edition tags ("V7") when an explicit release date ("[2026-09-29]") is present.
  const fileOrTitleDate = newestAttachmentDate ?? titleDateIso;
  const preferredAttachmentVer =
    attachmentNonDateVer && !(fileOrTitleDate && isBareEditionTag(attachmentNonDateVer))
      ? attachmentNonDateVer
      : null;
  const preferredTitleVer =
    titleNonDateVer && !(fileOrTitleDate && isBareEditionTag(titleNonDateVer))
      ? titleNonDateVer
      : null;
  const version =
    explicitVer ?? preferredAttachmentVer ?? preferredTitleVer ?? fileOrTitleDate ?? null;
  const updatedAt = fileOrTitleDate ?? pageUpdatedAt;

  // Fill resolved page version/date onto unversioned multi-download rows (e.g. SI7_*_MERGED.zip)
  for (const rf of remoteFiles) {
    if (!rf.version && version) rf.version = version;
    if (!rf.updatedAt && updatedAt) rf.updatedAt = updatedAt;
  }

  const authorMatch =
    /<meta[^>]+name="author"[^>]+content="([^"]+)"/i.exec(html) ??
    /(?:Creator|Author|By)\s*:\s*([^\n]{2,60})/i.exec(textWithLines);
  let author = authorMatch ? stripHtml(authorMatch[1]).trim() : null;
  if (!author) {
    // wicked.cc URLs often follow /<category>/<creator>/<slug> or /mods/<creator>/<slug>
    try {
      const parts = new URL(url).pathname.split('/').filter(Boolean);
      if (parts.length >= 3 && !/^(categories|tags|creators|about|contact)$/i.test(parts[0])) {
        const slugCreator = decodeURIComponent(parts[1]).replace(/[-_]+/g, ' ').trim();
        if (slugCreator && slugCreator.length <= 40) {
          author = slugCreator.replace(/\b\w/g, (c) => c.toUpperCase());
        }
      }
    } catch {
      // ignore invalid url
    }
  }

  return {
    url,
    site: 'wickedcc',
    title: rawTitle,
    author,
    version,
    updatedAt,
    remoteFiles: remoteFiles.length > 0 ? remoteFiles : undefined,
    isAuthOrChallengePage,
  };
}

/**
 * Parse Mod The Sims (modthesims.info) HTML for clean title (stripping "ModTheSims - "),
 * real creator username (never "Mod The Sims"), Download Details Updated/Uploaded dates,
 * and per-file download rows with their own Uploaded dates.
 */
export function parseModTheSimsHtml(html: string, url: string): BrowserPageMetadata {
  const lower = html.toLowerCase();
  const isAuthOrChallengePage = hasCloudflareChallengeHtml(html, lower);

  const titleMatch =
    /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html) ??
    /<meta[^>]+property="og:title"[^>]+content="([^"]+)"/i.exec(html) ??
    /<title>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleMatch
    ? stripHtml(titleMatch[1])
        .replace(/^\s*Mod\s*The\s*Sims\s*[-–:|]\s*/i, '')
        .replace(/\s*[-–:|]\s*Mod\s*The\s*Sims\s*$/i, '')
        .trim() || null
    : null;

  const textWithLines = stripHtmlPreserveLines(html);

  // Extract real creator from MTS Author sidebar (<a href="/m/...">Name</a> or Author block)
  let author: string | null = null;
  const authorLinkMatch =
    /<a[^>]+href="[^"]*\/m\/\d+[^"]*"[^>]*>([\s\S]{1,80}?)<\/a>/i.exec(html) ??
    /<a[^>]+href="[^"]*\/member\.php[^"]*"[^>]*>([\s\S]{1,80}?)<\/a>/i.exec(html);
  if (authorLinkMatch) {
    const cand = stripHtml(authorLinkMatch[1]).trim();
    if (cand && !/^mod\s*the\s*sims$/i.test(cand) && !/^view\b/i.test(cand)) {
      author = cand;
    }
  }
  if (!author) {
    const authorLine = /(?:^|\n)\s*Author\s*\n+\s*([^\n]{2,50})/i.exec(textWithLines);
    if (authorLine) {
      const cand = authorLine[1].trim();
      if (cand && !/^mod\s*the\s*sims$/i.test(cand)) author = cand;
    }
  }

  // Extract Updated / Uploaded dates from Download Details sidebar ("Updated: 10th Aug 2025 at 1:45 PM")
  const updatedLineMatch = /\bUpdated\s*:\s*([^\n]{4,100})/i.exec(textWithLines);
  const uploadedLineMatch = /\bUploaded\s*:\s*([^\n]{4,100})/i.exec(textWithLines);
  const updatedIso = updatedLineMatch ? extractNewestDateFromText(updatedLineMatch[1]) : null;
  const uploadedIso = uploadedLineMatch ? extractNewestDateFromText(uploadedLineMatch[1]) : null;

  // Extract individual downloadable files and their nearby "Uploaded: 10th Aug 2025" lines
  const seenFiles = new Set<string>();
  const remoteFiles: RemoteFileCandidate[] = [];
  let newestFileDate: string | null = null;
  for (const m of textWithLines.matchAll(
    /(?:^|[\s"'<>|(])([A-Za-z0-9[\]()_.-]{3,160}\.(?:zip|rar|7z|package|ts4script))(?=$|[\s"'<>|),])/gi
  )) {
    const cleanName = m[1].trim();
    const key = cleanName.toLowerCase();
    if (seenFiles.has(key)) continue;
    seenFiles.add(key);

    const idx = m.index ?? 0;
    const nearby = textWithLines.slice(idx + m[0].length, idx + m[0].length + 220);
    const fileUpMatch = /\bUploaded\s*:\s*([^\n]{4,80})/i.exec(nearby);
    const fileDateIso =
      (fileUpMatch ? extractNewestDateFromText(fileUpMatch[1]) : null) ??
      extractNewestDateFromText(cleanName) ??
      updatedIso ??
      uploadedIso;
    if (fileDateIso && (!newestFileDate || fileDateIso > newestFileDate)) {
      newestFileDate = fileDateIso;
    }
    const rawV = extractVersionFromText(cleanName);
    const nonDateV = rawV && !parseDateVersionToIso(rawV) ? rawV : null;
    remoteFiles.push({
      fileName: cleanName,
      version: nonDateV ?? fileDateIso ?? null,
      updatedAt: fileDateIso ?? null,
    });
  }

  const effectiveUpdatedAt = updatedIso ?? newestFileDate ?? uploadedIso ?? null;
  const titleVer = title ? extractVersionFromText(title) : null;
  const titleNonDateVer = titleVer && !parseDateVersionToIso(titleVer) ? titleVer : null;
  const version = titleNonDateVer ?? effectiveUpdatedAt;

  return {
    url,
    site: 'modthesims',
    title,
    author,
    version,
    updatedAt: effectiveUpdatedAt,
    remoteFiles: remoteFiles.length > 0 ? remoteFiles : undefined,
    isAuthOrChallengePage,
  };
}

/**
 * Parse Sim File Share (simfileshare.net) HTML for single-file info pages (/download/<id>/)
 * and shared folder pages (/folder/<id>/), extracting filename(s), creator ("Shared by:"),
 * and Uploaded / Updated timestamps.
 */
export function parseSimFileShareHtml(html: string, url: string): BrowserPageMetadata {
  const lower = html.toLowerCase();
  const isAuthOrChallengePage = hasCloudflareChallengeHtml(html, lower);

  const textWithLines = stripHtmlPreserveLines(html);
  const isFolderPage = /\/folder\/\d+/i.test(url);

  const isGenericSfsTitle = (s: string | null | undefined): boolean => {
    if (!s) return true;
    const t = s.trim().toLowerCase();
    return (
      !t ||
      /^sim\s*file\s*share\b/.test(t) ||
      /^file\s*h(?:ost|ous)ing\s+for\s+simmers\b/.test(t) ||
      /^download(?:\s+file)?$/.test(t)
    );
  };

  const cleanSfsFileName = (raw: string): string =>
    stripHtml(raw)
      .replace(/\s*\(\s*\d+(?:\.\d+)?\s*(?:bytes?|b|kb|mb|gb)\s*\)\s*$/i, '')
      .trim();

  const fileNameToDisplayTitle = (fname: string): string =>
    fname
      .replace(/\.(package|ts4script|zip|rar|7z)$/i, '')
      .replace(/[_]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  // Extract author ("Shared by: CreatorName" or table row <th>Shared by:</th><td>CreatorName</td>)
  let author: string | null = null;
  const sharedByMatch =
    /\b(?:Shared\s+by|Uploaded\s+by|Creator|Author)\s*:?\s*([^\n]{2,60})/i.exec(textWithLines);
  if (sharedByMatch) {
    const cand = sharedByMatch[1].trim();
    if (cand && !/^sim\s*file\s*share$/i.test(cand) && !/^unknown$/i.test(cand)) {
      author = cand;
    }
  }

  // Extract page-level Updated / Uploaded dates (e.g. "Sept. 1, 2023, 11:59 a.m.")
  const updatedMatch = /\bUpdated\s*:?\s*([^\n]{4,100})/i.exec(textWithLines);
  const uploadedMatch = /\bUploaded\s*:?\s*([^\n]{4,100})/i.exec(textWithLines);
  const updatedIso = updatedMatch ? extractNewestDateFromText(updatedMatch[1]) : null;
  const uploadedIso = uploadedMatch ? extractNewestDateFromText(uploadedMatch[1]) : null;
  const pageDateIso = updatedIso ?? uploadedIso;

  const seenFiles = new Set<string>();
  const remoteFiles: RemoteFileCandidate[] = [];
  let newestFileDate: string | null = null;

  const addSfsFile = (rawName: string, rowDateIso?: string | null) => {
    const cleaned = cleanSfsFileName(rawName);
    if (!cleaned || cleaned.length > 180 || !/\.(zip|rar|7z|package|ts4script)$/i.test(cleaned)) {
      return;
    }
    const key = cleaned.toLowerCase();
    if (seenFiles.has(key)) return;
    seenFiles.add(key);

    const rawV = extractVersionFromText(cleaned);
    const nameDateIso =
      (rawV ? parseDateVersionToIso(rawV) : null) ?? extractNewestDateFromText(cleaned);
    const nonDateV = rawV && !parseDateVersionToIso(rawV) ? rawV : null;
    const effectiveDate = rowDateIso ?? nameDateIso ?? pageDateIso ?? null;
    if (effectiveDate && (!newestFileDate || effectiveDate > newestFileDate)) {
      newestFileDate = effectiveDate;
    }
    remoteFiles.push({
      fileName: cleaned,
      version: nonDateV ?? effectiveDate ?? null,
      updatedAt: effectiveDate,
    });
  };

  if (isFolderPage) {
    // Parse SFS folder table rows (each <tr> typically contains filename link + upload date)
    for (const tr of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const rowHtml = tr[1];
      const linkMatch =
        /<a[^>]+href="[^"]*\/download(?:s)?\/\d+[^"]*"[^>]*>([\s\S]{1,220}?)<\/a>/i.exec(rowHtml) ??
        />\s*([^<>\r\n]{3,160}\.(?:zip|rar|7z|package|ts4script))(?:\s*\([^)]*\))?\s*</i.exec(
          rowHtml
        );
      if (linkMatch) {
        const rowDate = extractNewestDateFromText(stripHtml(rowHtml));
        addSfsFile(linkMatch[1], rowDate);
      }
    }
  } else {
    // Single-file info page: check direct download anchors and headings first
    for (const m of html.matchAll(
      /<a[^>]+href="[^"]*\/downloads?\/\d+[^"]*"[^>]*>([\s\S]{1,220}?)<\/a>/gi
    )) {
      addSfsFile(m[1], pageDateIso);
    }
    for (const m of html.matchAll(/<h[1-4][^>]*>([\s\S]{1,240}?)<\/h[1-4]>/gi)) {
      const heading = stripHtml(m[1]);
      if (/\.(zip|rar|7z|package|ts4script)\b/i.test(heading)) {
        addSfsFile(heading, pageDateIso);
      }
    }
  }

  // Fallback scan for any mod filenames in text
  if (remoteFiles.length === 0) {
    for (const m of textWithLines.matchAll(
      /(?:^|[\s"'<>|(])([A-Za-z0-9[\]()_.-]{3,160}\.(?:zip|rar|7z|package|ts4script))(?=$|[\s"'<>|),])/gi
    )) {
      addSfsFile(m[1], pageDateIso);
    }
  }

  // Resolve clean display title
  const h1Match =
    /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html) ??
    /<h2[^>]*>([\s\S]*?)<\/h2>/i.exec(html) ??
    /<h3[^>]*>([\s\S]*?)<\/h3>/i.exec(html) ??
    /<title>([\s\S]*?)<\/title>/i.exec(html);
  const rawHeading = h1Match
    ? stripHtml(h1Match[1])
        .replace(/^\s*Sim\s*File\s*Share\s*[-–:|]\s*/i, '')
        .replace(/\s*[-–:|]\s*Sim\s*File\s*Share\s*$/i, '')
        .replace(/\s*[-–:|]\s*File\s*h(?:ost|ous)ing\s+for\s+Simmers\s*$/i, '')
        .trim()
    : null;

  let title: string | null = null;
  if (rawHeading && !isGenericSfsTitle(rawHeading)) {
    const cleanedHeadingFile = cleanSfsFileName(rawHeading);
    title = /\.(zip|rar|7z|package|ts4script)$/i.test(cleanedHeadingFile)
      ? fileNameToDisplayTitle(cleanedHeadingFile)
      : cleanedHeadingFile;
  } else if (remoteFiles.length > 0) {
    title = fileNameToDisplayTitle(remoteFiles[0].fileName);
  }

  const effectiveUpdatedAt = pageDateIso ?? newestFileDate ?? null;
  const primaryFileVer = remoteFiles.length === 1 ? remoteFiles[0].version : null;
  const titleVerRaw = title ? extractVersionFromText(title) : null;
  const titleNonDateVer = titleVerRaw && !parseDateVersionToIso(titleVerRaw) ? titleVerRaw : null;
  const version =
    (primaryFileVer && !parseDateVersionToIso(primaryFileVer) ? primaryFileVer : null) ??
    titleNonDateVer ??
    effectiveUpdatedAt ??
    primaryFileVer ??
    null;

  const idMatch = /\/(?:download|folder)\/(\d+)/i.exec(url);

  return {
    url: normalizeModSourceUrl(url),
    site: 'simfileshare',
    sourceExternalId: idMatch ? idMatch[1] : null,
    title,
    author,
    version,
    updatedAt: effectiveUpdatedAt,
    remoteFiles: remoteFiles.length > 0 ? remoteFiles : undefined,
    isAuthOrChallengePage,
  };
}

function parseContentDispositionFileName(header: string | null | undefined): string | null {
  if (!header) return null;
  // RFC 5987 filename*=UTF-8''...
  const starMatch = /filename\*\s*=\s*(?:UTF-8''|utf-8'')?([^;\r\n]+)/i.exec(header);
  if (starMatch?.[1]) {
    try {
      const decoded = decodeURIComponent(starMatch[1].trim().replace(/^["']|["']$/g, ''));
      if (decoded) return decoded;
    } catch {
      // fall through
    }
  }
  const plainMatch = /filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;\r\n]+)/i.exec(header);
  const raw = (plainMatch?.[1] ?? plainMatch?.[2] ?? '').trim().replace(/^["']|["']$/g, '');
  return raw || null;
}

/**
 * Inspect a direct Sim File Share file link (e.g. https://simfileshare.net/download/4140313/)
 * using a zero-body HTTP HEAD request to read Content-Disposition (exact filename) and
 * Last-Modified (upload/update date) without downloading the binary file.
 * Returns null if the URL serves HTML (such as /folder/<id>/ or an HTML info page) so the
 * caller seamlessly falls through to parseSimFileShareHtml.
 */
export async function fetchSimFileShareMetadata(
  rawUrl: string,
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<BrowserPageMetadata | null> {
  const canonical = normalizeModSourceUrl(rawUrl);
  const idMatch = /simfileshare\.net\/download\/(\d+)/i.exec(canonical);
  if (!idMatch) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const resp = await fetchImpl(canonical, {
      method: 'HEAD',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': `PlumbobVault/${APP_VERSION}`,
      },
    });
    if (!resp.ok) return null;

    const contentType = (resp.headers?.get?.('content-type') ?? '').toLowerCase();
    // If SFS served an HTML info page, let the HTML GET parser read Shared by / Updated / Uploaded!
    if (contentType.includes('text/html') || contentType.includes('application/xhtml')) {
      return null;
    }

    let fileName = parseContentDispositionFileName(resp.headers?.get?.('content-disposition'));
    if (!fileName && resp.url) {
      try {
        const finalPath = decodeURIComponent(new URL(resp.url).pathname);
        const leaf = finalPath.split('/').filter(Boolean).pop() ?? '';
        if (/\.(zip|rar|7z|package|ts4script)$/i.test(leaf)) {
          fileName = leaf;
        }
      } catch {
        // ignore invalid redirected url
      }
    }

    const lastModRaw = resp.headers?.get?.('last-modified');
    let updatedAt: string | null = null;
    let ymd: string | null = null;
    if (lastModRaw) {
      const ms = Date.parse(lastModRaw);
      if (Number.isFinite(ms)) {
        updatedAt = new Date(ms).toISOString();
        ymd = updatedAt.slice(0, 10);
      }
    }

    if (!fileName && !updatedAt) return null;

    const rawV = fileName ? extractVersionFromText(fileName) : null;
    const nameDateIso =
      (rawV ? parseDateVersionToIso(rawV) : null) ??
      (fileName ? extractNewestDateFromText(fileName) : null);
    const nonDateV = rawV && !parseDateVersionToIso(rawV) ? rawV : null;
    const effectiveUpdatedAt = updatedAt ?? nameDateIso ?? null;
    const version = nonDateV ?? ymd ?? nameDateIso ?? null;
    const title = fileName
      ? fileName
          .replace(/\.(zip|rar|7z|package|ts4script)$/i, '')
          .replace(/[_]+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim() || null
      : null;

    return {
      url: canonical,
      site: 'simfileshare',
      sourceExternalId: idMatch[1],
      title,
      author: null,
      version,
      updatedAt: effectiveUpdatedAt,
      remoteFiles: fileName
        ? [{ fileName, version, updatedAt: effectiveUpdatedAt }]
        : undefined,
      isAuthOrChallengePage: false,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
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

export interface MediaFireTarget {
  kind: 'folder' | 'file';
  key: string;
  slugName?: string;
}

/**
 * Extract MediaFire folder_key or file quick_key from URLs such as:
 *   https://www.mediafire.com/folder/oyp1iqkwcajwq/Eve10%2B_Skins
 *   https://www.mediafire.com/file/abc123def456/MyMod_v2.zip/file
 *   https://www.mediafire.com/?abc123def456
 */
export function extractMediaFireTarget(url: string): MediaFireTarget | null {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (host !== 'mediafire.com' && !host.endsWith('.mediafire.com')) return null;

    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts.length >= 2) {
      const first = parts[0].toLowerCase();
      if (first === 'folder' && /^[a-z0-9]{6,32}$/i.test(parts[1])) {
        const rawSlug = parts[2] ? decodeURIComponent(parts[2]).replace(/_+/g, ' ').trim() : undefined;
        return { kind: 'folder', key: parts[1], slugName: rawSlug || undefined };
      }
      if (
        (first === 'file' || first === 'file_premium' || first === 'download') &&
        /^[a-z0-9]{8,32}$/i.test(parts[1])
      ) {
        const rawSlug =
          parts[2] && parts[2].toLowerCase() !== 'file'
            ? decodeURIComponent(parts[2]).trim()
            : undefined;
        return { kind: 'file', key: parts[1], slugName: rawSlug || undefined };
      }
    }

    // Legacy /?<quickkey> links
    const rawQuery = parsed.search.replace(/^\?/, '').split('&')[0];
    if (rawQuery && !rawQuery.includes('=') && /^[a-z0-9]{10,32}$/i.test(rawQuery)) {
      return { kind: 'file', key: rawQuery };
    }
  } catch {
    // ignore
  }
  return null;
}

function normalizeMediaFireTimestamp(raw?: string | null): { isoTs: string | null; ymd: string | null } {
  if (!raw) return { isoTs: null, ymd: null };
  const s = raw.trim();
  const m = /^(20\d{2}-\d{2}-\d{2})(?:[T\s](\d{2}:\d{2}:\d{2}))?/.exec(s);
  if (m) {
    const ymd = m[1];
    const isoTs = m[2] ? `${ymd}T${m[2]}Z` : ymd;
    return { isoTs, ymd };
  }
  const ymd = parseDateVersionToIso(s);
  return { isoTs: ymd, ymd };
}

/**
 * Query MediaFire's public unauthenticated JSON API for shared folders and files so
 * JS-rendered MediaFire pages return real folder/file names, per-file listings, and upload dates
 * instead of the generic "MediaFire" HTML shell.
 */
export async function fetchMediaFireMetadata(
  rawUrl: string,
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<BrowserPageMetadata | null> {
  const target = extractMediaFireTarget(rawUrl);
  if (!target) return null;

  const canonical = normalizeModSourceUrl(rawUrl);
  const fetchJson = async (apiUrl: string): Promise<Record<string, unknown> | null> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const resp = await fetchImpl(apiUrl, {
        method: 'GET',
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          'User-Agent': `PlumbobVault/${APP_VERSION}`,
        },
      });
      if (!resp.ok) return null;
      return (await resp.json()) as Record<string, unknown>;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };

  if (target.kind === 'folder') {
    const [infoJson, contentJson] = await Promise.all([
      fetchJson(
        `https://www.mediafire.com/api/1.4/folder/get_info.php?folder_key=${encodeURIComponent(target.key)}&response_format=json`
      ),
      fetchJson(
        `https://www.mediafire.com/api/1.4/folder/get_content.php?folder_key=${encodeURIComponent(target.key)}&content_type=files&response_format=json&chunk=1&chunk_size=100`
      ),
    ]);

    const folderInfo = (
      infoJson?.response as { folder_info?: { name?: string; created?: string } } | undefined
    )?.folder_info;
    const rawFiles =
      (
        contentJson?.response as
          | {
              folder_content?: {
                files?: Array<{ filename?: string; created?: string; size?: string; quickkey?: string }>;
              };
            }
          | undefined
      )?.folder_content?.files ?? [];

    if (!folderInfo && rawFiles.length === 0) return null;

    const modLikeFiles = rawFiles.filter(
      (f) => f.filename && /\.(zip|rar|7z|package|ts4script)$/i.test(f.filename)
    );
    const pool = modLikeFiles.length > 0 ? modLikeFiles : rawFiles;

    let newestUpdatedIso: string | null = null;
    let newestYmd: string | null = null;
    const remoteFiles: RemoteFileCandidate[] = [];
    for (const f of pool) {
      const fname = (f.filename ?? '').trim();
      if (!fname) continue;
      const { isoTs, ymd } = normalizeMediaFireTimestamp(f.created);
      const rawV = extractVersionFromText(fname);
      const nameDateIso =
        (rawV ? parseDateVersionToIso(rawV) : null) ?? extractNewestDateFromText(fname);
      const nonDateV = rawV && !parseDateVersionToIso(rawV) ? rawV : null;
      const fileDateYmd = ymd ?? nameDateIso;
      const fileUpdatedAt = isoTs ?? nameDateIso;
      if (fileUpdatedAt && (!newestUpdatedIso || fileUpdatedAt > newestUpdatedIso)) {
        newestUpdatedIso = fileUpdatedAt;
      }
      if (fileDateYmd && (!newestYmd || fileDateYmd > newestYmd)) {
        newestYmd = fileDateYmd;
      }
      remoteFiles.push({
        fileName: fname,
        version: nonDateV ?? fileDateYmd ?? null,
        updatedAt: fileUpdatedAt,
      });
    }

    const folderCreated = normalizeMediaFireTimestamp(folderInfo?.created);
    const rawFolderName = folderInfo?.name?.trim() || target.slugName || null;
    const title =
      rawFolderName && !/^mediafire$/i.test(rawFolderName) ? rawFolderName : null;

    const titleVerRaw = title ? extractVersionFromText(title) : null;
    const titleNonDateVer = titleVerRaw && !parseDateVersionToIso(titleVerRaw) ? titleVerRaw : null;
    const effectiveUpdatedAt = newestUpdatedIso ?? folderCreated.isoTs ?? null;
    const effectiveYmd = newestYmd ?? folderCreated.ymd ?? null;
    const version = titleNonDateVer ?? effectiveYmd ?? null;

    return {
      url: canonical,
      site: 'mediafire',
      sourceExternalId: target.key,
      title,
      author: null,
      version,
      updatedAt: effectiveUpdatedAt,
      remoteFiles: remoteFiles.length > 0 ? remoteFiles : undefined,
      isAuthOrChallengePage: false,
    };
  }

  // Single MediaFire file (/file/<quick_key>/...)
  const fileJson = await fetchJson(
    `https://www.mediafire.com/api/1.4/file/get_info.php?quick_key=${encodeURIComponent(target.key)}&response_format=json`
  );
  const fileInfo = (
    fileJson?.response as
      | { file_info?: { filename?: string; created?: string; size?: string; quickkey?: string } }
      | undefined
  )?.file_info;
  if (!fileInfo?.filename) return null;

  const fname = fileInfo.filename.trim();
  const { isoTs, ymd } = normalizeMediaFireTimestamp(fileInfo.created);
  const rawV = extractVersionFromText(fname);
  const nameDateIso =
    (rawV ? parseDateVersionToIso(rawV) : null) ?? extractNewestDateFromText(fname);
  const nonDateV = rawV && !parseDateVersionToIso(rawV) ? rawV : null;
  const effectiveUpdatedAt = isoTs ?? nameDateIso ?? null;
  const version = nonDateV ?? ymd ?? nameDateIso ?? null;
  const cleanTitle = fname
    .replace(/\.(zip|rar|7z|package|ts4script)$/i, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return {
    url: canonical,
    site: 'mediafire',
    sourceExternalId: target.key,
    title: cleanTitle && !/^mediafire$/i.test(cleanTitle) ? cleanTitle : null,
    author: null,
    version,
    updatedAt: effectiveUpdatedAt,
    remoteFiles: [
      {
        fileName: fname,
        version,
        updatedAt: effectiveUpdatedAt,
      },
    ],
    isAuthOrChallengePage: false,
  };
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
  pageFetchImpl: typeof fetch = globalThis.fetch,
  batchMetaCache?: Map<string, BrowserPageMetadata>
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

  const fetchUrl = normalizeModSourceUrl(mod.sourceUrl);
  const detectedSite = detectSourceSite(fetchUrl);
  const site = detectedSite !== 'generic' ? detectedSite : mod.sourceSite || 'generic';
  const settings = db.getSettings();
  const urlKey = canonicalSourceUrlKey(fetchUrl);

  // Reuse already-scraped page metadata within the same "Check All" batch for shared-URL mods
  if (batchMetaCache && urlKey && batchMetaCache.has(urlKey)) {
    return applyMetadataToMod(db, mod, batchMetaCache.get(urlKey)!, now);
  }

  // 1. CurseForge Core API (optional personal x-api-key — zero ads required)
  if (site === 'curseforge' && settings.curseforgeApiKey.trim()) {
    return checkCurseForgeApi(db, mod, settings.curseforgeApiKey.trim(), now);
  }

  // 2. GitHub Releases public API for GitHub-hosted Sims 4 mods
  const ghRepo = extractGitHubRepo(fetchUrl);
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
        const ghMeta: BrowserPageMetadata = {
          url: fetchUrl,
          site: 'generic',
          title: rel.name || ghRepo.repo,
          author: ghRepo.owner,
          version,
          updatedAt: rel.published_at ?? null,
          remoteFiles: remoteFiles.length > 0 ? remoteFiles : undefined,
          isAuthOrChallengePage: false,
        };
        if (batchMetaCache && urlKey) batchMetaCache.set(urlKey, ghMeta);
        cacheBrowserPageMetadata(ghMeta);
        return applyMetadataToMod(db, mod, ghMeta, now);
      }
    } catch {
      // Fall through to generic HTML fetch
    }
  }

  // 2b. MediaFire public JSON API for shared folders & files
  if (site === 'mediafire') {
    const mfMeta = await fetchMediaFireMetadata(fetchUrl, pageFetchImpl);
    if (mfMeta) {
      if (batchMetaCache && urlKey) batchMetaCache.set(urlKey, mfMeta);
      cacheBrowserPageMetadata(mfMeta);
      return applyMetadataToMod(db, mod, mfMeta, now);
    }
  }

  // 2c. Sim File Share direct-link HEAD metadata (Content-Disposition + Last-Modified, 0 bytes downloaded)
  if (site === 'simfileshare') {
    const sfsMeta = await fetchSimFileShareMetadata(fetchUrl, pageFetchImpl);
    if (sfsMeta) {
      if (batchMetaCache && urlKey) batchMetaCache.set(urlKey, sfsMeta);
      cacheBrowserPageMetadata(sfsMeta);
      return applyMetadataToMod(db, mod, sfsMeta, now);
    }
  }

  // 3. Polite HTTP metadata fetch for LoversLab / wicked.cc / Patreon / Sim File Share / CurseForge (no key) / Generic
  //    Uses the authenticated In-App Browser session (persist:mod-browser) when available so
  //    existing sign-in cookies & Cloudflare clearance are respected cleanly.
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    const resp = await pageFetchImpl(fetchUrl, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    });
    clearTimeout(timer);

    if (resp.status === 401 || resp.status === 403 || resp.status === 429 || resp.status === 503) {
      // If the user already visited and inspected this exact page cleanly inside the visible
      // In-App Browser during this session, reuse that verified metadata instead of clobbering
      // the tracked mod back to "Check in Browser (HTTP 403)".
      const cached = urlKey ? sessionUrlCache.get(urlKey) : undefined;
      if (cached && !cached.meta.isAuthOrChallengePage) {
        if (batchMetaCache && urlKey) batchMetaCache.set(urlKey, cached.meta);
        return applyMetadataToMod(db, mod, cached.meta, now);
      }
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

    const contentType = (resp.headers?.get?.('content-type') ?? '').toLowerCase();
    if (
      contentType &&
      !contentType.includes('text/html') &&
      !contentType.includes('application/xhtml') &&
      !contentType.includes('text/plain') &&
      !contentType.includes('application/json') &&
      !contentType.includes('application/xml')
    ) {
      const msg =
        'This URL points directly to a binary download rather than an info page. Link the creator post or file info page instead.';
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
        message: msg,
      };
    }

    const html = await resp.text();
    const httpLastModified = resp.headers?.get?.('last-modified') ?? null;
    const httpResponseDate = resp.headers?.get?.('date') ?? null;
    const meta =
      site === 'loverslab'
        ? parseLoversLabHtml(html, fetchUrl)
        : site === 'wickedcc'
          ? parseWickedCcHtml(html, fetchUrl)
          : site === 'patreon'
            ? parsePatreonHtml(html, fetchUrl)
            : site === 'modthesims'
              ? parseModTheSimsHtml(html, fetchUrl)
              : site === 'simfileshare'
                ? parseSimFileShareHtml(html, fetchUrl)
                : site === 'tsr'
                  ? parseTsrHtml(html, fetchUrl)
                  : parseGenericHtml(html, fetchUrl, httpLastModified, httpResponseDate);

    if (meta.isAuthOrChallengePage) {
      const cached = urlKey ? sessionUrlCache.get(urlKey) : undefined;
      if (cached && !cached.meta.isAuthOrChallengePage) {
        if (batchMetaCache && urlKey) batchMetaCache.set(urlKey, cached.meta);
        return applyMetadataToMod(db, mod, cached.meta, now);
      }
    }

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

    if (!meta.isAuthOrChallengePage) {
      if (batchMetaCache && urlKey) batchMetaCache.set(urlKey, meta);
      cacheBrowserPageMetadata(meta);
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

interface CurseForgeFileDependencyDto {
  modId: number;
  relationType: number; // 3 = RequiredDependency
}

interface CurseForgeModDto {
  id: number;
  name: string;
  status?: number; // 4 = Approved, 5 = Rejected, 9 = Deleted
  isAvailable?: boolean;
  allowModDistribution?: boolean | null;
  dateModified?: string;
  links?: { websiteUrl?: string };
  latestFiles?: Array<{
    displayName?: string;
    fileName?: string;
    fileDate?: string;
    fileFingerprint?: number;
    isAvailable?: boolean;
    downloadUrl?: string | null;
    modules?: Array<{ name?: string }>;
    dependencies?: CurseForgeFileDependencyDto[];
  }>;
}

const cfDependencyMetaCache = new Map<number, ModRequirement>();

/**
 * Resolve structured CurseForge Required Dependencies (relationType === 3) from a mod's
 * latestFile into official mod names + CurseForge URLs via a single cached batch POST /v1/mods.
 */
export async function resolveCurseForgeRequiredDependencies(
  cfMod: CurseForgeModDto,
  latestFile: NonNullable<CurseForgeModDto['latestFiles']>[number] | undefined,
  apiKey: string,
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<ModRequirement[]> {
  const depSource = latestFile?.dependencies?.length
    ? latestFile.dependencies
    : (cfMod.latestFiles ?? []).flatMap((f) => f.dependencies ?? []);

  const requiredIds = Array.from(
    new Set(
      depSource
        .filter((d) => d && d.relationType === 3 && Number.isSafeInteger(d.modId) && d.modId > 0 && d.modId !== cfMod.id)
        .map((d) => d.modId)
    )
  );
  if (requiredIds.length === 0) return [];

  const missingIds = requiredIds.filter((id) => !cfDependencyMetaCache.has(id));
  if (missingIds.length > 0 && apiKey.trim()) {
    try {
      const resp = await fetchImpl('https://api.curseforge.com/v1/mods', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'x-api-key': apiKey.trim(),
        },
        body: JSON.stringify({ modIds: missingIds }),
      });
      if (resp.ok) {
        const json = (await resp.json()) as {
          data?: Array<{ id: number; name?: string; links?: { websiteUrl?: string } }>;
        };
        for (const depMod of json.data ?? []) {
          if (depMod.id && depMod.name?.trim()) {
            cfDependencyMetaCache.set(depMod.id, {
              name: depMod.name.trim(),
              url: depMod.links?.websiteUrl?.trim() || null,
            });
          }
        }
      }
    } catch {
      // non-fatal: never break an update check if dependency resolution fails
    }
  }

  return requiredIds
    .map((id) => cfDependencyMetaCache.get(id))
    .filter((r): r is ModRequirement => Boolean(r));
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

    // On CurseForge, files are immutable per upload (every re-upload gets a new fileId & MurmurHash2
    // fingerprint). If an owned file's MurmurHash2 fingerprint matches the latest CurseForge upload,
    // we know with certainty it is up to date even if its on-disk mtime is from an older backfill.
    const ownedFiles = db.listFilesForTrackedMod(mod.id);
    const fingerprintMatchedLatest = Boolean(
      latestFile?.fileFingerprint &&
        ownedFiles.some((f) => f.cfFingerprint && f.cfFingerprint === latestFile.fileFingerprint)
    );

    const evalRes = fingerprintMatchedLatest
      ? {
          status: 'up_to_date' as const,
          hasUpdate: false,
          reason: 'up_to_date_version' as const,
          remoteDateMs: parseFlexibleDateToMs(remoteUpdatedAt),
        }
      : evaluateModUpdate({
          installedVersion: mod.installedVersion,
          remoteVersion,
          localMtimeMs: mod.localMtimeMs,
          remoteUpdatedAt,
          acknowledgedRemoteUpdatedAt: mod.acknowledgedRemoteUpdatedAt,
          allowSilentHotfixDateCheck: false,
        });
    const hasUpdate = evalRes.hasUpdate;
    const status = evalRes.status;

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

    // Auto-persist official CurseForge Relations -> Required Dependencies (relationType === 3)
    const cfRequiredDeps = await resolveCurseForgeRequiredDependencies(
      cfMod,
      latestFile,
      apiKey
    );
    if (cfRequiredDeps.length > 0) {
      db.mergeTrackedModDependencies(mod.id, cfRequiredDeps);
    }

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
    const hint = meta.isPaywalled
      ? 'Post is locked on Patreon — an active paid membership is required to access download attachments.'
      : meta.site === 'loverslab'
        ? `File matching "${mod.sourceFilePattern}" wasn't visible on the main page — click "Download this file" to open the file list popup, then click "Read Version from Page".`
        : `No download attachment matching "${mod.sourceFilePattern}" was found on this page.`;
    const unlockedClearIgnore = !meta.isPaywalled && mod.ignoreWhilePaywalled ? { ignoreWhilePaywalled: false } : {};
    db.updateTrackedMod(mod.id, {
      lastCheckedAt: now,
      updateStatus: 'needs_browser_check',
      isPaywalled: Boolean(meta.isPaywalled),
      ...unlockedClearIgnore,
      lastError: hint,
    });
    return {
      trackedModId: mod.id,
      status: 'needs_browser_check',
      remoteVersion: mod.remoteVersion,
      remoteUpdatedAt: meta.updatedAt ?? mod.remoteUpdatedAt,
      detectedTitle: meta.title,
      isPaywalled: Boolean(meta.isPaywalled),
      message: hint,
    };
  }

  const effectiveUpdatedAt = matchedRemoteFile?.updatedAt ?? meta.updatedAt ?? mod.remoteUpdatedAt;
  const remoteVersion =
    matchedRemoteFile?.version ??
    meta.version ??
    (effectiveUpdatedAt ? parseDateVersionToIso(effectiveUpdatedAt) ?? effectiveUpdatedAt : null);

  if (!remoteVersion && !effectiveUpdatedAt) {
    const noVerMsg = meta.isPaywalled
      ? 'Post is locked on Patreon — active paid membership required to view downloads.'
      : 'No version or update date detected automatically on page.';
    const unlockedClearIgnore = !meta.isPaywalled && mod.ignoreWhilePaywalled ? { ignoreWhilePaywalled: false } : {};
    db.updateTrackedMod(mod.id, {
      lastCheckedAt: now,
      updateStatus: 'needs_browser_check',
      isPaywalled: Boolean(meta.isPaywalled),
      ...unlockedClearIgnore,
      lastError: noVerMsg,
    });
    return {
      trackedModId: mod.id,
      status: 'needs_browser_check',
      remoteVersion: mod.remoteVersion,
      remoteUpdatedAt: meta.updatedAt ?? mod.remoteUpdatedAt,
      detectedTitle: meta.title,
      isPaywalled: Boolean(meta.isPaywalled),
      message: noVerMsg,
    };
  }

  const evalRes = evaluateModUpdate({
    installedVersion: mod.installedVersion,
    remoteVersion,
    localMtimeMs: mod.localMtimeMs,
    remoteUpdatedAt: effectiveUpdatedAt,
    acknowledgedRemoteUpdatedAt: mod.acknowledgedRemoteUpdatedAt,
    allowSilentHotfixDateCheck: mod.sourceSite !== 'curseforge',
  });
  const hasUpdate = evalRes.hasUpdate;
  const status = evalRes.status === 'unknown' ? 'needs_browser_check' : evalRes.status;

  const unlockedClearIgnore =
    !meta.isPaywalled && mod.ignoreWhilePaywalled ? { ignoreWhilePaywalled: false } : {};
  db.updateTrackedMod(mod.id, {
    remoteVersion,
    remoteUpdatedAt: effectiveUpdatedAt,
    lastCheckedAt: now,
    updateStatus: status,
    isPaywalled: Boolean(meta.isPaywalled),
    ...unlockedClearIgnore,
    lastError: null,
  });

  // Auto-persist any scraped mod-level dependencies (excluding EA Sims 4 Packs/Kits)
  if (meta.requirements && meta.requirements.length > 0) {
    const discoveredPacks = db.getSettings().discoveredPacks ?? [];
    const modOnlyReqs = meta.requirements.filter(
      (r) => !matchSims4PackRequirement(r.name, discoveredPacks)
    );
    if (modOnlyReqs.length > 0) {
      db.mergeTrackedModDependencies(mod.id, modOnlyReqs);
    }
  }

  const fileTag = matchedRemoteFile ? ` [${matchedRemoteFile.fileName}]` : '';
  const paywallTag = meta.isPaywalled ? ' (Locked on Patreon — subscription required)' : '';
  const localDateLabel = mod.localMtimeMs ? formatDateYmd(mod.localMtimeMs) : null;
  const remoteDateLabel = evalRes.remoteDateMs ? formatDateYmd(evalRes.remoteDateMs) : null;
  let message: string;
  if (hasUpdate && evalRes.reason === 'remote_file_newer' && remoteDateLabel && localDateLabel) {
    message = `Update available: uploaded ${remoteDateLabel} is newer than on-disk file (${localDateLabel})${fileTag}${paywallTag}`;
  } else if (!hasUpdate && evalRes.reason === 'up_to_date_date' && remoteDateLabel && localDateLabel) {
    message = `Up to date: on-disk file (${localDateLabel}) is current vs remote upload (${remoteDateLabel})${fileTag}${paywallTag}`;
  } else if (hasUpdate) {
    message = `Update available: ${remoteVersion ?? remoteDateLabel}${fileTag} (installed: ${mod.installedVersion ?? localDateLabel ?? 'unset'})${paywallTag}`;
  } else {
    message = `Up to date (${remoteVersion ?? remoteDateLabel})${fileTag}${paywallTag}`;
  }

  return {
    trackedModId: mod.id,
    status,
    remoteVersion,
    remoteUpdatedAt: effectiveUpdatedAt,
    detectedTitle: meta.title,
    isPaywalled: Boolean(meta.isPaywalled),
    message,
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

  if (!meta.isAuthOrChallengePage) {
    cacheBrowserPageMetadata(meta);
  }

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
 * Automatically cache a cleanly loaded In-App Browser page's metadata and sync EVERY tracked mod
 * whose canonical sourceUrl matches that page (used on normal browser visits, not just Browser Queue).
 */
export function syncBrowserPageMetadataByUrl(
  db: AppDatabase,
  meta: BrowserPageMetadata,
  now = new Date().toISOString()
): SiteCheckResult[] {
  if (!meta.url || meta.isAuthOrChallengePage) return [];
  cacheBrowserPageMetadata(meta);

  const pageKey = canonicalSourceUrlKey(meta.url);
  if (!pageKey) return [];

  const matchingMods = db
    .listTrackedMods()
    .filter((m) => m.sourceUrl && canonicalSourceUrlKey(m.sourceUrl) === pageKey);

  const results: SiteCheckResult[] = [];
  for (const mod of matchingMods) {
    results.push(applyMetadataToMod(db, mod, meta, now));
  }
  return results;
}

/**
 * Parse Patreon post HTML (including embedded __NEXT_DATA__/JSON attachments, edited_at,
 * and post body UPDATES/changelog dates) so edited master posts reflect their true latest
 * attachment or changelog date instead of their original publish date.
 */
export function parsePatreonHtml(html: string, url: string): BrowserPageMetadata {
  const lower = html.toLowerCase();
  const isAuthOrChallengePage = hasCloudflareChallengeHtml(html, lower);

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

  // 1. Scan structured attachment filenames embedded in HTML or Patreon SSR JSON (e.g. "file_name":"..._03_21_2026.zip")
  const attachmentEntries: Array<{ fileName: string; uploadedAt: string | null }> = [];
  for (const m of html.matchAll(
    /"(?:file_name|filename|name)"\s*:\s*"([^"\\]{3,160}\.(?:zip|rar|7z|package|ts4script))"/gi
  )) {
    const idx = m.index ?? 0;
    const objStart = Math.max(html.lastIndexOf('{', idx), idx - 220, 0);
    const closeBrace = html.indexOf('}', idx + m[0].length);
    const objEnd =
      closeBrace !== -1 && closeBrace < idx + m[0].length + 280
        ? closeBrace + 1
        : idx + m[0].length + 250;
    const nearby = html.slice(objStart, objEnd);
    const tsMatch = /"(?:updated_at|created_at)"\s*:\s*"(20\d{2}-\d{2}-\d{2}[^"]*)"/i.exec(nearby);
    attachmentEntries.push({
      fileName: m[1].trim(),
      uploadedAt: tsMatch ? tsMatch[1] : null,
    });
  }
  for (const m of html.matchAll(
    /<a[^>]+(?:href="[^"]*patreon\.com\/file[^"]*"|data-tag="[^"]*attachment[^"]*")[^>]*>([\s\S]{1,220}?)<\/a>/gi
  )) {
    const label = stripHtml(m[1]).trim();
    if (/\.(zip|rar|7z|package|ts4script)\b/i.test(label)) {
      attachmentEntries.push({ fileName: label, uploadedAt: null });
    }
  }
  const structuredLower = attachmentEntries.map((e) => e.fileName.trim().toLowerCase());
  for (const m of html.matchAll(
    />\s*([^<>\r\n]{3,140}\.(?:zip|rar|7z|package|ts4script))\s*</gi
  )) {
    const cand = stripHtml(m[1]).trim();
    if (cand && !isTruncatedSuffixOfExisting(cand, structuredLower)) {
      attachmentEntries.push({ fileName: cand, uploadedAt: null });
      structuredLower.push(cand.toLowerCase());
    }
  }
  const textWithLines = stripHtmlPreserveLines(html);
  // Only fall back to loose prose scanning when ZERO structured download attachments were found
  // (avoids scraping filenames mentioned inside "Install Instructions" prose or truncated suffixes like "Official.zip").
  if (attachmentEntries.length === 0) {
    for (const m of textWithLines.matchAll(
      /(?:^|[\s"'<>|(])([A-Za-z0-9[\]()_.-]{3,140}\.(?:zip|rar|7z|package|ts4script))(?=$|[\s"'<>|),])/gi
    )) {
      const cand = m[1].trim();
      if (!isTruncatedSuffixOfExisting(cand, structuredLower)) {
        attachmentEntries.push({ fileName: cand, uploadedAt: null });
        structuredLower.push(cand.toLowerCase());
      }
    }
  }

  let bestAttachmentVersion: string | null = null;
  let newestAttachmentDate: string | null = null;
  const seenAtt = new Set<string>();
  const remoteFiles: RemoteFileCandidate[] = [];
  for (const entry of attachmentEntries) {
    const cleanName = entry.fileName.trim();
    const key = cleanName.toLowerCase();
    const v = extractVersionFromText(cleanName);
    const iso = v ? parseDateVersionToIso(v) : null;
    const entryDateIso =
      iso ?? (entry.uploadedAt ? parseDateVersionToIso(entry.uploadedAt) : null);
    if (cleanName && !seenAtt.has(key)) {
      seenAtt.add(key);
      remoteFiles.push({
        fileName: cleanName,
        version: iso ?? v ?? null,
        updatedAt: entry.uploadedAt ?? iso ?? null,
      });
    }
    if (entryDateIso && (!newestAttachmentDate || entryDateIso > newestAttachmentDate)) {
      newestAttachmentDate = entryDateIso;
    }
    if (!v) continue;
    if (!iso && !bestAttachmentVersion) {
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

  const hasExplicitPatreonLock =
    /"current_user_can_view"\s*:\s*false/i.test(html) ||
    /"can_view"\s*:\s*false/i.test(html) ||
    /"is_locked"\s*:\s*true/i.test(html);
  const hasPaywallCta =
    /\b(?:join\s+to\s+unlock|upgrade\s+to\s+unlock|upgrade\s+your\s+membership|unlock\s+this\s+post|become\s+a\s+member\s+to\s+unlock|subscribe\s+to\s+unlock|join\s+now\s+to\s+unlock)\b/i.test(
      textWithLines
    );
  const isPaywalled = hasExplicitPatreonLock || (remoteFiles.length === 0 && hasPaywallCta);

  const postUpdatedAt = newestDate ?? newestFallbackTsRaw;
  if (postUpdatedAt) {
    for (const rf of remoteFiles) {
      if (!rf.updatedAt) rf.updatedAt = postUpdatedAt;
    }
  }

  return {
    url,
    site: 'patreon',
    title: rawTitle,
    author,
    version,
    updatedAt: postUpdatedAt,
    remoteFiles: remoteFiles.length > 0 ? remoteFiles : undefined,
    requirements: requirements.length > 0 ? requirements : undefined,
    isAuthOrChallengePage,
    isPaywalled,
  };
}

/**
 * Parse The Sims Resource (thesimsresource.com) item detail pages for clean title,
 * real artist/creator name (never "The Sims Resource"), Published / Updated dates,
 * and required packs / meshes. Respects TSR's normal download/timer flow without bypassing anything.
 */
export function parseTsrHtml(html: string, url: string): BrowserPageMetadata {
  const lower = html.toLowerCase();
  const isAuthOrChallengePage = hasCloudflareChallengeHtml(html, lower);

  // Strip <noscript> blocks first so TSR's top-of-body "<noscript><h1>JavaScript is disabled...</h1></noscript>"
  // is never mistaken for the item's title!
  const htmlNoNoscript = stripHtmlTagBlock(html, 'noscript');

  const isBadTsrHeading = (s: string): boolean =>
    !s ||
    /javascript\s+is\s+disabled|enable\s+javascript|thanks?\s*(?:you\s+)?for\s+downloading|^downloading\b/i.test(
      s.trim()
    );

  const cleanTsrTitle = (raw: string): string =>
    stripHtml(raw)
      .replace(/\s*[|\-–]\s*(?:Sims\s*4\s+Downloads\s*[|\-–]\s*)?(?:The\s+Sims\s+Resource|TSR).*$/i, '')
      .trim();

  const ogTitleMatch =
    /<meta[^>]+property="og:title"[^>]+content="([^"]+)"/i.exec(htmlNoNoscript) ??
    /<meta[^>]+name="twitter:title"[^>]+content="([^"]+)"/i.exec(htmlNoNoscript);
  const pageTitleMatch = /<title>([\s\S]*?)<\/title>/i.exec(htmlNoNoscript);

  let validH1 = '';
  for (const hm of htmlNoNoscript.matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/gi)) {
    const cleaned = cleanTsrTitle(hm[1]);
    if (cleaned && !isBadTsrHeading(cleaned)) {
      validH1 = cleaned;
      break;
    }
  }
  const ogTitleClean = ogTitleMatch ? cleanTsrTitle(ogTitleMatch[1]) : '';
  const pageTitleClean = pageTitleMatch ? cleanTsrTitle(pageTitleMatch[1]) : '';

  let rawTitle =
    (!isBadTsrHeading(validH1) ? validH1 : '') ||
    (!isBadTsrHeading(ogTitleClean) ? ogTitleClean : '') ||
    (!isBadTsrHeading(pageTitleClean) ? pageTitleClean : '');

  const isGenericTsrAuthor = (s: string | null | undefined): boolean =>
    !s ||
    /^(?:the\s+sims\s+resource|tsr|sims\s*4\s+downloads?|artists?|featured\s+artists?|select\s+artists?|creator\s+terms\s+of\s+use|terms\s+of\s+use|tou|apply|join|faq|submit|top|all|vip|more|view\s+all|profile|downloads?)$/i.test(
      s.trim()
    ) ||
    /\bterms\s+of\s+use\b/i.test(s);

  const isNavTsrArtistSlug = (slug: string): boolean =>
    /^(?:tou|terms|terms-of-use|apply|join|faq|featured|select|submit|top|all|vip|index|browse|search)$/i.test(
      slug.trim()
    );

  // 1. Extract real artist name: JSON-LD author -> og:title "<Artist>'s ..." -> real /artists/<Name> profile links
  let author: string | null = null;
  const jsonLdAuthor = /"author"\s*:\s*\{[^}]*"name"\s*:\s*"([^"]{1,80})"/i.exec(htmlNoNoscript);
  if (jsonLdAuthor && !isGenericTsrAuthor(jsonLdAuthor[1])) {
    author = stripHtml(jsonLdAuthor[1]).trim();
  }
  const ogPossessive = /^([A-Za-z0-9_.-]{2,40})['’]s\s+(.+)$/.exec(ogTitleClean || rawTitle);
  if (!author && ogPossessive && !isGenericTsrAuthor(ogPossessive[1])) {
    author = ogPossessive[1].trim();
  }
  if (!author) {
    // Strip <header>/<nav> before scanning /artists/ links so top-bar menu links (e.g. "Creator Terms of Use") are skipped
    const bodyForArtists = htmlNoNoscript.replace(/<(?:header|nav)\b[^>]*>[\s\S]*?<\/(?:header|nav)>/gi, ' ');
    for (const am of bodyForArtists.matchAll(
      /<a[^>]+href="[^"]*\/artists\/([^/"?#]+)[^"]*"[^>]*>([\s\S]*?)<\/a>/gi
    )) {
      const slugRaw = am[1];
      if (isNavTsrArtistSlug(slugRaw)) continue;
      const linkLabel = stripHtml(am[2]).trim();
      if (linkLabel && isGenericTsrAuthor(linkLabel)) continue;
      const slugLabel = (() => {
        try {
          return decodeURIComponent(slugRaw).trim();
        } catch {
          return slugRaw.trim();
        }
      })();
      const candidate =
        linkLabel && !isGenericTsrAuthor(linkLabel)
          ? linkLabel
          : !isNavTsrArtistSlug(slugLabel)
            ? slugLabel
            : '';
      if (candidate && !isGenericTsrAuthor(candidate)) {
        author = candidate;
        break;
      }
    }
  }
  const textWithLines = stripHtmlPreserveLines(
    htmlNoNoscript.replace(/<(?:header|nav|footer)\b[^>]*>[\s\S]*?<\/(?:header|nav|footer)>/gi, ' ')
  );
  if (!author) {
    const byMatch = /\b(?:Created\s+by|By)\s+([A-Za-z0-9_.\- ]{2,45})(?:\n|$|\s{2,})/i.exec(
      textWithLines.slice(0, 4000)
    );
    if (byMatch && !isGenericTsrAuthor(byMatch[1])) {
      author = byMatch[1].trim();
    }
  }
  // TSR titles often start with "<Artist>'s <Item Title>" (e.g. "Severinka_'s [Boho garden] - guitar")
  const possessivePrefix = /^([A-Za-z0-9_.-]{2,40})['’]s\s+(.+)$/.exec(rawTitle);
  if (possessivePrefix) {
    if (!author && !isGenericTsrAuthor(possessivePrefix[1])) {
      author = possessivePrefix[1].trim();
    }
    if (
      author &&
      possessivePrefix[1].trim().toLowerCase() === author.toLowerCase() &&
      possessivePrefix[2].trim().length >= 2
    ) {
      rawTitle = possessivePrefix[2].trim();
    }
  }

  // 2. Prioritize authoritative item-level dates (JSON-LD / meta tags) BEFORE scanning body text
  //    so unrelated promo/banner/comment dates on TSR never overwrite the real item publish date!
  let newestIso: string | null = null;
  const considerDate = (iso: string | null) => {
    if (iso && (!newestIso || iso > newestIso)) newestIso = iso;
  };
  for (const m of htmlNoNoscript.matchAll(
    /"date(?:Modified|Published)"\s*:\s*"(20\d{2}-\d{2}-\d{2}[^"]*)"/gi
  )) {
    considerDate(parseDateVersionToIso(m[1]));
  }
  for (const m of htmlNoNoscript.matchAll(
    /<meta[^>]+property="article:(?:modified|published)_time"[^>]+content="([^"]+)"/gi
  )) {
    considerDate(parseDateVersionToIso(m[1]));
  }
  if (!newestIso) {
    for (const m of textWithLines.matchAll(
      /\b(?:Last\s+Updated|Last\s+Modified|Updated|Modified|Published|Release\s+Date|Submitted)\s*[:\-–]?\s*([^\n]{4,60})/gi
    )) {
      considerDate(extractNewestDateFromText(m[1]));
    }
  }
  if (!newestIso) {
    const timeTag = /<time[^>]+datetime="([^"]+)"/i.exec(htmlNoNoscript);
    if (timeTag) considerDate(parseDateVersionToIso(timeTag[1]));
  }

  const titleVer = rawTitle ? extractVersionFromText(rawTitle) : null;
  const version = titleVer ?? newestIso ?? null;
  const requirements = extractRequirementsFromHtml(htmlNoNoscript);

  return {
    url,
    site: 'tsr',
    title: rawTitle || null,
    author,
    version,
    updatedAt: newestIso,
    requirements: requirements.length > 0 ? requirements : undefined,
    isAuthOrChallengePage,
  };
}

export function parseGenericHtml(
  html: string,
  url: string,
  httpLastModified?: string | null,
  httpResponseDate?: string | null
): BrowserPageMetadata {
  const lower = html.toLowerCase();
  const isAuthOrChallengePage = hasCloudflareChallengeHtml(html, lower);

  const titleMatch =
    /<meta[^>]+property="og:title"[^>]+content="([^"]+)"/i.exec(html) ??
    /<meta[^>]+name="twitter:title"[^>]+content="([^"]+)"/i.exec(html) ??
    /<title>([\s\S]*?)<\/title>/i.exec(html);
  const rawTitleClean = titleMatch
    ? stripHtml(titleMatch[1])
        .replace(
          /\s*[|\-–]\s*(Patreon|itch\.io|Tumblr|GitHub|CurseForge|Mod\s*The\s*Sims|MediaFire|Sim\s*File\s*Share|The\s+Sims\s+Resource).*$/i,
          ''
        )
        .trim()
    : null;
  const title =
    rawTitleClean && !/^(mediafire|sim\s*file\s*share|the\s+sims\s+resource)$/i.test(rawTitleClean)
      ? rawTitleClean
      : null;
  const authorMatch =
    /<meta[^>]+name="author"[^>]+content="([^"]+)"/i.exec(html) ??
    /<meta[^>]+property="og:site_name"[^>]+content="([^"]+)"/i.exec(html);
  const rawAuthor = authorMatch ? stripHtml(authorMatch[1]).trim() : null;
  let author =
    rawAuthor &&
    !/^(patreon|itch\.io|tumblr|github|curseforge|mod\s*the\s*sims|mediafire|sim\s*file\s*share|the\s+sims\s+resource)$/i.test(
      rawAuthor
    )
      ? rawAuthor
      : null;
  if (!author) {
    // Extract Tumblr creator blog name from https://www.tumblr.com/<blog>/<postId> or https://<blog>.tumblr.com/...
    try {
      const u = new URL(url);
      const h = u.hostname.toLowerCase();
      if (h === 'tumblr.com' || h === 'www.tumblr.com') {
        const seg = u.pathname.split('/').filter(Boolean)[0];
        if (seg && !/^(blog|post|tagged|search|dashboard|explore)$/i.test(seg)) {
          author = decodeURIComponent(seg);
        }
      } else if (h.endsWith('.tumblr.com')) {
        const sub = h.slice(0, -'.tumblr.com'.length);
        if (sub && sub !== 'www') author = sub;
      }
    } catch {
      // ignore invalid url
    }
  }

  // Strip <script>, <style>, and HTML comments BEFORE running any version/date regexes so
  // frontend library versions (e.g. jQuery/Bootstrap "v3.5.0") are NEVER scraped as mod versions!
  const textWithLines = stripHtmlPreserveLines(html);
  const isSims4PatchVersion = (v: string) => /^v?1\.1\d{2}\.\d+\.\d+$/i.test(v.trim());

  // Extract downloadable archive/mod filenames from <a href="..."> links FIRST (handles static
  // creator pages like Around The Sims 4 where buttons use icons instead of visible filenames),
  // then fall back to visible text filenames (e.g. MCCC zips).
  const seenFiles = new Set<string>();
  const remoteFiles: RemoteFileCandidate[] = [];
  let fileVersion: string | null = null;
  const pushGenericFile = (rawCandidate: string) => {
    const cleanName = rawCandidate.trim();
    if (!cleanName || cleanName.length > 160 || isInstructionProseFilename(cleanName)) return;
    const key = cleanName.toLowerCase();
    if (seenFiles.has(key)) return;
    seenFiles.add(key);
    const ymdDot = /(20\d{2})[_.-](\d{1,2})[_.-](\d{1,2})/.exec(cleanName);
    const rawV =
      extractVersionFromText(cleanName) ??
      (ymdDot ? `${ymdDot[1]}.${ymdDot[2]}.${ymdDot[3]}` : null);
    if (rawV && !isSims4PatchVersion(rawV) && !fileVersion) {
      fileVersion = rawV;
    }
    remoteFiles.push({
      fileName: cleanName,
      version: rawV && !isSims4PatchVersion(rawV) ? rawV : null,
      updatedAt: extractNewestDateFromText(cleanName),
    });
  };
  for (const m of html.matchAll(
    /<a\b[^>]+href=["']([^"'#?]+?\.(?:zip|rar|7z|package|ts4script))(?:\?[^"']*)?["']/gi
  )) {
    const rawHrefPath = m[1].replace(/\\/g, '/');
    const lastSeg = rawHrefPath.split('/').pop() ?? '';
    let decoded = lastSeg;
    try {
      decoded = decodeURIComponent(lastSeg);
    } catch {
      // keep raw segment
    }
    if (decoded && /\.(zip|rar|7z|package|ts4script)$/i.test(decoded)) {
      pushGenericFile(decoded);
    }
  }
  for (const m of textWithLines.matchAll(
    /(?:^|[\s"'<>|(])([A-Za-z0-9[\]()_.-]{3,160}\.(?:zip|rar|7z|package|ts4script))(?=$|[\s"'<>|),])/gi
  )) {
    const existingLower = Array.from(seenFiles);
    if (!isTruncatedSuffixOfExisting(m[1], existingLower)) {
      pushGenericFile(m[1]);
    }
  }

  // Filter out Sims 4 game-compatibility lines ("PC: 1.130.60.1030 / Mac: 1.130.60.1230", "Game Version:")
  const nonPatchLines = textWithLines
    .split('\n')
    .filter((line) => !/\b(?:game\s+version|pc\s*:|mac\s*:|sims\s*4\s+patch|patch\s+1\.)/i.test(line))
    .join('\n');

  const releaseLabelMatch =
    /(?:Public|Current|Latest)\s+(?:Release|Version)\s*[:#\-–]?\s*([a-z0-9._-]*\d+(?:\.\d+)+[a-z]?)/i.exec(
      nonPatchLines
    ) ??
    /(?:Latest\s+Version|Current\s+Version|Mod\s+Version|Version)\s*[:#]\s*([a-z0-9._-]*\d[a-z0-9._-]*)/i.exec(
      nonPatchLines
    );
  const releaseLabelVer =
    releaseLabelMatch &&
    releaseLabelMatch[1].length <= 32 &&
    !isSims4PatchVersion(releaseLabelMatch[1])
      ? releaseLabelMatch[1].trim()
      : null;

  // Match year-based dotted releases common on custom Sims 4 sites (e.g. MCCC "2026.6.0")
  const yearReleaseMatch = /\b(20\d{2}\.\d{1,2}\.\d{1,2}[a-z]?)\b/.exec(nonPatchLines);
  const yearReleaseVer = yearReleaseMatch ? yearReleaseMatch[1] : null;

  const titleVer = title ? extractVersionFromText(title) : null;
  const safeTitleVer = titleVer && !isSims4PatchVersion(titleVer) ? titleVer : null;

  let tumblrSsrUpdatedAt: string | null = null;
  const isTumblrUrl = /(?:^|\.)tumblr\.com$/i.test(
    (() => {
      try {
        return new URL(url).hostname;
      } catch {
        return '';
      }
    })()
  );
  if (isTumblrUrl) {
    let newestTumblrIso: string | null = null;
    const considerTumblrDate = (iso: string | null) => {
      if (iso && (!newestTumblrIso || iso > newestTumblrIso)) newestTumblrIso = iso;
    };
    // Tumblr SSR JSON embeds "date":"2023-09-01 11:59:00 GMT" and "timestamp":1693569540
    for (const m of html.matchAll(/"date"\s*:\s*"(20\d{2}-\d{2}-\d{2})(?:[\sT]\d{2}:\d{2}:\d{2}[^"]*)?"/gi)) {
      considerTumblrDate(m[1]);
    }
    for (const m of html.matchAll(/"timestamp"\s*:\s*(1[4-9]\d{8}|2[0-1]\d{8})\b/g)) {
      const ms = Number(m[1]) * 1000;
      if (Number.isFinite(ms)) {
        const ymd = new Date(ms).toISOString().slice(0, 10);
        if (ymd >= '2014-01-01' && ymd <= '2038-12-31') considerTumblrDate(ymd);
      }
    }
    // Also check creator-written "Updated: ..." / "Last update on ..." inside Tumblr SSR text blocks
    for (const m of html.matchAll(
      /(?:last\s+updat(?:ed|e)|updated\s+on|updated)\s*[:\-–]?\s*([^"\\<\n]{4,80})/gi
    )) {
      considerTumblrDate(extractNewestDateFromText(m[1]));
    }
    tumblrSsrUpdatedAt = newestTumblrIso;
  }

  const updatedMatch =
    /<meta[^>]+property="article:modified_time"[^>]+content="([^"]+)"/i.exec(html) ??
    /<meta[^>]+property="article:published_time"[^>]+content="([^"]+)"/i.exec(html) ??
    /<time[^>]+datetime="([^"]+)"/i.exec(html) ??
    /"date(?:Modified|Published)"\s*:\s*"(20\d{2}-\d{2}-\d{2}[^"]*)"/i.exec(html);
  // Scan ALL visible Updated / Uploaded / Published / Mis à jour lines (colon optional, supports
  // "published september 7, 2020" and "Updated the: 2023, January 27th") and pick the newest date.
  let visibleUpdatedIso: string | null = null;
  for (const m of nonPatchLines.matchAll(
    /\b(?:Last\s+Updated|Updated\s+On|Updated\s+the|Updated|Uploaded\s+the|Uploaded|Published|Released|Mis\s+[àa]\s+jour(?:\s+le)?|Publi[ée](?:\s+le)?)\s*[:\-–]?\s*([^\n]{4,80})/gi
  )) {
    const iso = extractNewestDateFromText(m[1]);
    if (iso && (!visibleUpdatedIso || iso > visibleUpdatedIso)) {
      visibleUpdatedIso = iso;
    }
  }
  // Ignore dynamic HTTP Last-Modified headers stamped with the current request time (within 5 min
  // of HTTP Date or Date.now()), keeping genuine static file Last-Modified headers intact.
  const httpLastModMs = httpLastModified ? parseFlexibleDateToMs(httpLastModified) : null;
  const httpRefNowMs =
    (httpResponseDate ? parseFlexibleDateToMs(httpResponseDate) : null) ?? Date.now();
  const isDynamicNowLastMod =
    httpLastModMs !== null && Math.abs(httpRefNowMs - httpLastModMs) < 5 * 60 * 1000;
  const httpLastModIso =
    httpLastModMs !== null && !isDynamicNowLastMod ? formatDateYmd(httpLastModMs) : null;
  const updatedAt =
    tumblrSsrUpdatedAt ??
    (updatedMatch ? updatedMatch[1] : null) ??
    visibleUpdatedIso ??
    httpLastModIso;

  const version =
    safeTitleVer ??
    releaseLabelVer ??
    yearReleaseVer ??
    fileVersion ??
    (updatedAt ? parseDateVersionToIso(updatedAt) ?? updatedAt : null);

  return {
    url,
    site: detectSourceSite(url),
    title,
    author,
    version,
    updatedAt,
    remoteFiles: remoteFiles.length > 0 ? remoteFiles : undefined,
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
  pageFetchImpl: typeof fetch = fetchImpl,
  forceRefresh = false
): Promise<UrlProbeResult> {
  const trimmed = rawUrl.trim();
  const normalized = normalizeModSourceUrl(
    /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  );
  const site = detectSourceSite(normalized);

  if (!forceRefresh) {
    const cached = getCachedUrlProbe(normalized);
    if (cached) {
      return cached;
    }
  }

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
          const cfRequiredDeps = await resolveCurseForgeRequiredDependencies(
            cfMod,
            latestFile,
            curseforgeApiKey.trim(),
            fetchImpl
          );
          const cfResult: UrlProbeResult = {
            ok: true,
            canonicalUrl: cfMod.links?.websiteUrl || normalized,
            sourceSite: 'curseforge',
            sourceExternalId: String(cfMod.id),
            title: cfMod.name,
            author: cfMod.authors?.[0]?.name || null,
            version,
            updatedAt: latestFile?.fileDate ?? cfMod.dateModified ?? null,
            requirements: cfRequiredDeps.length > 0 ? cfRequiredDeps : undefined,
            directDownloadStatus,
            requiresBrowser: false,
            message: `Fetched "${cfMod.name}" from CurseForge API.`,
          };
          setSessionUrlProbeCache(cfResult);
          return cfResult;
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
        const ghResult: UrlProbeResult = {
          ok: true,
          canonicalUrl: normalized,
          sourceSite: 'generic',
          sourceExternalId: null,
          title: gh.repo,
          author: gh.owner,
          version,
          updatedAt: rel.published_at ?? null,
          remoteFiles: remoteFiles.length > 0 ? remoteFiles : undefined,
          directDownloadStatus: 'unknown',
          requiresBrowser: false,
          message: `Fetched latest GitHub release (${version ?? 'unversioned'}) for ${gh.owner}/${gh.repo}.`,
        };
        setSessionUrlProbeCache(ghResult);
        return ghResult;
      }
    } catch {
      // fall through to HTML fetch
    }
  }

  // 2b. MediaFire public JSON API for shared folders & files
  if (site === 'mediafire') {
    const mfMeta = await fetchMediaFireMetadata(normalized, fetchImpl);
    if (mfMeta) {
      const fileCountNote =
        mfMeta.remoteFiles && mfMeta.remoteFiles.length > 1
          ? ` — ${mfMeta.remoteFiles.length} files detected`
          : '';
      const mfResult: UrlProbeResult = {
        ok: true,
        canonicalUrl: mfMeta.url,
        sourceSite: 'mediafire',
        sourceExternalId: mfMeta.sourceExternalId ?? null,
        title: mfMeta.title,
        author: mfMeta.author,
        version: mfMeta.version,
        updatedAt: mfMeta.updatedAt,
        remoteFiles: mfMeta.remoteFiles,
        directDownloadStatus: 'unknown',
        requiresBrowser: false,
        message: mfMeta.title
          ? `Fetched MediaFire metadata for "${mfMeta.title}"${mfMeta.version ? ` (${mfMeta.version})` : ''}${fileCountNote}.`
          : `Fetched MediaFire file list${fileCountNote}.`,
      };
      setSessionUrlProbeCache(mfResult, mfMeta);
      return mfResult;
    }
  }

  // 2c. Sim File Share direct-link HEAD metadata (Content-Disposition + Last-Modified, 0 bytes downloaded)
  if (site === 'simfileshare') {
    const sfsMeta = await fetchSimFileShareMetadata(normalized, fetchImpl);
    if (sfsMeta) {
      const sfsResult: UrlProbeResult = {
        ok: true,
        canonicalUrl: sfsMeta.url,
        sourceSite: 'simfileshare',
        sourceExternalId: sfsMeta.sourceExternalId ?? null,
        title: sfsMeta.title,
        author: sfsMeta.author,
        version: sfsMeta.version,
        updatedAt: sfsMeta.updatedAt,
        remoteFiles: sfsMeta.remoteFiles,
        directDownloadStatus: 'unknown',
        requiresBrowser: false,
        message: sfsMeta.title
          ? `Fetched Sim File Share metadata for "${sfsMeta.title}"${sfsMeta.version ? ` (${sfsMeta.version})` : ''}.`
          : `Fetched Sim File Share file metadata${sfsMeta.version ? ` (${sfsMeta.version})` : ''}.`,
      };
      setSessionUrlProbeCache(sfsResult, sfsMeta);
      return sfsResult;
    }
  }

  // 3. Polite HTTP GET for LoversLab, wicked.cc, Patreon, Sim File Share, Itch.io, Tumblr, creator blogs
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

    const contentType = (resp.headers?.get?.('content-type') ?? '').toLowerCase();
    if (
      contentType &&
      !contentType.includes('text/html') &&
      !contentType.includes('application/xhtml') &&
      !contentType.includes('text/plain') &&
      !contentType.includes('application/json') &&
      !contentType.includes('application/xml')
    ) {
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
        message:
          'This URL is a direct binary download rather than an info page. Paste the creator post or file info page URL instead.',
      };
    }

    const html = await resp.text();
    const httpLastModified = resp.headers?.get?.('last-modified') ?? null;
    const httpResponseDate = resp.headers?.get?.('date') ?? null;
    const meta =
      site === 'loverslab'
        ? parseLoversLabHtml(html, normalized)
        : site === 'wickedcc'
          ? parseWickedCcHtml(html, normalized)
          : site === 'patreon'
            ? parsePatreonHtml(html, normalized)
            : site === 'modthesims'
              ? parseModTheSimsHtml(html, normalized)
              : site === 'simfileshare'
                ? parseSimFileShareHtml(html, normalized)
                : site === 'tsr'
                  ? parseTsrHtml(html, normalized)
                  : parseGenericHtml(html, normalized, httpLastModified, httpResponseDate);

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

    const paywallHint =
      meta.isPaywalled && (!meta.remoteFiles || meta.remoteFiles.length === 0)
        ? ' (Post is locked for non-members on Patreon — attachments only appear for public posts or active subscriptions in the In-App Browser.)'
        : '';

    const htmlResult: UrlProbeResult = {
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
      requiresBrowser: Boolean(meta.isPaywalled),
      isPaywalled: meta.isPaywalled,
      message: meta.title
        ? `Fetched metadata for "${meta.title}"${meta.version ? ` (${meta.version})` : ''}${
            meta.remoteFiles && meta.remoteFiles.length > 1
              ? ` — ${meta.remoteFiles.length} download files detected`
              : ''
          }.${paywallHint}`
        : `Page reached cleanly — fill in any missing fields below.${paywallHint}`,
    };
    setSessionUrlProbeCache(htmlResult, meta);
    return htmlResult;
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

const NAMED_HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  quot: '"',
  apos: "'",
  lt: '<',
  gt: '>',
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
  hellip: '…',
  copy: '©',
  reg: '®',
  trade: '™',
};

export function decodeHtmlEntities(raw: string): string {
  const decodeOnce = (str: string) =>
    str.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi, (full, hex, dec, named) => {
      if (hex) {
        const cp = parseInt(hex, 16);
        if (cp >= 0x20 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff)) {
          return String.fromCodePoint(cp);
        }
        return full;
      }
      if (dec) {
        const cp = parseInt(dec, 10);
        if (cp >= 0x20 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff)) {
          return String.fromCodePoint(cp);
        }
        return full;
      }
      if (named) {
        const hit = NAMED_HTML_ENTITIES[named.toLowerCase()];
        if (hit !== undefined) return hit;
      }
      return full;
    });
  // Decode twice to cleanly resolve double-encoded entities such as &amp;#039;
  return decodeOnce(decodeOnce(raw));
}

function stripHtmlPreserveLines(raw: string): string {
  return decodeHtmlEntities(
    stripHtmlTagBlock(stripHtmlTagBlock(raw.replace(/<!--[\s\S]*?-->/g, ' '), 'style'), 'script')
      .replace(/<(?:br\s*\/?|\/(?:p|div|li|tr|h[1-6]|section|article))>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  )
    .normalize('NFKC')
    .replace(/[\u200B-\u200D\uFEFF\uFE0E\uFE0F]/g, '')
    .replace(/[\p{Extended_Pictographic}]/gu, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

function stripHtml(raw: string): string {
  return decodeHtmlEntities(
    stripHtmlTagBlock(stripHtmlTagBlock(raw.replace(/<!--[\s\S]*?-->/g, ' '), 'style'), 'script')
      .replace(/<[^>]+>/g, ' ')
  )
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
  else if (host.includes('modthesims.info') || host.includes('modthesims.com')) site = 'modthesims';
  else if (host.includes('simfileshare.net')) site = 'simfileshare';
  else if (host.includes('mediafire.com')) site = 'mediafire';
  else if (host.includes('thesimsresource.com')) site = 'tsr';

  // Read enough of long creator posts (e.g. Patreon changelogs & bottom Attachments) without cutting off early
  const bodyText = (document.body?.innerText || '').slice(0, 80000);
  const lower = bodyText.toLowerCase();
  const isAuthOrChallengePage =
    !!document.querySelector('#challenge-running, #cf-wrapper') ||
    document.title.toLowerCase().includes('just a moment') ||
    lower.includes('enable javascript and cookies to continue') ||
    (site === 'wickedcc' && lower.includes('18+') && lower.includes('age') && !lower.includes('download'));

  const isPlaceholderHeading = (txt) => {
    if (!txt) return true;
    const t = String(txt).trim().toLowerCase();
    return (
      !t ||
      /^downloading\\b/.test(t) ||
      /^your\\s+download\\b/.test(t) ||
      /^thanks?\\s*(?:you\\s+)?for\\s+downloading\\b/.test(t) ||
      /javascript\\s+is\\s+disabled/.test(t) ||
      /^loading\\b/.test(t) ||
      /^please\\s+wait\\b/.test(t) ||
      t === 'download' ||
      t === 'files' ||
      t === 'mediafire' ||
      t === 'sim file share' ||
      t === 'the sims resource' ||
      t === 'tsr' ||
      /^file\\s*h(?:ost|ous)ing\\s+for\\s+simmers\\b/.test(t)
    );
  };

  const h1El = document.querySelector('h1.ipsType_pageTitle') || document.querySelector('h1');
  const rawH1 = h1El ? (h1El.innerText || '').trim() : null;
  let h1 = rawH1 && !isPlaceholderHeading(rawH1) ? rawH1 : null;
  if (!h1 && site === 'simfileshare') {
    const headings = Array.from(document.querySelectorAll('h1, h2, h3, h4'));
    const fileHeading = headings.find((el) => {
      const txt = (el.innerText || el.textContent || '').trim();
      return txt && !isPlaceholderHeading(txt) && /\\.(?:package|ts4script|zip|rar|7z)\\b/i.test(txt);
    });
    const nonPlaceholderHeading =
      fileHeading ||
      headings.find((el) => {
        const txt = (el.innerText || el.textContent || '').trim();
        return txt && txt.length >= 2 && txt.length <= 160 && !isPlaceholderHeading(txt);
      });
    if (nonPlaceholderHeading) {
      h1 = (nonPlaceholderHeading.innerText || nonPlaceholderHeading.textContent || '').trim();
    }
  }
  const ogTitle = document.querySelector('meta[property="og:title"]')?.getAttribute('content')?.trim() || null;
  let cfProjectTitle = null;
  if (site === 'curseforge') {
    const cfTitleEl =
      document.querySelector('.project-header h1, .project-header .name, [class*="project-header"] a[href*="/sims4/"], nav[aria-label*="breadcrumb" i] a[href*="/sims4/"]');
    const candidate = (cfTitleEl?.innerText || cfTitleEl?.textContent || '').trim();
    if (candidate && !isPlaceholderHeading(candidate)) {
      cfProjectTitle = candidate;
    }
  }
  const cleanDocTitle = (document.title || '')
    .replace(/\\s*[-|–]\\s*(?:Download|Files)\\s*[-|–].*$/i, '')
    .replace(/\\s*[-|–]\\s*(?:The\\s+Sims\\s+4\\s+(?:Mods|CC|Build\\s*\\/\\s*Buy|Create\\s+a\\s+Sim)[^-|–]*[-|–]\\s*)?(LoversLab|Wicked\\.?CC|CurseForge|Patreon).*$/i, '')
    .trim();
  const safeOgTitle = ogTitle && !isPlaceholderHeading(ogTitle) ? ogTitle : null;
  let rawTitle = (cfProjectTitle || h1 || safeOgTitle || (!isPlaceholderHeading(cleanDocTitle) ? cleanDocTitle : '') || '')
    .replace(/^\\s*(?:Mod\\s*The\\s*Sims|Sim\\s*File\\s*Share)\\s*[-–:|]\\s*/i, '')
    .replace(/\\s*[-|–]\\s*(?:Download|Files)\\s*[-|–].*$/i, '')
    .replace(/\\s*[-|–]\\s*(?:The\\s+Sims\\s+4\\s+[^-|–]*[-|–]\\s*|Sims\\s*4\\s+Downloads\\s*[-|–]\\s*)?(LoversLab|Wicked\\.?CC|CurseForge|Patreon|Mod\\s*The\\s*Sims|Sim\\s*File\\s*Share|MediaFire|The\\s+Sims\\s+Resource|TSR).*$/i, '')
    .trim();
  if (site === 'curseforge') {
    rawTitle = rawTitle.replace(/^download\\s+/i, '').trim();
  }
  let mediaFireSharedAuthor = null;
  if (site === 'mediafire') {
    const mfBanner = /^([^\\n]{2,80})\\s+shared\\s+by\\s+"([^"]{1,60})"/im.exec(bodyText.slice(0, 4000));
    if (mfBanner) {
      rawTitle = mfBanner[1].trim();
      mediaFireSharedAuthor = mfBanner[2].trim();
    } else if (isPlaceholderHeading(rawTitle)) {
      const slugParts = (window.location.pathname || '').split('/').filter(Boolean);
      if (slugParts.length >= 3 && (slugParts[0] === 'folder' || slugParts[0] === 'file')) {
        rawTitle = decodeURIComponent(slugParts[2]).replace(/_+/g, ' ').trim();
      } else {
        rawTitle = '';
      }
    }
  }
  if (site === 'simfileshare' && rawTitle) {
    rawTitle = rawTitle
      .replace(/^\\s*File\\s*h(?:ost|ous)ing\\s+for\\s+Simmers\\s*$/i, '')
      .replace(/\\s*\\(\\s*\\d+(?:\\.\\d+)?\\s*(?:bytes?|b|kb|mb|gb)\\s*\\)\\s*$/i, '')
      .trim();
    if (isPlaceholderHeading(rawTitle)) {
      rawTitle = '';
    } else if (/\\.(package|ts4script|zip|rar|7z)$/i.test(rawTitle)) {
      rawTitle = rawTitle.replace(/\\.(package|ts4script|zip|rar|7z)$/i, '').replace(/_+/g, ' ').trim();
    }
  }
  if (!rawTitle && site === 'curseforge') {
    const slugMatch = /\\/sims4\\/[^/]+\\/([^/?#]+)/i.exec(window.location.pathname || '');
    if (slugMatch && slugMatch[1] && slugMatch[1].toLowerCase() !== 'download') {
      rawTitle = decodeURIComponent(slugMatch[1])
        .replace(/[-_]+/g, ' ')
        .replace(/\\b\\w/g, (ch) => ch.toUpperCase());
    }
  }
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
    jan: 1, january: 1, janvier: 1, janv: 1, januar: 1, enero: 1, janeiro: 1,
    feb: 2, february: 2, fevrier: 2, 'février': 2, 'févr': 2, fevr: 2, februar: 2, febrero: 2, fevereiro: 2,
    mar: 3, march: 3, mars: 3, marz: 3, 'märz': 3, marzo: 3, 'março': 3,
    apr: 4, april: 4, avril: 4, avr: 4, abril: 4,
    may: 5, mai: 5, mayo: 5, maio: 5,
    jun: 6, june: 6, juin: 6, juni: 6, junio: 6, junho: 6,
    jul: 7, july: 7, juillet: 7, juil: 7, juli: 7, julio: 7, julho: 7,
    aug: 8, august: 8, aout: 8, 'août': 8, agosto: 8,
    sep: 9, sept: 9, september: 9, septembre: 9, septiembre: 9, setembro: 9,
    oct: 10, october: 10, octobre: 10, oktober: 10, okt: 10, octubre: 10, outubro: 10,
    nov: 11, november: 11, novembre: 11, noviembre: 11, novembro: 11,
    dec: 12, december: 12, decembre: 12, 'décembre': 12, 'déc': 12, dezember: 12, dez: 12, diciembre: 12, dezembro: 12
  };
  const monthAlt = Object.keys(monthMap).sort((a, b) => b.length - a.length).join('|');
  const monthFirstRe = new RegExp('(?:^|[^\\\\p{L}])(' + monthAlt + ')\\\\.?\\\\s+(0?[1-9]|[12]\\\\d|3[01])(?:st|nd|rd|th|er|e)?,?\\\\s+(20\\\\d{2})(?=$|[^\\\\d])', 'giu');
  const dayFirstRe = new RegExp('(?:^|[^\\\\d])(0?[1-9]|[12]\\\\d|3[01])(?:st|nd|rd|th|er|e)?\\\\s+(?:de\\\\s+)?(' + monthAlt + ')\\\\.?,?\\\\s+(?:de\\\\s+)?(20\\\\d{2})(?=$|[^\\\\d])', 'giu');
  const yearFirstRe = new RegExp('(?:^|[^\\\\d])(20\\\\d{2}),?\\\\s+(' + monthAlt + ')\\\\.?\\\\s+(0?[1-9]|[12]\\\\d|3[01])(?:st|nd|rd|th|er|e)?(?=$|[^\\\\d])', 'giu');
  const fmtIso = (y, m, d) => {
    if (y < 2014 || y > 2038 || m < 1 || m > 12 || d < 1 || d > 31) return null;
    return y + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0');
  };
  const findNewestDate = (txt) => {
    if (!txt) return null;
    let best = null;
    const put = (iso) => { if (iso && (!best || iso > best)) best = iso; };
    for (const m of txt.matchAll(/(?:^|[^\\d])(20\\d{2})[-_./](0[1-9]|1[0-2])[-_./](0[1-9]|[12]\\d|3[01])(?=$|[^\\d])/g)) {
      put(fmtIso(Number(m[1]), Number(m[2]), Number(m[3])));
    }
    for (const m of txt.matchAll(/(?:^|[^\\d])(20\\d{2})年(0?[1-9]|1[0-2])月(0?[1-9]|[12]\\d|3[01])日?/g)) {
      put(fmtIso(Number(m[1]), Number(m[2]), Number(m[3])));
    }
    for (const m of txt.matchAll(/(?:^|[^\\d])(0?[1-9]|1[0-2])[-_./](0?[1-9]|[12]\\d|3[01])[-_./](20\\d{2})(?=$|[^\\d])/g)) {
      put(fmtIso(Number(m[3]), Number(m[1]), Number(m[2])));
    }
    for (const m of txt.matchAll(/(?:^|[^\\d/])(0?[1-9]|1[0-2])\\/(0?[1-9]|[12]\\d|3[01])\\/(1[4-9]|2\\d|3[0-8])(?=$|[^\\d/])/g)) {
      put(fmtIso(2000 + Number(m[3]), Number(m[1]), Number(m[2])));
    }
    for (const m of txt.matchAll(monthFirstRe)) {
      const mon = monthMap[m[1].toLowerCase()];
      if (mon) put(fmtIso(Number(m[3]), mon, Number(m[2])));
    }
    for (const m of txt.matchAll(dayFirstRe)) {
      const mon = monthMap[m[2].toLowerCase()];
      if (mon) put(fmtIso(Number(m[3]), mon, Number(m[1])));
    }
    for (const m of txt.matchAll(yearFirstRe)) {
      const mon = monthMap[m[2].toLowerCase()];
      if (mon) put(fmtIso(Number(m[1]), mon, Number(m[3])));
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
      const wn = /what['’]s\\s+new\\s+in\\s+version\\s+([a-z0-9._/-]*\\d[a-z0-9._/-]*)/i.exec(bodyText);
      if (wn) loversLabVer = cleanMetaText(wn[1].replace(/\\/+$/, ''));
    }
  }

  // 1. Inspect downloadable attachment links (.zip/.rar/.7z/.package/.ts4script) — highest accuracy on Patreon/LoversLab/wicked.cc!
  const parseRowUploadDate = (rowEl) => {
    if (!rowEl) return null;
    const tEl = rowEl.querySelector('time[datetime]');
    if (tEl) {
      const dt = tEl.getAttribute('datetime');
      if (dt) return dt;
    }
    const rowTxt = (rowEl.innerText || '').trim();
    const explicit = findNewestDate(rowTxt);
    if (explicit) return explicit;
    // Match LoversLab "8.51 kB / June 14" or "4 MB / September 29"
    const m = /(?:\\b\\d+(?:\\.\\d+)?\\s*(?:b|kb|mb|gb)\\s*\\/\\s*)(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?/i.exec(rowTxt);
    if (m) {
      const mon = monthMap[m[1].toLowerCase()];
      const day = Number(m[2]);
      if (mon && day >= 1 && day <= 31) {
        const now = new Date();
        let y = now.getUTCFullYear();
        const candidate = Date.UTC(y, mon - 1, day, 12, 0, 0);
        if (candidate > Date.now() + 86400000) y -= 1;
        return fmtIso(y, mon, day);
      }
    }
    return null;
  };

  const isInstructionProse = (s) => /^(?:unzip|extract|download|delete|remove|place|put|drag|move|copy|install|open|drop|rename|replace|keep|use|select|choose|only|do\\s+not|don['’]t|make\\s+sure|click|grab|get|find)\\s+/i.test(String(s || '').trim());
  const attachmentItems = [];
  document.querySelectorAll('a, button, [role="button"], [data-tag*="attachment"], [data-tag="post-attachment-link"], [data-tag*="attachments"] a, a[href*="/file?"], .ipsDataItem_title, .ipsDialog h4, .ipsDialog .ipsType_break').forEach((el) => {
    if (typeof el.closest === 'function') {
      // Never scrape unrelated files from LoversLab comment feeds, sidebars, or "Other files from author" carousels
      if (el.closest('.ipsComment, [data-role="commentFeed"], .ipsWidget, aside, [class*="carousel" i], [class*="similar" i], [class*="related" i]')) {
        return;
      }
      if (site === 'loverslab') {
        const hrefStr = (typeof el.getAttribute === 'function' ? el.getAttribute('href') : '') || '';
        const inDialog = Boolean(el.closest('.ipsDialog, [data-role="downloadDialog"]'));
        if (!inDialog && !/do=download|confirm=1/i.test(hrefStr)) {
          return;
        }
      }
    }
    const dlAttr = typeof el.getAttribute === 'function' ? (el.getAttribute('download') || '') : '';
    const hrefAttr = typeof el.getAttribute === 'function' ? (el.getAttribute('href') || '') : '';
    const t = (el.innerText || el.textContent || dlAttr || '').trim();
    let firstLine = t.split(/\\r?\\n/)[0].trim();
    if ((!firstLine || !/\\.(zip|rar|7z|package|ts4script)\\b/i.test(firstLine)) && site === 'generic' && hrefAttr) {
      const cleanPath = hrefAttr.split(/[?#]/)[0].replace(/\\\\/g, '/');
      const seg = cleanPath.split('/').pop() || '';
      try {
        const dec = decodeURIComponent(seg).trim();
        if (/\\.(zip|rar|7z|package|ts4script)$/i.test(dec)) firstLine = dec;
      } catch {}
    }
    if (firstLine && firstLine.length <= 180 && /\\.(zip|rar|7z|package|ts4script)\\b/i.test(firstLine) && !isInstructionProse(firstLine)) {
      const row = typeof el.closest === 'function'
        ? el.closest('.ipsDataItem, li, [data-tag*="attachment"], [role="listitem"]')
        : null;
      attachmentItems.push({ text: firstLine, uploadedAt: parseRowUploadDate(row) });
    }
  });
  // Only scan plain body text for filenames when structured DOM attachment links weren't found
  // (prevents scraping prose mentions from "Install Instructions" or truncated suffixes like "Official.zip").
  const skipProseFallback = (site === 'patreon' || site === 'loverslab') && attachmentItems.length > 0;
  if (!skipProseFallback) {
    // Capture full standalone filename lines (preserving spaces like "AWE-Core 1.2.1.zip")
    for (const m of bodyText.matchAll(/^[ \\t]*([^\\r\\n]{3,140}\\.(?:zip|rar|7z|package|ts4script))[ \\t]*$/gim)) {
      const cand = m[1].trim();
      if (!isInstructionProse(cand)) {
        attachmentItems.push({ text: cand, uploadedAt: null });
      }
    }
    const seenFullLower = attachmentItems.map((x) => x.text.toLowerCase());
    if (attachmentItems.length === 0) {
      for (const m of bodyText.matchAll(/(?:^|[\\s"'<>|(])([A-Za-z0-9[\\]()_.-]{3,140}\\.(?:zip|rar|7z|package|ts4script))(?=$|[\\s"'<>|),])/gi)) {
        const tok = m[1].trim();
        const tokLower = tok.toLowerCase();
        // Avoid adding truncated suffix like "1.2.1.zip" if "awe-core 1.2.1.zip" was already captured
        if (!isInstructionProse(tok) && !seenFullLower.some((full) => full === tokLower || full.endsWith(' ' + tokLower))) {
          attachmentItems.push({ text: tok, uploadedAt: null });
        }
      }
    }
  }
  const isBareEditionTag = (v) => Boolean(v && /^v\\d{1,2}$/i.test(String(v).trim()));
  const attachmentVers = [];
  const remoteFiles = [];
  const seenRemoteFiles = new Map();
  let attachmentDate = null;
  for (const item of attachmentItems) {
    const cleanAt = item.text.split(/\\r?\\n/)[0].trim();
    const vm = /(?:^|[\\s._(\\[-])(v(?:er(?:sion)?)?[\\s._-]*\\d+(?:\\.\\d+)*[a-z]?)(?=$|[\\s._)\\]-])/i.exec(cleanAt)
      || /(?:^|[\\s._(\\[-])(\\d+\\.\\d+(?:\\.\\d+)*[a-z]?)(?=$|[\\s._)\\]-])/i.exec(cleanAt.replace(/\\.(zip|rar|7z|package|ts4script)$/i, ''));
    const ad = findNewestDate(cleanAt);
    const cleanedV = (vm && !findNewestDate(vm[1])) ? cleanMetaText(vm[1]) : null;
    const effectiveFileNonDateVer = (site === 'wickedcc' && ad && isBareEditionTag(cleanedV)) ? null : cleanedV;
    const extractedVer = effectiveFileNonDateVer || ad || null;
    if (effectiveFileNonDateVer) {
      attachmentVers.push(effectiveFileNonDateVer);
    }
    if (ad && (!attachmentDate || ad > attachmentDate)) attachmentDate = ad;
    if (cleanAt && /\\.(zip|rar|7z|package|ts4script)$/i.test(cleanAt)) {
      const k = cleanAt.toLowerCase();
      const fileDate = item.uploadedAt || ad || null;
      if (!seenRemoteFiles.has(k)) {
        const entry = { fileName: cleanAt, version: extractedVer, updatedAt: fileDate };
        seenRemoteFiles.set(k, entry);
        remoteFiles.push(entry);
      } else if (fileDate && !seenRemoteFiles.get(k).updatedAt) {
        seenRemoteFiles.get(k).updatedAt = fileDate;
      }
    }
  }
  // When multiple files exist (e.g. AWE-Core 1.2.1.zip + AWE-ActorAndProducerCareers 3.2.0.zip), prefer highest version
  let attachmentVer = null;
  if (attachmentVers.length > 0) {
    attachmentVers.sort(compareSemverDesc);
    attachmentVer = attachmentVers[0];
  }

  // 2. Inspect Title version/date first, then explicit Version / Public Release tags in body
  const isSims4PatchVer = (v) => /^v?1\\.1\\d{2}\\.\\d+\\.\\d+$/i.test(String(v || '').trim());
  const titleDate = title ? findNewestDate(title) : null;
  let titleVer = null;
  if (title) {
    const tm =
      /(?:^|[\\s._(\\[-])(v(?:er(?:sion)?)?[\\s._-]*\\d+(?:\\.\\d+)*[a-z]?)(?=$|[\\s._)\\]-])/i.exec(title) ||
      /(?:^|[\\s._(\\[-])(\\d+\\.\\d+(?:\\.\\d+)*[a-z]?)(?=$|[\\s._)\\]-])/i.exec(title);
    if (tm && !findNewestDate(tm[1]) && !isSims4PatchVer(tm[1])) {
      titleVer = cleanMetaText(tm[1]);
    }
  }

  let bodyExplicitVer = null;
  if (site !== 'modthesims' && site !== 'simfileshare' && site !== 'mediafire' && site !== 'tsr') {
    const nonPatchBody = bodyText
      .slice(0, 12000)
      .split('\\n')
      .filter((line) => !/\\b(?:game\\s+version|pc\\s*:|mac\\s*:|sims\\s*4\\s+patch|patch\\s+1\\.)/i.test(line))
      .join('\\n');
    const versionRegexes = [
      /(?:Current\\s+Version|Latest\\s+Version|File\\s+Version|Mod\\s+Version|Version)\\s*[:#]\\s*([a-z0-9._-]*\\d[a-z0-9._-]*)/i,
      /(?:Public|Current|Latest)\\s+(?:Release|Version)\\s*[:#\\-–]?\\s*([a-z0-9._-]*\\d+(?:\\.\\d+)+[a-z]?)/i,
      /\\b(20\\d{2}\\.\\d{1,2}\\.\\d{1,2}[a-z]?)\\b/,
      /\\b(v\\d+(?:\\.\\d+)*[a-z]?)\\b/i
    ];
    for (const rx of versionRegexes) {
      const m = rx.exec(nonPatchBody);
      if (m && m[1].length <= 32 && !isSims4PatchVer(m[1])) {
        bodyExplicitVer = cleanMetaText(m[1]);
        break;
      }
    }
  }
  const explicitVer = titleVer || bodyExplicitVer;

  // 3. Inspect ALL heading-style UPDATES / CHANGELOG / LAST UPDATED blocks for newest release date (e.g. "*03/21/2026")
  let changelogDate = null;
  const putChangelog = (iso) => {
    if (iso && (!changelogDate || iso > changelogDate)) changelogDate = iso;
  };
  for (const m of bodyText.matchAll(/(?:^|\\n)\\s*(?:updates?|changelog|patch\\s+notes?|release\\s+notes?|what'?s\\s+new)\\s*(?:[:\\-–]|\\n)([\\s\\S]{0,3500})/gi)) {
    putChangelog(findNewestDate(m[1]));
  }
  for (const m of bodyText.matchAll(/\\b(?:last\\s+updated|last\\s+modified|updated\\s+on|updated\\s+the|updated|modified|uploaded\\s+the|uploaded|published|release\\s+date|submitted|mis\\s+[àa]\\s+jour(?:\\s+le)?|publi[ée](?:\\s+le)?)\\s*[:\\-–]?\\s*([^\\n]{0,120})/gi)) {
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

  // On Patreon, prefer creator-authored attachment/changelog dates over generic <time> tags.
  // On wicked.cc, prefer attachment/title release date (e.g. 2025-12-19) over page-edit Updated dates.
  let staticDocLastMod = null;
  if (site === 'generic' && typeof document.lastModified === 'string' && document.lastModified) {
    const lmMs = Date.parse(document.lastModified);
    if (!Number.isNaN(lmMs) && Math.abs(Date.now() - lmMs) >= 5 * 60 * 1000) {
      const d = new Date(lmMs);
      staticDocLastMod = fmtIso(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
    }
  }
  const primaryDates = [attachmentDate, changelogDate].filter(Boolean).sort();
  const fallbackDates = [attachmentDate, changelogDate, newestTimeDate].filter(Boolean).sort();
  const chosenDates = site === 'patreon' && primaryDates.length > 0 ? primaryDates : fallbackDates;
  const newestDate = (chosenDates.length > 0 ? chosenDates[chosenDates.length - 1] : null) || staticDocLastMod;
  const wccFileOrTitleDate = attachmentDate || titleDate;
  const wccPreferredTitleVer =
    titleVer && !(wccFileOrTitleDate && isBareEditionTag(titleVer)) ? titleVer : null;
  const wccPreferredBodyVer =
    bodyExplicitVer && !(wccFileOrTitleDate && isBareEditionTag(bodyExplicitVer)) ? bodyExplicitVer : null;
  const wccPreferredAttVer =
    attachmentVer && !(wccFileOrTitleDate && isBareEditionTag(attachmentVer)) ? attachmentVer : null;

  // Prefer authoritative site-specific version:
  // - LoversLab: IPS header badge / "What's New in Version" / title version -> attachment -> date
  // - Patreon: attachment version / newest date -> explicit version
  // - wicked.cc: explicit Current Version (e.g. LL.4.0) / attachment / title version or file date -> page date
  // - Mod The Sims / Sim File Share / MediaFire: title version -> date -> attachment
  // - Other sites: title/explicit version -> attachment -> newest date
  const version = site === 'patreon'
    ? (attachmentVer || newestDate || explicitVer)
    : site === 'loverslab'
      ? (loversLabVer || titleVer || attachmentVer || explicitVer || newestDate)
      : site === 'wickedcc'
        ? (wccPreferredBodyVer || wccPreferredAttVer || wccPreferredTitleVer || wccFileOrTitleDate || newestDate)
        : (site === 'modthesims' || site === 'simfileshare' || site === 'mediafire' || site === 'tsr')
          ? (titleVer || newestDate || attachmentVer)
          : (explicitVer || attachmentVer || newestDate);
  const updatedAt = site === 'wickedcc'
    ? (wccFileOrTitleDate || newestDate || newestTimeRaw)
    : (newestDate || newestTimeRaw);
  for (const rf of remoteFiles) {
    if (!rf.version && version) rf.version = version;
    if (!rf.updatedAt && updatedAt) rf.updatedAt = updatedAt;
  }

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
  if (!rawAuthor && site === 'modthesims') {
    const mtsAuthorEl =
      document.querySelector('a[href*="/m/"]') ||
      document.querySelector('a[href*="/member.php"]');
    const cand = (mtsAuthorEl?.innerText || mtsAuthorEl?.textContent || '').trim();
    if (cand && !/^mod\\s*the\\s*sims$/i.test(cand)) {
      rawAuthor = cand;
    }
  }
  if (!rawAuthor && site === 'curseforge') {
    const cfAuthorEl =
      document.querySelector('a[href*="/members/"]') ||
      document.querySelector('[class*="author"] a, [data-testid*="author"] a');
    rawAuthor = (cfAuthorEl?.innerText || cfAuthorEl?.textContent || '').trim() || null;
    if (!rawAuthor) {
      const uploaderMatch = /\\bUPLOADER\\s*\\n+\\s*([^\\n\\r]{2,60})/i.exec(bodyText);
      if (uploaderMatch) rawAuthor = uploaderMatch[1].trim();
    }
  }
  if (!rawAuthor && site === 'simfileshare') {
    const sfsAuthorMatch = /\\b(?:Shared\\s+by|Uploaded\\s+by)\\s*:?\\s*([^\\n\\r]{2,60})/i.exec(bodyText);
    if (sfsAuthorMatch && !/^sim\\s*file\\s*share$/i.test(sfsAuthorMatch[1].trim())) {
      rawAuthor = sfsAuthorMatch[1].trim();
    }
  }
  if (!rawAuthor && site === 'mediafire' && mediaFireSharedAuthor) {
    rawAuthor = mediaFireSharedAuthor;
  }
  if (!rawAuthor && site === 'tsr') {
    const badTsrAuthorRe = /^(?:artists?|featured\\s+artists?|select\\s+artists?|creator\\s+terms\\s+of\\s+use|terms\\s+of\\s+use|tou|apply|join|faq|submit|top|all|vip|the\\s+sims\\s+resource|tsr)$/i;
    const tsrLinks = document.querySelectorAll('a[href*="/artists/"]');
    for (const el of tsrLinks) {
      if (typeof el.closest === 'function' && el.closest('header, nav, footer')) continue;
      const cand = (el.innerText || el.textContent || '').trim();
      if (cand && !badTsrAuthorRe.test(cand) && !/\\bterms\\s+of\\s+use\\b/i.test(cand)) {
        rawAuthor = cand;
        break;
      }
    }
    if (!rawAuthor && (ogTitle || rawTitle)) {
      const poss = /^([A-Za-z0-9_.-]{2,40})['’]s\\s+/.exec(ogTitle || rawTitle);
      if (poss && !badTsrAuthorRe.test(poss[1])) rawAuthor = poss[1].trim();
    }
  }
  if (rawAuthor && /^(mediafire|sim\\s*file\\s*share|the\\s+sims\\s+resource|tsr)$/i.test(rawAuthor.trim())) {
    rawAuthor = null;
  }
  const author = cleanMetaText(rawAuthor);

  // 5. Detect mod Requirements / Dependencies listed on the page (e.g. "Requirements: Lot51 core library, AWE Pornography Career, and WickedWhims")
  const requirements = [];
  const seenReq = new Set();
  const nonModReqRe = /(?:discord\\.gg|discord\\.com|twitter\\.com|x\\.com|instagram\\.com|youtube\\.com|youtu\\.be|ko-fi\\.com|paypal\\.|buymeacoffee\\.com|\\/profile\\/)/i;
  const addReq = (rawName, rawUrl) => {
    let stripped = String(rawName || '')
      .replace(/^[\\s,;•*\\-–]+|[\\s,;•*\\-–.!?]+$/g, '')
      .replace(/^(?:and|or)\\s+/i, '')
      .trim();
    const colonIdx = stripped.indexOf(':');
    if (colonIdx > 0 && colonIdx < stripped.length - 2) {
      const right = stripped.slice(colonIdx + 1).trim();
      if (right.length >= 3) stripped = right;
    }
    const clean = cleanMetaText(stripped);
    if (!clean || clean.length < 3 || clean.length > 90) return;
    if (/\\\\u[0-9a-f]{4}|\\\\[nrt]|\\/r\\//i.test(clean)) return;
    if (/^(?:too|also|it|this|that|both|all|more|here|link|click here|download|patreon|discord|none|n\\/a|nothing|independent\\s+meshes?|no\\s+requir(?:es?|ements?)(?:\\s+needed)?|none\\s+required)$/i.test(clean)) return;
    if (/^(?:but\\b|however\\b|without\\b|this\\s+mod\\b|the\\s+mod\\b|being\\s+|as\\s+well\\s+as\\b|will\\s+|only\\s+the\\b)/i.test(clean)) return;
    if (/\\b(?:will\\s+not|will\\s+be|will\\s+work|will\\s+conflict|doesn['’]t|not\\s+necessary|overrides?\\s+the\\b|conflict(?:s)?\\s+with\\b|tunings?\\b|level\\s+\\d+\\b)/i.test(clean)) return;
    const urlOut = rawUrl && /^https?:\\/\\//i.test(rawUrl) && !nonModReqRe.test(rawUrl) ? rawUrl : null;
    if (!urlOut && (clean.split(/\\s+/).length > 7 || clean.length > 60)) return;
    const key = clean.toLowerCase();
    if (seenReq.has(key)) return;
    seenReq.add(key);
    requirements.push({ name: clean, url: urlOut });
  };
  document.querySelectorAll('p, li, div').forEach((el) => {
    if (requirements.length >= 10) return;
    const txt = (el.innerText || '').trim();
    if (!txt || txt.length > 500) return;
    if (!/^(?:requirements?|required\\s+mods?|dependencies)\\s*[:\\-–]?/i.test(txt)) return;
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
      const afterLabel = txt.replace(/^(?:requirements?|required\\s+mods?|dependencies)\\s*[:\\-–]?\\s*/i, '');
      const firstSentence = afterLabel.split(/(?<=[.!?])\\s+(?=[A-Z])/)[0] || afterLabel;
      for (const part of firstSentence.split(/,|;|\\band\\b|\\n/i)) {
        addReq(part, null);
      }
    }
  });

  const hasPatreonAttachmentAnchor =
    site === 'patreon' &&
    Boolean(document.querySelector('a[href*="/file?"], [data-tag*="attachment"] a, [data-tag="post-attachment-link"]'));
  const isPaywalled =
    site === 'patreon' &&
    !hasPatreonAttachmentAnchor &&
    /\\b(?:join\\s+to\\s+unlock|upgrade\\s+to\\s+unlock|upgrade\\s+your\\s+membership|unlock\\s+this\\s+post|become\\s+a\\s+member\\s+to\\s+unlock|subscribe\\s+to\\s+unlock|join\\s+now\\s+to\\s+unlock)\\b/i.test(bodyText);

  return {
    url,
    site,
    title,
    author,
    version,
    updatedAt,
    remoteFiles: remoteFiles.length > 0 ? remoteFiles : undefined,
    requirements: requirements.length > 0 ? requirements : undefined,
    isAuthOrChallengePage,
    isPaywalled
  };
})()`;

const SPA_FIND_NEXT_BUTTON_FN_SRC = String.raw`const findSpaNextButton = () => {
  const isDisabledBtn = (btn) => {
    if (!btn) return true;
    const cls = String(btn.getAttribute?.('class') || '');
    return Boolean(
      btn.disabled ||
      btn.getAttribute?.('disabled') !== null ||
      btn.getAttribute?.('aria-disabled') === 'true' ||
      /(?:^|\s|[-_])(?:disabled|inactive|pointer-events-none)(?:\s|$|[-_])/i.test(cls)
    );
  };

  // 1. Explicit Next / Next Page button (aria-label, title, class, DataTables paginate_button, or symbol inside pagination bar)
  const explicitCandidates = [
    ...Array.from(document.querySelectorAll(
      'button[aria-label*="next" i], [role="button"][aria-label*="next" i], button[title*="next" i], button.btn-next, button[class*="next-page" i], button[class*="pagination-next" i], button[data-testid*="next" i], a.paginate_button.next, [class*="paginate" i] a[class*="next" i]'
    )),
    ...Array.from(document.querySelectorAll(
      '[class*="pagination" i] button, nav[aria-label*="pagination" i] button, .pagination button, [class*="pager" i] button, [class*="pagination" i] [role="button"], [class*="paginate" i] a:not([href])'
    ))
  ];
  const seenExplicit = new Set();
  for (const btn of explicitCandidates) {
    if (seenExplicit.has(btn) || isDisabledBtn(btn)) continue;
    seenExplicit.add(btn);
    if (btn.closest?.('header')) continue;
    const label = (
      btn.innerText || btn.textContent || btn.getAttribute?.('aria-label') || btn.getAttribute?.('title') || ''
    ).trim().toLowerCase();
    const aria = (btn.getAttribute?.('aria-label') || btn.getAttribute?.('title') || '').trim().toLowerCase();
    const cls = (btn.getAttribute?.('class') || '').toLowerCase();
    if (
      /^(?:next|next\s+page|›|»|>|→)$/.test(label) ||
      /\bnext(?:\s+page)?\b/.test(aria) ||
      /\b(?:btn-next|pagination-next|next-page|next-btn)\b/.test(cls) ||
      (/\bpaginate_button\b/.test(cls) && /\bnext\b/.test(cls))
    ) {
      return btn;
    }
  }

  // 2. Universal numeric pagination bar detector (Tailwind/Vue/React storefronts like *.my.curseforge.com)
  const clickableControls = Array.from(
    document.querySelectorAll('button, [role="button"], a:not([href]), a[href="#"], a[href^="javascript:"]')
  ).filter((el) => !el.closest?.('header'));

  const containerGroups = new Map();
  for (const el of clickableControls) {
    const txt = (el.innerText || el.textContent || '').trim();
    if (!/^\d{1,3}$/.test(txt)) continue;
    const num = Number(txt);
    if (num < 1 || num > 999) continue;
    const container =
      el.closest?.('nav, ul, ol, [class*="pagination" i], [class*="pager" i]') ||
      (el.parentElement?.tagName === 'LI' ? el.parentElement.parentElement : el.parentElement);
    if (!container) continue;
    if (!containerGroups.has(container)) containerGroups.set(container, []);
    containerGroups.get(container).push({ el, num });
  }

  for (const [container, numEntries] of containerGroups.entries()) {
    const nums = new Set(numEntries.map((e) => e.num));
    const hasSequential = [...nums].some((n) => nums.has(n + 1));
    if (!hasSequential) continue;

    const maxNum = Math.max(...nums);
    let activeNum = null;

    const explicitActive = numEntries.find((e) => {
      const cls = e.el.getAttribute?.('class') || '';
      return (
        e.el.getAttribute?.('aria-current') === 'page' ||
        e.el.getAttribute?.('aria-selected') === 'true' ||
        e.el.getAttribute?.('aria-pressed') === 'true' ||
        /\b(?:active|current|selected)\b/i.test(cls)
      );
    });
    if (explicitActive) activeNum = explicitActive.num;

    if (activeNum === null) {
      const disabledNums = numEntries.filter((e) => isDisabledBtn(e.el));
      if (disabledNums.length === 1) activeNum = disabledNums[0].num;
    }

    if (activeNum === null) {
      const urlM = /\/page\/(\d+)\/?(?:[?#]|$)|[?&](?:page|p|pageIndex)=(\d+)/i.exec(window.location.href);
      if (urlM) {
        const urlNum = Number(urlM[1] || urlM[2]);
        if (nums.has(urlNum)) activeNum = urlNum;
      }
    }

    if (activeNum === null && numEntries.length >= 3) {
      const classCounts = new Map();
      for (const e of numEntries) {
        const c = (e.el.getAttribute?.('class') || '').trim();
        classCounts.set(c, (classCounts.get(c) || 0) + 1);
      }
      const singles = numEntries.filter((e) => classCounts.get((e.el.getAttribute?.('class') || '').trim()) === 1);
      const repeated = [...classCounts.values()].some((cnt) => cnt >= 2);
      if (singles.length === 1 && repeated) activeNum = singles[0].num;
    }

    if (activeNum !== null) {
      if (activeNum >= maxNum) continue;
      const nextNumEntry = numEntries.find((e) => e.num === activeNum + 1 && !isDisabledBtn(e.el));
      if (nextNumEntry) return nextNumEntry.el;
    }

    const barButtons = Array.from(
      container.querySelectorAll('button, [role="button"], a:not([href]), a[href="#"]')
    );
    const lastNumEl = numEntries[numEntries.length - 1].el;
    const lastNumIdx = barButtons.indexOf(lastNumEl);
    if (lastNumIdx >= 0 && lastNumIdx + 1 < barButtons.length) {
      const trailing = barButtons.slice(lastNumIdx + 1).find((b) => !isDisabledBtn(b));
      if (trailing) return trailing;
    }
  }

  // 3. "Load More" / "Show More" button on infinite/chunked SPA creator pages
  for (const el of clickableControls) {
    if (isDisabledBtn(el) || el.closest?.('nav, footer')) continue;
    const txt = (el.innerText || el.textContent || '').trim().toLowerCase();
    if (/^(?:load\s+more|show\s+more|view\s+more|more\s+(?:mods|projects|items|files|posts))$/.test(txt)) {
      return el;
    }
  }

  return null;
};`;

/**
 * In-App Browser script for Phase 8 Creators Directory "Compare with My Vault":
 * Reads listed mod/post cards and download links on the currently visible creator
 * collection/profile page (Patreon, LoversLab, CurseForge, TSR, MTS, SFS, MediaFire,
 * or custom creator sites) without modifying the page or bypassing any gates.
 */
export const BROWSER_CATALOG_EXTRACT_SCRIPT = `(() => {
  const pageUrl = window.location.href;
  const host = window.location.hostname.toLowerCase();
  const pathname = window.location.pathname || '/';
  let site = 'generic';
  if (host.includes('loverslab.com')) site = 'loverslab';
  else if (host.includes('wicked.cc')) site = 'wickedcc';
  else if (host.includes('curseforge.com')) site = 'curseforge';
  else if (host.includes('patreon.com')) site = 'patreon';
  else if (host.includes('modthesims.info') || host.includes('modthesims.com')) site = 'modthesims';
  else if (host.includes('simfileshare.net')) site = 'simfileshare';
  else if (host.includes('mediafire.com')) site = 'mediafire';
  else if (host.includes('thesimsresource.com')) site = 'tsr';

  const genericSectionTitleRe = /^(?:downloads?|mods?|all\\s+mods?|custom\\s+content|cc|files?|posts?|catalog|collections?|shop|store|blog|home|index|archive|gallery|creations?|stuff|free|latest|new|featured|sim\\s*file\\s*share|file\\s*hosting\\s+for\\s+simmers)$/i;
  const pageTitle = (document.querySelector('h1')?.innerText || document.title || '').trim() || null;
  let author = null;
  if (site === 'patreon') {
    const h = document.querySelector('[data-tag="creator-public-page-name"], header h1, main h1, h1');
    const candidate = h ? (h.innerText || '').trim() : '';
    if (candidate && !genericSectionTitleRe.test(candidate)) author = candidate;
    if (!author) {
      const m = /\\/(?:cw\\/|c\\/)?([^/?#]+)(?:\\/(?:collections|posts|home|shop))?/i.exec(pathname);
      if (m && !['posts', 'collection', 'collections', 'home', 'login'].includes(m[1].toLowerCase())) {
        author = decodeURIComponent(m[1]);
      }
    }
  } else if (site === 'wickedcc') {
    const h1 = (document.querySelector('h1')?.innerText || '').trim();
    const m = /\\/(?:author|creator|creators)\\/([^/?#]+)/i.exec(pathname);
    author = (h1 && !genericSectionTitleRe.test(h1) ? h1 : null) || (m ? decodeURIComponent(m[1]).replace(/[-_]+/g, ' ') : null);
  } else if (site === 'curseforge') {
    const m = /\\/members\\/([^/?#]+)/i.exec(pathname);
    const subM = /^([^.]+)\\.my\\.curseforge\\.com$/i.exec(host);
    if (m) author = decodeURIComponent(m[1]);
    else if (subM) author = decodeURIComponent(subM[1]);
  } else if (site === 'tsr') {
    const m = /\\/artists\\/([^/?#]+)/i.exec(pathname);
    if (m) author = decodeURIComponent(m[1]).replace(/[-_]+/g, ' ');
  } else if (site === 'generic') {
    const ogSiteName = (
      document.querySelector('meta[property="og:site_name"]')?.getAttribute('content') ||
      document.querySelector('meta[name="application-name"]')?.getAttribute('content') ||
      ''
    ).trim();
    if (ogSiteName && !genericSectionTitleRe.test(ogSiteName)) {
      author = ogSiteName;
    }
    if (!author && document.title) {
      const titleParts = document.title.split(/\\s*[-|–—:]\\s*/).map((s) => s.trim()).filter(Boolean);
      const nonGenericPart = titleParts.find((p) => !genericSectionTitleRe.test(p) && p.length <= 45);
      if (nonGenericPart) author = nonGenericPart;
    }
    if (!author && host) {
      const cleanHost = host.replace(/^www\\./i, '');
      const rootLabel = cleanHost.split('.')[0] || '';
      if (rootLabel && rootLabel.length >= 2 && !genericSectionTitleRe.test(rootLabel)) {
        author = rootLabel.charAt(0).toUpperCase() + rootLabel.slice(1);
      }
    }
  }

  const navIgnoreRe = /^(?:home|about|shop|membership|collections?|posts?|downloads?|download\\s+here|files?|next|prev(?:ious)?|back|sign\\s*in|log\\s*in|register|join|terms|privacy|help|faq|support|support\\s+me|comments?|likes?|share|more|view\\s+all|read\\s+more|see\\s+more|download|patrons?|creator\\s+terms\\s+of\\s+use|categories|tags|creators|contact|mods|animations|body|clothing|accessories|objects|translations|other|sort\\s+by.*|click\\s+(?:here\\s+)?to\\s+(?:see|view)\\s+all\\s+xml.*|\\d+)$/i;
  const paginationUrlRe = /(?:\\/page\\/\\d+\\/?$|[?&]page=\\d+)/i;
  const nonItemPathRe = /\\/(?:categories?|tags?|creators?|authors?|about|contact|terms|privacy|faq|support|search|login|register|account|profile|settings|discord|twitter|bluesky|where-to-start|how-to-install)(?:\\/|$)/i;

  const items = [];
  const seen = new Set();

  const resolveUrl = (href) => {
    try {
      return href ? new URL(href, pageUrl).toString() : '';
    } catch {
      return '';
    }
  };

  const addItem = (title, href, dateText, isLocked) => {
    const rawLine = String(title || '').split(/\\r?\\n/).map((s) => s.trim()).filter(Boolean)[0] || '';
    const t = rawLine.replace(/\\s+/g, ' ').trim();
    if (!t || t.length < 3 || t.length > 180 || navIgnoreRe.test(t)) return;
    const absHref = resolveUrl(href) || pageUrl;
    if (!/^https?:/i.test(absHref)) return;
    if (paginationUrlRe.test(absHref)) return;
    const key = absHref.split('#')[0].split('?')[0].toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    items.push({
      title: t,
      url: absHref,
      dateText: dateText ? String(dateText).trim() : null,
      isLocked: Boolean(isLocked)
    });
  };

  const cleanTooltipTitle = (raw) => {
    let s = String(raw || '').trim();
    s = s.replace(/^(?:more\\s+information\\s+about|view(?:\\s+the)?\\s+(?:file|post|mod|download|details\\s+for)|read\\s+more\\s+about|go\\s+to|open)\\s+/i, '').trim();
    if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")) || (s.startsWith('“') && s.endsWith('”'))) {
      s = s.slice(1, -1).trim();
    }
    return s;
  };

  const findRowTitleCell = (tr) => {
    if (!tr || tr.tagName !== 'TR') return { cell: null, title: '' };
    const summary = tr.querySelector?.('summary');
    const summaryText = summary
      ? (summary.innerText || summary.textContent || '').replace(/^[▸▶►▾▼•\\s]+/, '').trim()
      : '';
    if (summaryText && summaryText.length >= 3 && !navIgnoreRe.test(summaryText)) {
      return { cell: summary.closest?.('td') || tr.querySelector?.('td') || null, title: summaryText };
    }
    const tds = Array.from(tr.querySelectorAll?.('td') || []);
    for (const td of tds) {
      const tdLine = (td.innerText || td.textContent || '')
        .split(/\\r?\\n/)
        .map((s) => s.replace(/^[▸▶►▾▼•\\s]+/, '').trim())
        .find((s) => s.length >= 3 && !navIgnoreRe.test(s) && !/^\\d{1,4}[./-]\\d{1,2}[./-]\\d{2,4}$/.test(s));
      if (tdLine) {
        return { cell: td, title: tdLine };
      }
    }
    return { cell: tds[0] || null, title: '' };
  };

  const extractRowTitle = (tr) => findRowTitleCell(tr).title;

  const extractCardTitle = (a, card) => {
    const rowTitle = card?.tagName === 'TR' ? extractRowTitle(card) : '';
    const attrTitle = cleanTooltipTitle(a.getAttribute('title') || a.getAttribute('aria-label') || '');
    const imgAlt = cleanTooltipTitle(a.querySelector?.('img')?.getAttribute('alt') || card?.querySelector?.('img')?.getAttribute('alt') || '');
    const heading = card?.querySelector?.('.ipsStreamItem_title a, .ipsStreamItem_title, .ipsDataItem_title a, .ipsDataItem_title, h1, h2, h3, h4, [data-tag="post-title"], [class*="title" i]');
    const headingText = heading ? (heading.textContent || heading.innerText || '').trim() : '';
    const rawInner = (a.innerText || a.textContent || '').trim();
    const firstLine = rawInner.split(/\\r?\\n/).map((s) => s.trim()).filter((s) => s && !navIgnoreRe.test(s))[0] || '';
    const best = [rowTitle, headingText, firstLine, attrTitle, imgAlt].find(
      (c) => c && c.length >= 3 && !navIgnoreRe.test(c) && !/\\.{3}$|…$/.test(c)
    );
    return best || rowTitle || headingText || firstLine || attrTitle || imgAlt;
  };

  const detectCardLocked = (card) => {
    if (!card || site !== 'patreon') return false;
    const txt = (card.innerText || card.textContent || '').toLowerCase();
    if (/\\b(?:join\\s+to\\s+unlock|upgrade\\s+to\\s+unlock|unlock\\s+this\\s+post|unlock\\s+post|locked)\\b/.test(txt)) {
      return true;
    }
    return Boolean(card.querySelector?.('[data-tag*="locked" i], [aria-label*="locked" i]'));
  };

  // Patreon /collections hub detection
  let patreonPostsUrl = null;
  const patreonCollections = [];
  if (site === 'patreon') {
    const colMatch = /^(\\/(?:cw\\/|c\\/)?[^/?#]+)\\/collections\\/?$/i.exec(pathname);
    if (colMatch) {
      patreonPostsUrl = resolveUrl(colMatch[1] + '/posts');
      const colSeen = new Set();
      document.querySelectorAll('a[href*="/collection/"]').forEach((a) => {
        if (a.closest?.('nav, header, footer')) return;
        const abs = resolveUrl(a.getAttribute('href') || a.href || '');
        if (!abs || colSeen.has(abs.toLowerCase())) return;
        const lines = (a.innerText || a.textContent || '').split(/\\r?\\n/).map((s) => s.trim()).filter(Boolean);
        const countLine = lines.find((l) => /^\\d+$/.test(l)) || null;
        const nameLine = lines.find((l) => !/^\\d+$/.test(l) && l.length >= 2) || (a.getAttribute('title') || '').trim();
        if (!nameLine || navIgnoreRe.test(nameLine)) return;
        colSeen.add(abs.toLowerCase());
        patreonCollections.push({
          title: nameLine,
          url: abs,
          countText: countLine
        });
      });
    }
  }

  const selectorsBySite = {
    patreon: [
      'a[href*="/posts/"]',
      '[data-tag="post-title"] a[href]'
    ],
    loverslab: [
      'a[href*="/files/file/"]',
      '.ipsDataItem_title a[href*="/files/"]'
    ],
    curseforge: [
      'a[href*="/sims4/mods/"]',
      'a[href*="/sims4/create-a-sim/"]',
      'a[href*="/sims4/build-buy/"]',
      'a[href*="/sims4/"]',
      'a[href*="/projects/"]'
    ],
    tsr: [
      'a[href*="/downloads/details/"]'
    ],
    modthesims: [
      'a[href*="/d/"]',
      'a[href*="/download.php?t="]'
    ],
    simfileshare: [
      'a[href*="/download/"]'
    ],
    mediafire: [
      'a[href*="/file/"]'
    ],
    wickedcc: [
      'a[href*="/mods/"]',
      'a[href*="/animations/"]',
      'a[href*="/objects/"]',
      'a[href*="/body/"]',
      'a[href*="/clothing/"]',
      'a[href*="/accessories/"]',
      'a[href*="/translations/"]',
      'a[href*="/other/"]',
      'a[href*="/download"]',
      'article a[href], h2 a[href], h3 a[href]'
    ],
    generic: [
      'article h1 a[href], article h2 a[href], article h3 a[href]',
      'table tr td a[href]',
      'main a[href*=".zip"], main a[href*=".rar"], main a[href*=".7z"], main a[href*=".package"], main a[href*=".ts4script"]',
      'a[href*="/posts/"], a[href*="/downloads/"], a[href*="/files/file/"], a[href*="/download/"], a[href*="simfileshare.net"], a[href*="patreon.com/posts"], a[href*="curseforge.com/sims4"]'
    ]
  };

  const selectors = selectorsBySite[site] || selectorsBySite.generic;
  const allAnchors = [];
  for (const sel of selectors) {
    try {
      document.querySelectorAll(sel).forEach((el) => allAnchors.push(el));
    } catch {
      // ignore selector error
    }
  }

  const seenTableRows = new Set();
  for (const a of allAnchors) {
    if (a.closest?.('nav, header, footer, thead, tfoot')) continue;
    const rawLinkText = (a.innerText || a.textContent || '').trim();
    // Skip inline helper links (e.g. "Click to see all XML used in this Mod") inside table rows/accordions
    if (/^click\\s+(?:here\\s+)?to\\s+(?:see|view)\\s+all\\s+xml/i.test(rawLinkText)) continue;
    const href = a.getAttribute('href') || a.href || '';
    const abs = resolveUrl(href);
    if (!abs) continue;
    try {
      const u = new URL(abs);
      if (site === 'wickedcc') {
        const segs = u.pathname.split('/').filter(Boolean);
        // Require a real item slug (e.g. /mods/onizu-toys or /onizu-animations), never bare /mods/ or /categories/...
        if (segs.length < 2 && !/\\/(?:download)/i.test(u.pathname)) continue;
        if (nonItemPathRe.test(u.pathname)) continue;
      } else if (site === 'curseforge') {
        const segs = u.pathname.split('/').filter(Boolean);
        if (segs[0]?.toLowerCase() === 'sims4' && segs.length < 3) continue;
        if (segs[0]?.toLowerCase() === 'projects' && segs.length < 2) continue;
        if (nonItemPathRe.test(u.pathname)) continue;
      }
    } catch {
      continue;
    }
    const card = a.closest?.('article, li, tr, [data-tag="post-card"], .ipsDataItem, .project-card, [class*="card" i], [class*="grid" i] > div');
    if (card?.tagName === 'TR') {
      // One catalog entry per table row (avoids duplicating rows that have both CurseForge & Patreon buttons)
      if (seenTableRows.has(card)) continue;
      // If this link is inside the title cell (e.g. a prose dependency/XML link inside a collapsible description)
      // while the row has a dedicated Download button in a later cell, let the Download button claim the row!
      const titleCell = findRowTitleCell(card).cell;
      const linkTd = a.closest?.('td');
      if (titleCell && linkTd === titleCell) {
        const hasLaterDownloadBtn = Array.from(card.querySelectorAll?.('a[href]') || []).some((other) => {
          if (other.closest?.('td') === titleCell) return false;
          return /\\bdownload\\b/i.test((other.innerText || other.textContent || '').trim());
        });
        if (hasLaterDownloadBtn) continue;
      }
    }
    const timeEl = card ? card.querySelector?.('time') : null;
    let dateText = timeEl ? (timeEl.getAttribute('datetime') || timeEl.innerText || '').trim() : null;
    if (!dateText && card?.tagName === 'TR') {
      const tds = card.querySelectorAll?.('td') || [];
      for (const td of tds) {
        const txt = (td.innerText || td.textContent || '').trim();
        if (/^(?:\\d{2}[./-]\\d{2}[./-]\\d{4}|\\d{4}[./-]\\d{2}[./-]\\d{2})$/.test(txt)) {
          dateText = txt;
          break;
        }
      }
    }
    const title = extractCardTitle(a, card);
    if (title) {
      const prevLen = items.length;
      addItem(title, abs, dateText, detectCardLocked(card));
      if (card?.tagName === 'TR' && items.length > prevLen) {
        seenTableRows.add(card);
      }
    }
    if (items.length >= 500) break;
  }

  // Universal card fallback for custom creator sites / SPA grids when site-specific selectors find 0 items
  if (items.length === 0 && patreonCollections.length === 0) {
    const scope = document.querySelector('main') || document.body;
    const anchors = scope ? scope.querySelectorAll('a[href]') : [];
    for (const a of anchors) {
      if (a.closest?.('nav, header, footer')) continue;
      const href = a.getAttribute('href') || a.href || '';
      const abs = resolveUrl(href);
      if (!abs || paginationUrlRe.test(abs)) continue;
      let parsedU;
      try {
        parsedU = new URL(abs);
      } catch {
        continue;
      }
      if (parsedU.href.split('#')[0] === pageUrl.split('#')[0]) continue;
      if (nonItemPathRe.test(parsedU.pathname)) continue;
      const segs = parsedU.pathname.split('/').filter(Boolean);
      if (segs.length === 0) continue;
      const card = a.closest?.('article, li, [class*="card" i], [class*="item" i], [class*="post" i]') || a.parentElement;
      const hasVisualOrHeading = Boolean(
        a.querySelector?.('img, h1, h2, h3, h4') ||
        card?.querySelector?.('img, h1, h2, h3, h4')
      );
      if (!hasVisualOrHeading) continue;
      const title = extractCardTitle(a, card);
      if (title) {
        addItem(title, abs, null, detectCardLocked(card));
      }
      if (items.length >= 250) break;
    }
  }

  // Detect Next Page pagination link across wicked.cc, LoversLab, TSR, MTS, CurseForge, WordPress, etc.
  let nextPageUrl = null;
  const nextSelectors = [
    'a[rel="next"]',
    'link[rel="next"]',
    '.ipsPagination_next:not(.ipsPagination_inactive) a[href]',
    'a.next.page-numbers[href]',
    'a[aria-label*="next" i][href]',
    '.pagination a[href]',
    'nav[aria-label*="pagination" i] a[href]'
  ];
  for (const sel of nextSelectors) {
    if (nextPageUrl) break;
    try {
      const els = document.querySelectorAll(sel);
      for (const el of els) {
        const href = el.getAttribute('href') || el.href || '';
        const abs = resolveUrl(href);
        if (!abs || abs === pageUrl) continue;
        const label = (el.innerText || el.textContent || el.getAttribute('aria-label') || '').trim().toLowerCase();
        if (sel.includes('rel="next"') || sel.includes('ipsPagination_next') || sel.includes('next.page-numbers') || sel.includes('aria-label*="next"')) {
          nextPageUrl = abs;
          break;
        }
        if (/^(?:next|next\\s+page|›|»|>|→)$/.test(label)) {
          nextPageUrl = abs;
          break;
        }
      }
    } catch {
      // ignore selector error
    }
  }

  // Fallback for Tailwind/Next.js pagination (e.g. wicked.cc, CurseForge) where buttons lack .pagination or rel="next"
  if (!nextPageUrl) {
    try {
      const curPageMatch = /\\/page\\/(\\d+)\\/?(?:[?#]|$)|[?&](?:page|p|pageIndex)=(\\d+)/i.exec(pageUrl);
      const currentPageNum = curPageMatch ? Number(curPageMatch[1] || curPageMatch[2]) : 1;
      const expectedNext = currentPageNum + 1;
      const pageAnchors = document.querySelectorAll('a[href*="/page/"], a[href*="page="], a[href*="?p="], a[href*="&p="], a[href*="pageIndex="]');
      for (const el of pageAnchors) {
        const href = el.getAttribute('href') || el.href || '';
        const abs = resolveUrl(href);
        if (!abs || abs === pageUrl) continue;
        const m = /\\/page\\/(\\d+)\\/?(?:[?#]|$)|[?&](?:page|p|pageIndex)=(\\d+)/i.exec(abs);
        const num = m ? Number(m[1] || m[2]) : 0;
        if (num === expectedNext) {
          nextPageUrl = abs;
          break;
        }
      }
    } catch {
      // ignore
    }
  }

  // SPA / React / Vue button-based pagination detection (CurseForge, *.my.curseforge.com, Next.js, AJAX creator grids)
  let hasNextPageButton = false;
  if (!nextPageUrl) {
    try {
      ${SPA_FIND_NEXT_BUTTON_FN_SRC}
      hasNextPageButton = Boolean(findSpaNextButton());
    } catch {
      // ignore
    }
  }

  return {
    pageUrl,
    pageTitle,
    author,
    site,
    items,
    nextPageUrl,
    hasNextPageButton,
    patreonPostsUrl,
    patreonCollections: patreonCollections.length > 0 ? patreonCollections : undefined
  };
})()`;

export const BROWSER_CLICK_NEXT_PAGE_SCRIPT = `(() => {
  try {
    ${SPA_FIND_NEXT_BUTTON_FN_SRC}
    const target = findSpaNextButton();
    if (!target) return false;
    target.scrollIntoView?.({ block: 'center', behavior: 'instant' });
    target.click();
    return true;
  } catch {
    return false;
  }
})()`;
