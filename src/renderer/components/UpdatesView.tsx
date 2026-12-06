import React, { useMemo, useState } from 'react';
import {
  RefreshCw,
  Globe,
  Upload,
  Plus,
  Power,
  PowerOff,
  Unlink,
  Pencil,
  History,
  RotateCcw,
  CheckCircle2,
  AlertCircle,
  Sparkles,
  FolderGit2,
  FileStack,
  Download,
  Search,
  ArrowUp,
  ArrowDown,
  Zap,
  ShieldAlert,
  CheckSquare,
  Square,
  AlertTriangle,
  ListChecks,
  Lock,
  BellOff,
  BellRing,
  FolderInput,
  Share2,
  Database,
} from 'lucide-react';
import type { SourceSite, TrackedModRecord, UpdateHistoryRecord } from '../../shared/types';
import { parseFlexibleDateToMs } from '../../shared/normalize';

function formatShortDate(ms: number | null | undefined): string | null {
  if (!ms || !Number.isFinite(ms)) return null;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

type UpdatesSortKey =
  | 'status'
  | 'name'
  | 'author'
  | 'site'
  | 'folder'
  | 'files'
  | 'checked'
  | 'disabled';

type UpdatesFilterChip = 'all' | 'updates' | 'missing' | 'paywalled' | SourceSite;

interface UpdatesViewProps {
  trackedMods: TrackedModRecord[];
  history: UpdateHistoryRecord[];
  checkingIds: Set<number>;
  downloadingIds: Set<number>;
  checkingAll: boolean;
  testingCfKey: boolean;
  hasCurseForgeApiKey: boolean;
  onCheckOne: (id: number) => void;
  onCheckAll: () => void;
  onTestCurseForgeKey: () => void;
  onDirectUpdateCurseForge: (mod: TrackedModRecord) => void;
  onOpenInBrowser: (mod: TrackedModRecord) => void;
  onStartBrowserQueue: (mods: TrackedModRecord[]) => void;
  onUpdateFromArchive: (mod: TrackedModRecord) => void;
  onReinstallFromArchive: (mod: TrackedModRecord) => void;
  onMoveModFolder: (mod: TrackedModRecord) => void;
  onToggleModDisabled: (mod: TrackedModRecord) => void;
  onMarkUpToDate: (mods: TrackedModRecord[]) => void;
  onSetIgnorePaywalled: (mods: TrackedModRecord[], ignore: boolean) => void;
  onEditMod: (mod: TrackedModRecord) => void;
  onDeleteMod: (mod: TrackedModRecord) => void;
  onBulkDeleteMods: (ids: number[]) => void;
  onTrackNew: () => void;
  onMatchCurseForge: () => void;
  onMatchCommunityDb?: () => Promise<void>;
  onRollback: (historyId: number) => void;
  onOpenShareExport?: () => void;
}

const SITE_LABELS: Record<TrackedModRecord['sourceSite'], { label: string; cls: string }> = {
  wickedcc: {
    label: 'wicked.cc',
    cls: 'bg-pink-500/15 text-pink-300 border-pink-500/30',
  },
  loverslab: {
    label: 'LoversLab',
    cls: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  },
  curseforge: {
    label: 'CurseForge',
    cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  },
  patreon: {
    label: 'Patreon',
    cls: 'bg-orange-500/15 text-orange-300 border-orange-500/30',
  },
  modthesims: {
    label: 'Mod The Sims',
    cls: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  },
  simfileshare: {
    label: 'Sim File Share',
    cls: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
  },
  mediafire: {
    label: 'MediaFire',
    cls: 'bg-blue-500/15 text-blue-300 border-blue-500/30',
  },
  tsr: {
    label: 'The Sims Resource',
    cls: 'bg-teal-500/15 text-teal-300 border-teal-500/30',
  },
  generic: {
    label: 'Custom URL',
    cls: 'bg-slate-800 text-slate-300 border-slate-700',
  },
};

const STATUS_PRIORITY: Record<TrackedModRecord['updateStatus'], number> = {
  update_available: 0,
  needs_browser_check: 1,
  error: 2,
  unknown: 3,
  up_to_date: 4,
};

const DEFAULT_UPDATES_SORT_DIR: Record<UpdatesSortKey, 'asc' | 'desc'> = {
  status: 'asc',
  name: 'asc',
  author: 'asc',
  site: 'asc',
  folder: 'asc',
  files: 'desc',
  checked: 'desc',
  disabled: 'desc',
};

export const UpdatesView: React.FC<UpdatesViewProps> = ({
  trackedMods,
  history,
  checkingIds,
  downloadingIds,
  checkingAll,
  testingCfKey,
  hasCurseForgeApiKey,
  onCheckOne,
  onCheckAll,
  onTestCurseForgeKey,
  onDirectUpdateCurseForge,
  onOpenInBrowser,
  onStartBrowserQueue,
  onUpdateFromArchive,
  onReinstallFromArchive,
  onMoveModFolder,
  onToggleModDisabled,
  onMarkUpToDate,
  onSetIgnorePaywalled,
  onEditMod,
  onDeleteMod,
  onBulkDeleteMods,
  onTrackNew,
  onMatchCurseForge,
  onMatchCommunityDb,
  onRollback,
  onOpenShareExport,
}) => {
  const [showHistory, setShowHistory] = useState(false);
  const [search, setSearch] = useState('');
  const [filterChip, setFilterChip] = useState<UpdatesFilterChip>('all');
  const [sortBy, setSortBy] = useState<UpdatesSortKey>('status');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());

  const isIgnoredLocked = (m: TrackedModRecord) => Boolean(m.isPaywalled && m.ignoreWhilePaywalled);

  const counts = useMemo(() => {
    let updates = 0;
    let missing = 0;
    let paywalled = 0;
    let paywalledUnignored = 0;
    let paywalledIgnored = 0;
    let curseforge = 0;
    let cfDirectAllowed = 0;
    let cfOptOut = 0;
    let cfUnknown = 0;
    let loverslab = 0;
    let wickedcc = 0;
    let patreon = 0;
    let modthesims = 0;
    let simfileshare = 0;
    let mediafire = 0;
    let tsr = 0;
    let generic = 0;
    for (const m of trackedMods) {
      if (m.updateStatus === 'update_available' && !isIgnoredLocked(m)) updates += 1;
      if (m.filesCount === 0) missing += 1;
      if (m.isPaywalled) {
        paywalled += 1;
        if (m.ignoreWhilePaywalled) paywalledIgnored += 1;
        else paywalledUnignored += 1;
      }
      if (m.sourceSite === 'curseforge') {
        curseforge += 1;
        if (m.directDownloadStatus === 'allowed') cfDirectAllowed += 1;
        else if (m.directDownloadStatus === 'opt_out') cfOptOut += 1;
        else cfUnknown += 1;
      } else if (m.sourceSite === 'loverslab') loverslab += 1;
      else if (m.sourceSite === 'wickedcc') wickedcc += 1;
      else if (m.sourceSite === 'patreon') patreon += 1;
      else if (m.sourceSite === 'modthesims') modthesims += 1;
      else if (m.sourceSite === 'simfileshare') simfileshare += 1;
      else if (m.sourceSite === 'mediafire') mediafire += 1;
      else if (m.sourceSite === 'tsr') tsr += 1;
      else generic += 1;
    }
    return {
      updates,
      missing,
      paywalled,
      paywalledUnignored,
      paywalledIgnored,
      curseforge,
      cfDirectAllowed,
      cfOptOut,
      cfUnknown,
      loverslab,
      wickedcc,
      patreon,
      modthesims,
      simfileshare,
      mediafire,
      tsr,
      generic,
    };
  }, [trackedMods]);

  const sortedFilteredMods = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = trackedMods.filter((m) => {
      if (filterChip === 'updates' && (m.updateStatus !== 'update_available' || isIgnoredLocked(m))) {
        return false;
      }
      if (filterChip === 'missing' && m.filesCount !== 0) return false;
      if (filterChip === 'paywalled' && !m.isPaywalled) return false;
      if (
        filterChip !== 'all' &&
        filterChip !== 'updates' &&
        filterChip !== 'missing' &&
        filterChip !== 'paywalled' &&
        m.sourceSite !== filterChip
      ) {
        return false;
      }
      if (q) {
        if (
          !m.name.toLowerCase().includes(q) &&
          !m.author.toLowerCase().includes(q) &&
          !m.installRelDir.toLowerCase().includes(q) &&
          !m.sourceSite.toLowerCase().includes(q)
        ) {
          return false;
        }
      }
      return true;
    });

    const mult = sortDir === 'asc' ? 1 : -1;
    const byName = (a: TrackedModRecord, b: TrackedModRecord) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    const effectivePriority = (m: TrackedModRecord) =>
      isIgnoredLocked(m) ? 5 : (STATUS_PRIORITY[m.updateStatus] ?? 9);

    list.sort((a, b) => {
      let cmp = 0;
      if (sortBy === 'status') {
        cmp = effectivePriority(a) - effectivePriority(b);
      } else if (sortBy === 'author') {
        cmp = (a.author || '').localeCompare(b.author || '', undefined, { sensitivity: 'base' });
      } else if (sortBy === 'site') {
        cmp = a.sourceSite.localeCompare(b.sourceSite);
      } else if (sortBy === 'folder') {
        cmp = a.installRelDir.localeCompare(b.installRelDir, undefined, { sensitivity: 'base' });
      } else if (sortBy === 'files') {
        cmp = a.filesCount - b.filesCount;
      } else if (sortBy === 'checked') {
        const ta = a.remoteUpdatedAt || a.lastCheckedAt ? Date.parse(a.remoteUpdatedAt || a.lastCheckedAt || '') : 0;
        const tb = b.remoteUpdatedAt || b.lastCheckedAt ? Date.parse(b.remoteUpdatedAt || b.lastCheckedAt || '') : 0;
        cmp = ta - tb;
      } else if (sortBy === 'disabled') {
        cmp = Number(a.disabledFilesCount > 0 || a.isDisabled) - Number(b.disabledFilesCount > 0 || b.isDisabled);
      } else {
        cmp = byName(a, b);
      }
      return cmp !== 0 ? cmp * mult : byName(a, b);
    });

    return list;
  }, [trackedMods, search, filterChip, sortBy, sortDir]);

  const selectedMods = useMemo(
    () => sortedFilteredMods.filter((m) => selectedIds.has(m.id)),
    [sortedFilteredMods, selectedIds]
  );

  const browserQueueCandidates = useMemo(
    () =>
      trackedMods.filter((m) => {
        if (!m.sourceUrl.trim() || m.filesCount === 0) return false;
        if (isIgnoredLocked(m)) return false;
        if (m.updateStatus === 'needs_browser_check') return true;
        if (
          m.updateStatus === 'update_available' &&
          (m.sourceSite !== 'curseforge' || m.directDownloadStatus !== 'allowed')
        ) {
          return true;
        }
        if (
          m.updateStatus === 'unknown' &&
          (m.sourceSite === 'patreon' ||
            m.sourceSite === 'loverslab' ||
            m.sourceSite === 'wickedcc')
        ) {
          return true;
        }
        return false;
      }),
    [trackedMods]
  );

  const toggleSelect = (id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAllShown = () => {
    if (selectedMods.length === sortedFilteredMods.length && sortedFilteredMods.length > 0) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(sortedFilteredMods.map((m) => m.id)));
    }
  };

  return (
    <div className="flex-1 flex flex-col h-screen overflow-hidden">
      <header className="px-5 py-3.5 border-b border-slate-800 bg-slate-900/50 space-y-3 shrink-0">
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div>
            <h1 className="text-base font-semibold text-slate-100">Tracked Mods &amp; Updates</h1>
            <p className="text-xs text-slate-400">
              Updates automatically keep your <code className="text-violet-300">*OFF</code> disabled
              files disabled and create a 1-click rollback snapshot.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            <button
              type="button"
              onClick={() => setShowHistory((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition-colors ${
                showHistory
                  ? 'bg-slate-800 border-emerald-500/40 text-emerald-300'
                  : 'bg-slate-900 border-slate-700 text-slate-300 hover:bg-slate-800'
              }`}
            >
              <History className="w-3.5 h-3.5" />
              History ({history.length})
            </button>
            {onMatchCommunityDb && (
              <button
                type="button"
                onClick={() => void onMatchCommunityDb()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-violet-500/15 hover:bg-violet-500/25 border border-violet-500/40 text-violet-200 font-medium text-xs cursor-pointer"
                title="Auto-match popular non-CurseForge mods (MCCC, XML Injector, Lot 51 Core, UI Cheats, TwistedMexi, WickedWhims, etc.) using the open Community Database"
              >
                <Database className="w-3.5 h-3.5 text-violet-400" />
                Community Match
              </button>
            )}
            <button
              type="button"
              onClick={onMatchCurseForge}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-200 font-medium text-xs cursor-pointer"
              title="Scan installed files with MurmurHash2 to automatically match & track CurseForge mods"
            >
              <Sparkles className="w-3.5 h-3.5 text-amber-400" />
              Match CurseForge
            </button>
            <button
              type="button"
              onClick={onCheckAll}
              disabled={checkingAll || trackedMods.length === 0}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 border border-slate-700 text-slate-100 text-xs font-medium cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${checkingAll ? 'animate-spin text-emerald-400' : ''}`} />
              Check All
            </button>
            {browserQueueCandidates.length > 0 && (
              <button
                type="button"
                onClick={() => onStartBrowserQueue(browserQueueCandidates)}
                title="Step sequentially through Patreon, LoversLab, wicked.cc, and Browser-Only CurseForge mods inside the In-App Browser"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/40 text-sky-200 font-medium text-xs cursor-pointer"
              >
                <ListChecks className="w-3.5 h-3.5 text-sky-400" />
                Browser Queue ({browserQueueCandidates.length})
              </button>
            )}
            {onOpenShareExport && (
              <button
                type="button"
                onClick={onOpenShareExport}
                title="Export shareable mod list (.pvlist.json / Markdown / HTML) or import a friend's list"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 text-xs font-medium cursor-pointer"
              >
                <Share2 className="w-3.5 h-3.5 text-violet-400" />
                Share / Import
              </button>
            )}
            <button
              type="button"
              onClick={onTrackNew}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Track Mod
            </button>
          </div>
        </div>

        {/* Search, Sort & Quick Filter Bar */}
        {trackedMods.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center gap-2 flex-wrap">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter tracked mods by name, author, or folder..."
                  className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 focus:border-emerald-500/60 focus:outline-none text-xs text-slate-100 placeholder:text-slate-500"
                />
              </div>

              <div className="flex items-center gap-1">
                <select
                  value={sortBy}
                  onChange={(e) => {
                    const next = e.target.value as UpdatesSortKey;
                    setSortBy(next);
                    setSortDir(DEFAULT_UPDATES_SORT_DIR[next]);
                  }}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-300 focus:outline-none"
                >
                  <option value="status">Sort: Updates Available First</option>
                  <option value="name">Sort: Mod Name</option>
                  <option value="author">Sort: Author</option>
                  <option value="site">Sort: Source Site</option>
                  <option value="folder">Sort: Folder</option>
                  <option value="files">Sort: File Count</option>
                  <option value="checked">Sort: Last Updated</option>
                  <option value="disabled">Sort: Has *OFF Files</option>
                </select>
                <button
                  type="button"
                  onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
                  title={
                    sortDir === 'asc'
                      ? 'Ascending (click to reverse)'
                      : 'Descending (click to reverse)'
                  }
                  className="p-1.5 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-800 text-slate-300 cursor-pointer"
                >
                  {sortDir === 'asc' ? (
                    <ArrowUp className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <ArrowDown className="w-3.5 h-3.5 text-emerald-400" />
                  )}
                </button>
              </div>
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              <FilterPill
                active={filterChip === 'all'}
                label="All"
                count={trackedMods.length}
                onClick={() => setFilterChip('all')}
              />
              {counts.updates > 0 && (
                <FilterPill
                  active={filterChip === 'updates'}
                  label="Updates Available"
                  count={counts.updates}
                  tone="emerald"
                  onClick={() => setFilterChip(filterChip === 'updates' ? 'all' : 'updates')}
                />
              )}
              {counts.missing > 0 && (
                <FilterPill
                  active={filterChip === 'missing'}
                  label="Missing Files (0)"
                  count={counts.missing}
                  tone="amber"
                  onClick={() => setFilterChip(filterChip === 'missing' ? 'all' : 'missing')}
                />
              )}
              {counts.paywalled > 0 && (
                <FilterPill
                  active={filterChip === 'paywalled'}
                  label={
                    counts.paywalledIgnored > 0
                      ? `Sub Required (${counts.paywalledIgnored} ignored)`
                      : 'Sub Required'
                  }
                  count={counts.paywalled}
                  tone="amber"
                  onClick={() => setFilterChip(filterChip === 'paywalled' ? 'all' : 'paywalled')}
                />
              )}
              {counts.curseforge > 0 && (
                <FilterPill
                  active={filterChip === 'curseforge'}
                  label="CurseForge"
                  count={counts.curseforge}
                  tone="amber"
                  onClick={() =>
                    setFilterChip(filterChip === 'curseforge' ? 'all' : 'curseforge')
                  }
                />
              )}
              {counts.loverslab > 0 && (
                <FilterPill
                  active={filterChip === 'loverslab'}
                  label="LoversLab"
                  count={counts.loverslab}
                  tone="rose"
                  onClick={() =>
                    setFilterChip(filterChip === 'loverslab' ? 'all' : 'loverslab')
                  }
                />
              )}
              {counts.wickedcc > 0 && (
                <FilterPill
                  active={filterChip === 'wickedcc'}
                  label="wicked.cc"
                  count={counts.wickedcc}
                  tone="pink"
                  onClick={() => setFilterChip(filterChip === 'wickedcc' ? 'all' : 'wickedcc')}
                />
              )}
              {counts.patreon > 0 && (
                <FilterPill
                  active={filterChip === 'patreon'}
                  label="Patreon"
                  count={counts.patreon}
                  tone="amber"
                  onClick={() => setFilterChip(filterChip === 'patreon' ? 'all' : 'patreon')}
                />
              )}
              {counts.modthesims > 0 && (
                <FilterPill
                  active={filterChip === 'modthesims'}
                  label="Mod The Sims"
                  count={counts.modthesims}
                  tone="sky"
                  onClick={() =>
                    setFilterChip(filterChip === 'modthesims' ? 'all' : 'modthesims')
                  }
                />
              )}
              {counts.simfileshare > 0 && (
                <FilterPill
                  active={filterChip === 'simfileshare'}
                  label="Sim File Share"
                  count={counts.simfileshare}
                  tone="sky"
                  onClick={() =>
                    setFilterChip(filterChip === 'simfileshare' ? 'all' : 'simfileshare')
                  }
                />
              )}
              {counts.mediafire > 0 && (
                <FilterPill
                  active={filterChip === 'mediafire'}
                  label="MediaFire"
                  count={counts.mediafire}
                  tone="sky"
                  onClick={() =>
                    setFilterChip(filterChip === 'mediafire' ? 'all' : 'mediafire')
                  }
                />
              )}
              {counts.tsr > 0 && (
                <FilterPill
                  active={filterChip === 'tsr'}
                  label="The Sims Resource"
                  count={counts.tsr}
                  tone="emerald"
                  onClick={() => setFilterChip(filterChip === 'tsr' ? 'all' : 'tsr')}
                />
              )}
              {counts.generic > 0 && (
                <FilterPill
                  active={filterChip === 'generic'}
                  label="Custom URL"
                  count={counts.generic}
                  onClick={() => setFilterChip(filterChip === 'generic' ? 'all' : 'generic')}
                />
              )}

              {counts.paywalledUnignored > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const lockedMods = trackedMods.filter(
                      (m) => m.isPaywalled && !m.ignoreWhilePaywalled
                    );
                    onSetIgnorePaywalled(lockedMods, true);
                  }}
                  title="Ignore all locked Patreon posts until subscribed or unlocked (background checks still run automatically)"
                  className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border border-amber-500/35 bg-amber-500/10 hover:bg-amber-500/20 text-[11px] text-amber-200 font-medium cursor-pointer"
                >
                  <BellOff className="w-3 h-3" />
                  Ignore All Locked ({counts.paywalledUnignored})
                </button>
              )}

              {counts.missing > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const orphanIds = trackedMods
                      .filter((m) => m.filesCount === 0)
                      .map((m) => m.id);
                    onBulkDeleteMods(orphanIds);
                    setSelectedIds(new Set());
                    if (filterChip === 'missing') setFilterChip('all');
                  }}
                  title="Remove all tracked matches whose files are no longer in Mods/ (files on disk are untouched)"
                  className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/20 text-[11px] text-rose-200 font-medium cursor-pointer"
                >
                  <Unlink className="w-3 h-3" />
                  Clean Up {counts.missing} Missing
                </button>
              )}

              {sortedFilteredMods.length > 0 && (
                <button
                  type="button"
                  onClick={toggleSelectAllShown}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-slate-700 bg-slate-900 hover:bg-slate-800 text-[11px] text-slate-300 cursor-pointer"
                  title="Select or deselect all currently shown tracked mods for bulk actions"
                >
                  {selectedMods.length === sortedFilteredMods.length && sortedFilteredMods.length > 0 ? (
                    <CheckSquare className="w-3 h-3 text-emerald-400" />
                  ) : (
                    <Square className="w-3 h-3" />
                  )}
                  Select Shown ({sortedFilteredMods.length})
                </button>
              )}

              {hasCurseForgeApiKey && counts.curseforge > 0 && (
                <button
                  type="button"
                  disabled={testingCfKey}
                  onClick={onTestCurseForgeKey}
                  title="Verify your CurseForge API key and check which tracked CurseForge mods allow 1-click Direct API downloads vs. creator opt-out"
                  className="ml-auto inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border border-amber-500/35 bg-amber-500/10 hover:bg-amber-500/20 disabled:opacity-50 text-[11px] text-amber-200 font-medium cursor-pointer"
                >
                  <RefreshCw className={`w-3 h-3 ${testingCfKey ? 'animate-spin' : ''}`} />
                  {testingCfKey
                    ? 'Checking CF API...'
                    : counts.cfUnknown > 0
                      ? 'Check CF API & Direct Permissions'
                      : `CF API: ${counts.cfDirectAllowed} Direct · ${counts.cfOptOut} Browser-Only`}
                </button>
              )}
            </div>

            {/* Bulk Selection Bar */}
            {selectedMods.length > 0 && (
              <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs flex-wrap">
                <span className="text-emerald-200 font-medium">
                  {selectedMods.length} tracked mod{selectedMods.length === 1 ? '' : 's'} selected
                </span>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {selectedMods.some((m) => m.sourceUrl.trim()) && (
                    <button
                      type="button"
                      onClick={() => {
                        onStartBrowserQueue(selectedMods.filter((m) => m.sourceUrl.trim()));
                        setSelectedIds(new Set());
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-sky-500/20 hover:bg-sky-500/30 text-sky-200 cursor-pointer"
                      title="Open selected mods one-by-one in the In-App Browser Update Queue"
                    >
                      <ListChecks className="w-3 h-3" /> Queue in Browser (
                      {selectedMods.filter((m) => m.sourceUrl.trim()).length})
                    </button>
                  )}
                  {selectedMods.some((m) => (m.isPaywalled || m.sourceSite === 'patreon') && !m.ignoreWhilePaywalled) && (
                    <button
                      type="button"
                      onClick={() => {
                        onSetIgnorePaywalled(
                          selectedMods.filter(
                            (m) => (m.isPaywalled || m.sourceSite === 'patreon') && !m.ignoreWhilePaywalled
                          ),
                          true
                        );
                        setSelectedIds(new Set());
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 cursor-pointer"
                      title="Hide selected Patreon mods from Updates Available & Browser Queue until subscribed or unlocked"
                    >
                      <BellOff className="w-3 h-3" /> Ignore Until Subscribed
                    </button>
                  )}
                  {selectedMods.some((m) => m.ignoreWhilePaywalled) && (
                    <button
                      type="button"
                      onClick={() => {
                        onSetIgnorePaywalled(
                          selectedMods.filter((m) => m.ignoreWhilePaywalled),
                          false
                        );
                        setSelectedIds(new Set());
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                      title="Stop ignoring selected locked Patreon mods"
                    >
                      <BellRing className="w-3 h-3" /> Un-ignore
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      onMarkUpToDate(selectedMods);
                      setSelectedIds(new Set());
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 cursor-pointer"
                    title="Mark selected mods as already up to date (useful if updated manually from Patreon)"
                  >
                    <CheckCircle2 className="w-3 h-3" /> Mark Up to Date
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onBulkDeleteMods(selectedMods.map((m) => m.id));
                      setSelectedIds(new Set());
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 cursor-pointer"
                    title="Remove selected matches & stop tracking (files on disk stay untouched)"
                  >
                    <Unlink className="w-3 h-3" /> Remove Matches ({selectedMods.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedIds(new Set())}
                    className="px-2 py-1 text-slate-400 hover:text-slate-200 cursor-pointer"
                  >
                    Clear
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </header>

      <div className="flex-1 overflow-y-auto p-5 space-y-5">
        {showHistory && (
          <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                <History className="w-4 h-4 text-emerald-400" />
                Update History &amp; Rollback
              </h2>
              <span className="text-xs text-slate-500">
                Restores previous files and exact *OFF states
              </span>
            </div>
            {history.length === 0 ? (
              <p className="text-xs text-slate-500">No updates applied yet.</p>
            ) : (
              <div className="space-y-2">
                {history.map((h) => (
                  <div
                    key={h.id}
                    className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-lg bg-slate-950/70 border border-slate-800 text-xs"
                  >
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-slate-100">{h.modName}</span>
                        <span className="text-slate-400 font-mono text-[11px]">
                          {h.fromVersion ?? 'new'} → {h.toVersion ?? 'latest'}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 flex items-center gap-2 flex-wrap">
                        <span>{new Date(h.appliedAt).toLocaleString()}</span>
                        <span>• {h.summary.replaced} replaced</span>
                        {h.summary.keptDisabled > 0 && (
                          <span className="text-violet-300 font-medium">
                            • {h.summary.keptDisabled} kept OFF
                          </span>
                        )}
                        {h.summary.added > 0 && <span>• {h.summary.added} added</span>}
                        {h.summary.removed > 0 && <span>• {h.summary.removed} removed</span>}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={!h.canRollback}
                      onClick={() => onRollback(h.id)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-amber-500/15 hover:bg-amber-500/25 disabled:opacity-40 border border-amber-500/30 text-amber-200 text-xs font-medium cursor-pointer shrink-0"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      Rollback
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {trackedMods.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-800 p-10 text-center space-y-3">
            <p className="text-sm text-slate-300 font-medium">No tracked mods yet</p>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              Auto-match your existing CurseForge mods in 1 click, or track subfolders &amp; files
              from <code>wicked.cc</code>, <code>LoversLab</code>, or any creator page.
            </p>
            <div className="flex items-center justify-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={onMatchCurseForge}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-200 font-semibold text-xs cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                Auto-Match CurseForge Mods
              </button>
              <button
                type="button"
                onClick={onTrackNew}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                Track Mod Manually
              </button>
            </div>
          </div>
        ) : sortedFilteredMods.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-800 p-10 text-center text-xs text-slate-400">
            No tracked mods match the current search/filter.
          </div>
        ) : (
          <div className="space-y-3">
            {sortedFilteredMods.map((mod) => {
              const siteInfo = SITE_LABELS[mod.sourceSite];
              const isChecking = checkingIds.has(mod.id);
              const isDownloading = downloadingIds.has(mod.id);
              const hasDisabledFiles = mod.disabledFilesCount > 0;
              const isCfOptOut =
                mod.sourceSite === 'curseforge' && mod.directDownloadStatus === 'opt_out';
              const canDirectCfDownload =
                mod.sourceSite === 'curseforge' && hasCurseForgeApiKey && !isCfOptOut;

              const isSelected = selectedIds.has(mod.id);
              const isMissingFiles = mod.filesCount === 0;
              const isSnoozed = isIgnoredLocked(mod);
              return (
                <div
                  key={mod.id}
                  className={`rounded-xl border p-4 transition-colors ${
                    isSelected
                      ? 'border-emerald-400/60 bg-emerald-500/5'
                      : isMissingFiles
                        ? 'border-amber-500/35 bg-amber-950/10'
                        : isSnoozed
                          ? 'border-slate-800/80 bg-slate-900/40 opacity-80'
                          : mod.updateStatus === 'update_available'
                            ? 'border-emerald-500/40 bg-slate-900/90'
                            : 'border-slate-800 bg-slate-900/60'
                  }`}
                >
                  <div className="flex items-start justify-between gap-4 flex-wrap">
                    <div className="flex items-start gap-2.5 min-w-0 flex-1">
                      <button
                        type="button"
                        onClick={() => toggleSelect(mod.id)}
                        className="mt-0.5 text-slate-400 hover:text-slate-200 cursor-pointer shrink-0"
                        title="Select for bulk actions"
                      >
                        {isSelected ? (
                          <CheckSquare className="w-4 h-4 text-emerald-400" />
                        ) : (
                          <Square className="w-4 h-4" />
                        )}
                      </button>
                      <div className="space-y-1.5 min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="text-sm font-semibold text-slate-100">{mod.name}</h3>
                        {mod.author && (
                          <span className="text-xs text-slate-400">by {mod.author}</span>
                        )}
                        <span
                          className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${siteInfo.cls}`}
                        >
                          {siteInfo.label}
                        </span>
                        {mod.sourceFilePattern && (
                          <span
                            title={`Tracks the specific download matching "${mod.sourceFilePattern}" on this multi-file page`}
                            className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-sky-500/10 text-sky-300 border border-sky-500/30"
                          >
                            File: {mod.sourceFilePattern}
                          </span>
                        )}
                        {mod.sourceSite === 'curseforge' &&
                          mod.directDownloadStatus === 'allowed' && (
                            <span
                              title="Creator allows 3rd-party CurseForge API downloads — Direct Update works in 1 click"
                              className="inline-flex items-center gap-1 text-[10px] font-medium px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-300 border border-emerald-500/30"
                            >
                              <Zap className="w-2.5 h-2.5" /> Direct API
                            </span>
                          )}
                        {isCfOptOut && (
                          <span
                            title="Creator disabled 3rd-party API downloads on CurseForge (allowModDistribution: false). Use Open in Browser — Plumbob Vault will still intercept the download automatically."
                            className="inline-flex items-center gap-1 text-[10px] font-medium px-2 py-0.5 rounded-full bg-slate-800/90 text-amber-300/90 border border-amber-500/30"
                          >
                            <ShieldAlert className="w-2.5 h-2.5" /> Browser Only (Creator Opt-Out)
                          </span>
                        )}
                        {isMissingFiles && (
                          <span
                            title="The files originally linked to this match were removed or replaced on disk. Remove this stale match or click Fix Match to link the new files."
                            className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/40"
                          >
                            <AlertTriangle className="w-2.5 h-2.5" /> Missing Files (0)
                          </span>
                        )}
                        <span
                          title={
                            mod.ownershipMode === 'manifest'
                              ? 'Manifest mode: only updates files owned by this mod inside a shared author folder'
                              : 'Folder mode: owns all files inside its install subfolder'
                          }
                          className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700"
                        >
                          {mod.ownershipMode === 'manifest' ? (
                            <>
                              <FileStack className="w-3 h-3 text-sky-400" /> Shared Folder Manifest
                            </>
                          ) : (
                            <>
                              <FolderGit2 className="w-3 h-3 text-emerald-400" /> Dedicated Folder
                            </>
                          )}
                        </span>
                        {!isSnoozed && <StatusPill status={mod.updateStatus} />}
                        {mod.isPaywalled && (
                          <span
                            title="This Patreon post is locked behind a paid membership tier. Subscribe and sign in via the In-App Browser to download."
                            className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/40"
                          >
                            <Lock className="w-2.5 h-2.5" /> Subscription Required
                          </span>
                        )}
                        {isSnoozed && (
                          <span
                            title="Hidden from Updates Available & Browser Queue until subscribed or unlocked — update checks still run automatically"
                            className="inline-flex items-center gap-1 text-[10px] font-medium px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700"
                          >
                            <BellOff className="w-2.5 h-2.5 text-slate-400" /> Ignored Until Subscribed
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-4 text-xs text-slate-400 flex-wrap">
                        <span>
                          Folder:{' '}
                          <code className="text-slate-300">
                            Mods/{mod.installRelDir || '(root)'}
                          </code>
                        </span>
                        <span>
                          Installed:{' '}
                          <strong className="text-slate-200 font-mono">
                            {mod.installedVersion ?? 'unset'}
                          </strong>
                        </span>
                        {mod.remoteVersion && (
                          <span>
                            Latest:{' '}
                            <strong className="text-emerald-300 font-mono">
                              {mod.remoteVersion}
                            </strong>
                          </span>
                        )}
                        {(() => {
                          const localDateStr = formatShortDate(mod.localMtimeMs);
                          const remoteMs = parseFlexibleDateToMs(mod.remoteUpdatedAt);
                          const remoteDateStr = formatShortDate(remoteMs);
                          const remoteIsNewer = Boolean(
                            remoteMs && mod.localMtimeMs && remoteMs > mod.localMtimeMs + 24 * 3600 * 1000
                          );
                          return (
                            <>
                              {localDateStr && (
                                <span title="Newest modified date of this mod's files on disk">
                                  On disk:{' '}
                                  <strong className="text-slate-300 font-normal">
                                    {localDateStr}
                                  </strong>
                                </span>
                              )}
                              {remoteDateStr && (
                                <span title="Detected upload / update date on the mod website">
                                  Uploaded:{' '}
                                  <strong
                                    className={`font-normal ${
                                      remoteIsNewer ? 'text-emerald-300' : 'text-slate-300'
                                    }`}
                                  >
                                    {remoteDateStr}
                                  </strong>
                                </span>
                              )}
                            </>
                          );
                        })()}
                        <span>
                          Files: <strong className="text-slate-200">{mod.filesCount}</strong>
                          {hasDisabledFiles && (
                            <span className="ml-1.5 px-1.5 py-0.5 rounded bg-violet-500/20 text-violet-300 text-[11px] font-medium">
                              {mod.disabledFilesCount} OFF — preserved on update
                            </span>
                          )}
                        </span>
                      </div>

                      {mod.notes && <p className="text-[11px] text-slate-500">{mod.notes}</p>}

                      {mod.isPaywalled && !mod.lastError && (
                        <p className="text-[11px] text-amber-300/90 flex items-center gap-1">
                          {isSnoozed ? (
                            <>
                              <BellOff className="w-3 h-3 shrink-0 text-slate-400" />
                              <span className="text-slate-400">
                                Ignored while locked on Patreon — checks still run and will un-ignore automatically once subscribed or made public.
                              </span>
                            </>
                          ) : (
                            <>
                              <Lock className="w-3 h-3 shrink-0" />
                              Locked on Patreon — an active paid membership is required to access downloads for this post.
                            </>
                          )}
                        </p>
                      )}

                      {mod.lastError && (
                        <p className="text-[11px] text-amber-300/90 flex items-center gap-1">
                          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                          {mod.lastError}
                        </p>
                      )}
                      </div>
                    </div>

                    {/* Actions */}
                    <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                      {canDirectCfDownload && (
                        <button
                          type="button"
                          disabled={isDownloading}
                          onClick={() => onDirectUpdateCurseForge(mod)}
                          title="Download the latest file directly via CurseForge API and open Update Preview (falls back to In-App Browser if creator opted out)"
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold text-xs cursor-pointer disabled:opacity-50 ${
                            mod.updateStatus === 'update_available'
                              ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
                              : 'bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-200'
                          }`}
                        >
                          {isDownloading ? (
                            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Download className="w-3.5 h-3.5" />
                          )}
                          {isDownloading
                            ? 'Downloading...'
                            : mod.updateStatus === 'update_available'
                              ? 'Direct Update'
                              : 'Download Latest'}
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => onOpenInBrowser(mod)}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs cursor-pointer ${
                          canDirectCfDownload && mod.updateStatus === 'update_available'
                            ? 'bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-medium'
                            : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold'
                        }`}
                      >
                        <Globe className="w-3.5 h-3.5" />
                        Open in Browser
                      </button>

                      <button
                        type="button"
                        onClick={() => onUpdateFromArchive(mod)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-medium cursor-pointer"
                        title="Apply an update from a local .zip / .rar / .7z / .package file"
                      >
                        <Upload className="w-3.5 h-3.5" />
                        Update File...
                      </button>

                      {mod.lastArchiveExists && mod.lastArchivePath && (
                        <button
                          type="button"
                          onClick={() => onReinstallFromArchive(mod)}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/35 text-sky-200 text-xs font-medium cursor-pointer"
                          title="Re-open Update Preview from the last installed archive on disk (no re-download needed)"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          Reinstall
                        </button>
                      )}

                      {mod.filesCount > 0 && (
                        <button
                          type="button"
                          onClick={() => onMoveModFolder(mod)}
                          className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 hover:text-sky-300 cursor-pointer"
                          title="Relocate this mod's files/folder inside Mods/ (preserves nested subfolders & *OFF states)"
                        >
                          <FolderInput className="w-3.5 h-3.5" />
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => onCheckOne(mod.id)}
                        disabled={isChecking}
                        className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 cursor-pointer"
                        title="Run background update check"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${isChecking ? 'animate-spin text-emerald-400' : ''}`} />
                      </button>

                      {(mod.isPaywalled || mod.ignoreWhilePaywalled) && (
                        <button
                          type="button"
                          onClick={() => onSetIgnorePaywalled([mod], !mod.ignoreWhilePaywalled)}
                          className={`p-1.5 rounded-lg border cursor-pointer ${
                            mod.ignoreWhilePaywalled
                              ? 'bg-amber-500/20 border-amber-500/40 text-amber-200 hover:bg-amber-500/30'
                              : 'bg-slate-800 hover:bg-amber-950 border-slate-700 hover:border-amber-500/40 text-slate-300 hover:text-amber-300'
                          }`}
                          title={
                            mod.ignoreWhilePaywalled
                              ? 'Stop ignoring (show in Updates Available & Browser Queue again)'
                              : 'Ignore until subscribed / unlocked (hides from Updates Available & Browser Queue while still running checks)'
                          }
                        >
                          {mod.ignoreWhilePaywalled ? (
                            <BellRing className="w-3.5 h-3.5" />
                          ) : (
                            <BellOff className="w-3.5 h-3.5" />
                          )}
                        </button>
                      )}

                      {mod.updateStatus === 'update_available' && !isSnoozed && (
                        <button
                          type="button"
                          onClick={() => onMarkUpToDate([mod])}
                          className="p-1.5 rounded-lg bg-slate-800 hover:bg-emerald-950 border border-slate-700 hover:border-emerald-500/40 text-slate-300 hover:text-emerald-300 cursor-pointer"
                          title="Mark as already Up to Date (useful if you updated manually from Patreon or another site)"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => onToggleModDisabled(mod)}
                        className={`p-1.5 rounded-lg border cursor-pointer ${
                          mod.isDisabled
                            ? 'bg-violet-500/20 border-violet-500/40 text-violet-300'
                            : 'bg-slate-800 border-slate-700 text-slate-300 hover:text-amber-300'
                        }`}
                        title={mod.isDisabled ? 'Enable all files in mod' : 'Disable all files in mod (*OFF)'}
                      >
                        {mod.isDisabled ? (
                          <PowerOff className="w-3.5 h-3.5" />
                        ) : (
                          <Power className="w-3.5 h-3.5" />
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => onEditMod(mod)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-medium cursor-pointer"
                        title="Fix wrong match, search CurseForge, change source URL, or manage linked files"
                      >
                        <Pencil className="w-3 h-3" />
                        Fix Match
                      </button>

                      <button
                        type="button"
                        onClick={() => onDeleteMod(mod)}
                        className="p-1.5 rounded-lg bg-slate-800 hover:bg-rose-950 border border-slate-700 hover:border-rose-500/40 text-slate-400 hover:text-rose-300 cursor-pointer"
                        title="Remove match & stop tracking (files on disk stay untouched)"
                      >
                        <Unlink className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

const FilterPill: React.FC<{
  active: boolean;
  label: string;
  count: number;
  tone?: 'slate' | 'emerald' | 'amber' | 'rose' | 'pink' | 'sky';
  onClick: () => void;
}> = ({ active, label, count, tone = 'slate', onClick }) => {
  const activeCls = {
    slate: 'bg-slate-800 text-emerald-300 border-emerald-500/40',
    emerald: 'bg-emerald-500/20 text-emerald-200 border-emerald-400/50',
    amber: 'bg-amber-500/20 text-amber-200 border-amber-400/50',
    rose: 'bg-rose-500/20 text-rose-200 border-rose-400/50',
    pink: 'bg-pink-500/20 text-pink-200 border-pink-400/50',
    sky: 'bg-sky-500/20 text-sky-200 border-sky-400/50',
  }[tone];

  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border text-[11px] font-medium cursor-pointer transition-colors ${
        active
          ? activeCls
          : 'bg-slate-950/60 text-slate-400 border-slate-800 hover:text-slate-200'
      }`}
    >
      <span>{label}</span>
      <span className="text-[10px] opacity-75 tabular-nums">{count}</span>
    </button>
  );
};

const StatusPill: React.FC<{ status: TrackedModRecord['updateStatus'] }> = ({ status }) => {
  if (status === 'update_available') {
    return (
      <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
        <Sparkles className="w-3 h-3" /> Update Available
      </span>
    );
  }
  if (status === 'up_to_date') {
    return (
      <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-slate-800 text-emerald-400 border border-slate-700">
        <CheckCircle2 className="w-3 h-3" /> Up to Date
      </span>
    );
  }
  if (status === 'needs_browser_check') {
    return (
      <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30">
        <Globe className="w-3 h-3" /> Check in Browser
      </span>
    );
  }
  if (status === 'error') {
    return (
      <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-300 border border-rose-500/30">
        <AlertCircle className="w-3 h-3" /> Check Failed
      </span>
    );
  }
  return (
    <span className="text-[10px] px-2 py-0.5 rounded-full bg-slate-800 text-slate-400">
      Not Checked
    </span>
  );
};
