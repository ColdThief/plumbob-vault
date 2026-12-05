import React, { useMemo, useState } from 'react';
import {
  Folder,
  FolderOpen,
  ChevronRight,
  ChevronDown,
  Library,
  RefreshCw,
  Globe,
  ShieldAlert,
  Settings,
  ExternalLink,
  AlertTriangle,
  PowerOff,
  FileCode2,
  FlaskConical,
  Link2,
  Unlink,
  HardDrive,
  Layers,
  FolderInput,
  Sparkles,
  Users,
  User,
  Search,
} from 'lucide-react';
import type {
  AppUpdateCheckResult,
  FolderNode,
  ModCategory,
  ScanResult,
} from '../../shared/types';
import { countActionableUpdates, normalizeAuthorKey } from '../../shared/normalize';
import { APP_VERSION_LABEL } from '../../shared/version';
import { CATEGORY_LIST } from '../categories';

export type ActiveTab = 'library' | 'updates' | 'creators' | 'browser' | 'profiles' | 'health';

export type LibraryFilter =
  | { kind: 'all' }
  | { kind: 'enabled' }
  | { kind: 'disabled' }
  | { kind: 'scripts' }
  | { kind: 'warnings' }
  | { kind: 'untracked' }
  | { kind: 'root' }
  | { kind: 'category'; category: ModCategory }
  | { kind: 'author'; authorKey: string; authorLabel: string }
  | { kind: 'folder'; relPath: string };

interface SidebarProps {
  activeTab: ActiveTab;
  onTabChange: (tab: ActiveTab) => void;
  filter: LibraryFilter;
  onFilterChange: (filter: LibraryFilter) => void;
  scan: ScanResult | null;
  sandboxMode: boolean;
  scanning: boolean;
  activeDownloadsCount: number;
  activeTroubleshootRound?: number | null;
  profilesCount?: number;
  availableAppUpdate?: AppUpdateCheckResult | null;
  onOpenAppUpdate?: () => void;
  onRescan: () => void;
  onOpenSettings: () => void;
  onOpenModsFolder: () => void;
  onTrackFolder: (folderRelPath: string) => void;
  onToggleFolder: (folderRelPath: string, disable: boolean) => void;
  onMoveFolder?: (folderRelPath: string) => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  activeTab,
  onTabChange,
  filter,
  onFilterChange,
  scan,
  sandboxMode,
  scanning,
  activeDownloadsCount,
  activeTroubleshootRound,
  profilesCount,
  availableAppUpdate,
  onOpenAppUpdate,
  onRescan,
  onOpenSettings,
  onOpenModsFolder,
  onTrackFolder,
  onToggleFolder,
  onMoveFolder,
}) => {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [authorSearch, setAuthorSearch] = useState('');
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>(() => {
    try {
      const raw = window.localStorage.getItem('pv_sidebar_sections_v1');
      if (raw) return JSON.parse(raw) as Record<string, boolean>;
    } catch {
      // ignore storage errors
    }
    return {};
  });

  const toggleSection = (key: string) => {
    setCollapsedSections((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      try {
        window.localStorage.setItem('pv_sidebar_sections_v1', JSON.stringify(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const toggleExpand = (relPath: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(relPath)) next.delete(relPath);
      else next.add(relPath);
      return next;
    });
  };

  const renderFolder = (node: FolderNode) => {
    const isExpanded = expanded.has(node.relPath);
    const isSelected =
      activeTab === 'library' && filter.kind === 'folder' && filter.relPath === node.relPath;
    const hasChildren = node.children.length > 0;
    const allDisabled = node.fileCount > 0 && node.disabledCount === node.fileCount;

    return (
      <div key={node.relPath}>
        <div
          className={`group flex items-center gap-1 px-2 py-1.5 rounded-md text-xs cursor-pointer transition-colors ${
            isSelected
              ? 'bg-emerald-500/15 text-emerald-300 font-medium'
              : 'text-slate-300 hover:bg-slate-800/80'
          }`}
          style={{ paddingLeft: `${Math.max(0, node.depth - 1) * 14 + 8}px` }}
          onClick={() => {
            onTabChange('library');
            onFilterChange({ kind: 'folder', relPath: node.relPath });
          }}
        >
          <button
            type="button"
            className="w-4 h-4 flex items-center justify-center text-slate-500 hover:text-slate-200 shrink-0"
            onClick={(e) => {
              e.stopPropagation();
              if (hasChildren) toggleExpand(node.relPath);
            }}
          >
            {hasChildren ? (
              isExpanded ? (
                <ChevronDown className="w-3.5 h-3.5" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5" />
              )
            ) : (
              <span className="w-3.5" />
            )}
          </button>

          {isExpanded ? (
            <FolderOpen className="w-3.5 h-3.5 text-emerald-400/80 shrink-0" />
          ) : (
            <Folder className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          )}

          <span className="truncate flex-1">{node.name}</span>

          {node.warningCount > 0 && (
            <span title={`${node.warningCount} depth warning(s)`} className="shrink-0">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
            </span>
          )}

          {/* Quick hover actions */}
          <div className="hidden group-hover:flex items-center gap-0.5 shrink-0">
            {onMoveFolder && (
              <button
                type="button"
                title="Move files in this folder to another subfolder"
                onClick={(e) => {
                  e.stopPropagation();
                  onMoveFolder(node.relPath);
                }}
                className="p-0.5 rounded hover:bg-slate-700 text-slate-400 hover:text-sky-300"
              >
                <FolderInput className="w-3 h-3" />
              </button>
            )}
            <button
              type="button"
              title="Track this folder as a Mod"
              onClick={(e) => {
                e.stopPropagation();
                onTrackFolder(node.relPath);
              }}
              className="p-0.5 rounded hover:bg-slate-700 text-slate-400 hover:text-emerald-300"
            >
              <Link2 className="w-3 h-3" />
            </button>
            <button
              type="button"
              title={allDisabled ? 'Enable all files in folder' : 'Disable all files in folder'}
              onClick={(e) => {
                e.stopPropagation();
                onToggleFolder(node.relPath, !allDisabled);
              }}
              className="p-0.5 rounded hover:bg-slate-700 text-slate-400 hover:text-amber-300"
            >
              <PowerOff className="w-3 h-3" />
            </button>
          </div>

          <span className="text-[10px] text-slate-500 tabular-nums shrink-0 group-hover:hidden">
            {node.disabledCount > 0 ? `${node.disabledCount}/${node.fileCount} off` : node.fileCount}
          </span>
        </div>

        {hasChildren && isExpanded && <div>{node.children.map(renderFolder)}</div>}
      </div>
    );
  };

  const stats = scan?.stats;
  // Derive actionable updates directly from trackedMods so Sidebar badge can never disagree with Tracked Updates
  const liveUpdatesAvailable = useMemo(
    () => (scan ? countActionableUpdates(scan.trackedMods) : 0),
    [scan]
  );

  // Metadata-driven Authors list (completely independent of disk folder organization)
  const authorEntries = useMemo(() => {
    if (!scan) return [];
    const trackedById = new Map(scan.trackedMods.map((m) => [m.id, m]));
    const buckets = new Map<
      string,
      { key: string; label: string; fileCount: number; disabledCount: number; modCount: number }
    >();

    for (const mod of scan.trackedMods) {
      const rawAuthor = mod.author?.trim();
      if (!rawAuthor) continue;
      const key = normalizeAuthorKey(rawAuthor);
      const existing = buckets.get(key) ?? {
        key,
        label: rawAuthor,
        fileCount: 0,
        disabledCount: 0,
        modCount: 0,
      };
      existing.modCount += 1;
      buckets.set(key, existing);
    }

    for (const f of scan.files) {
      if (f.trackedModId === null) continue;
      const mod = trackedById.get(f.trackedModId);
      const rawAuthor = mod?.author?.trim();
      if (!rawAuthor) continue;
      const key = normalizeAuthorKey(rawAuthor);
      const bucket = buckets.get(key);
      if (!bucket) continue;
      bucket.fileCount += 1;
      if (f.isDisabled) bucket.disabledCount += 1;
    }

    return [...buckets.values()]
      .filter((b) => b.fileCount > 0 || b.modCount > 0)
      .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }));
  }, [scan]);

  const filteredAuthorEntries = useMemo(() => {
    const q = authorSearch.trim().toLowerCase();
    if (!q) return authorEntries;
    return authorEntries.filter((a) => a.label.toLowerCase().includes(q));
  }, [authorEntries, authorSearch]);

  const untrackedFilesCount = scan
    ? scan.files.filter((f) => f.trackedModId === null).length
    : undefined;
  const rootFiles = scan ? scan.files.filter((f) => f.folderRelPath === '') : [];
  const rootFilesCount = rootFiles.length;
  const rootDisabledCount = rootFiles.filter((f) => f.isDisabled).length;
  const totalFoldersCount = (scan?.folders.length ?? 0) + (rootFilesCount > 0 ? 1 : 0);

  return (
    <aside className="w-64 shrink-0 bg-slate-900/95 border-r border-slate-800 flex flex-col h-screen select-none">
      {/* Header */}
      <div className="p-3.5 border-b border-slate-800 space-y-2">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <img
              src="./icon.png"
              alt="Plumbob Vault"
              className="w-8 h-8 rounded-lg shrink-0 select-none"
              draggable={false}
            />
            <div>
              <div className="flex items-center gap-1.5">
                <span className="text-sm font-bold tracking-tight text-slate-100 leading-none">
                  Plumbob Vault
                </span>
                <span className="text-[9px] font-mono px-1.5 py-0.2 rounded bg-slate-800 border border-slate-700 text-slate-400">
                  {APP_VERSION_LABEL}
                </span>
              </div>
              <div className="text-[10px] text-slate-400 mt-0.5">Mod &amp; CC Vault</div>
            </div>
          </div>
          <button
            type="button"
            onClick={onRescan}
            disabled={scanning}
            title="Rescan Mods Folder"
            className="p-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-300 transition-colors cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${scanning ? 'animate-spin text-emerald-400' : ''}`} />
          </button>
        </div>

        {sandboxMode ? (
          <button
            type="button"
            onClick={onOpenSettings}
            title="Click to preview and switch to your real Sims 4 Mods folder"
            className="w-full flex items-center justify-between gap-1.5 px-2 py-1 rounded bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 text-[11px] text-amber-300 transition-colors cursor-pointer"
          >
            <span className="inline-flex items-center gap-1.5">
              <FlaskConical className="w-3.5 h-3.5 shrink-0" />
              <span>Sandbox Mode</span>
            </span>
            <span className="text-[10px] text-amber-200/80 underline">Switch →</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={onOpenSettings}
            title="Connected to live Mods folder — click to switch back to Sandbox or another folder"
            className="w-full flex items-center justify-between gap-1.5 px-2 py-1 rounded bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/25 text-[11px] text-emerald-300 transition-colors cursor-pointer"
          >
            <span className="inline-flex items-center gap-1.5">
              <HardDrive className="w-3.5 h-3.5 shrink-0" />
              <span>Live Mods Folder</span>
            </span>
            <span className="text-[10px] text-emerald-200/80 underline">Switch →</span>
          </button>
        )}
      </div>

      {/* Primary Nav */}
      <nav className="p-2 space-y-0.5 border-b border-slate-800/80">
        <NavButton
          active={activeTab === 'library'}
          icon={<Library className="w-4 h-4" />}
          label="Mod Library"
          badge={stats ? String(stats.totalFiles) : undefined}
          onClick={() => onTabChange('library')}
        />
        <NavButton
          active={activeTab === 'updates'}
          icon={<RefreshCw className="w-4 h-4" />}
          label="Tracked Updates"
          badge={liveUpdatesAvailable > 0 ? String(liveUpdatesAvailable) : undefined}
          badgeTone="emerald"
          onClick={() => onTabChange('updates')}
        />
        <NavButton
          active={activeTab === 'creators'}
          icon={<Users className="w-4 h-4" />}
          label="Creators Directory"
          badge={authorEntries.length > 0 ? String(authorEntries.length) : undefined}
          badgeTone="slate"
          onClick={() => onTabChange('creators')}
        />
        <NavButton
          active={activeTab === 'browser'}
          icon={<Globe className="w-4 h-4" />}
          label="In-App Browser"
          badge={activeDownloadsCount > 0 ? `${activeDownloadsCount} DL` : undefined}
          badgeTone="sky"
          onClick={() => onTabChange('browser')}
        />
        <NavButton
          active={activeTab === 'profiles'}
          icon={<Layers className="w-4 h-4" />}
          label="Profiles & 50/50"
          badge={
            activeTroubleshootRound != null
              ? `50/50 R${activeTroubleshootRound}`
              : profilesCount && profilesCount > 0
                ? String(profilesCount)
                : undefined
          }
          badgeTone={activeTroubleshootRound != null ? 'amber' : 'slate'}
          onClick={() => onTabChange('profiles')}
        />
        <NavButton
          active={activeTab === 'health'}
          icon={<ShieldAlert className="w-4 h-4" />}
          label="Health & Tools"
          badge={stats && stats.depthWarnings > 0 ? String(stats.depthWarnings) : undefined}
          badgeTone="amber"
          onClick={() => onTabChange('health')}
        />
      </nav>

      {/* Smart Filters + Authors + Folder Tree */}
      <div className="flex-1 overflow-y-auto p-2 space-y-3">
        {/* Quick Views */}
        <div>
          <SidebarSectionHeader
            title="Quick Views"
            accentCls="bg-emerald-400"
            collapsed={Boolean(collapsedSections.quickViews)}
            onToggle={() => toggleSection('quickViews')}
          />
          {!collapsedSections.quickViews && (
            <div className="mt-1 ml-1.5 pl-1.5 border-l-2 border-slate-800 space-y-0.5">
              <FilterItem
                active={activeTab === 'library' && filter.kind === 'all'}
                label="All Files"
                count={stats?.totalFiles}
                onClick={() => {
                  onTabChange('library');
                  onFilterChange({ kind: 'all' });
                }}
              />
              <FilterItem
                active={activeTab === 'library' && filter.kind === 'disabled'}
                label="Disabled (*OFF)"
                count={stats?.disabledFiles}
                icon={<PowerOff className="w-3 h-3 text-violet-400" />}
                onClick={() => {
                  onTabChange('library');
                  onFilterChange({ kind: 'disabled' });
                }}
              />
              <FilterItem
                active={activeTab === 'library' && filter.kind === 'scripts'}
                label="Script Mods (.ts4script)"
                count={stats?.scriptFiles}
                icon={<FileCode2 className="w-3 h-3 text-sky-400" />}
                onClick={() => {
                  onTabChange('library');
                  onFilterChange({ kind: 'scripts' });
                }}
              />
              {stats && stats.depthWarnings > 0 && (
                <FilterItem
                  active={activeTab === 'library' && filter.kind === 'warnings'}
                  label="Depth Warnings"
                  count={stats.depthWarnings}
                  icon={<AlertTriangle className="w-3 h-3 text-amber-400" />}
                  onClick={() => {
                    onTabChange('library');
                    onFilterChange({ kind: 'warnings' });
                  }}
                />
              )}
              <FilterItem
                active={activeTab === 'library' && filter.kind === 'untracked'}
                label="Untracked Files"
                count={untrackedFilesCount}
                icon={<Unlink className="w-3 h-3 text-slate-400" />}
                onClick={() => {
                  onTabChange('library');
                  onFilterChange({ kind: 'untracked' });
                }}
              />
            </div>
          )}
        </div>

        {/* Categories */}
        <div className="pt-2 border-t border-slate-800/90">
          <SidebarSectionHeader
            title="Categories"
            accentCls="bg-sky-400"
            count={CATEGORY_LIST.filter((cat) => (stats?.categoryCounts?.[cat.id] ?? 0) > 0).length}
            collapsed={Boolean(collapsedSections.categories)}
            onToggle={() => toggleSection('categories')}
          />
          {!collapsedSections.categories && (
            <div className="mt-1 ml-1.5 pl-1.5 border-l-2 border-slate-800 space-y-0.5">
              {CATEGORY_LIST.filter((cat) => (stats?.categoryCounts?.[cat.id] ?? 0) > 0).map(
                (cat) => (
                  <FilterItem
                    key={cat.id}
                    active={
                      activeTab === 'library' &&
                      filter.kind === 'category' &&
                      filter.category === cat.id
                    }
                    label={cat.label}
                    count={stats?.categoryCounts?.[cat.id] ?? 0}
                    icon={<span className={`w-2 h-2 rounded-full shrink-0 ${cat.dotCls}`} />}
                    onClick={() => {
                      onTabChange('library');
                      onFilterChange({ kind: 'category', category: cat.id });
                    }}
                  />
                )
              )}
              {CATEGORY_LIST.every((cat) => (stats?.categoryCounts?.[cat.id] ?? 0) === 0) && (
                <div className="px-2 py-1 text-xs text-slate-500">Scan to categorize mods</div>
              )}
            </div>
          )}
        </div>

        {/* Authors (Metadata-driven, completely separate from Folders) */}
        <div className="pt-2 border-t border-slate-800/90">
          <SidebarSectionHeader
            title="Authors"
            accentCls="bg-violet-400"
            count={authorEntries.length}
            collapsed={Boolean(collapsedSections.authors)}
            onToggle={() => toggleSection('authors')}
          />
          {!collapsedSections.authors && (
            <div className="mt-1 ml-1.5 pl-1.5 border-l-2 border-slate-800 space-y-1">
              {authorEntries.length > 6 && (
                <div className="relative px-1 pt-0.5">
                  <Search className="w-3 h-3 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={authorSearch}
                    onChange={(e) => setAuthorSearch(e.target.value)}
                    placeholder="Filter authors..."
                    className="w-full pl-6 pr-2 py-1 rounded bg-slate-950 border border-slate-800 focus:border-violet-500/60 focus:outline-none text-[11px] text-slate-200 placeholder:text-slate-500"
                  />
                </div>
              )}
              {filteredAuthorEntries.length > 0 ? (
                <div className="space-y-0.5 max-h-56 overflow-y-auto pr-0.5">
                  {filteredAuthorEntries.map((author) => (
                    <FilterItem
                      key={author.key}
                      active={
                        activeTab === 'library' &&
                        filter.kind === 'author' &&
                        filter.authorKey === author.key
                      }
                      label={author.label}
                      count={author.fileCount}
                      icon={<User className="w-3 h-3 text-violet-400/80 shrink-0" />}
                      onClick={() => {
                        onTabChange('library');
                        onFilterChange({
                          kind: 'author',
                          authorKey: author.key,
                          authorLabel: author.label,
                        });
                      }}
                    />
                  ))}
                </div>
              ) : (
                <div className="px-2 py-1 text-[11px] text-slate-500">
                  {authorEntries.length === 0
                    ? 'Track mods to filter by creator'
                    : 'No matching authors'}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Disk Folders */}
        <div className="pt-2 border-t border-slate-800/90">
          <SidebarSectionHeader
            title="Folders"
            accentCls="bg-amber-400"
            count={totalFoldersCount}
            collapsed={Boolean(collapsedSections.folders)}
            onToggle={() => toggleSection('folders')}
          />
          {!collapsedSections.folders && (
            <div className="mt-1 ml-1.5 pl-1.5 border-l-2 border-slate-800 space-y-0.5">
              {rootFilesCount > 0 && (
                <div
                  className={`flex items-center gap-1 px-2 py-1.5 rounded-md text-xs cursor-pointer transition-colors ${
                    activeTab === 'library' && filter.kind === 'root'
                      ? 'bg-emerald-500/15 text-emerald-300 font-medium'
                      : 'text-slate-300 hover:bg-slate-800/80'
                  }`}
                  title="Show loose mod files sitting directly in Mods/ (outside any subfolder)"
                  onClick={() => {
                    onTabChange('library');
                    onFilterChange({ kind: 'root' });
                  }}
                >
                  <span className="w-4 shrink-0" />
                  <FolderOpen className="w-3.5 h-3.5 text-amber-400/80 shrink-0" />
                  <span className="truncate flex-1">Mods/ (Root)</span>
                  <span className="text-[10px] text-slate-500 tabular-nums shrink-0">
                    {rootDisabledCount > 0
                      ? `${rootDisabledCount}/${rootFilesCount} off`
                      : rootFilesCount}
                  </span>
                </div>
              )}
              {scan && scan.folders.length > 0 ? (
                scan.folders.map(renderFolder)
              ) : rootFilesCount === 0 ? (
                <div className="px-2 py-2 text-xs text-slate-500">No folders found</div>
              ) : null}
            </div>
          )}
        </div>
      </div>

      {/* Available App Update Banner */}
      {availableAppUpdate?.status === 'update_available' &&
        availableAppUpdate.latestVersion &&
        onOpenAppUpdate && (
          <div className="px-2 pt-2 border-t border-slate-800">
            <button
              type="button"
              onClick={onOpenAppUpdate}
              className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-200 text-xs font-medium transition-colors cursor-pointer"
              title="A new version of Plumbob Vault is available"
            >
              <span className="inline-flex items-center gap-1.5 truncate">
                <Sparkles className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span className="truncate">Update v{availableAppUpdate.latestVersion}</span>
              </span>
              <span className="text-[10px] font-semibold text-emerald-300 shrink-0">View →</span>
            </button>
          </div>
        )}

      {/* Footer Actions */}
      <div className="p-2 border-t border-slate-800 flex items-center gap-1.5">
        <button
          type="button"
          onClick={onOpenSettings}
          className="flex-1 flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-md bg-slate-800/80 hover:bg-slate-800 text-slate-300 text-xs transition-colors cursor-pointer"
        >
          <Settings className="w-3.5 h-3.5" />
          Settings
        </button>
        <button
          type="button"
          onClick={onOpenModsFolder}
          title="Open Mods folder in File Explorer / Finder"
          className="px-2.5 py-1.5 rounded-md bg-slate-800/80 hover:bg-slate-800 text-slate-300 text-xs transition-colors cursor-pointer"
        >
          <ExternalLink className="w-3.5 h-3.5" />
        </button>
      </div>
    </aside>
  );
};

const NavButton: React.FC<{
  active: boolean;
  icon: React.ReactNode;
  label: string;
  badge?: string;
  badgeTone?: 'slate' | 'emerald' | 'amber' | 'sky';
  onClick: () => void;
}> = ({ active, icon, label, badge, badgeTone = 'slate', onClick }) => {
  const badgeClasses = {
    slate: 'bg-slate-800 text-slate-300',
    emerald: 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30',
    amber: 'bg-amber-500/20 text-amber-300 border border-amber-500/30',
    sky: 'bg-sky-500/20 text-sky-300 border border-sky-500/30',
  }[badgeTone];

  return (
    <button
      type="button"
      onClick={onClick}
      className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
        active
          ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
          : 'text-slate-300 hover:bg-slate-800/70 border border-transparent'
      }`}
    >
      {icon}
      <span className="flex-1 text-left">{label}</span>
      {badge && (
        <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-semibold ${badgeClasses}`}>
          {badge}
        </span>
      )}
    </button>
  );
};

const SidebarSectionHeader: React.FC<{
  title: string;
  accentCls: string;
  count?: number;
  collapsed: boolean;
  onToggle: () => void;
}> = ({ title, accentCls, count, collapsed, onToggle }) => (
  <button
    type="button"
    onClick={onToggle}
    className="w-full flex items-center gap-2 px-2 py-1.5 rounded-md bg-slate-800/60 hover:bg-slate-800 border border-slate-700/60 transition-colors cursor-pointer group"
  >
    <span className={`w-1 h-3.5 rounded-full shrink-0 ${accentCls}`} />
    {collapsed ? (
      <ChevronRight className="w-3 h-3 text-slate-400 group-hover:text-slate-200 shrink-0" />
    ) : (
      <ChevronDown className="w-3 h-3 text-slate-400 group-hover:text-slate-200 shrink-0" />
    )}
    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-200 flex-1 text-left">
      {title}
    </span>
    {count !== undefined && (
      <span className="text-[10px] font-semibold px-1.5 py-0.2 rounded bg-slate-900/80 text-slate-400 tabular-nums">
        {count}
      </span>
    )}
  </button>
);

const FilterItem: React.FC<{
  active: boolean;
  label: string;
  count?: number;
  icon?: React.ReactNode;
  onClick: () => void;
}> = ({ active, label, count, icon, onClick }) => (
  <button
    type="button"
    onClick={onClick}
    className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md text-xs transition-colors cursor-pointer ${
      active
        ? 'bg-slate-800 text-emerald-300 font-medium'
        : 'text-slate-400 hover:bg-slate-800/50 hover:text-slate-200'
    }`}
  >
    {icon ?? <span className="w-3" />}
    <span className="flex-1 text-left truncate">{label}</span>
    {count !== undefined && (
      <span className="text-[10px] text-slate-500 tabular-nums">{count}</span>
    )}
  </button>
);
