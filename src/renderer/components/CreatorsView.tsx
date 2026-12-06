import React, { useMemo, useState } from 'react';
import {
  Users,
  Search,
  Globe,
  FolderOpen,
  ExternalLink,
  Link2,
  Check,
  X,
  RefreshCw,
  ChevronDown,
  ChevronRight,
  Sparkles,
  Plus,
  Trash2,
  GitMerge,
  GitCompare,
} from 'lucide-react';
import type {
  CreatorCatalogCacheRecord,
  CreatorCatalogLink,
  CreatorCollectionRecord,
  CurseForgeAuthorSearchResult,
  ModFileRecord,
  SourceSite,
  TrackedModRecord,
} from '../../shared/types';
import { detectSourceSite, normalizeAuthorKey } from '../../shared/normalize';

interface CreatorsViewProps {
  trackedMods: TrackedModRecord[];
  files: ModFileRecord[];
  collections: CreatorCollectionRecord[];
  catalogCaches?: CreatorCatalogCacheRecord[];
  hasCurseForgeApiKey: boolean;
  onFilterLibraryByAuthor: (authorKey: string, authorLabel: string) => void;
  onOpenUrlInBrowser: (url: string, restoreCompareAuthor?: string | null) => void;
  onOpenModInBrowser: (mod: TrackedModRecord) => void;
  onSaveCollection: (input: {
    authorName: string;
    catalogUrls: CreatorCatalogLink[];
    notes?: string;
  }) => Promise<void>;
  onRenameOrMergeAuthor: (fromAuthorName: string, toAuthorName: string) => Promise<void>;
  onCheckMod: (modId: number) => void;
}

const PLATFORM_LABELS: Record<SourceSite, { label: string; cls: string }> = {
  curseforge: { label: 'CurseForge', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30' },
  loverslab: { label: 'LoversLab', cls: 'bg-rose-500/15 text-rose-300 border-rose-500/30' },
  wickedcc: { label: 'wicked.cc', cls: 'bg-pink-500/15 text-pink-300 border-pink-500/30' },
  patreon: { label: 'Patreon', cls: 'bg-orange-500/15 text-orange-300 border-orange-500/30' },
  modthesims: { label: 'MTS', cls: 'bg-sky-500/15 text-sky-300 border-sky-500/30' },
  simfileshare: { label: 'SFS', cls: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30' },
  mediafire: { label: 'MediaFire', cls: 'bg-blue-500/15 text-blue-300 border-blue-500/30' },
  tsr: { label: 'TSR', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' },
  generic: { label: 'Site', cls: 'bg-slate-700/40 text-slate-300 border-slate-600/40' },
};

interface CreatorBucket {
  authorKey: string;
  authorName: string;
  mods: TrackedModRecord[];
  fileCount: number;
  disabledCount: number;
  platforms: SourceSite[];
  collection: CreatorCollectionRecord | null;
}

export const CreatorsView: React.FC<CreatorsViewProps> = ({
  trackedMods,
  files,
  collections,
  catalogCaches = [],
  hasCurseForgeApiKey,
  onFilterLibraryByAuthor,
  onOpenUrlInBrowser,
  onOpenModInBrowser,
  onSaveCollection,
  onRenameOrMergeAuthor,
  onCheckMod,
}) => {
  const cacheByAuthorKey = useMemo(() => {
    const map = new Map<string, CreatorCatalogCacheRecord>();
    for (const c of catalogCaches) {
      map.set(c.authorKey, c);
    }
    return map;
  }, [catalogCaches]);
  const [search, setSearch] = useState('');
  const [platformFilter, setPlatformFilter] = useState<'all' | SourceSite>('all');
  const [expandedKey, setExpandedKey] = useState<string | null>(null);

  // Multi-link Catalog Editor state
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editLinks, setEditLinks] = useState<Array<{ url: string; label: string }>>([]);
  const [editNotes, setEditNotes] = useState('');
  const [saving, setSaving] = useState(false);

  // Rename / Merge Author state
  const [mergingKey, setMergingKey] = useState<string | null>(null);
  const [mergeTargetName, setMergeTargetName] = useState('');
  const [mergingBusy, setMergingBusy] = useState(false);

  // Full paginated official-author CurseForge Check state
  const [cfLoadingKey, setCfLoadingKey] = useState<string | null>(null);
  const [cfResultsByKey, setCfResultsByKey] = useState<
    Record<string, CurseForgeAuthorSearchResult>
  >({});
  const [cfFilterByKey, setCfFilterByKey] = useState<
    Record<string, 'all' | 'missing' | 'in_vault'>
  >({});
  const [cfSearchByKey, setCfSearchByKey] = useState<Record<string, string>>({});

  const creators = useMemo<CreatorBucket[]>(() => {
    const colByKey = new Map(collections.map((c) => [c.authorKey, c]));
    const filesByModId = new Map<number, ModFileRecord[]>();
    for (const f of files) {
      if (f.trackedModId === null) continue;
      const list = filesByModId.get(f.trackedModId) ?? [];
      list.push(f);
      filesByModId.set(f.trackedModId, list);
    }

    const buckets = new Map<string, CreatorBucket>();
    for (const mod of trackedMods) {
      const rawAuthor = mod.author?.trim();
      if (!rawAuthor) continue;
      const key = normalizeAuthorKey(rawAuthor);
      const b = buckets.get(key) ?? {
        authorKey: key,
        authorName: rawAuthor,
        mods: [],
        fileCount: 0,
        disabledCount: 0,
        platforms: [],
        collection: colByKey.get(key) ?? null,
      };
      b.mods.push(mod);
      if (!b.platforms.includes(mod.sourceSite)) {
        b.platforms.push(mod.sourceSite);
      }
      const modFiles = filesByModId.get(mod.id) ?? [];
      b.fileCount += modFiles.length;
      b.disabledCount += modFiles.filter((f) => f.isDisabled).length;
      buckets.set(key, b);
    }

    for (const col of collections) {
      if (!buckets.has(col.authorKey)) {
        buckets.set(col.authorKey, {
          authorKey: col.authorKey,
          authorName: col.authorName,
          mods: [],
          fileCount: 0,
          disabledCount: 0,
          platforms:
            col.catalogUrls.length > 0
              ? Array.from(new Set(col.catalogUrls.map((l) => l.platform)))
              : [col.platform],
          collection: col,
        });
      }
    }

    return [...buckets.values()].sort((a, b) =>
      a.authorName.localeCompare(b.authorName, undefined, { sensitivity: 'base' })
    );
  }, [trackedMods, files, collections]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return creators.filter((c) => {
      if (platformFilter !== 'all' && !c.platforms.includes(platformFilter)) return false;
      if (q) {
        const hitAuthor = c.authorName.toLowerCase().includes(q);
        const hitMod = c.mods.some((m) => m.name.toLowerCase().includes(q));
        const hitUrl = (c.collection?.catalogUrls ?? []).some(
          (l) => l.url.toLowerCase().includes(q) || (l.label ?? '').toLowerCase().includes(q)
        );
        if (!hitAuthor && !hitMod && !hitUrl) return false;
      }
      return true;
    });
  }, [creators, search, platformFilter]);

  const startEdit = (c: CreatorBucket) => {
    setMergingKey(null);
    setEditingKey(c.authorKey);
    const existing = c.collection?.catalogUrls ?? [];
    setEditLinks(
      existing.length > 0
        ? existing.map((l) => ({ url: l.url, label: l.label ?? '' }))
        : [{ url: '', label: '' }]
    );
    setEditNotes(c.collection?.notes ?? '');
  };

  const handleSave = async (authorName: string) => {
    setSaving(true);
    try {
      const cleanedLinks: CreatorCatalogLink[] = editLinks
        .filter((l) => l.url.trim().length > 0)
        .map((l) => {
          const url = l.url.trim();
          return {
            url,
            label: l.label.trim() || undefined,
            platform: detectSourceSite(url),
          };
        });
      await onSaveCollection({
        authorName,
        catalogUrls: cleanedLinks,
        notes: editNotes.trim(),
      });
      setEditingKey(null);
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmMerge = async (fromAuthorName: string) => {
    const target = mergeTargetName.trim();
    if (!target || target === fromAuthorName) {
      setMergingKey(null);
      return;
    }
    setMergingBusy(true);
    try {
      await onRenameOrMergeAuthor(fromAuthorName, target);
      setMergingKey(null);
    } finally {
      setMergingBusy(false);
    }
  };

  const handleCurseForgeCreatorCheck = async (c: CreatorBucket) => {
    setCfLoadingKey(c.authorKey);
    try {
      const knownCfModIds = c.mods
        .filter((m) => m.sourceSite === 'curseforge' && m.sourceExternalId)
        .map((m) => m.sourceExternalId!);
      const res = await window.api.searchCurseForgeModsByAuthor({
        authorName: c.authorName,
        knownCfModIds,
      });
      setCfResultsByKey((prev) => ({
        ...prev,
        [c.authorKey]: res,
      }));
      setExpandedKey(c.authorKey);
    } catch {
      // ignore CF lookup failure
    } finally {
      setCfLoadingKey(null);
    }
  };

  const activePlatforms = useMemo(() => {
    const set = new Set<SourceSite>();
    for (const c of creators) {
      for (const p of c.platforms) set.add(p);
    }
    return [...set];
  }, [creators]);

  return (
    <div className="flex-1 flex flex-col h-screen overflow-hidden">
      <header className="px-5 py-3.5 border-b border-slate-800 bg-slate-900/50 space-y-3 shrink-0">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h1 className="text-base font-semibold text-slate-100 flex items-center gap-2">
              <Users className="w-4 h-4 text-violet-400" />
              Creators Directory
            </h1>
            <p className="text-xs text-slate-400">
              Browse every mod creator across platforms, save multiple catalog/collection URLs per
              creator, merge duplicate handles, and compare catalogs against your vault.
            </p>
          </div>
          <div className="text-xs text-slate-400 tabular-nums">
            {filtered.length} of {creators.length} creator{creators.length === 1 ? '' : 's'}
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="relative flex-1 min-w-[240px]">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search creators, mod titles, or saved catalog URLs..."
              className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 focus:border-violet-500/60 focus:outline-none text-xs text-slate-100 placeholder:text-slate-500"
            />
          </div>
          <div className="flex items-center gap-1 flex-wrap">
            <button
              type="button"
              onClick={() => setPlatformFilter('all')}
              className={`px-2.5 py-1 rounded-full text-[11px] font-medium border cursor-pointer ${
                platformFilter === 'all'
                  ? 'bg-violet-500/20 border-violet-500/40 text-violet-200'
                  : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
              }`}
            >
              All Platforms
            </button>
            {activePlatforms.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setPlatformFilter(platformFilter === p ? 'all' : p)}
                className={`px-2.5 py-1 rounded-full text-[11px] font-medium border cursor-pointer ${
                  platformFilter === p
                    ? PLATFORM_LABELS[p].cls
                    : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
                }`}
              >
                {PLATFORM_LABELS[p].label}
              </button>
            ))}
          </div>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto p-5 space-y-2.5">
        {filtered.length === 0 ? (
          <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-8 text-center space-y-2">
            <Users className="w-8 h-8 text-slate-600 mx-auto" />
            <p className="text-sm font-medium text-slate-300">No creators matched</p>
            <p className="text-xs text-slate-500">
              Link local mods with an Author name to populate your Creators Directory automatically.
            </p>
          </div>
        ) : (
          filtered.map((c) => {
            const isExpanded = expandedKey === c.authorKey;
            const isEditing = editingKey === c.authorKey;
            const isMerging = mergingKey === c.authorKey;
            const savedLinks = c.collection?.catalogUrls ?? [];
            const cachedCompare = cacheByAuthorKey.get(c.authorKey) ?? null;
            const cfResult = cfResultsByKey[c.authorKey];
            const cfFilter = cfFilterByKey[c.authorKey] ?? 'all';
            const cfQuery = (cfSearchByKey[c.authorKey] ?? '').trim().toLowerCase();

            const filteredCfItems = (cfResult?.items ?? []).filter((item) => {
              const inVault = c.mods.some(
                (m) =>
                  m.sourceExternalId === String(item.cfModId) ||
                  m.name.toLowerCase() === item.name.toLowerCase()
              );
              if (cfFilter === 'missing' && inVault) return false;
              if (cfFilter === 'in_vault' && !inVault) return false;
              if (cfQuery && !item.name.toLowerCase().includes(cfQuery)) return false;
              return true;
            });

            return (
              <div
                key={c.authorKey}
                className="rounded-xl border border-slate-800 bg-slate-900/70 overflow-hidden"
              >
                <div className="px-4 py-3 flex items-center justify-between gap-3 flex-wrap">
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={() => setExpandedKey(isExpanded ? null : c.authorKey)}
                      className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-slate-200 cursor-pointer"
                    >
                      {isExpanded ? (
                        <ChevronDown className="w-4 h-4" />
                      ) : (
                        <ChevronRight className="w-4 h-4" />
                      )}
                    </button>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-semibold text-slate-100 truncate">
                          {c.authorName}
                        </span>
                        {c.platforms.map((p) => (
                          <span
                            key={p}
                            className={`text-[10px] px-1.5 py-0.2 rounded-full border font-medium ${PLATFORM_LABELS[p].cls}`}
                          >
                            {PLATFORM_LABELS[p].label}
                          </span>
                        ))}
                      </div>
                      <div className="text-[11px] text-slate-400 flex items-center gap-2 mt-1 flex-wrap">
                        <span>
                          {c.mods.length} tracked mod{c.mods.length === 1 ? '' : 's'}
                        </span>
                        <span>
                          • {c.fileCount} file{c.fileCount === 1 ? '' : 's'}
                          {c.disabledCount > 0 ? ` (${c.disabledCount} off)` : ''}
                        </span>
                        {savedLinks.map((link) => (
                          <button
                            key={link.url}
                            type="button"
                            onClick={() => onOpenUrlInBrowser(link.url, c.authorName)}
                            title={`Open ${link.url} in In-App Browser (restores any saved Compare scan for ${c.authorName})`}
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-medium hover:brightness-125 cursor-pointer ${PLATFORM_LABELS[link.platform].cls}`}
                          >
                            <Globe className="w-2.5 h-2.5" />
                            {link.label || PLATFORM_LABELS[link.platform].label} ↗
                          </button>
                        ))}
                        {cachedCompare && cachedCompare.items.length > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              onOpenUrlInBrowser(
                                cachedCompare.originUrl || savedLinks[0]?.url || '',
                                cachedCompare.authorName
                              )
                            }
                            title={`Re-open saved ${cachedCompare.pagesScanned}-page Compare scan (${cachedCompare.items.length} items, updated ${new Date(cachedCompare.updatedAt).toLocaleString()})`}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-violet-500/40 bg-violet-500/15 hover:bg-violet-500/25 text-violet-200 text-[10px] font-semibold cursor-pointer"
                          >
                            <GitCompare className="w-2.5 h-2.5" />
                            Saved Compare ({cachedCompare.items.length} items /{' '}
                            {cachedCompare.pagesScanned}p)
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 flex-wrap">
                    <button
                      type="button"
                      onClick={() => onFilterLibraryByAuthor(c.authorKey, c.authorName)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 cursor-pointer"
                    >
                      <FolderOpen className="w-3 h-3 text-violet-400" />
                      View Files
                    </button>
                    <button
                      type="button"
                      onClick={() => (isEditing ? setEditingKey(null) : startEdit(c))}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-300 cursor-pointer"
                    >
                      <Link2 className="w-3 h-3" />
                      {savedLinks.length > 0
                        ? `Catalogs (${savedLinks.length})`
                        : 'Add Catalog URLs'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingKey(null);
                        if (isMerging) {
                          setMergingKey(null);
                        } else {
                          setMergingKey(c.authorKey);
                          setMergeTargetName(c.authorName);
                        }
                      }}
                      title="Rename this author or merge with another handle (e.g. deaderpool_mccc → Deaderpool)"
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-300 cursor-pointer"
                    >
                      <GitMerge className="w-3 h-3" />
                      Rename / Merge
                    </button>
                    {hasCurseForgeApiKey && (
                      <button
                        type="button"
                        disabled={cfLoadingKey === c.authorKey}
                        onClick={() => void handleCurseForgeCreatorCheck(c)}
                        title="Fetch all official CurseForge projects by this creator"
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-xs text-amber-200 cursor-pointer"
                      >
                        <Sparkles className="w-3 h-3" />
                        {cfLoadingKey === c.authorKey ? 'Checking CF...' : 'Check CF'}
                      </button>
                    )}
                  </div>
                </div>

                {/* Multi-Link Catalog Editor */}
                {isEditing && (
                  <div className="px-4 py-3 border-t border-slate-800 bg-slate-950/60 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-[11px] font-medium text-slate-300">
                        Creator Catalog / Collection URLs (add as many hubs as this creator uses:
                        Patreon, LoversLab, wicked.cc, personal site, TSR, CurseForge…)
                      </div>
                      <button
                        type="button"
                        onClick={() => setEditLinks((prev) => [...prev, { url: '', label: '' }])}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded bg-sky-500/20 hover:bg-sky-500/30 border border-sky-500/35 text-[11px] text-sky-200 font-medium cursor-pointer shrink-0"
                      >
                        <Plus className="w-3 h-3" />
                        Add Link
                      </button>
                    </div>
                    <div className="space-y-1.5">
                      {editLinks.map((row, idx) => (
                        <div key={idx} className="flex items-center gap-2 flex-wrap">
                          <input
                            type="url"
                            value={row.url}
                            onChange={(e) => {
                              const val = e.target.value;
                              setEditLinks((prev) =>
                                prev.map((r, i) => (i === idx ? { ...r, url: val } : r))
                              );
                            }}
                            placeholder="https://wicked.cc/author/... or https://www.patreon.com/.../posts"
                            className="flex-1 min-w-[260px] px-2.5 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                          />
                          <input
                            type="text"
                            value={row.label}
                            onChange={(e) => {
                              const val = e.target.value;
                              setEditLinks((prev) =>
                                prev.map((r, i) => (i === idx ? { ...r, label: val } : r))
                              );
                            }}
                            placeholder="Optional label (e.g. Main Site)"
                            className="w-48 px-2.5 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setEditLinks((prev) =>
                                prev.length <= 1
                                  ? [{ url: '', label: '' }]
                                  : prev.filter((_, i) => i !== idx)
                              )
                            }
                            className="p-1.5 rounded-md bg-slate-800 hover:bg-rose-950 text-slate-400 hover:text-rose-300 cursor-pointer"
                            title="Remove link"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                    <div className="flex items-center gap-2 flex-wrap pt-1">
                      <input
                        type="text"
                        value={editNotes}
                        onChange={(e) => setEditNotes(e.target.value)}
                        placeholder="Optional creator note (e.g. prefer HD versions)"
                        className="flex-1 min-w-[220px] px-2.5 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void handleSave(c.authorName)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-semibold cursor-pointer"
                      >
                        <Check className="w-3.5 h-3.5" />
                        Save Links
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingKey(null)}
                        className="p-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                )}

                {/* Rename / Merge Author Bar */}
                {isMerging && (
                  <div className="px-4 py-3 border-t border-slate-800 bg-violet-950/30 space-y-2">
                    <div className="text-[11px] text-violet-200">
                      Rename <strong>{c.authorName}</strong> or pick an existing creator to merge
                      all mods, saved catalogs, and CurseForge IDs into one unified card:
                    </div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <input
                        type="text"
                        value={mergeTargetName}
                        onChange={(e) => setMergeTargetName(e.target.value)}
                        placeholder="Target author display name..."
                        className="flex-1 min-w-[200px] px-2.5 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-xs text-slate-100 focus:border-violet-500 focus:outline-none"
                      />
                      <select
                        value=""
                        onChange={(e) => {
                          if (e.target.value) setMergeTargetName(e.target.value);
                        }}
                        className="px-2.5 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-xs text-slate-300 max-w-[220px]"
                      >
                        <option value="">Merge into existing creator...</option>
                        {creators
                          .filter((other) => other.authorKey !== c.authorKey)
                          .map((other) => (
                            <option key={other.authorKey} value={other.authorName}>
                              {other.authorName} ({other.mods.length} mod
                              {other.mods.length === 1 ? '' : 's'})
                            </option>
                          ))}
                      </select>
                      <button
                        type="button"
                        disabled={mergingBusy || !mergeTargetName.trim()}
                        onClick={() => void handleConfirmMerge(c.authorName)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-violet-500 hover:bg-violet-400 disabled:opacity-40 text-slate-950 text-xs font-semibold cursor-pointer"
                      >
                        <Check className="w-3.5 h-3.5" />
                        {mergingBusy ? 'Merging...' : 'Apply'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setMergingKey(null)}
                        className="p-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                )}

                {isExpanded && (
                  <div className="px-4 py-3 border-t border-slate-800 bg-slate-950/40 space-y-3">
                    {c.mods.length > 0 && (
                      <div className="space-y-1.5">
                        <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                          Tracked Mods in Your Vault ({c.mods.length})
                        </div>
                        <div className="divide-y divide-slate-800/70 rounded-lg border border-slate-800 bg-slate-900/50 max-h-64 overflow-y-auto">
                          {c.mods.map((m) => (
                            <div
                              key={m.id}
                              className="px-3 py-2 flex items-center justify-between gap-2 text-xs"
                            >
                              <div className="min-w-0">
                                <div className="font-medium text-slate-200 truncate">{m.name}</div>
                                <div className="text-[11px] text-slate-500 truncate">
                                  Mods/{m.installRelDir || '(root)'} • {m.filesCount} file(s)
                                  {m.installedVersion ? ` • v${m.installedVersion}` : ''}
                                </div>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => onCheckMod(m.id)}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-300 cursor-pointer"
                                >
                                  <RefreshCw className="w-3 h-3" />
                                  Check
                                </button>
                                {m.sourceUrl && (
                                  <button
                                    type="button"
                                    onClick={() => onOpenModInBrowser(m)}
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/30 text-[11px] text-sky-200 cursor-pointer"
                                  >
                                    <ExternalLink className="w-3 h-3" />
                                    Open
                                  </button>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {cfResult && (
                      <div className="space-y-2">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div className="text-[11px] font-semibold uppercase tracking-wider text-amber-300">
                            CurseForge Official Releases ({cfResult.items.length}
                            {cfResult.totalCount > cfResult.items.length
                              ? ` of ${cfResult.totalCount}`
                              : ''}
                            {cfResult.matchedAuthorName ? ` • @${cfResult.matchedAuthorName}` : ''})
                          </div>
                          {cfResult.items.length > 0 && (
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <input
                                type="text"
                                value={cfSearchByKey[c.authorKey] ?? ''}
                                onChange={(e) =>
                                  setCfSearchByKey((prev) => ({
                                    ...prev,
                                    [c.authorKey]: e.target.value,
                                  }))
                                }
                                placeholder="Filter CF releases..."
                                className="px-2 py-0.5 rounded bg-slate-950 border border-slate-700 text-[11px] text-slate-200 w-40"
                              />
                              {(['all', 'missing', 'in_vault'] as const).map((mode) => (
                                <button
                                  key={mode}
                                  type="button"
                                  onClick={() =>
                                    setCfFilterByKey((prev) => ({
                                      ...prev,
                                      [c.authorKey]: mode,
                                    }))
                                  }
                                  className={`px-2 py-0.5 rounded-full text-[10px] border cursor-pointer ${
                                    cfFilter === mode
                                      ? 'bg-amber-500/25 border-amber-400/50 text-amber-100 font-semibold'
                                      : 'bg-slate-900 border-slate-700 text-slate-400'
                                  }`}
                                >
                                  {mode === 'all'
                                    ? 'All'
                                    : mode === 'missing'
                                      ? 'Missing Only'
                                      : 'In Vault'}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>

                        {cfResult.items.length === 0 ? (
                          <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-3 text-xs text-slate-400">
                            No official CurseForge projects found under author{' '}
                            <strong className="text-slate-200">{c.authorName}</strong>. If this
                            creator uses a different CurseForge username (e.g.{' '}
                            <code>deaderpool_mccc</code>), use <strong>Rename / Merge</strong> to
                            link them together.
                          </div>
                        ) : (
                          <div className="divide-y divide-slate-800/70 rounded-lg border border-amber-500/25 bg-slate-900/60 max-h-80 overflow-y-auto">
                            {filteredCfItems.map((item) => {
                              const already = c.mods.some(
                                (m) =>
                                  m.sourceExternalId === String(item.cfModId) ||
                                  m.name.toLowerCase() === item.name.toLowerCase()
                              );
                              return (
                                <div
                                  key={item.cfModId}
                                  className="px-3 py-2 flex items-center justify-between gap-2 text-xs"
                                >
                                  <div className="min-w-0">
                                    <div className="font-medium text-slate-200 truncate">
                                      {item.name}
                                    </div>
                                    <div className="text-[11px] text-slate-400">
                                      by {item.author}
                                      {item.latestVersion ? ` • ${item.latestVersion}` : ''}
                                    </div>
                                  </div>
                                  <div className="flex items-center gap-2 shrink-0">
                                    {already ? (
                                      <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-[10px] text-emerald-300 font-medium">
                                        In Vault
                                      </span>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() => onOpenUrlInBrowser(item.websiteUrl)}
                                        className="px-2 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-[11px] text-amber-200 font-medium cursor-pointer"
                                      >
                                        Open in Browser
                                      </button>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
