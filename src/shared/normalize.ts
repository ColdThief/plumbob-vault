import type { ModFileType, SourceSite } from './types';

export interface ParsedModFileName {
  fileType: ModFileType;
  isDisabled: boolean;
  activeName: string;
  baseNameWithoutExt: string;
  canonicalName: string;
}

const MOD_FILE_REGEX = /^(.+?)\.(package|ts4script)(OFF)?$/i;

/**
 * Convert Windows backslashes to forward slashes and trim leading/trailing slashes.
 */
export function toPosixRelPath(relPath: string): string {
  return relPath
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '');
}

/**
 * Parse a Sims 4 mod filename (.package, .packageOFF, .ts4script, .ts4scriptOFF).
 * Returns null if the filename is not a Sims 4 mod file.
 */
export function parseModFileName(fileName: string): ParsedModFileName | null {
  const match = MOD_FILE_REGEX.exec(fileName);
  if (!match) return null;

  const baseNameWithoutExt = match[1];
  const extLower = match[2].toLowerCase() as ModFileType;
  const isDisabled = Boolean(match[3]);
  const activeName = `${baseNameWithoutExt}.${extLower}`;
  const canonicalName = normalizeCanonicalModName(baseNameWithoutExt, extLower);

  return {
    fileType: extLower,
    isDisabled,
    activeName,
    baseNameWithoutExt,
    canonicalName,
  };
}

/**
 * Normalize a mod filename so version bumps like:
 *   "WickedWhims_v185k.packageOFF" -> "wickedwhims.package"
 *   "LMS_BetterButler_v2.4.1 (1).ts4script" -> "lms_betterbutler.ts4script"
 *   "Noir_Hair04_2026-11-20.package" -> "noir_hair04.package"
 * match reliably across updates.
 */
export function normalizeCanonicalModName(baseName: string, fileType: ModFileType): string {
  let s = baseName.trim().toLowerCase();

  // Remove browser duplicate download counters like " (1)", " (2)"
  s = s.replace(/\s*\(\d+\)\s*$/g, '');

  // Remove trailing date stamps like _2026-11-20, -20261120, _2026_11_20
  s = s.replace(/[\s._-]+(?:20\d{2})[-_.]?(?:0[1-9]|1[0-2])[-_.]?(?:0[1-9]|[12]\d|3[01])$/g, '');

  // Remove common version tags like _v1.2.3, -v185k, _ver2, _r4, _build123, _1.10.2
  s = s.replace(/[\s._-]+(?:v|ver|version|rev|r|build)[\s._-]*\d+(?:[._-]\d+)*[a-z]?$/gi, '');
  s = s.replace(/[\s._-]+\d+\.\d+(?:\.\d+)*[a-z]?$/gi, '');

  // Collapse repeated separators and trim
  s = s.replace(/[\s._-]+/g, '_').replace(/^_+|_+$/g, '');

  if (!s) {
    s = baseName.trim().toLowerCase();
  }

  return `${s}.${fileType}`;
}

/**
 * Strip trailing OFF from a relative path if present.
 */
export function stripOffSuffix(relPath: string): string {
  return relPath.replace(/\.(package|ts4script)OFF$/i, '.$1');
}

/**
 * Apply or remove the standard OFF suffix on a mod path (.packageOFF / .ts4scriptOFF).
 */
export function setOffSuffix(relPath: string, disabled: boolean): string {
  const active = stripOffSuffix(relPath);
  if (!disabled) return active;
  return active.replace(/\.(package|ts4script)$/i, '.$1OFF');
}

/**
 * Calculate subfolder depth relative to the Mods/ root.
 * "foo.package" -> 0
 * "Author/foo.package" -> 1
 * "Author/Sub/foo.package" -> 2
 */
export function computeSubfolderDepth(relPath: string): number {
  const clean = toPosixRelPath(relPath);
  if (!clean) return 0;
  const parts = clean.split('/').filter(Boolean);
  return Math.max(0, parts.length - 1);
}

/**
 * Extract the parent folder relative path ("Author/Sub/foo.package" -> "Author/Sub", "foo.package" -> "").
 */
export function getFolderRelPath(relPath: string): string {
  const clean = toPosixRelPath(relPath);
  const idx = clean.lastIndexOf('/');
  return idx === -1 ? '' : clean.slice(0, idx);
}

/**
 * Try to detect a version string from an archive or file name, e.g.
 * "TURBODRIVER_WickedWhims_v185k.zip" -> "v185k"
 * "LMS_BetterButler_2.14.zip" -> "2.14"
 */
export function extractVersionFromText(text: string): string | null {
  const cleaned = text.replace(/\.(zip|rar|7z|package|ts4script)(OFF)?$/i, '');

  const vMatch = /(?:^|[\s._(\[-])(v(?:er(?:sion)?)?[\s._-]*\d+(?:\.\d+)*[a-z]?)(?=$|[\s._)\]-])/i.exec(
    cleaned
  );
  if (vMatch) {
    return vMatch[1].replace(/^ver(?:sion)?[\s._-]*/i, 'v');
  }

  const semverMatch = /(?:^|[\s._(\[-])(\d+\.\d+(?:\.\d+)*[a-z]?)(?=$|[\s._)\]-])/i.exec(cleaned);
  if (semverMatch) {
    return semverMatch[1];
  }

  const dateMatch = /(20\d{2}[-_.]?(?:0[1-9]|1[0-2])[-_.]?(?:0[1-9]|[12]\d|3[01]))/.exec(cleaned);
  if (dateMatch) {
    return dateMatch[1];
  }

  const mdyDateMatch = /((?:0?[1-9]|1[0-2])[-_.](?:0?[1-9]|[12]\d|3[01])[-_.](?:20\d{2}))/.exec(
    cleaned
  );
  if (mdyDateMatch) {
    return mdyDateMatch[1];
  }

  return null;
}

/**
 * Identify which site adapter matches a given URL.
 */
export function detectSourceSite(url: string): SourceSite {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host === 'loverslab.com' || host.endsWith('.loverslab.com')) return 'loverslab';
    if (host === 'wicked.cc' || host.endsWith('.wicked.cc')) return 'wickedcc';
    if (host === 'curseforge.com' || host.endsWith('.curseforge.com')) return 'curseforge';
  } catch {
    // ignore invalid URL
  }
  return 'generic';
}

export interface ParsedArchiveNaming {
  bracketAuthor: string | null;
  cleanTitle: string;
  defaultFolderName: string;
  detectedVersion: string | null;
}

/**
 * Strip trailing duplicate counters, dates (YYYY-MM-DD and MM-DD-YYYY), version tags,
 * and "Update" suffixes from a filename stem while keeping readable casing.
 */
function stripTrailingReleaseTags(raw: string): string {
  let s = raw.trim();
  // Strip browser duplicate suffix like " (1)"
  s = s.replace(/\s*\(\d+\)\s*$/g, '');
  // Strip trailing "Update" / "Updated" tag
  s = s.replace(/[\s._-]+updates?d?$/i, '');
  // Strip trailing YYYY-MM-DD / YYYYMMDD date stamps
  s = s.replace(/[\s._-]+(?:20\d{2})[-_.]?(?:0[1-9]|1[0-2])[-_.]?(?:0[1-9]|[12]\d|3[01])$/g, '');
  // Strip trailing MM-DD-YYYY date stamps (e.g. "- 11-12-2017")
  s = s.replace(
    /[\s._-]+(?:0?[1-9]|1[0-2])[-_.](?:0?[1-9]|[12]\d|3[01])[-_.](?:20\d{2})$/g,
    ''
  );
  // Strip trailing version tags like _v185k, -v1.2.3, _ver2, _1.10.2
  s = s.replace(/[\s._-]+(?:v|ver|version|rev|r|build)[\s._-]*\d+(?:[._-]\d+)*[a-z]?$/gi, '');
  s = s.replace(/[\s._-]+\d+\.\d+(?:\.\d+)*[a-z]?$/gi, '');
  // Strip another trailing "Update" if it preceded a version tag
  s = s.replace(/[\s._-]+updates?d?$/i, '');
  return s.replace(/^[\s._-]+|[\s._-]+$/g, '');
}

/**
 * Parse a downloaded archive or mod filename into creator prefix (if bracketed,
 * e.g. "[Noir and Dark Sims 4] Halloween 2017 - Maid Outfit - 11-12-2017.zip"),
 * clean human-readable title, clean default folder name, and detected version/date.
 */
export function parseArchiveNaming(fileName: string): ParsedArchiveNaming {
  const stem = fileName.replace(/\.(zip|rar|7z|package|ts4script)(OFF)?$/i, '').trim();
  const detectedVersion = extractVersionFromText(fileName);

  let bracketAuthor: string | null = null;
  let remainder = stem;

  const bracketMatch = /^\[([^\]]{2,80})\]\s*(.+)$/.exec(stem);
  if (bracketMatch) {
    bracketAuthor = bracketMatch[1].trim();
    remainder = bracketMatch[2].trim();
  }

  const cleanRemainder = stripTrailingReleaseTags(remainder) || remainder;
  const cleanFull = stripTrailingReleaseTags(stem) || stem;

  const sanitizeFolder = (val: string) =>
    val
      .replace(/[<>:"/\\|?*]+/g, '_')
      .replace(/^[\s._-]+|[\s._-]+$/g, '');

  const cleanTitle = cleanRemainder.replace(/\s+/g, ' ').trim() || cleanFull;
  const defaultFolderName = sanitizeFolder(cleanFull) || sanitizeFolder(stem) || 'Imported_Mod';

  return {
    bracketAuthor,
    cleanTitle,
    defaultFolderName,
    detectedVersion,
  };
}

/**
 * Derive a clean, human-readable default folder name for a newly downloaded archive or mod file.
 */
export function deriveDefaultModFolderName(fileName: string): string {
  return parseArchiveNaming(fileName).defaultFolderName;
}

const GENERIC_SIMS_STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'sims',
  'sims4',
  'ts4',
  'mod',
  'mods',
  'pack',
  'set',
  'file',
  'files',
  'update',
  'updated',
  'latest',
  'version',
  'ver',
  'wicked',
  'wickedwhims',
  'animations',
  'animation',
  'anim',
  'poses',
  'pose',
  'zip',
  'rar',
  'package',
  'ts4script',
  'all',
  'new',
  'part',
  'collection',
  'bundle',
  'full',
  'aio',
  'free',
  'public',
  'download',
  'downloads',
  'custom',
  'content',
  'sim',
]);

/**
 * Tokenize a mod/archive/author name into meaningful lowercase words (handling camelCase and separators).
 */
export function extractMeaningfulTokens(text: string | null | undefined): string[] {
  if (!text) return [];
  const expanded = text
    .replace(/\.(zip|rar|7z|package|ts4script)(OFF)?$/gi, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase();
  const raw = expanded.match(/[a-z0-9]{3,}/g) ?? [];
  return Array.from(
    new Set(raw.filter((t) => !GENERIC_SIMS_STOPWORDS.has(t) && !/^\d+$/.test(t)))
  );
}

function registrableHost(rawUrl: string | null | undefined): string {
  if (!rawUrl) return '';
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '');
    const parts = host.split('.');
    return parts.length >= 2 ? parts.slice(-2).join('.') : host;
  } catch {
    return '';
  }
}

function tokensOverlap(a: string[], b: string[]): boolean {
  if (a.length === 0 || b.length === 0) return false;
  for (const x of a) {
    for (const y of b) {
      if (x === y || (x.length >= 4 && y.startsWith(x)) || (y.length >= 4 && x.startsWith(y))) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Decide whether the currently open browser page's metadata actually describes the downloaded
 * archive, or whether the download is a separate third-party CC/dependency (for example,
 * clicking a Noir SimFileShare outfit link listed on a Simpossible wicked.cc animation page).
 */
export function doesPageMetaMatchArchive(input: {
  archiveFileName: string;
  pageTitle?: string | null;
  pageAuthor?: string | null;
  pageUrl?: string | null;
  downloadUrl?: string | null;
}): { matches: boolean; reason: string } {
  const naming = parseArchiveNaming(input.archiveFileName);
  const archiveTokens = extractMeaningfulTokens(input.archiveFileName);
  const pageTokens = extractMeaningfulTokens(
    [input.pageTitle, input.pageAuthor, input.pageUrl].filter(Boolean).join(' ')
  );

  // 1. Explicit [Creator] prefix in archive name that conflicts with the open page's author/title
  if (naming.bracketAuthor) {
    const bracketTokens = extractMeaningfulTokens(naming.bracketAuthor);
    if (bracketTokens.length > 0 && pageTokens.length > 0 && !tokensOverlap(bracketTokens, pageTokens)) {
      return { matches: false, reason: 'archive_creator_mismatch' };
    }
  }

  // 2. Cross-host external download (e.g. simfileshare.net clicked from wicked.cc) with zero
  // meaningful name/author overlap with the open page
  const pageHost = registrableHost(input.pageUrl);
  const dlHost = registrableHost(input.downloadUrl);
  const isCrossHost = Boolean(pageHost && dlHost && pageHost !== dlHost);

  if (isCrossHost && archiveTokens.length > 0 && pageTokens.length > 0) {
    if (!tokensOverlap(archiveTokens, pageTokens)) {
      return { matches: false, reason: 'cross_host_unrelated_archive' };
    }
  }

  return { matches: true, reason: 'matched' };
}

/**
 * Find the best existing folder in Mods/ that matches a creator/author name
 * (e.g., existing folder "Noir" for archive author "Noir and Dark Sims 4").
 */
export function findMatchingExistingAuthorFolder(
  authorName: string | null | undefined,
  existingFolders: string[]
): string | null {
  if (!authorName || existingFolders.length === 0) return null;
  const authorLower = authorName.trim().toLowerCase();
  if (!authorLower) return null;

  // Prefer top-level author folders first, then deeper folders
  const sorted = [...existingFolders].sort((a, b) => {
    const depthDiff = a.split('/').length - b.split('/').length;
    if (depthDiff !== 0) return depthDiff;
    return a.length - b.length;
  });

  // 1. Exact folder name match (case-insensitive)
  for (const folder of sorted) {
    const leaf = folder.split('/').pop()?.toLowerCase() ?? '';
    if (leaf === authorLower) return folder;
  }

  // 2. Existing top-level folder is a leading word of the author name
  //    (e.g., folder "Noir" matches "Noir and Dark Sims 4")
  const authorWords = authorLower.match(/[a-z0-9]{3,}/g) ?? [];
  const firstWord = authorWords[0];
  if (firstWord) {
    for (const folder of sorted) {
      if (folder.includes('/')) continue;
      const folderLower = folder.toLowerCase();
      if (folderLower === firstWord || authorLower.startsWith(`${folderLower} `)) {
        return folder;
      }
    }
  }

  return null;
}

/**
 * Strip transient download-action query parameters (such as LoversLab's ?do=download&csrfKey=...)
 * and hash fragments so a mod's saved Source URL always points to its clean canonical mod page.
 */
export function normalizeModSourceUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    parsed.hash = '';
    const transientParams = ['do', 'csrfKey', 'r', 'confirm', 'download', 'tab'];
    for (const key of transientParams) {
      parsed.searchParams.delete(key);
    }
    return parsed.toString();
  } catch {
    return trimmed;
  }
}

/**
 * Canonical comparison key for matching two mod source URLs (ignoring query params,
 * hashes, www. prefix, protocol, and trailing slash).
 */
export function canonicalSourceUrlKey(rawUrl: string): string {
  const cleaned = normalizeModSourceUrl(rawUrl);
  if (!cleaned) return '';
  try {
    const parsed = new URL(cleaned);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const pathname = parsed.pathname.toLowerCase().replace(/\/+$/, '');
    return `${host}${pathname}`;
  } catch {
    return cleaned.toLowerCase().replace(/\/+$/, '');
  }
}

/**
 * Simple version comparison helper: returns true if remote looks newer/different from installed.
 */
export function isVersionDifferent(
  installed: string | null | undefined,
  remote: string | null | undefined
): boolean {
  if (!remote) return false;
  if (!installed) return true;
  const norm = (v: string) => v.trim().toLowerCase().replace(/^v/, '');
  return norm(installed) !== norm(remote);
}
