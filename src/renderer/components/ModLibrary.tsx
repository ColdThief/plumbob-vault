import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  LayoutGrid,
  List,
  Upload,
  Power,
  PowerOff,
  Trash2,
  Link2,
  Unlink,
  Pencil,
  AlertTriangle,
  FileCode2,
  Package,
  FolderOpen,
  FolderInput,
  CheckSquare,
  Square,
  ExternalLink,
  Tag,
  ArrowUp,
  ArrowDown,
  ArrowUpDown,
  Sparkles,
} from 'lucide-react';
import type {
  ModCategory,
  ModFileRecord,
  ScanProgressEvent,
  TrackedModRecord,
} from '../../shared/types';
import { normalizeAuthorKey } from '../../shared/normalize';
import { CATEGORY_LIST, CATEGORY_MAP } from '../categories';
import type { LibraryFilter } from './Sidebar';

interface ModLibraryProps {
  files: ModFileRecord[];
  trackedMods: TrackedModRecord[];
  filter: LibraryFilter;
  scanning: boolean;
  scanProgress: ScanProgressEvent | null;
  onToggleFile: (fileId: number) => void;
  onBulkToggle: (fileIds: number[], disable: boolean) => void;
  onBulkTrash: (fileIds: number[]) => void;
  onSetFilesCategory: (fileIds: number[], category: ModCategory | null) => void;
  onMoveFiles: (files: ModFileRecord[]) => void;
  onTrackSelectedFiles: (files: ModFileRecord[]) => void;
  onUnmatchFiles: (fileIds: number[]) => void;
  onEditTrackedMod: (mod: TrackedModRecord) => void;
  onInstallArchive: (trackedModId: number | null) => void;
  onOpenInExplorer: (relPath: string) => void;
  onJumpToModUpdate: (trackedModId: number) => void;
  onOpenAutoOrganize?: (scopeFolderRelPath?: string) => void;
}

const LIST_ROW_HEIGHT = 56;
const LIST_OVERSCAN = 8;
const GRID_ROW_HEIGHT = 236;
const GRID_OVERSCAN_ROWS = 3;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

// Module-level LRU cache + concurrency queue so scrolling 10,000+ CC thumbnails stays instant and light on IPC
const MAX_THUMB_CACHE = 1200;
const thumbCache = new Map<string, string | null>();
const inflightThumbs = new Map<string, Promise<string | null>>();
const thumbQueue: Array<() => void> = [];
let activeThumbLoads = 0;
const MAX_CONCURRENT_THUMBS = 6;

function setThumbCache(key: string, val: string | null): void {
  if (thumbCache.has(key)) thumbCache.delete(key);
  thumbCache.set(key, val);
  if (thumbCache.size > MAX_THUMB_CACHE) {
    const oldest = thumbCache.keys().next().value;
    if (oldest !== undefined) thumbCache.delete(oldest);
  }
}

function requestThumbnailQueued(cacheKey: string, fileId: number): Promise<string | null> {
  if (thumbCache.has(cacheKey)) {
    return Promise.resolve(thumbCache.get(cacheKey) ?? null);
  }
  const existing = inflightThumbs.get(cacheKey);
  if (existing) return existing;

  const promise = new Promise<string | null>((resolve) => {
    const run = () => {
      activeThumbLoads += 1;
      window.api
        .getThumbnail(fileId)
        .then((url) => {
          setThumbCache(cacheKey, url);
          resolve(url);
        })
        .catch(() => {
          resolve(null);
        })
        .finally(() => {
          activeThumbLoads -= 1;
          inflightThumbs.delete(cacheKey);
          const next = thumbQueue.shift();
          if (next) next();
        });
    };

    if (activeThumbLoads < MAX_CONCURRENT_THUMBS) {
      run();
    } else {
      thumbQueue.push(run);
    }
  });

  inflightThumbs.set(cacheKey, promise);
  return promise;
}

const ThumbnailBox: React.FC<{ file: ModFileRecord; size?: 'sm' | 'lg' }> = ({
  file,
  size = 'lg',
}) => {
  const cacheKey = `${file.id}:${file.mtimeMs}:${file.sizeBytes}`;
  const boxRef = useRef<HTMLDivElement | null>(null);
  const [src, setSrc] = useState<string | null>(() =>
    file.fileType === 'package' && thumbCache.has(cacheKey) ? thumbCache.get(cacheKey) ?? null : null
  );

  useEffect(() => {
    if (file.fileType !== 'package') {
      setSrc(null);
      return;
    }
    if (thumbCache.has(cacheKey)) {
      setSrc(thumbCache.get(cacheKey) ?? null);
      return;
    }

    let cancelled = false;
    const loadNow = () => {
      void requestThumbnailQueued(cacheKey, file.id).then((url) => {
        if (!cancelled) setSrc(url);
      });
    };

    const el = boxRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      loadNow();
      return () => {
        cancelled = true;
      };
    }

    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          obs.disconnect();
          loadNow();
        }
      },
      { rootMargin: '220px' }
    );
    obs.observe(el);

    return () => {
      cancelled = true;
      obs.disconnect();
    };
  }, [cacheKey, file.id, file.fileType]);

  const dims = size === 'sm' ? 'w-9 h-9 rounded-md' : 'w-full h-28 rounded-t-lg';

  if (src) {
    return (
      <div ref={boxRef} className={`${dims} overflow-hidden bg-slate-950 relative shrink-0`}>
        <img
          src={src}
          alt={file.fileName}
          loading="lazy"
          className={`w-full h-full object-cover ${file.isDisabled ? 'opacity-45 grayscale' : ''}`}
        />
      </div>
    );
  }

  return (
    <div
      ref={boxRef}
      className={`${dims} bg-slate-950/90 flex items-center justify-center shrink-0 ${
        file.isDisabled ? 'opacity-50' : ''
      }`}
    >
      {file.fileType === 'ts4script' ? (
        <FileCode2 className={size === 'sm' ? 'w-4 h-4 text-sky-400' : 'w-8 h-8 text-sky-400/80'} />
      ) : (
        <Package
          className={size === 'sm' ? 'w-4 h-4 text-emerald-400' : 'w-8 h-8 text-emerald-400/70'}
        />
      )}
    </div>
  );
};

type LibrarySortKey = 'name' | 'category' | 'tracked' | 'type' | 'size' | 'status';

const DEFAULT_SORT_DIR: Record<LibrarySortKey, 'asc' | 'desc'> = {
  name: 'asc',
  category: 'asc',
  tracked: 'asc',
  type: 'asc',
  size: 'desc',
  status: 'desc',
};

export const ModLibrary: React.FC<ModLibraryProps> = ({
  files,
  trackedMods,
  filter,
  scanning,
  scanProgress,
  onToggleFile,
  onBulkToggle,
  onBulkTrash,
  onSetFilesCategory,
  onMoveFiles,
  onTrackSelectedFiles,
  onUnmatchFiles,
  onEditTrackedMod,
  onInstallArchive,
  onOpenInExplorer,
  onJumpToModUpdate,
  onOpenAutoOrganize,
}) => {
  const [search, setSearch] = useState('');
  const [viewMode, setViewMode] = useState<'list' | 'grid'>('list');
  const [sortBy, setSortBy] = useState<LibrarySortKey>('name');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [categoryChip, setCategoryChip] = useState<ModCategory | 'all'>('all');
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());

  const handleHeaderSort = (key: LibrarySortKey) => {
    if (sortBy === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(key);
      setSortDir(DEFAULT_SORT_DIR[key]);
    }
  };

  // Virtualizer scroll & viewport measurement
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState({ width: 1000, height: 600 });

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const updateSize = () => {
      setViewport({ width: el.clientWidth, height: el.clientHeight });
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Reset inline category chip and scroll top when switching primary filter
  useEffect(() => {
    if (filter.kind === 'category') {
      setCategoryChip('all');
    }
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
      setScrollTop(0);
    }
  }, [filter, viewMode]);

  const trackedMap = useMemo(
    () => new Map(trackedMods.map((m) => [m.id, m])),
    [trackedMods]
  );

  const baseFilteredFiles = useMemo(() => {
    const q = search.trim().toLowerCase();
    return files.filter((f) => {
      if (filter.kind === 'enabled' && f.isDisabled) return false;
      if (filter.kind === 'disabled' && !f.isDisabled) return false;
      if (filter.kind === 'scripts' && f.fileType !== 'ts4script') return false;
      if (filter.kind === 'warnings' && !f.depthExceeded) return false;
      if (filter.kind === 'untracked' && f.trackedModId !== null) return false;
      if (filter.kind === 'root' && f.folderRelPath !== '') return false;
      if (filter.kind === 'category' && f.category !== filter.category) return false;
      if (filter.kind === 'author') {
        const tm = f.trackedModId !== null ? trackedMap.get(f.trackedModId) : null;
        if (!tm || normalizeAuthorKey(tm.author) !== filter.authorKey) return false;
      }
      if (filter.kind === 'folder') {
        const target = filter.relPath.toLowerCase();
        const folder = f.folderRelPath.toLowerCase();
        if (folder !== target && !folder.startsWith(`${target}/`)) return false;
      }

      if (q) {
        const tm = f.trackedModId ? trackedMap.get(f.trackedModId) : undefined;
        const modName = tm?.name.toLowerCase() ?? '';
        const modAuthor = tm?.author.toLowerCase() ?? '';
        const catLabel = CATEGORY_MAP[f.category]?.label.toLowerCase() ?? '';
        if (
          !f.relPath.toLowerCase().includes(q) &&
          !f.fileName.toLowerCase().includes(q) &&
          !modName.includes(q) &&
          !modAuthor.includes(q) &&
          !catLabel.includes(q)
        ) {
          return false;
        }
      }
      return true;
    });
  }, [files, filter, search, trackedMap]);

  const chipCounts = useMemo(() => {
    const counts: Record<ModCategory, number> = {
      script: 0,
      cas: 0,
      build_buy: 0,
      animations: 0,
      gameplay: 0,
      overrides: 0,
      other: 0,
    };
    for (const f of baseFilteredFiles) {
      counts[f.category] = (counts[f.category] ?? 0) + 1;
    }
    return counts;
  }, [baseFilteredFiles]);

  const filteredFiles = useMemo(() => {
    const list =
      filter.kind !== 'category' && categoryChip !== 'all'
        ? baseFilteredFiles.filter((f) => f.category === categoryChip)
        : [...baseFilteredFiles];

    const mult = sortDir === 'asc' ? 1 : -1;
    const byPath = (a: ModFileRecord, b: ModFileRecord) =>
      a.relPath.localeCompare(b.relPath, undefined, { sensitivity: 'base' });

    list.sort((a, b) => {
      let cmp = 0;
      if (sortBy === 'size') {
        cmp = a.sizeBytes - b.sizeBytes;
      } else if (sortBy === 'category') {
        cmp = CATEGORY_MAP[a.category].label.localeCompare(CATEGORY_MAP[b.category].label);
      } else if (sortBy === 'tracked') {
        const modA = a.trackedModId ? trackedMap.get(a.trackedModId)?.name ?? '' : '';
        const modB = b.trackedModId ? trackedMap.get(b.trackedModId)?.name ?? '' : '';
        // Always keep untracked items below tracked items when sorting ascending
        if (Boolean(modA) !== Boolean(modB)) {
          return modA ? -1 : 1;
        }
        cmp = modA.localeCompare(modB, undefined, { sensitivity: 'base' });
      } else if (sortBy === 'type') {
        cmp = a.fileType.localeCompare(b.fileType);
      } else if (sortBy === 'status') {
        // asc: ON (0) first; desc: OFF (1) first
        cmp = Number(a.isDisabled) - Number(b.isDisabled);
      } else {
        cmp = byPath(a, b);
      }
      return cmp !== 0 ? cmp * mult : byPath(a, b);
    });

    return list;
  }, [baseFilteredFiles, filter.kind, categoryChip, sortBy, sortDir, trackedMap]);

  const selectedFiles = useMemo(
    () => filteredFiles.filter((f) => selectedIds.has(f.id)),
    [filteredFiles, selectedIds]
  );

  const toggleSelect = (id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (selectedFiles.length === filteredFiles.length && filteredFiles.length > 0) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredFiles.map((f) => f.id)));
    }
  };

  const headingLabel =
    filter.kind === 'root'
      ? 'Mods/ (Root — Loose Files)'
      : filter.kind === 'author'
        ? `Author: ${filter.authorLabel}`
        : filter.kind === 'folder'
          ? `Mods / ${filter.relPath}`
          : filter.kind === 'category'
            ? CATEGORY_MAP[filter.category].label
            : filter.kind === 'disabled'
              ? 'Disabled Files (*OFF)'
              : filter.kind === 'scripts'
                ? 'Script Mods (.ts4script)'
                : filter.kind === 'warnings'
                  ? 'Subfolder Depth Warnings'
                  : filter.kind === 'untracked'
                    ? 'Untracked Files'
                    : 'All Mods & Custom Content';

  // Virtualized List math
  const listTotalHeight = filteredFiles.length * LIST_ROW_HEIGHT;
  const listStartIdx = Math.max(0, Math.floor(scrollTop / LIST_ROW_HEIGHT) - LIST_OVERSCAN);
  const listVisibleCount = Math.ceil(viewport.height / LIST_ROW_HEIGHT) + LIST_OVERSCAN * 2;
  const listEndIdx = Math.min(filteredFiles.length, listStartIdx + listVisibleCount);
  const visibleListFiles = filteredFiles.slice(listStartIdx, listEndIdx);

  // Virtualized Grid math
  const gridCols =
    viewport.width >= 1180 ? 5 : viewport.width >= 900 ? 4 : viewport.width >= 640 ? 3 : 2;
  const gridTotalRows = Math.ceil(filteredFiles.length / gridCols);
  const gridTotalHeight = gridTotalRows * GRID_ROW_HEIGHT;
  const gridStartRow = Math.max(0, Math.floor(scrollTop / GRID_ROW_HEIGHT) - GRID_OVERSCAN_ROWS);
  const gridVisibleRows =
    Math.ceil(viewport.height / GRID_ROW_HEIGHT) + GRID_OVERSCAN_ROWS * 2;
  const gridEndRow = Math.min(gridTotalRows, gridStartRow + gridVisibleRows);
  const visibleGridFiles = filteredFiles.slice(gridStartRow * gridCols, gridEndRow * gridCols);

  const showScanBar = scanning && scanProgress && scanProgress.job === 'scan';
  const scanPct =
    showScanBar && scanProgress.total > 0
      ? Math.min(100, Math.round((scanProgress.current / scanProgress.total) * 100))
      : null;

  return (
    <div className="flex-1 flex flex-col h-screen overflow-hidden">
      {/* Toolbar */}
      <header className="px-5 py-3.5 border-b border-slate-800 bg-slate-900/50 space-y-3 shrink-0">
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-base font-semibold text-slate-100 truncate">{headingLabel}</h1>
            <p className="text-xs text-slate-400">
              Showing {filteredFiles.length.toLocaleString()} of {files.length.toLocaleString()}{' '}
              files
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {onOpenAutoOrganize && (
              <button
                type="button"
                onClick={() =>
                  onOpenAutoOrganize(
                    filter.kind === 'folder' ? filter.relPath : ''
                  )
                }
                title="Preview-first tool to move loose tracked files into matching Mods/<Author>/ folders"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-medium text-xs transition-colors cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5 text-violet-400" />
                Auto-Organize
              </button>
            )}
            <button
              type="button"
              onClick={() => onInstallArchive(null)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs transition-colors cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              Install / Update Archive...
            </button>
          </div>
        </div>

        {/* Background Worker Scan Progress Bar */}
        {showScanBar && (
          <div className="rounded-lg bg-slate-950/90 border border-emerald-500/30 px-3 py-2 space-y-1.5">
            <div className="flex items-center justify-between text-[11px] text-emerald-200 gap-2">
              <span className="truncate font-medium">
                {scanProgress.phase}
                {scanProgress.detail ? ` — ${scanProgress.detail}` : ''}
              </span>
              <span className="tabular-nums text-emerald-300 shrink-0">
                {scanPct !== null
                  ? `${scanProgress.current.toLocaleString()} / ${scanProgress.total.toLocaleString()} (${scanPct}%)`
                  : 'Working...'}
              </span>
            </div>
            <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-emerald-400 transition-all duration-150"
                style={{ width: `${scanPct ?? 35}%` }}
              />
            </div>
          </div>
        )}

        <div className="flex items-center gap-2 flex-wrap">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search files, author folders, categories, or tracked mod names..."
              className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 focus:border-emerald-500/60 focus:outline-none text-xs text-slate-100 placeholder:text-slate-500"
            />
          </div>

          <div className="flex items-center gap-1">
            <select
              value={sortBy}
              onChange={(e) => {
                const next = e.target.value as LibrarySortKey;
                setSortBy(next);
                setSortDir(DEFAULT_SORT_DIR[next]);
              }}
              className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-300 focus:outline-none"
            >
              <option value="name">Sort: File &amp; Folder</option>
              <option value="category">Sort: Category</option>
              <option value="tracked">Sort: Tracked Mod</option>
              <option value="type">Sort: File Type</option>
              <option value="size">Sort: Size</option>
              <option value="status">Sort: State (ON/OFF)</option>
            </select>
            <button
              type="button"
              onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
              title={sortDir === 'asc' ? 'Ascending (click to reverse)' : 'Descending (click to reverse)'}
              className="p-1.5 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-800 text-slate-300 cursor-pointer"
            >
              {sortDir === 'asc' ? (
                <ArrowUp className="w-3.5 h-3.5 text-emerald-400" />
              ) : (
                <ArrowDown className="w-3.5 h-3.5 text-emerald-400" />
              )}
            </button>
          </div>

          <div className="flex items-center rounded-lg bg-slate-950 border border-slate-800 p-0.5">
            <button
              type="button"
              onClick={() => setViewMode('list')}
              className={`p-1.5 rounded-md cursor-pointer ${
                viewMode === 'list' ? 'bg-slate-800 text-emerald-300' : 'text-slate-400'
              }`}
              title="List View"
            >
              <List className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              className={`p-1.5 rounded-md cursor-pointer ${
                viewMode === 'grid' ? 'bg-slate-800 text-emerald-300' : 'text-slate-400'
              }`}
              title="Thumbnail Grid View"
            >
              <LayoutGrid className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Category Filter Pills (combinable with folder/search filters) */}
        {filter.kind !== 'category' && baseFilteredFiles.length > 0 && (
          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={() => setCategoryChip('all')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border text-[11px] font-medium cursor-pointer transition-colors ${
                categoryChip === 'all'
                  ? 'bg-slate-800 text-emerald-300 border-emerald-500/40'
                  : 'bg-slate-950/60 text-slate-400 border-slate-800 hover:text-slate-200'
              }`}
            >
              <span>All</span>
              <span className="text-[10px] opacity-75 tabular-nums">
                {baseFilteredFiles.length.toLocaleString()}
              </span>
            </button>
            {CATEGORY_LIST.filter((c) => chipCounts[c.id] > 0).map((cat) => {
              const active = categoryChip === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setCategoryChip(active ? 'all' : cat.id)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border text-[11px] font-medium cursor-pointer transition-colors ${
                    active
                      ? cat.activePillCls
                      : 'bg-slate-950/60 text-slate-400 border-slate-800 hover:text-slate-200'
                  }`}
                >
                  <span className={`w-1.5 h-1.5 rounded-full ${cat.dotCls}`} />
                  <span>{cat.shortLabel}</span>
                  <span className="text-[10px] opacity-75 tabular-nums">
                    {chipCounts[cat.id].toLocaleString()}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {/* Bulk Selection Bar */}
        {selectedFiles.length > 0 && (
          <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs flex-wrap">
            <span className="text-emerald-200 font-medium">
              {selectedFiles.length.toLocaleString()} file{selectedFiles.length === 1 ? '' : 's'}{' '}
              selected
            </span>
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => onBulkToggle(selectedFiles.map((f) => f.id), false)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 cursor-pointer"
              >
                <Power className="w-3 h-3" /> Enable
              </button>
              <button
                type="button"
                onClick={() => onBulkToggle(selectedFiles.map((f) => f.id), true)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-violet-500/20 hover:bg-violet-500/30 text-violet-200 cursor-pointer"
              >
                <PowerOff className="w-3 h-3" /> Disable (*OFF)
              </button>
              <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-slate-200">
                <Tag className="w-3 h-3 text-slate-400 shrink-0" />
                <select
                  aria-label="Set category for selected files"
                  defaultValue=""
                  onChange={(e) => {
                    const val = e.target.value;
                    if (!val) return;
                    onSetFilesCategory(
                      selectedFiles.map((f) => f.id),
                      val === '__auto__' ? null : (val as ModCategory)
                    );
                    e.target.value = '';
                  }}
                  className="bg-transparent text-xs text-slate-200 focus:outline-none cursor-pointer"
                >
                  <option value="" disabled className="bg-slate-900">
                    Set Category...
                  </option>
                  {CATEGORY_LIST.map((cat) => (
                    <option key={cat.id} value={cat.id} className="bg-slate-900">
                      {cat.label}
                    </option>
                  ))}
                  <option value="__auto__" className="bg-slate-900">
                    Reset to Auto-Detect
                  </option>
                </select>
              </div>
              <button
                type="button"
                onClick={() => {
                  onMoveFiles(selectedFiles);
                  setSelectedIds(new Set());
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-indigo-500/20 hover:bg-indigo-500/30 text-indigo-200 cursor-pointer"
                title="Move selected files to another subfolder inside Mods/"
              >
                <FolderInput className="w-3 h-3" /> Move to Folder...
              </button>
              <button
                type="button"
                onClick={() => {
                  onTrackSelectedFiles(selectedFiles);
                  setSelectedIds(new Set());
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-sky-500/20 hover:bg-sky-500/30 text-sky-200 cursor-pointer"
                title="Match selected files to CurseForge, wicked.cc, LoversLab, Patreon, or an existing tracked mod"
              >
                <Link2 className="w-3 h-3" /> Assign Match
              </button>
              {selectedFiles.some((f) => f.trackedModId !== null) && (
                <button
                  type="button"
                  onClick={() => {
                    onUnmatchFiles(
                      selectedFiles.filter((f) => f.trackedModId !== null).map((f) => f.id)
                    );
                    setSelectedIds(new Set());
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 cursor-pointer"
                  title="Unlink selected files from their matched mod (does not delete files)"
                >
                  <Unlink className="w-3 h-3" /> Unmatch
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  onBulkTrash(selectedFiles.map((f) => f.id));
                  setSelectedIds(new Set());
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" /> Recycle Bin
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
      </header>

      {/* Virtualized Scroll Content */}
      <div
        ref={scrollRef}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        className="flex-1 overflow-y-auto p-5"
      >
        {filteredFiles.length === 0 ? (
          <div className="h-64 flex flex-col items-center justify-center text-slate-500 space-y-2">
            <FolderOpen className="w-10 h-10 opacity-40" />
            <p className="text-sm">No mod files match the current filter.</p>
          </div>
        ) : viewMode === 'list' ? (
          <div className="rounded-xl border border-slate-800 bg-slate-900/50 overflow-hidden">
            {/* Sticky Sortable List Header */}
            <div className="grid grid-cols-[36px_minmax(0,1fr)_124px_168px_84px_76px_84px] items-center border-b border-slate-800 text-[11px] uppercase tracking-wider text-slate-500 bg-slate-900/95 px-2 py-2.5 sticky top-0 z-10 select-none">
              <div className="flex justify-center">
                <button
                  type="button"
                  onClick={toggleSelectAll}
                  className="text-slate-400 hover:text-slate-200 cursor-pointer"
                >
                  {selectedFiles.length === filteredFiles.length && filteredFiles.length > 0 ? (
                    <CheckSquare className="w-4 h-4 text-emerald-400" />
                  ) : (
                    <Square className="w-4 h-4" />
                  )}
                </button>
              </div>
              <SortableColumnHeader
                label="File & Folder"
                column="name"
                activeKey={sortBy}
                dir={sortDir}
                onSort={handleHeaderSort}
              />
              <SortableColumnHeader
                label="Category"
                column="category"
                activeKey={sortBy}
                dir={sortDir}
                onSort={handleHeaderSort}
              />
              <SortableColumnHeader
                label="Tracked Mod"
                column="tracked"
                activeKey={sortBy}
                dir={sortDir}
                onSort={handleHeaderSort}
              />
              <SortableColumnHeader
                label="Type"
                column="type"
                activeKey={sortBy}
                dir={sortDir}
                onSort={handleHeaderSort}
              />
              <SortableColumnHeader
                label="Size"
                column="size"
                activeKey={sortBy}
                dir={sortDir}
                align="right"
                onSort={handleHeaderSort}
              />
              <SortableColumnHeader
                label="State"
                column="status"
                activeKey={sortBy}
                dir={sortDir}
                align="right"
                onSort={handleHeaderSort}
              />
            </div>

            {/* Virtualized Row Viewport */}
            <div className="relative" style={{ height: listTotalHeight }}>
              <div
                style={{
                  transform: `translateY(${listStartIdx * LIST_ROW_HEIGHT}px)`,
                }}
              >
                {visibleListFiles.map((file) => {
                  const mod = file.trackedModId ? trackedMap.get(file.trackedModId) : undefined;
                  const isSelected = selectedIds.has(file.id);
                  return (
                    <div
                      key={file.id}
                      style={{ height: LIST_ROW_HEIGHT }}
                      className={`grid grid-cols-[36px_minmax(0,1fr)_124px_168px_84px_76px_84px] items-center px-2 border-b border-slate-800/60 text-xs transition-colors ${
                        isSelected
                          ? 'bg-emerald-500/10'
                          : file.isDisabled
                            ? 'bg-slate-950/40 text-slate-400 hover:bg-slate-800/40'
                            : 'hover:bg-slate-800/40 text-slate-200'
                      }`}
                    >
                      <div className="flex justify-center">
                        <button
                          type="button"
                          onClick={() => toggleSelect(file.id)}
                          className="text-slate-400 hover:text-slate-200 cursor-pointer"
                        >
                          {isSelected ? (
                            <CheckSquare className="w-4 h-4 text-emerald-400" />
                          ) : (
                            <Square className="w-4 h-4" />
                          )}
                        </button>
                      </div>

                      <div className="px-2 min-w-0">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <ThumbnailBox file={file} size="sm" />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span
                                className={`font-medium truncate ${
                                  file.isDisabled ? 'line-through text-slate-400' : 'text-slate-100'
                                }`}
                                title={file.fileName}
                              >
                                {file.fileName}
                              </span>
                              {file.depthExceeded && (
                                <span
                                  title={`Depth ${file.depth} exceeds Sims 4 limit`}
                                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10px] font-semibold shrink-0"
                                >
                                  <AlertTriangle className="w-3 h-3" />
                                  Depth {file.depth}
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-500 truncate flex items-center gap-1.5">
                              <span className="truncate">{file.folderRelPath || '(Mods root)'}</span>
                              <button
                                type="button"
                                onClick={() => onMoveFiles([file])}
                                title="Move file to another subfolder"
                                className="hover:text-sky-300 cursor-pointer shrink-0"
                              >
                                <FolderInput className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => onOpenInExplorer(file.relPath)}
                                title="Reveal in Explorer"
                                className="hover:text-slate-300 cursor-pointer shrink-0"
                              >
                                <ExternalLink className="w-3 h-3" />
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>

                      <div className="px-2">
                        <select
                          value={file.category}
                          onChange={(e) => {
                            const val = e.target.value;
                            onSetFilesCategory(
                              [file.id],
                              val === '__auto__' ? null : (val as ModCategory)
                            );
                          }}
                          title={
                            file.categoryOverridden
                              ? 'Manually categorized (click to change or reset to auto-detect)'
                              : 'Auto-detected from DBPF headers (click to override)'
                          }
                          className={`max-w-full px-2 py-0.5 rounded-full border text-[10px] font-semibold cursor-pointer focus:outline-none ${CATEGORY_MAP[file.category].badgeCls}`}
                        >
                          {CATEGORY_LIST.map((cat) => (
                            <option
                              key={cat.id}
                              value={cat.id}
                              className="bg-slate-900 text-slate-100"
                            >
                              {cat.shortLabel}
                            </option>
                          ))}
                          {file.categoryOverridden && (
                            <option value="__auto__" className="bg-slate-900 text-slate-300">
                              ↺ Auto-detect
                            </option>
                          )}
                        </select>
                      </div>

                      <div className="px-2 min-w-0">
                        {mod ? (
                          <div className="group/match flex items-center gap-1 min-w-0">
                            <button
                              type="button"
                              onClick={() => onJumpToModUpdate(mod.id)}
                              title={`Matched to "${mod.name}" (${mod.sourceSite}) — click to view in Tracked Updates`}
                              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] text-slate-200 cursor-pointer min-w-0 max-w-full"
                            >
                              <SiteDot site={mod.sourceSite} />
                              <span className="truncate">{mod.name}</span>
                              {mod.updateStatus === 'update_available' && (
                                <span className="text-emerald-400 font-semibold shrink-0">•</span>
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => onEditTrackedMod(mod)}
                              title="Fix or change this mod match"
                              className="p-0.5 rounded text-slate-500 hover:text-amber-300 opacity-0 group-hover/match:opacity-100 transition-opacity cursor-pointer shrink-0"
                            >
                              <Pencil className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onUnmatchFiles([file.id])}
                              title="Unmatch this file (does not delete file)"
                              className="p-0.5 rounded text-slate-500 hover:text-rose-300 opacity-0 group-hover/match:opacity-100 transition-opacity cursor-pointer shrink-0"
                            >
                              <Unlink className="w-3 h-3" />
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => onTrackSelectedFiles([file])}
                            title="Assign an update source (CurseForge, wicked.cc, LoversLab, Patreon, etc.)"
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-dashed border-slate-700 hover:border-sky-500/50 text-[11px] text-slate-500 hover:text-sky-300 hover:bg-sky-500/10 transition-colors cursor-pointer"
                          >
                            <Link2 className="w-2.5 h-2.5" /> Assign Match
                          </button>
                        )}
                      </div>

                      <div className="px-2">
                        <span
                          className={`inline-flex px-1.5 py-0.5 rounded text-[10px] font-mono ${
                            file.fileType === 'ts4script'
                              ? 'bg-sky-500/15 text-sky-300'
                              : 'bg-slate-800 text-slate-300'
                          }`}
                        >
                          .{file.fileType}
                        </span>
                      </div>

                      <div className="px-2 text-right text-slate-400 tabular-nums text-[11px]">
                        {formatBytes(file.sizeBytes)}
                      </div>

                      <div className="px-2 text-right">
                        <button
                          type="button"
                          onClick={() => onToggleFile(file.id)}
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold transition-colors cursor-pointer ${
                            file.isDisabled
                              ? 'bg-violet-500/20 text-violet-300 border border-violet-500/40 hover:bg-violet-500/30'
                              : 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 hover:bg-emerald-500/25'
                          }`}
                        >
                          {file.isDisabled ? (
                            <>
                              <PowerOff className="w-3 h-3" /> OFF
                            </>
                          ) : (
                            <>
                              <Power className="w-3 h-3" /> ON
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        ) : (
          /* Virtualized Thumbnail Grid */
          <div className="relative" style={{ height: gridTotalHeight }}>
            <div
              className="grid gap-3.5"
              style={{
                gridTemplateColumns: `repeat(${gridCols}, minmax(0, 1fr))`,
                transform: `translateY(${gridStartRow * GRID_ROW_HEIGHT}px)`,
              }}
            >
              {visibleGridFiles.map((file) => {
                const mod = file.trackedModId ? trackedMap.get(file.trackedModId) : undefined;
                const isSelected = selectedIds.has(file.id);
                return (
                  <div
                    key={file.id}
                    style={{ height: GRID_ROW_HEIGHT - 14 }}
                    className={`rounded-xl border overflow-hidden flex flex-col transition-all ${
                      isSelected
                        ? 'border-emerald-400 bg-emerald-500/10'
                        : file.isDisabled
                          ? 'border-violet-500/30 bg-slate-900/40'
                          : 'border-slate-800 bg-slate-900/70 hover:border-slate-700'
                    }`}
                  >
                    <div className="relative">
                      <ThumbnailBox file={file} size="lg" />
                      <button
                        type="button"
                        onClick={() => toggleSelect(file.id)}
                        className="absolute top-2 left-2 p-1 rounded bg-slate-950/80 text-slate-300 hover:text-white cursor-pointer"
                      >
                        {isSelected ? (
                          <CheckSquare className="w-3.5 h-3.5 text-emerald-400" />
                        ) : (
                          <Square className="w-3.5 h-3.5" />
                        )}
                      </button>
                      <span
                        className={`absolute top-2 right-2 px-1.5 py-0.5 rounded border text-[10px] font-semibold bg-slate-950/90 ${CATEGORY_MAP[file.category].badgeCls}`}
                      >
                        {CATEGORY_MAP[file.category].shortLabel}
                      </span>
                      {file.depthExceeded && (
                        <span className="absolute bottom-2 left-2 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/90 text-slate-950 text-[10px] font-bold">
                          <AlertTriangle className="w-3 h-3" /> Depth {file.depth}
                        </span>
                      )}
                    </div>

                    <div className="p-2.5 flex-1 flex flex-col justify-between space-y-1.5 min-h-0">
                      <div className="space-y-0.5 min-w-0">
                        <div
                          className={`text-xs font-medium truncate ${
                            file.isDisabled ? 'line-through text-slate-400' : 'text-slate-100'
                          }`}
                          title={file.fileName}
                        >
                          {file.fileName}
                        </div>
                        <div className="text-[11px] text-slate-500 truncate">
                          {file.folderRelPath || '(Mods root)'}
                        </div>
                        {mod ? (
                          <button
                            type="button"
                            onClick={() => onEditTrackedMod(mod)}
                            title={`Matched to "${mod.name}" — click to fix or change match`}
                            className="inline-flex items-center gap-1 text-[10px] text-slate-400 hover:text-emerald-300 pt-0.5 max-w-full cursor-pointer"
                          >
                            <SiteDot site={mod.sourceSite} />
                            <span className="truncate">{mod.name}</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => onTrackSelectedFiles([file])}
                            className="inline-flex items-center gap-1 text-[10px] text-slate-500 hover:text-sky-300 pt-0.5 cursor-pointer"
                          >
                            <Link2 className="w-2.5 h-2.5" /> Assign Match
                          </button>
                        )}
                      </div>

                      <div className="flex items-center justify-between pt-1 border-t border-slate-800/80">
                        <span className="text-[10px] text-slate-500 tabular-nums">
                          {formatBytes(file.sizeBytes)}
                        </span>
                        <button
                          type="button"
                          onClick={() => onToggleFile(file.id)}
                          className={`px-2 py-0.5 rounded-full text-[10px] font-semibold cursor-pointer ${
                            file.isDisabled
                              ? 'bg-violet-500/20 text-violet-300 border border-violet-500/40'
                              : 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                          }`}
                        >
                          {file.isDisabled ? 'OFF' : 'ON'}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

const SortableColumnHeader: React.FC<{
  label: string;
  column: LibrarySortKey;
  activeKey: LibrarySortKey;
  dir: 'asc' | 'desc';
  align?: 'left' | 'right';
  onSort: (col: LibrarySortKey) => void;
}> = ({ label, column, activeKey, dir, align = 'left', onSort }) => {
  const isActive = activeKey === column;
  return (
    <button
      type="button"
      onClick={() => onSort(column)}
      className={`group px-2 inline-flex items-center gap-1 hover:text-slate-200 transition-colors cursor-pointer ${
        align === 'right' ? 'justify-end w-full' : 'justify-start'
      } ${isActive ? 'text-emerald-300' : ''}`}
      title={`Sort by ${label}`}
    >
      <span>{label}</span>
      {isActive ? (
        dir === 'asc' ? (
          <ArrowUp className="w-3 h-3 text-emerald-400 shrink-0" />
        ) : (
          <ArrowDown className="w-3 h-3 text-emerald-400 shrink-0" />
        )
      ) : (
        <ArrowUpDown className="w-3 h-3 opacity-0 group-hover:opacity-60 shrink-0" />
      )}
    </button>
  );
};

export const SiteDot: React.FC<{ site: TrackedModRecord['sourceSite'] }> = ({ site }) => {
  const color =
    site === 'wickedcc'
      ? 'bg-pink-400'
      : site === 'loverslab'
        ? 'bg-rose-400'
        : site === 'curseforge'
          ? 'bg-amber-400'
          : site === 'patreon'
            ? 'bg-orange-400'
            : 'bg-slate-400';
  return <span className={`w-2 h-2 rounded-full inline-block shrink-0 ${color}`} />;
};
