import type { ModFileType, ModRequirement, RemoteFileCandidate, SourceSite } from './types';
import { isBaseGameRequirementText, matchSims4PackRequirement } from './sims4-packs';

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
 * Compute the lowest common ancestor (shared parent folder) across a set of Mods/ folder paths.
 * Examples:
 *   ["SpinningPlumbobs/CAS", "SpinningPlumbobs/Objects"] -> "SpinningPlumbobs"
 *   ["SpinningPlumbobs/CAS", "SpinningPlumbobs"] -> "SpinningPlumbobs"
 *   ["AuthorA/Mod", "AuthorB/Mod"] -> ""
 */
export function computeCommonFolderRelPath(folderRelPaths: string[]): string {
  if (folderRelPaths.length === 0) return '';
  const cleaned = folderRelPaths.map((p) => toPosixRelPath(p));
  let prefix = cleaned[0] ? cleaned[0].split('/').filter(Boolean) : [];
  for (let i = 1; i < cleaned.length; i++) {
    if (prefix.length === 0) return '';
    const parts = cleaned[i] ? cleaned[i].split('/').filter(Boolean) : [];
    let commonLen = 0;
    const maxLen = Math.min(prefix.length, parts.length);
    while (commonLen < maxLen && prefix[commonLen].toLowerCase() === parts[commonLen].toLowerCase()) {
      commonLen += 1;
    }
    prefix = prefix.slice(0, commonLen);
  }
  return prefix.join('/');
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

  const dateMatch = /(20\d{2}[-_./]?(?:0[1-9]|1[0-2])[-_./]?(?:0[1-9]|[12]\d|3[01]))/.exec(cleaned);
  if (dateMatch) {
    return dateMatch[1];
  }

  const mdyDateMatch = /((?:0?[1-9]|1[0-2])[-_./](?:0?[1-9]|[12]\d|3[01])[-_./](?:20\d{2}))/.exec(
    cleaned
  );
  if (mdyDateMatch) {
    return mdyDateMatch[1];
  }

  // 2-digit-year slash dates common on LoversLab/creator titles (e.g. "8/2/26", "08/02/26")
  const mdyShortMatch =
    /(?:^|[\s([_-])((?:0?[1-9]|1[0-2])\/(?:0?[1-9]|[12]\d|3[01])\/(?:1[4-9]|2\d|3[0-8]))(?=$|[\s)\],_-])/.exec(
      cleaned
    );
  if (mdyShortMatch) {
    return mdyShortMatch[1];
  }

  return null;
}

const MONTH_NAME_MAP: Record<string, number> = {
  // English
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
  // French
  janvier: 1,
  'janv': 1,
  fevrier: 2,
  'février': 2,
  'févr': 2,
  fevr: 2,
  mars: 3,
  avril: 4,
  avr: 4,
  mai: 5,
  juin: 6,
  juillet: 7,
  juil: 7,
  aout: 8,
  'août': 8,
  septembre: 9,
  octobre: 10,
  novembre: 11,
  decembre: 12,
  'décembre': 12,
  'déc': 12,
  // German
  januar: 1,
  februar: 2,
  marz: 3,
  'märz': 3,
  juni: 6,
  juli: 7,
  oktober: 10,
  okt: 10,
  dezember: 12,
  dez: 12,
  // Spanish / Portuguese
  enero: 1,
  janeiro: 1,
  febrero: 2,
  fevereiro: 2,
  marzo: 3,
  'março': 3,
  abril: 4,
  mayo: 5,
  maio: 5,
  junio: 6,
  junho: 6,
  julio: 7,
  julho: 7,
  agosto: 8,
  septiembre: 9,
  setembro: 9,
  octubre: 10,
  outubro: 10,
  noviembre: 11,
  novembro: 11,
  diciembre: 12,
  dezembro: 12,
};

const MONTH_NAME_ALTERNATION = Object.keys(MONTH_NAME_MAP)
  .sort((a, b) => b.length - a.length)
  .join('|');

const EXACT_MONTH_FIRST_RE = new RegExp(
  `^(${MONTH_NAME_ALTERNATION})\\.?\\s+(0?[1-9]|[12]\\d|3[01])(?:st|nd|rd|th|er|e)?,?\\s+(20\\d{2})$`,
  'iu'
);
const EXACT_DAY_FIRST_RE = new RegExp(
  `^(0?[1-9]|[12]\\d|3[01])(?:st|nd|rd|th|er|e)?\\s+(?:de\\s+)?(${MONTH_NAME_ALTERNATION})\\.?,?\\s+(?:de\\s+)?(20\\d{2})$`,
  'iu'
);
const EXACT_YEAR_FIRST_RE = new RegExp(
  `^(20\\d{2}),?\\s+(${MONTH_NAME_ALTERNATION})\\.?\\s+(0?[1-9]|[12]\\d|3[01])(?:st|nd|rd|th|er|e)?$`,
  'iu'
);
const SCAN_MONTH_FIRST_RE = new RegExp(
  `(?:^|[^\\p{L}])(${MONTH_NAME_ALTERNATION})\\.?\\s+(0?[1-9]|[12]\\d|3[01])(?:st|nd|rd|th|er|e)?,?\\s+(20\\d{2})(?=$|[^\\d])`,
  'giu'
);
const SCAN_DAY_FIRST_RE = new RegExp(
  `(?:^|[^\\d])(0?[1-9]|[12]\\d|3[01])(?:st|nd|rd|th|er|e)?\\s+(?:de\\s+)?(${MONTH_NAME_ALTERNATION})\\.?,?\\s+(?:de\\s+)?(20\\d{2})(?=$|[^\\d])`,
  'giu'
);
const SCAN_YEAR_FIRST_RE = new RegExp(
  `(?:^|[^\\d])(20\\d{2}),?\\s+(${MONTH_NAME_ALTERNATION})\\.?\\s+(0?[1-9]|[12]\\d|3[01])(?:st|nd|rd|th|er|e)?(?=$|[^\\d])`,
  'giu'
);

function formatIsoDate(year: number, month: number, day: number): string | null {
  if (year < 2014 || year > 2038 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const mm = String(month).padStart(2, '0');
  const dd = String(day).padStart(2, '0');
  return `${year}-${mm}-${dd}`;
}

/**
 * Normalize date-formatted version strings ("03/21/2026", "03_21_2026", "08_17_2024",
 * "2026-03-21", "2026-03-21T11:50:19Z", "March 21, 2026") to canonical "YYYY-MM-DD".
 * Returns null if the string is not a date-based version (e.g. "v185k" or "2.6").
 */
export function parseDateVersionToIso(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!s) return null;

  // ISO / YYYY-MM-DD / YYYY_MM_DD / YYYY/MM/DD / YYYYMMDD
  const ymd = /^(20\d{2})[-_./]?(0[1-9]|1[0-2])[-_./]?(0[1-9]|[12]\d|3[01])(?:T.*)?$/.exec(s);
  if (ymd) {
    return formatIsoDate(Number(ymd[1]), Number(ymd[2]), Number(ymd[3]));
  }

  // MM/DD/YYYY, MM_DD_YYYY, MM-DD-YYYY, MM.DD.YYYY (or DD/MM/YYYY when first part > 12)
  const mdy = /^(0?[1-9]|[12]\d|3[01])[-_./](0?[1-9]|[12]\d|3[01])[-_./](20\d{2})$/.exec(s);
  if (mdy) {
    const a = Number(mdy[1]);
    const b = Number(mdy[2]);
    const y = Number(mdy[3]);
    if (a <= 12 && b <= 31) return formatIsoDate(y, a, b);
    if (b <= 12 && a <= 31) return formatIsoDate(y, b, a);
  }

  // 2-digit-year slash/dash dates (e.g. "8/2/26", "08/02/26", "08-02-26") — avoids dotted semver
  const mdyShort = /^(0?[1-9]|[12]\d|3[01])[/-](0?[1-9]|[12]\d|3[01])[/-](1[4-9]|2\d|3[0-8])$/.exec(
    s
  );
  if (mdyShort) {
    const a = Number(mdyShort[1]);
    const b = Number(mdyShort[2]);
    const y = 2000 + Number(mdyShort[3]);
    if (a <= 12 && b <= 31) return formatIsoDate(y, a, b);
    if (b <= 12 && a <= 31) return formatIsoDate(y, b, a);
  }

  // CJK date ("2023年1月27日" / "2023年01月27日")
  const cjk = /^(20\d{2})年(0?[1-9]|1[0-2])月(0?[1-9]|[12]\d|3[01])日?$/.exec(s);
  if (cjk) {
    return formatIsoDate(Number(cjk[1]), Number(cjk[2]), Number(cjk[3]));
  }

  // "March 21, 2026" or "Mar 21 2026"
  const monthFirst = EXACT_MONTH_FIRST_RE.exec(s);
  if (monthFirst) {
    const m = MONTH_NAME_MAP[monthFirst[1].toLowerCase()];
    if (m) return formatIsoDate(Number(monthFirst[3]), m, Number(monthFirst[2]));
  }

  // "21 March 2026" / "27 janvier 2023" / "27 de enero de 2023"
  const dayFirst = EXACT_DAY_FIRST_RE.exec(s);
  if (dayFirst) {
    const m = MONTH_NAME_MAP[dayFirst[2].toLowerCase()];
    if (m) return formatIsoDate(Number(dayFirst[3]), m, Number(dayFirst[1]));
  }

  // Year-first month-name ("2023, January 27th", "2023 Jan 27")
  const yearFirst = EXACT_YEAR_FIRST_RE.exec(s);
  if (yearFirst) {
    const m = MONTH_NAME_MAP[yearFirst[2].toLowerCase()];
    if (m) return formatIsoDate(Number(yearFirst[1]), m, Number(yearFirst[3]));
  }

  return null;
}

/**
 * Scan arbitrary text (such as a Patreon post's UPDATES/changelog section or attachment list)
 * and return the newest valid date formatted as YYYY-MM-DD.
 */
export function extractNewestDateFromText(text: string): string | null {
  if (!text) return null;
  let newest: string | null = null;
  const consider = (iso: string | null) => {
    if (iso && (!newest || iso > newest)) newest = iso;
  };

  for (const m of text.matchAll(
    /(?:^|[^\d])(20\d{2})[-_./](0[1-9]|1[0-2])[-_./](0[1-9]|[12]\d|3[01])(?=$|[^\d])/g
  )) {
    consider(formatIsoDate(Number(m[1]), Number(m[2]), Number(m[3])));
  }
  for (const m of text.matchAll(
    /(?:^|[^\d])(20\d{2})年(0?[1-9]|1[0-2])月(0?[1-9]|[12]\d|3[01])日?/g
  )) {
    consider(formatIsoDate(Number(m[1]), Number(m[2]), Number(m[3])));
  }
  for (const m of text.matchAll(
    /(?:^|[^\d])(0?[1-9]|1[0-2])[-_./](0?[1-9]|[12]\d|3[01])[-_./](20\d{2})(?=$|[^\d])/g
  )) {
    consider(formatIsoDate(Number(m[3]), Number(m[1]), Number(m[2])));
  }
  for (const m of text.matchAll(
    /(?:^|[^\d/])(0?[1-9]|1[0-2])\/(0?[1-9]|[12]\d|3[01])\/(1[4-9]|2\d|3[0-8])(?=$|[^\d/])/g
  )) {
    consider(formatIsoDate(2000 + Number(m[3]), Number(m[1]), Number(m[2])));
  }
  for (const m of text.matchAll(SCAN_MONTH_FIRST_RE)) {
    const mon = MONTH_NAME_MAP[m[1].toLowerCase()];
    if (mon) consider(formatIsoDate(Number(m[3]), mon, Number(m[2])));
  }
  for (const m of text.matchAll(SCAN_DAY_FIRST_RE)) {
    const mon = MONTH_NAME_MAP[m[2].toLowerCase()];
    if (mon) consider(formatIsoDate(Number(m[3]), mon, Number(m[1])));
  }
  for (const m of text.matchAll(SCAN_YEAR_FIRST_RE)) {
    const mon = MONTH_NAME_MAP[m[2].toLowerCase()];
    if (mon) consider(formatIsoDate(Number(m[1]), mon, Number(m[3])));
  }

  return newest;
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
    if (host === 'patreon.com' || host.endsWith('.patreon.com')) return 'patreon';
    if (
      host === 'modthesims.info' ||
      host.endsWith('.modthesims.info') ||
      host === 'modthesims.com' ||
      host.endsWith('.modthesims.com')
    ) {
      return 'modthesims';
    }
    if (host === 'simfileshare.net' || host.endsWith('.simfileshare.net')) return 'simfileshare';
    if (host === 'mediafire.com' || host.endsWith('.mediafire.com')) return 'mediafire';
    if (host === 'thesimsresource.com' || host.endsWith('.thesimsresource.com')) return 'tsr';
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
 * and CurseForge transient subpaths (/download/<fileId>, /files/<fileId>) so a mod's saved
 * Source URL always points to its clean canonical mod page.
 */
export function normalizeModSourceUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    parsed.hash = '';
    const host = parsed.hostname.toLowerCase();
    if (host === 'curseforge.com' || host.endsWith('.curseforge.com')) {
      const parts = parsed.pathname.split('/').filter(Boolean);
      const simsIdx = parts.findIndex((p) => p.toLowerCase() === 'sims4');
      if (
        simsIdx !== -1 &&
        parts[simsIdx + 1] &&
        parts[simsIdx + 2] &&
        parts[simsIdx + 1].toLowerCase() !== 'search' &&
        parts[simsIdx + 1].toLowerCase() !== 'download'
      ) {
        const sub = parts[simsIdx + 3]?.toLowerCase();
        if (sub === 'download' || sub === 'files') {
          parsed.pathname = `/${parts.slice(0, simsIdx + 3).join('/')}`;
        }
      }
    }
    if (host === 'simfileshare.net' || host.endsWith('.simfileshare.net')) {
      // Rewrite direct-download links (/downloads/<id>/ or /download/<id>/?dl) to the clean
      // Sim File Share info page (/download/<id>/) so Open in Browser & update checks see HTML metadata.
      const sfsFileMatch = /^\/downloads?\/(\d+)\/?$/i.exec(parsed.pathname);
      if (sfsFileMatch) {
        parsed.hostname = 'simfileshare.net';
        parsed.pathname = `/download/${sfsFileMatch[1]}/`;
        parsed.search = '';
        return parsed.toString();
      }
      parsed.searchParams.delete('dl');
    }
    if (host === 'thesimsresource.com' || host.endsWith('.thesimsresource.com')) {
      // Rewrite TSR download countdown URLs (/downloads/download/itemId/<id>) back to item details page
      const tsrDlMatch = /^\/downloads\/download\/itemId\/(\d+)/i.exec(parsed.pathname);
      if (tsrDlMatch) {
        parsed.pathname = `/downloads/details/id/${tsrDlMatch[1]}/`;
        parsed.search = '';
        return parsed.toString();
      }
    }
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
 * Identify transient auto-download / bounce URLs (such as CurseForge's `/download/<fileId>`
 * countdown page or LoversLab's `?do=download`) that should be skipped when navigating Back
 * or Forward in the In-App Browser so Back never loops and re-triggers the same download.
 */
export function isTransientDownloadPageUrl(rawUrl: string | null | undefined): boolean {
  const s = (rawUrl || '').trim();
  if (!s) return false;
  if (/^(?:curseforge|cf):\/\//i.test(s)) return true;
  try {
    const parsed = new URL(s);
    const host = parsed.hostname.toLowerCase();
    if (host === 'curseforge.com' || host.endsWith('.curseforge.com')) {
      if (/\/download(?:\/\d+)?\/?$/i.test(parsed.pathname)) return true;
    }
    if (host === 'loverslab.com' || host.endsWith('.loverslab.com')) {
      if (parsed.searchParams.get('do')?.toLowerCase() === 'download') return true;
    }
    if (host === 'thesimsresource.com' || host.endsWith('.thesimsresource.com')) {
      if (/\/downloads\/download\//i.test(parsed.pathname)) return true;
    }
  } catch {
    // ignore invalid URLs
  }
  return false;
}

/**
 * Compute the best target history index when stepping Back or Forward in the In-App Browser,
 * automatically jumping past transient auto-download pages (CurseForge `/download/<id>`,
 * LoversLab `?do=download`, etc.) to prevent re-download loops.
 */
export function findSmartHistoryTargetIndex(
  entries: Array<{ url: string }>,
  activeIndex: number,
  direction: 'back' | 'forward',
  minIndex = 0
): number | null {
  if (!entries.length || activeIndex < 0 || activeIndex >= entries.length) return null;
  const floor = Math.max(0, minIndex);
  const step = direction === 'back' ? -1 : 1;
  let candidate = activeIndex + step;
  if (direction === 'back' && candidate < floor) return null;
  if (candidate < 0 || candidate >= entries.length) return null;

  const fallback = candidate;
  while (candidate >= (direction === 'back' ? floor : 0) && candidate < entries.length) {
    if (!isTransientDownloadPageUrl(entries[candidate].url)) {
      return candidate;
    }
    candidate += step;
  }
  if (direction === 'back' && floor > 0 && isTransientDownloadPageUrl(entries[fallback].url)) {
    return null;
  }
  return fallback;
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
    if (host === 'thesimsresource.com' || host.endsWith('.thesimsresource.com')) {
      const tsrIdMatch = /\/(?:id|itemid)\/(\d+)(?:\/|$)/i.exec(pathname);
      if (tsrIdMatch) {
        return `thesimsresource.com/id/${tsrIdMatch[1]}`;
      }
    }
    return `${host}${pathname}`;
  } catch {
    return cleaned.toLowerCase().replace(/\/+$/, '');
  }
}

/**
 * Parse a pure numeric dotted version (e.g. "3.2.0", "v2.10", "1.2.1") into an array of
 * integer segments, returning null for alphanumeric or date versions (e.g. "v185k", "03_21_2026").
 */
function parseDottedSemver(raw: string): number[] | null {
  const cleaned = raw.trim().toLowerCase().replace(/^v/, '');
  if (!/^\d+(?:\.\d+)+$/.test(cleaned)) return null;
  return cleaned.split('.').map((n) => Number(n));
}

/**
 * Simple version comparison helper: returns true if remote looks newer/different from installed.
 * - Date-based versions (e.g. "08_17_2024", "03/21/2026", "2026-03-21", ISO timestamps) are
 *   compared chronologically so equivalent formats match cleanly and older remote dates never
 *   falsely flag an update.
 * - Pure dotted semver versions (e.g. "3.2.0" vs "1.2.1" or "2.10" vs "2.4") are compared
 *   numerically so older dependency/fallback versions never falsely flag an update.
 */
export function isVersionDifferent(
  installed: string | null | undefined,
  remote: string | null | undefined
): boolean {
  if (!remote) return false;
  if (!installed) return true;

  const installedDate = parseDateVersionToIso(installed);
  const remoteDate = parseDateVersionToIso(remote);
  if (installedDate && remoteDate) {
    return remoteDate > installedDate;
  }

  const instSem = parseDottedSemver(installed);
  const remSem = parseDottedSemver(remote);
  if (instSem && remSem) {
    // Only compare numerically when both use the same major scheme (avoid year-based 2026.x vs 3.x)
    const sameScheme = (instSem[0] >= 2000) === (remSem[0] >= 2000);
    if (sameScheme) {
      const len = Math.max(instSem.length, remSem.length);
      for (let i = 0; i < len; i++) {
        const a = instSem[i] ?? 0;
        const b = remSem[i] ?? 0;
        if (b !== a) return b > a;
      }
      return false;
    }
  }

  const norm = (v: string) => v.trim().toLowerCase().replace(/^v/, '');
  return norm(installed) !== norm(remote);
}

/**
 * Parse ISO timestamps, explicit dates ("2026-09-29", "March 21, 2026", "09/29/2026"),
 * LoversLab year-less dates ("June 14", "September 29"), and relative labels ("yesterday",
 * "3 hours ago") into Unix epoch milliseconds.
 */
export function parseFlexibleDateToMs(
  raw: string | null | undefined,
  nowMs = Date.now()
): number | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!s) return null;

  // 1. Full ISO timestamp with explicit time (e.g. "2026-09-29T14:22:00Z")
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
    const parsed = Date.parse(s);
    if (!Number.isNaN(parsed)) return parsed;
  }

  // 2. Date-only formats (YYYY-MM-DD, MM/DD/YYYY, "March 21, 2026", "21 March 2026")
  //    Treat date-only values as end-of-day UTC (12:00 UTC) for fair day-granularity comparison
  const isoDate = parseDateVersionToIso(s);
  if (isoDate) {
    const parsed = Date.parse(`${isoDate}T12:00:00Z`);
    if (!Number.isNaN(parsed)) return parsed;
  }

  // 3. Relative timestamps ("just now", "today", "yesterday", "5 hours ago", "2 days ago")
  const lower = s.toLowerCase();
  if (lower === 'today' || lower === 'just now') return nowMs;
  if (lower === 'yesterday') return nowMs - 24 * 3600 * 1000;
  const relMatch = /^(\d+)\s+(minute|hour|day|week)s?\s+ago$/i.exec(lower);
  if (relMatch) {
    const qty = Number(relMatch[1]);
    const unit = relMatch[2].toLowerCase();
    const mult =
      unit === 'minute'
        ? 60_000
        : unit === 'hour'
          ? 3_600_000
          : unit === 'day'
            ? 86_400_000
            : 7 * 86_400_000;
    return nowMs - qty * mult;
  }

  // 4. Year-less month + day (very common in LoversLab "?do=download" rows: "June 14", "September 29")
  const nowDate = new Date(nowMs);
  const currentYear = nowDate.getUTCFullYear();
  const monDay =
    /^(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(0?[1-9]|[12]\d|3[01])(?:st|nd|rd|th)?$/i.exec(
      s
    );
  const dayMon =
    /^(0?[1-9]|[12]\d|3[01])(?:st|nd|rd|th)?\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?$/i.exec(
      s
    );
  const mName = monDay ? monDay[1].toLowerCase() : dayMon ? dayMon[2].toLowerCase() : null;
  const dayNum = monDay ? Number(monDay[2]) : dayMon ? Number(dayMon[1]) : 0;
  if (mName && dayNum > 0) {
    const monthNum = MONTH_NAME_MAP[mName];
    if (monthNum) {
      let candidateMs = Date.UTC(currentYear, monthNum - 1, dayNum, 12, 0, 0);
      // If that month/day is more than 24h in the future, it belongs to the previous calendar year
      if (candidateMs > nowMs + 24 * 3600 * 1000) {
        candidateMs = Date.UTC(currentYear - 1, monthNum - 1, dayNum, 12, 0, 0);
      }
      return candidateMs;
    }
  }

  // 5. Fallback native Date.parse (handles RFC 2822 / localized date strings containing a year)
  if (/\b20\d{2}\b/.test(s)) {
    const fallback = Date.parse(s);
    if (!Number.isNaN(fallback)) return fallback;
  }

  return null;
}

export interface ModUpdateEvaluation {
  status: 'update_available' | 'up_to_date' | 'unknown';
  hasUpdate: boolean;
  reason:
    | 'version_newer'
    | 'remote_file_newer'
    | 'up_to_date_date'
    | 'up_to_date_version'
    | 'unknown';
  remoteDateMs: number | null;
}

const ONE_DAY_MS = 24 * 3600 * 1000;
const TWO_DAYS_MS = 48 * 3600 * 1000;

/**
 * Evaluate whether a tracked mod has an update by combining:
 * 1. Explicit version comparison (semver / date-version) when both installed & remote versions exist.
 * 2. On-disk file modification timestamp (`localMtimeMs`) vs. remote upload date (`remoteUpdatedAt`)
 *    across all sites (especially LoversLab, Patreon, CurseForge, wicked.cc):
 *    - When `installedVersion` is unset/missing, comparing remote upload date vs. on-disk mtime
 *      prevents false "Update Available" flags on freshly installed mods while catching real updates!
 *    - When `installedVersion` matches `remoteVersion`, a remote upload > 48h newer than the
 *      on-disk file still flags silent creator hotfixes/re-uploads!
 */
export function evaluateModUpdate(input: {
  installedVersion?: string | null;
  remoteVersion?: string | null;
  localMtimeMs?: number | null;
  remoteUpdatedAt?: string | null;
  acknowledgedRemoteUpdatedAt?: string | null;
  allowSilentHotfixDateCheck?: boolean;
  nowMs?: number;
}): ModUpdateEvaluation {
  const nowMs = input.nowMs ?? Date.now();
  const installed = input.installedVersion?.trim() || null;
  const remote = input.remoteVersion?.trim() || null;
  const localMs =
    typeof input.localMtimeMs === 'number' && input.localMtimeMs > 0 ? input.localMtimeMs : null;

  const remoteDateMs =
    parseFlexibleDateToMs(input.remoteUpdatedAt, nowMs) ??
    (remote ? parseFlexibleDateToMs(remote, nowMs) : null);

  const ackRaw = input.acknowledgedRemoteUpdatedAt?.trim() || null;
  const ackDateMs = parseFlexibleDateToMs(ackRaw, nowMs);
  const effectiveLocalMs =
    localMs !== null && ackDateMs !== null
      ? Math.max(localMs, ackDateMs)
      : localMs ?? ackDateMs;

  const isRemoteUploadAcknowledged =
    Boolean(ackRaw && input.remoteUpdatedAt && ackRaw === input.remoteUpdatedAt.trim()) ||
    (ackDateMs !== null && remoteDateMs !== null && ackDateMs >= remoteDateMs - ONE_DAY_MS);

  // Case 1: Both installed & remote versions are known
  if (installed && remote) {
    const versionIndicatesUpdate = isVersionDifferent(installed, remote);
    if (versionIndicatesUpdate) {
      // Handle date-versioned updates AND mixed date-vs-tag schemes (e.g. Installed "2026-09-29"
      // vs Remote "V7" where Uploaded is "Sep 29, 2026" and On disk is newer):
      // when either side is a date and the remote upload date is already matched or beaten, do not
      // falsely flag raw string inequality ("2026-09-29" !== "v7")!
      const installedDateIso = parseDateVersionToIso(installed);
      const remoteDateIso = parseDateVersionToIso(remote);
      const remoteIsDateOnly = remoteDateIso !== null;
      const isDateVsTagMismatch =
        (installedDateIso !== null && remoteDateIso === null) ||
        (installedDateIso === null && remoteDateIso !== null);

      if (
        remoteIsDateOnly &&
        ((effectiveLocalMs !== null &&
          remoteDateMs !== null &&
          effectiveLocalMs > remoteDateMs + ONE_DAY_MS) ||
          isRemoteUploadAcknowledged)
      ) {
        return {
          status: 'up_to_date',
          hasUpdate: false,
          reason: 'up_to_date_date',
          remoteDateMs,
        };
      }

      if (isDateVsTagMismatch && remoteDateMs !== null) {
        const installedDateMs = installedDateIso
          ? parseFlexibleDateToMs(installedDateIso, nowMs)
          : null;
        const bestLocalDateMs =
          effectiveLocalMs !== null && installedDateMs !== null
            ? Math.max(effectiveLocalMs, installedDateMs)
            : effectiveLocalMs ?? installedDateMs;
        if (
          isRemoteUploadAcknowledged ||
          (bestLocalDateMs !== null && bestLocalDateMs >= remoteDateMs - ONE_DAY_MS)
        ) {
          return {
            status: 'up_to_date',
            hasUpdate: false,
            reason: 'up_to_date_date',
            remoteDateMs,
          };
        }
      }

      return {
        status: 'update_available',
        hasUpdate: true,
        reason: 'version_newer',
        remoteDateMs,
      };
    }
    // Versions match (e.g. both 3.2.0). For mutable sites (Patreon/LoversLab/generic), check if
    // creator uploaded a silent hotfix > 48h after local/acknowledged timestamp.
    // On immutable hosts like CurseForge (allowSilentHotfixDateCheck === false), matching versions
    // or acknowledged uploads must never re-flag backfilled CC (e.g. 2022 file uploaded in 2024).
    if (
      input.allowSilentHotfixDateCheck !== false &&
      !isRemoteUploadAcknowledged &&
      remoteDateMs !== null &&
      effectiveLocalMs !== null &&
      remoteDateMs > effectiveLocalMs + TWO_DAYS_MS
    ) {
      return {
        status: 'update_available',
        hasUpdate: true,
        reason: 'remote_file_newer',
        remoteDateMs,
      };
    }
    return {
      status: 'up_to_date',
      hasUpdate: false,
      reason: 'up_to_date_version',
      remoteDateMs,
    };
  }

  // Case 2: Installed version is unset (or remote version is missing) — compare upload date vs on-disk/acknowledged date!
  if (remoteDateMs !== null && effectiveLocalMs !== null) {
    if (!isRemoteUploadAcknowledged && remoteDateMs > effectiveLocalMs + ONE_DAY_MS) {
      return {
        status: 'update_available',
        hasUpdate: true,
        reason: 'remote_file_newer',
        remoteDateMs,
      };
    }
    return {
      status: 'up_to_date',
      hasUpdate: false,
      reason: 'up_to_date_date',
      remoteDateMs,
    };
  }

  // Case 3: No usable date comparison available — fall back to remote version presence
  if (remote) {
    return {
      status: 'update_available',
      hasUpdate: true,
      reason: 'version_newer',
      remoteDateMs,
    };
  }

  return {
    status: 'unknown',
    hasUpdate: false,
    reason: 'unknown',
    remoteDateMs,
  };
}

/**
 * Normalize a filename or pattern for separator-insensitive multi-file matching
 * ("AWE-Core 1.2.1.zip" -> "awe core 1 2 1", "AWE_Core" -> "awe core").
 */
/**
 * Derive a durable Target Download Filename Pattern from a detected remote download filename,
 * stripping trailing file extensions and genuine version/date suffixes (e.g. " 1.2.1", "_v185k",
 * "_2026-07-04") while PRESERVING pack/volume numbers like "_03" or "_Part2".
 */
export function deriveDownloadPatternStem(fileName: string): string {
  const withoutExt = fileName.replace(/\.(zip|rar|7z|package|ts4script)$/i, '');
  const stripped = withoutExt
    .replace(
      /[\s._-]+(?:v(?:er(?:sion)?)?[\s._-]*\d+(?:\.\d+)*[a-z]?|\d+\.\d+(?:\.\d+)*[a-z]?|\d{2,4}[-_./]\d{1,2}[-_./]\d{2,4})$/i,
      ''
    )
    .trim();
  return stripped || withoutExt.trim() || fileName.trim();
}

export function normalizeFileMatchText(raw: string): string {
  return raw
    .replace(/\.(zip|rar|7z|package|ts4script)(OFF)?$/gi, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isPatternExtraVersionWord(word: string): boolean {
  return /^(?:v?\d+[a-z]?|ver\d*|version|rev\d*|rc\d*|beta\d*|alpha\d*|hotfix\d*|patch\d*|fix\d*|final|official|public|free|update\d*|updated|new|wip|patrons?)$/i.test(
    word
  );
}

/**
 * Score how well a remote/downloaded filename (e.g. "AWE-Core 1.2.1.zip") matches a specific
 * tracked mod on a shared multi-file page.
 * Returns -1 when an explicit `sourceFilePattern` is configured and does NOT match.
 */
export function scoreFileNameForTrackedMod(
  fileName: string,
  target: {
    name: string;
    sourceFilePattern?: string | null;
    ownedFileNames?: string[];
  }
): number {
  const normFile = normalizeFileMatchText(fileName);
  const fileTokens = new Set(extractMeaningfulTokens(fileName));

  const pattern = (target.sourceFilePattern ?? '').trim();
  if (pattern) {
    const normPattern = normalizeFileMatchText(pattern);
    if (!normPattern) return 0;

    // 1. Exact normalized stem match (e.g. "WW_0nizu_Animations" === "WW_0nizu_Animations.package")
    if (normFile === normPattern) {
      return 1500 + normPattern.length;
    }

    // 2. Contiguous word-boundary match (e.g. "AWE-Core" inside "AWE-Core 1.2.1.zip")
    const paddedFile = ` ${normFile} `;
    const paddedPat = ` ${normPattern} `;
    if (paddedFile.includes(paddedPat)) {
      const remainder = paddedFile.replace(paddedPat, ' ').trim();
      const extraWords = remainder ? remainder.split(/\s+/).filter(Boolean) : [];
      const onlyVersionExtras =
        extraWords.length > 0 && extraWords.every((w) => isPatternExtraVersionWord(w));
      return (onlyVersionExtras ? 1300 : 1050) + normPattern.length;
    }

    // 3. Raw case-insensitive substring match for unseparated stems (e.g. "ActorAndProducerCareers")
    if (
      normPattern.length >= 6 &&
      (normFile.includes(normPattern) || fileName.toLowerCase().includes(pattern.toLowerCase()))
    ) {
      return 1000 + normPattern.length;
    }

    // 4. Token-bag fallback (for reordered version inserts like "AWE Core" vs "AWE v1.2 Core"):
    //    require ALL normalized pattern words (never collapsing down to a bare creator name!) AND
    //    reject if the filename contains extra non-version variant words (e.g. "Group", "SpecialGift").
    const patWords = normPattern.split(' ').filter(Boolean);
    const fileWords = normFile.split(' ').filter(Boolean);
    const fileWordSet = new Set(fileWords);
    const patWordSet = new Set(patWords);
    if (patWords.length >= 2 && patWords.every((w) => fileWordSet.has(w))) {
      const extraWords = fileWords.filter((w) => !patWordSet.has(w));
      if (extraWords.every((w) => isPatternExtraVersionWord(w))) {
        return 750 + patWords.length * 40;
      }
    }
    return -1;
  }

  // Automatic scoring from owned local filenames + tracked mod name
  let score = 0;
  const ownedNames = target.ownedFileNames ?? [];
  const ownedTokenSet = new Set<string>();

  for (const owned of ownedNames) {
    const normOwned = normalizeFileMatchText(owned);
    if (normOwned.length >= 4 && (normFile.includes(normOwned) || normOwned.includes(normFile))) {
      score = Math.max(score, 250 + Math.min(normOwned.length, normFile.length));
    }
    for (const t of extractMeaningfulTokens(owned)) {
      ownedTokenSet.add(t);
    }
  }

  for (const t of fileTokens) {
    if (ownedTokenSet.has(t)) {
      score += 30;
    }
  }

  const nameTokens = new Set(extractMeaningfulTokens(target.name));
  for (const t of fileTokens) {
    if (nameTokens.has(t)) {
      score += 20;
    }
  }

  return score;
}

/**
 * Pick the best matching individual download entry from a multi-file page for a given tracked mod.
 */
export function pickBestRemoteFileForMod(
  remoteFiles: RemoteFileCandidate[],
  target: {
    name: string;
    sourceFilePattern?: string | null;
    ownedFileNames?: string[];
  },
  isSharedUrl: boolean
): RemoteFileCandidate | null {
  if (remoteFiles.length === 0) return null;

  const hasExplicitPattern = Boolean(target.sourceFilePattern?.trim());
  const scored = remoteFiles
    .map((rf) => ({ rf, score: scoreFileNameForTrackedMod(rf.fileName, target) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);

  if (hasExplicitPattern) {
    return scored.length > 0 ? scored[0].rf : null;
  }

  if (remoteFiles.length === 1) {
    return remoteFiles[0];
  }

  if (scored.length === 0) return null;

  // Require a clear winner when multiple files exist on a shared page
  if (isSharedUrl && scored.length > 1 && scored[0].score === scored[1].score) {
    return null;
  }

  return scored[0].rf;
}

/**
 * Pick the best matching tracked mod from multiple mods sharing the same source page URL
 * when the user clicks Download on a specific archive/package filename.
 */
export function pickBestTrackedModForDownload(
  fileName: string,
  candidates: Array<{
    id: number;
    name: string;
    sourceFilePattern?: string | null;
    ownedFileNames: string[];
  }>
): number | null {
  if (candidates.length === 0) return null;

  const scored = candidates
    .map((c) => ({ id: c.id, score: scoreFileNameForTrackedMod(fileName, c) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) return null;
  if (scored.length > 1 && scored[0].score === scored[1].score) {
    return null;
  }
  return scored[0].id;
}

const REQ_CONNECTOR_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'mod',
  'mods',
  'sims',
  'sims4',
  'ts4',
  'latest',
  'version',
  'ver',
  'required',
  'requires',
  'requirement',
  'requirements',
  'download',
  'here',
  'pack',
]);

function extractRequirementTokens(raw: string): string[] {
  const expanded = raw
    .replace(/\.(zip|rar|7z|package|ts4script)(OFF)?$/gi, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase();
  const tokens = expanded.match(/[a-z0-9]{2,}/g) ?? [];
  return Array.from(
    new Set(tokens.filter((t) => !REQ_CONNECTOR_WORDS.has(t) && !/^\d+$/.test(t)))
  );
}

/**
 * Strip optional colon-prefixed sub-mod context labels (e.g.
 * "Vampires react to periods: Lot 51's Core Library" -> "Lot 51's Core Library")
 * and trailing exclamation/period punctuation so requirement checks match cleanly.
 */
export function stripRequirementScopePrefix(rawName: string): string {
  const cleaned = rawName.trim().replace(/^[:\s]+/, '').replace(/[!?.]+$/, '').trim();
  const colonIdx = cleaned.lastIndexOf(':');
  if (colonIdx > 0 && colonIdx < cleaned.length - 2) {
    const right = cleaned.slice(colonIdx + 1).trim();
    if (right.length >= 3) return right;
  }
  return cleaned;
}

/**
 * Return true if two tokens (length >= 6) are within Levenshtein edit distance 1
 * (1 substitution, 1 insertion/deletion, or 1 adjacent transposition) so minor creator
 * typos like "Whicked Whims" still match "Wicked Whims".
 */
function isWithinOneEdit(a: string, b: string): boolean {
  if (a.length < 6 || b.length < 6) return false;
  const diff = Math.abs(a.length - b.length);
  if (diff > 1) return false;
  if (a === b) return true;

  if (a.length === b.length) {
    let mismatches = 0;
    let firstIdx = -1;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) {
        mismatches += 1;
        if (mismatches === 1) firstIdx = i;
        else if (mismatches === 2) {
          // Allow single adjacent transposition (e.g. "wickde" vs "wicked")
          if (i === firstIdx + 1 && a[firstIdx] === b[i] && a[i] === b[firstIdx]) {
            continue;
          }
          return false;
        } else {
          return false;
        }
      }
    }
    return mismatches <= 2;
  }

  const shorter = a.length < b.length ? a : b;
  const longer = a.length < b.length ? b : a;
  let i = 0;
  let j = 0;
  let skipped = false;
  while (i < shorter.length && j < longer.length) {
    if (shorter[i] === longer[j]) {
      i += 1;
      j += 1;
    } else if (!skipped) {
      skipped = true;
      j += 1;
    } else {
      return false;
    }
  }
  return true;
}

export interface RequirementCheckStatus {
  installed: boolean;
  disabledOnly: boolean;
  matchedBy: string | null;
  kind?: 'base_game' | 'pack' | 'mod';
  packCode?: string;
}

/**
 * Check whether a detected page requirement (e.g. "TS4 Base Game", "City Living",
 * "Lot51 core library", "WickedWhims") is satisfied by Base Game, owned Sims 4 packs,
 * or installed Mods/ files.
 */
export function checkRequirementInstalled(
  req: ModRequirement,
  trackedMods: Array<{ name: string; sourceUrl: string; installRelDir: string }>,
  files: Array<{ fileName: string; relPath: string; isDisabled: boolean }>,
  ownedPackCodes: string[] = [],
  discoveredPacks: Array<{ code: string; name: string }> = []
): RequirementCheckStatus {
  const effectiveName = stripRequirementScopePrefix(req.name);

  // 0a. Base Game is always owned by every Sims 4 player
  if (isBaseGameRequirementText(effectiveName)) {
    return {
      installed: true,
      disabledOnly: false,
      matchedBy: 'The Sims 4 Base Game',
      kind: 'base_game',
    };
  }

  // 0b. Official Sims 4 Expansion / Game / Stuff Pack / Kit requirement
  const matchedPack = matchSims4PackRequirement(effectiveName, discoveredPacks);
  if (matchedPack) {
    const ownedSet = new Set(ownedPackCodes.map((c) => c.trim().toUpperCase()));
    const isOwned = ownedSet.has(matchedPack.code.toUpperCase());
    return {
      installed: isOwned,
      disabledOnly: false,
      matchedBy: `${matchedPack.name} (${matchedPack.code})`,
      kind: 'pack',
      packCode: matchedPack.code,
    };
  }

  // 1. Direct URL match against tracked mods
  if (req.url) {
    const reqUrlKey = canonicalSourceUrlKey(req.url);
    if (reqUrlKey) {
      const urlHit = trackedMods.find(
        (m) => m.sourceUrl && canonicalSourceUrlKey(m.sourceUrl) === reqUrlKey
      );
      if (urlHit) {
        return { installed: true, disabledOnly: false, matchedBy: urlHit.name, kind: 'mod' };
      }
    }
  }

  const reqTokens = extractRequirementTokens(effectiveName);
  if (reqTokens.length === 0) {
    return { installed: false, disabledOnly: false, matchedBy: null };
  }
  const reqNorm = normalizeFileMatchText(effectiveName);
  const minMatches = reqTokens.length === 1 ? 1 : Math.max(2, Math.ceil(reqTokens.length * 0.6));

  const matchesText = (candidateText: string): boolean => {
    const candNorm = normalizeFileMatchText(candidateText);
    if (reqNorm.length >= 4 && candNorm.includes(reqNorm)) return true;
    const candTokens = Array.from(new Set(extractRequirementTokens(candidateText)));
    const candTokenSet = new Set(candTokens);
    let hits = 0;
    for (const t of reqTokens) {
      if (
        candTokenSet.has(t) ||
        candTokens.some(
          (ct) =>
            (t.length >= 4 && (ct.startsWith(t) || t.startsWith(ct))) || isWithinOneEdit(t, ct)
        )
      ) {
        hits += 1;
      }
    }
    return hits >= minMatches;
  };

  // 2. Match against tracked mod names & folders
  for (const mod of trackedMods) {
    if (matchesText(`${mod.name} ${mod.installRelDir}`)) {
      return { installed: true, disabledOnly: false, matchedBy: mod.name };
    }
  }

  // 3. Match against installed filenames / folder paths (preferring enabled files over *OFF)
  let disabledMatch: string | null = null;
  for (const f of files) {
    if (matchesText(`${f.relPath} ${f.fileName}`)) {
      if (!f.isDisabled) {
        return { installed: true, disabledOnly: false, matchedBy: f.relPath };
      }
      if (!disabledMatch) disabledMatch = f.relPath;
    }
  }

  if (disabledMatch) {
    return { installed: false, disabledOnly: true, matchedBy: disabledMatch };
  }

  return { installed: false, disabledOnly: false, matchedBy: null };
}

/**
 * True when a tracked mod is locked behind a paywall (e.g. Patreon Early Access) AND
 * the player explicitly chose "Ignore Until Subscribed".
 */
export function isIgnoredPaywalledMod(mod: {
  isPaywalled?: boolean;
  ignoreWhilePaywalled?: boolean;
}): boolean {
  return Boolean(mod.isPaywalled && mod.ignoreWhilePaywalled);
}

/**
 * Single source of truth for actionable Tracked Updates count (shared by Sidebar badge,
 * Tracked Updates view, scanner stats, and Check All / Startup Update toasts).
 */
export function countActionableUpdates(
  trackedMods: Array<{
    updateStatus: string;
    isPaywalled?: boolean;
    ignoreWhilePaywalled?: boolean;
  }>
): number {
  let count = 0;
  for (const mod of trackedMods) {
    if (mod.updateStatus === 'update_available' && !isIgnoredPaywalledMod(mod)) {
      count += 1;
    }
  }
  return count;
}

/**
 * Normalize an author/creator display name into a consistent case-insensitive lookup key.
 */
export function normalizeAuthorKey(author: string): string {
  return author
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

/**
 * Sanitize an author or folder name into a safe cross-platform single folder segment.
 */
export function sanitizeFolderSegment(raw: string): string {
  return raw
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ')
    .replace(/\.+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extract the Sims 4 version string (e.g. "1.112.481.1030") from GameVersion.txt bytes.
 * The Sims 4 prepends a 4-byte binary length header to GameVersion.txt, so scanning
 * the UTF-8/latin1 content with a strict version regex handles both real Sims 4 files
 * and plain-text files cleanly.
 */
export function extractGameVersionString(rawText: string): string | null {
  const m = /\b(\d{1,2}\.\d{1,4}\.\d{1,5}(?:\.\d{1,5})?)\b/.exec(rawText);
  return m ? m[1] : null;
}

/**
 * Compare two numeric Sims 4 game version strings (e.g. "1.130.105.1030" vs "1.128.90.1030").
 * Returns >0 if a > b, <0 if a < b, 0 if equal.
 */
export function compareGameVersionStrings(a: string, b: string): number {
  const pa = a.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const maxLen = Math.max(pa.length, pb.length);
  for (let i = 0; i < maxLen; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

const DEPENDENCY_STOPWORD_RE =
  /^(?:too|also|it|its|this|that|these|those|both|all|any|some|more|most|here|link|click\s+here|download|patreon|discord|none|n\/a|nothing|optional|required|recommended|independent\s+meshes?|no\s+requir(?:es?|ements?)(?:\s+needed)?|none\s+required|the\s+sims\s*4|sims\s*4|ts4)$/i;

const DEPENDENCY_PROSE_START_RE =
  /^(?:but\b|however\b|without\b|this\s+mod\b|the\s+mod\b|my\s+mod\b|it\s+|it['’]s\b|if\s+you\b|if\s+the\b|being\s+|having\s+|as\s+well\s+as\b|will\s+|only\s+the\b|only\s+requires?\b|requires?\s+|you\s+(?:need|must|will|can|should|don['’]t)\b|please\b|note\b|make\s+sure\b|for\s+this\b|to\s+use\b)/i;

const DEPENDENCY_PROSE_BODY_RE =
  /\b(?:will\s+not|will\s+be|will\s+work|will\s+conflict|doesn['’]t|does\s+not|don['’]t|do\s+not|isn['’]t|aren['’]t|can['’]t|cannot|not\s+necessary|necessary\s+to|overrides?\s+the\b|conflict(?:s)?\s+with\b|alter\s+the\s+same|affect\s+the\b|stability\s+or\b|functionality\s+of\b|without\s+the\s+pack\b|without\s+it\b|work\s+perfectly\b|gameplay\s+elements\b|animations\s+will\b|interactions?\s+for\b|tunings?\b|lot\s+trait\b|level\s+\d+\b|in\s+sulani\b)/i;

/**
 * Clean a raw scraped requirement label and verify it looks like a real mod dependency
 * rather than JSON escape noise, English prose clauses, stopwords, or wrapped EA pack text.
 */
export function sanitizeModDependencyName(rawName: string): string {
  return rawName
    .replace(/^[\s,:;•*\-–]+|[\s,:;•*\-–.!?]+$/g, '')
    .replace(/^(?:and|or)\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isValidModDependencyName(
  rawName: string,
  options?: {
    hasExplicitLink?: boolean;
    allowSims4Packs?: boolean;
    discoveredPacks?: Array<{ code: string; name: string }>;
  }
): boolean {
  if (!rawName) return false;
  // Reject raw unescaped JSON/code sequences (e.g. "\u00a0WickedWhims\n \n\n/r/...")
  if (/\\u[0-9a-f]{4}|\\[nrt]|\/r\//i.test(rawName)) return false;

  const cleaned = sanitizeModDependencyName(stripRequirementScopePrefix(rawName));
  if (!cleaned || cleaned.length < 3) return false;
  if (DEPENDENCY_STOPWORD_RE.test(cleaned)) return false;
  if (DEPENDENCY_PROSE_START_RE.test(cleaned)) return false;
  if (DEPENDENCY_PROSE_BODY_RE.test(cleaned)) return false;

  // Reject unbalanced trailing/leading parentheses fragments like "Fitness level 3) in Sulani"
  const openParens = (cleaned.match(/\(/g) ?? []).length;
  const closeParens = (cleaned.match(/\)/g) ?? []).length;
  if (openParens !== closeParens) return false;

  // Reject sentences with internal sentence punctuation unless it's an explicit linked mod title
  const hasExplicitLink = Boolean(options?.hasExplicitLink);
  if (!hasExplicitLink && /[!?;]\s+\S/.test(cleaned)) return false;

  // Unlinked plain-text requirements should be concise mod names, not long prose sentences
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (!hasExplicitLink && (words.length > 7 || cleaned.length > 60)) return false;
  if (cleaned.length > 90) return false;

  if (!options?.allowSims4Packs) {
    // Reject base-game or EA pack phrases even when wrapped with filler ("the Realm of Magic game pack", "only the Base Game")
    const unwrapped = cleaned
      .replace(/^(?:the\s+)?/i, '')
      .replace(/\s+(?:expansion|game|stuff)\s+pack$/i, '')
      .replace(/\s+kit$/i, '')
      .trim();
    if (isBaseGameRequirementText(cleaned) || isBaseGameRequirementText(unwrapped)) return false;
    if (
      matchSims4PackRequirement(cleaned, options?.discoveredPacks ?? []) ||
      matchSims4PackRequirement(unwrapped, options?.discoveredPacks ?? [])
    ) {
      return false;
    }
  }

  return true;
}
