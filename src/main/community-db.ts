import fs from 'node:fs';
import path from 'node:path';
import type {
  CommunityDbStatus,
  CommunityModMatchHint,
  ModCategory,
  ModFileRecord,
  ModRequirement,
  OwnershipMode,
  SourceSite,
  TrackedModRecord,
} from '../shared/types';
import { canonicalSourceUrlKey, detectSourceSite, normalizeAuthorKey } from '../shared/normalize';
import bundledAllowlist from '../../community-db/creator-allowlist.json';
import bundledCompatRules from '../../community-db/compat-rules.json';
import bundledAliases from '../../community-db/creator-aliases.json';
import bundledCategories from '../../community-db/categories.json';
import bundledMods from '../../community-db/mods.json';

export const PUBLIC_GITHUB_REPO_URL = 'https://github.com/plumbob-vault/plumbob-vault';
export const PUBLIC_GITHUB_ISSUES_URL = `${PUBLIC_GITHUB_REPO_URL}/issues/new/choose`;

export interface CommunityAllowlistEntry {
  host: string;
  label: string;
  reason?: string;
}

export interface CommunityCompatRule {
  id: string;
  severity: 'high' | 'warning';
  title: string;
  triggerLabel?: string;
  explanation: string;
  guidanceNote?: string;
  requiredActiveFilePatterns: string[];
  conflictingFileNames?: string[];
  conflictingFilePatterns?: string[];
  flagDbpfRigConflictsWithTrigger?: boolean;
  source?: 'builtin' | 'community';
}

export interface CommunityCreatorAlias {
  canonical: string;
  variants: string[];
}

export interface CommunityCategoryRule {
  pattern: string;
  category: ModCategory;
  label?: string;
}

export interface CommunityModEntry {
  id: string;
  name: string;
  author: string;
  sourceSite: SourceSite;
  sourceUrl: string;
  filePatterns: string[];
  notes?: string;
  dependencies?: ModRequirement[];
}

interface CommunityDbDiskCache {
  lastSyncedAt: string | null;
  etags: Record<string, string>;
  allowlist?: CommunityAllowlistEntry[];
  compatRules?: CommunityCompatRule[];
  aliases?: CommunityCreatorAlias[];
  categories?: CommunityCategoryRule[];
  mods?: CommunityModEntry[];
}

const VALID_CATEGORIES = new Set<ModCategory>([
  'script',
  'cas',
  'build_buy',
  'animations',
  'gameplay',
  'overrides',
  'other',
]);

function normalizeHost(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/^www\./, '');
}

function parseGitHubOwnerRepo(repoUrl: string): { owner: string; repo: string } | null {
  try {
    const u = new URL(repoUrl.trim());
    if (u.hostname.toLowerCase() !== 'github.com') return null;
    const segs = u.pathname
      .replace(/\.git$/i, '')
      .split('/')
      .filter(Boolean);
    if (segs.length < 2) return null;
    return { owner: segs[0], repo: segs[1] };
  } catch {
    return null;
  }
}

export class CommunityDatabaseManager {
  private cacheFilePath: string | null = null;
  private repoUrl: string = PUBLIC_GITHUB_REPO_URL;
  private lastSyncedAt: string | null = null;
  private source: CommunityDbStatus['source'] = 'bundled';
  private lastError: string | null = null;
  private etags: Record<string, string> = {};

  private allowlist: CommunityAllowlistEntry[] = [];
  private compatRules: CommunityCompatRule[] = [];
  private aliases: CommunityCreatorAlias[] = [];
  private categories: CommunityCategoryRule[] = [];
  private mods: CommunityModEntry[] = [];

  constructor() {
    this.loadBundledDefaults();
  }

  private loadBundledDefaults(): void {
    this.allowlist = (bundledAllowlist.domains ?? []).map((d) => ({
      host: normalizeHost(d.host),
      label: d.label,
      reason: d.reason,
    }));
    this.compatRules = (bundledCompatRules.rules ?? []).map((r) => ({
      id: r.id,
      severity: r.severity === 'warning' ? 'warning' : 'high',
      title: r.title,
      triggerLabel: r.triggerLabel,
      explanation: r.explanation,
      guidanceNote: r.guidanceNote,
      requiredActiveFilePatterns: r.requiredActiveFilePatterns ?? [],
      conflictingFileNames: r.conflictingFileNames ?? [],
      conflictingFilePatterns: r.conflictingFilePatterns ?? [],
      flagDbpfRigConflictsWithTrigger: Boolean(r.flagDbpfRigConflictsWithTrigger),
      source: 'builtin',
    }));
    this.aliases = (bundledAliases.aliases ?? []).map((a) => ({
      canonical: a.canonical,
      variants: a.variants ?? [],
    }));
    this.categories = (bundledCategories.rules ?? [])
      .filter((c) => VALID_CATEGORIES.has(c.category as ModCategory))
      .map((c) => ({
        pattern: c.pattern,
        category: c.category as ModCategory,
        label: c.label,
      }));
    this.mods = (bundledMods.mods ?? []).map((m) => ({
      id: m.id,
      name: m.name,
      author: m.author,
      sourceSite: (m.sourceSite as SourceSite) || detectSourceSite(m.sourceUrl),
      sourceUrl: m.sourceUrl,
      filePatterns: m.filePatterns ?? [],
      notes: m.notes,
    }));
  }

  initCacheDir(dir: string): void {
    fs.mkdirSync(dir, { recursive: true });
    this.cacheFilePath = path.join(dir, 'community-db-cache.json');
    try {
      if (fs.existsSync(this.cacheFilePath)) {
        const parsed = JSON.parse(
          fs.readFileSync(this.cacheFilePath, 'utf8')
        ) as CommunityDbDiskCache;
        this.applyRemoteOverlay(parsed);
        if (parsed.lastSyncedAt) {
          this.lastSyncedAt = parsed.lastSyncedAt;
          this.source = 'github_cached';
        }
        if (parsed.etags && typeof parsed.etags === 'object') {
          this.etags = { ...parsed.etags };
        }
      }
    } catch {
      // Corrupted cache file: keep bundled defaults cleanly
    }
  }

  private applyRemoteOverlay(cache: CommunityDbDiskCache): void {
    this.loadBundledDefaults();

    if (Array.isArray(cache.allowlist) && cache.allowlist.length > 0) {
      const map = new Map(this.allowlist.map((d) => [d.host, d]));
      for (const d of cache.allowlist) {
        const host = normalizeHost(d.host || '');
        if (host && host.includes('.')) {
          map.set(host, { host, label: d.label || host, reason: d.reason });
        }
      }
      this.allowlist = [...map.values()];
    }

    if (Array.isArray(cache.compatRules) && cache.compatRules.length > 0) {
      const map = new Map(this.compatRules.map((r) => [r.id, r]));
      for (const r of cache.compatRules) {
        if (!r?.id || !r?.title) continue;
        map.set(r.id, {
          ...r,
          severity: r.severity === 'warning' ? 'warning' : 'high',
          source: map.has(r.id) ? 'builtin' : 'community',
        });
      }
      this.compatRules = [...map.values()];
    }

    if (Array.isArray(cache.aliases) && cache.aliases.length > 0) {
      const map = new Map(
        this.aliases.map((a) => [normalizeAuthorKey(a.canonical), { ...a, variants: [...a.variants] }])
      );
      for (const a of cache.aliases) {
        if (!a?.canonical) continue;
        const key = normalizeAuthorKey(a.canonical);
        const existing = map.get(key);
        if (existing) {
          existing.variants = Array.from(new Set([...existing.variants, ...(a.variants ?? [])]));
        } else {
          map.set(key, { canonical: a.canonical.trim(), variants: a.variants ?? [] });
        }
      }
      this.aliases = [...map.values()];
    }

    if (Array.isArray(cache.categories) && cache.categories.length > 0) {
      const map = new Map(this.categories.map((c) => [c.pattern, c]));
      for (const c of cache.categories) {
        if (c?.pattern && VALID_CATEGORIES.has(c.category)) {
          map.set(c.pattern, c);
        }
      }
      this.categories = [...map.values()];
    }

    if (Array.isArray(cache.mods) && cache.mods.length > 0) {
      const map = new Map(this.mods.map((m) => [m.id, m]));
      for (const m of cache.mods) {
        if (m?.id && m?.name && m?.sourceUrl && Array.isArray(m.filePatterns)) {
          map.set(m.id, {
            ...m,
            sourceSite: m.sourceSite || detectSourceSite(m.sourceUrl),
          });
        }
      }
      this.mods = [...map.values()];
    }
  }

  private persistCache(cache: CommunityDbDiskCache): void {
    if (!this.cacheFilePath) return;
    try {
      const tmp = `${this.cacheFilePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(cache, null, 2), 'utf8');
      fs.renameSync(tmp, this.cacheFilePath);
    } catch {
      // non-fatal
    }
  }

  getStatus(): CommunityDbStatus {
    return {
      repoUrl: this.repoUrl,
      lastSyncedAt: this.lastSyncedAt,
      source: this.source,
      modsCount: this.mods.length,
      categoriesCount: this.categories.length,
      aliasesCount: this.aliases.length,
      compatRulesCount: this.compatRules.length,
      allowlistCount: this.allowlist.length,
      lastError: this.lastError,
    };
  }

  getCreatorAdAllowlist(): CommunityAllowlistEntry[] {
    return this.allowlist;
  }

  getCreatorAdAllowlistHosts(): string[] {
    return this.allowlist.map((d) => d.host);
  }

  getCompatibilityRules(): CommunityCompatRule[] {
    return this.compatRules;
  }

  getCreatorAliases(): CommunityCreatorAlias[] {
    return this.aliases;
  }

  resolveCreatorAlias(rawName: string): string {
    const clean = rawName.trim();
    if (!clean) return '';
    const key = normalizeAuthorKey(clean);
    for (const a of this.aliases) {
      if (normalizeAuthorKey(a.canonical) === key) return a.canonical;
      if (a.variants.some((v) => normalizeAuthorKey(v) === key)) return a.canonical;
    }
    return clean;
  }

  getCommunityCategoryHint(fileName: string): ModCategory | null {
    const clean = fileName.trim();
    if (!clean) return null;
    for (const r of this.categories) {
      try {
        if (new RegExp(r.pattern, 'i').test(clean)) {
          return r.category;
        }
      } catch {
        // ignore invalid regex
      }
    }
    return null;
  }

  /**
   * Match untracked local mod files against the Community Database index (links & filename stems
   * only) so players can 1-click track essential non-CurseForge mods like MCCC, XML Injector,
   * Lot 51 Core Library, UI Cheats Extension, TwistedMexi mods, and WickedWhims.
   */
  matchCommunityModsForFiles(
    files: ModFileRecord[],
    existingTracked: TrackedModRecord[]
  ): CommunityModMatchHint[] {
    const untrackedFiles = files.filter((f) => f.trackedModId === null);
    if (untrackedFiles.length === 0) return [];

    const existingUrlKeys = new Set(
      existingTracked.map((m) => canonicalSourceUrlKey(m.sourceUrl)).filter(Boolean)
    );
    const existingNameKeys = new Set(
      existingTracked.map((m) => normalizeAuthorKey(m.name)).filter(Boolean)
    );

    const matches: CommunityModMatchHint[] = [];
    for (const entry of this.mods) {
      const urlKey = canonicalSourceUrlKey(entry.sourceUrl);
      if (urlKey && existingUrlKeys.has(urlKey)) continue;
      if (existingNameKeys.has(normalizeAuthorKey(entry.name))) continue;

      const compiled: RegExp[] = [];
      for (const pat of entry.filePatterns) {
        try {
          compiled.push(new RegExp(pat, 'i'));
        } catch {
          // skip bad regex
        }
      }
      if (compiled.length === 0) continue;

      const matched = untrackedFiles.filter((f) => {
        const activeName = f.fileName.replace(/OFF$/i, '');
        return compiled.some((re) => re.test(activeName));
      });
      if (matched.length === 0) continue;

      // Pick the most common folder containing these files
      const folderCounts = new Map<string, number>();
      for (const f of matched) {
        folderCounts.set(f.folderRelPath, (folderCounts.get(f.folderRelPath) ?? 0) + 1);
      }
      const bestFolder =
        [...folderCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';

      // Use manifest ownership whenever the folder holds other unrelated files or is root
      const hasOtherFilesInFolder =
        bestFolder === '' ||
        files.some(
          (f) =>
            f.folderRelPath.toLowerCase() === bestFolder.toLowerCase() &&
            !matched.some((m) => m.id === f.id)
        );
      const ownershipMode: OwnershipMode = hasOtherFilesInFolder ? 'manifest' : 'folder';

      matches.push({
        entryId: entry.id,
        name: entry.name,
        author: entry.author,
        sourceSite: entry.sourceSite || detectSourceSite(entry.sourceUrl),
        sourceUrl: entry.sourceUrl,
        notes: entry.notes,
        dependencies: entry.dependencies,
        installRelDir: bestFolder,
        ownershipMode,
        matchedFiles: matched.map((f) => ({
          fileId: f.id,
          relPath: f.relPath,
          fileName: f.fileName,
          isDisabled: f.isDisabled,
        })),
      });
    }

    return matches;
  }

  /**
   * Quietly sync the public Community Database JSON files from GitHub using ETag conditional
   * requests so unchanged files cost near-zero bandwidth and offline sessions stay seamless.
   */
  async syncFromGitHub(options?: {
    repoUrl?: string;
    force?: boolean;
    fetchImpl?: typeof fetch;
  }): Promise<CommunityDbStatus> {
    const repoUrl = (options?.repoUrl || this.repoUrl || PUBLIC_GITHUB_REPO_URL).trim();
    this.repoUrl = repoUrl;
    const parsed = parseGitHubOwnerRepo(repoUrl);
    if (!parsed) {
      this.lastError = 'Community DB sync requires a GitHub repository URL.';
      return this.getStatus();
    }

    const fetchImpl = options?.fetchImpl ?? globalThis.fetch;
    const baseRaw = `https://raw.githubusercontent.com/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}/main/community-db`;

    const files = [
      { key: 'allowlist', file: 'creator-allowlist.json' },
      { key: 'compatRules', file: 'compat-rules.json' },
      { key: 'aliases', file: 'creator-aliases.json' },
      { key: 'categories', file: 'categories.json' },
      { key: 'mods', file: 'mods.json' },
    ] as const;

    const nextCache: CommunityDbDiskCache = {
      lastSyncedAt: this.lastSyncedAt,
      etags: { ...this.etags },
      allowlist: this.allowlist,
      compatRules: this.compatRules,
      aliases: this.aliases,
      categories: this.categories,
      mods: this.mods,
    };

    let anySuccess = false;
    let lastErr: string | null = null;

    for (const item of files) {
      try {
        const headers: Record<string, string> = {
          Accept: 'application/json',
          'User-Agent': 'PlumbobVault-CommunityDB',
        };
        if (!options?.force && nextCache.etags[item.file]) {
          headers['If-None-Match'] = nextCache.etags[item.file];
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 10_000);
        let resp: Response;
        try {
          resp = await fetchImpl(`${baseRaw}/${item.file}`, {
            headers,
            signal: controller.signal,
          });
        } finally {
          clearTimeout(timer);
        }

        if (resp.status === 304) {
          anySuccess = true;
          continue;
        }
        if (!resp.ok) {
          // 404 before community-db is pushed to GitHub is expected during pre-release; keep bundled silently
          if (resp.status !== 404) {
            lastErr = `HTTP ${resp.status} fetching ${item.file}`;
          }
          continue;
        }

        const etag = resp.headers.get('etag');
        if (etag) nextCache.etags[item.file] = etag;
        const json = (await resp.json()) as Record<string, unknown>;
        if (item.key === 'allowlist' && Array.isArray(json.domains)) {
          nextCache.allowlist = json.domains as CommunityAllowlistEntry[];
        } else if (item.key === 'compatRules' && Array.isArray(json.rules)) {
          nextCache.compatRules = json.rules as CommunityCompatRule[];
        } else if (item.key === 'aliases' && Array.isArray(json.aliases)) {
          nextCache.aliases = json.aliases as CommunityCreatorAlias[];
        } else if (item.key === 'categories' && Array.isArray(json.rules)) {
          nextCache.categories = json.rules as CommunityCategoryRule[];
        } else if (item.key === 'mods' && Array.isArray(json.mods)) {
          nextCache.mods = json.mods as CommunityModEntry[];
        }
        anySuccess = true;
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
      }
    }

    if (anySuccess) {
      const now = new Date().toISOString();
      nextCache.lastSyncedAt = now;
      this.etags = nextCache.etags;
      this.lastSyncedAt = now;
      this.source = 'github_cached';
      this.lastError = null;
      this.applyRemoteOverlay(nextCache);
      this.persistCache(nextCache);
    } else if (lastErr) {
      this.lastError = lastErr;
    }

    return this.getStatus();
  }
}

export function buildCommunitySubmissionIssueUrl(
  repoUrl = PUBLIC_GITHUB_REPO_URL,
  payload?: {
    kind?: 'mod' | 'alias' | 'compat' | 'ad_opt_out';
    modName?: string;
    author?: string;
    sourceUrl?: string;
    fileStem?: string;
  }
): string {
  const base = repoUrl.replace(/\/+$/, '');
  if (payload?.kind === 'ad_opt_out') {
    const params = new URLSearchParams({
      template: '04-creator-opt-out.yml',
      title: `[Creator Request]: ${payload.author || payload.modName || ''}`.trim(),
    });
    if (payload.author) params.set('creator-name', payload.author);
    return `${base}/issues/new?${params.toString()}`;
  }

  const kindLabel =
    payload?.kind === 'alias'
      ? 'Creator Alias (creator-aliases.json)'
      : payload?.kind === 'compat'
        ? 'Compatibility / Rig Advisory (compat-rules.json)'
        : 'Mod Match Entry (mods.json)';

  // Strictly sanitize to public metadata only (strip BOTH Windows "\" and POSIX "/" folder paths on every OS!)
  const safeStem = payload?.fileStem
    ? path.posix.basename(payload.fileStem.replace(/\\/g, '/')).replace(/OFF$/i, '')
    : '';
  const params = new URLSearchParams({
    template: '06-community-db-submission.yml',
    title: `[Community DB]: ${payload?.modName || payload?.author || 'New Entry'}`.trim(),
    kind: kindLabel,
  });
  if (payload?.modName) params.set('mod_name', payload.modName.trim());
  if (payload?.author) params.set('author', payload.author.trim());
  if (payload?.sourceUrl && /^https?:\/\//i.test(payload.sourceUrl)) {
    params.set('source_url', payload.sourceUrl.trim());
  }
  if (safeStem) {
    params.set('details', `Filename stem: ${safeStem}`);
  }
  return `${base}/issues/new?${params.toString()}`;
}

export const communityDb = new CommunityDatabaseManager();
