import React, { useMemo, useState } from 'react';
import {
  ShieldAlert,
  RefreshCw,
  AlertTriangle,
  Copy,
  Layers,
  FolderMinus,
  CheckCircle2,
  Wrench,
  Trash2,
  PowerOff,
  Sparkles,
  HardDrive,
  Search,
  Info,
  Crown,
  EyeOff,
  Eye,
  Bug,
  Link2,
  Home,
  RotateCcw,
  FileCode2,
  Clock,
} from 'lucide-react';
import type {
  DependencyCheckReport,
  DepthIssue,
  DismissedConflictRecord,
  DownloadCacheReport,
  ExceptionScanResult,
  GameCacheReport,
  GamePatchStatus,
  HealthReport,
  ModFileRecord,
  ScanProgressEvent,
  TrayInspectReport,
} from '../../shared/types';
import { toPosixRelPath } from '../../shared/normalize';
import {
  CrashAnalyzerPanel,
  DependenciesMeshesPanel,
  FreshStartAndBackupsPanel,
  TrayInspectorPanel,
} from './Phase8ToolsPanels';

export type HealthSubTab = 'overview' | 'crashes' | 'dependencies' | 'tray' | 'fresh_start';

interface HealthToolsViewProps {
  report: HealthReport | null;
  files: ModFileRecord[];
  maxScriptDepth: number;
  maxPackageDepth: number;
  cacheReport: GameCacheReport | null;
  downloadCacheReport: DownloadCacheReport | null;
  dismissedConflicts: DismissedConflictRecord[];
  scanning: boolean;
  cleaningCache: boolean;
  cleaningDownloadCache: boolean;
  scanProgress: ScanProgressEvent | null;
  onRunScan: () => void;
  onFixDepth: (fileId: number) => void;
  onTrashFile: (fileId: number) => void;
  onDisableFile: (fileId: number) => void;
  onDismissConflict: (resourceKey: string) => void;
  onRestoreConflict: (resourceKey: string) => void;
  onClearDismissedConflicts: () => void;
  onCleanEmptyFolders: () => void;
  onRefreshCache: () => void;
  onCleanCache: (includeExceptionLogs: boolean) => void;
  onRefreshDownloadCache: () => void;
  onCleanDownloadCache: () => void;
  // Phase 8 & v0.8.1/v0.8.2 additions
  initialSubTab?: HealthSubTab;
  gamePatchStatus?: GamePatchStatus | null;
  dismissedAdvisories?: string[];
  onDismissAdvisory?: (advisoryId: string) => void;
  onRestoreAdvisory?: (advisoryId: string) => void;
  dependenciesReport?: DependencyCheckReport | null;
  trayReport?: TrayInspectReport | null;
  exceptionScanResult?: ExceptionScanResult | null;
  onDependenciesReportChange?: (res: DependencyCheckReport) => void;
  onTrayReportChange?: (res: TrayInspectReport) => void;
  onExceptionScanResultChange?: (res: ExceptionScanResult) => void;
  onEnableFile?: (fileId: number) => void;
  onOpenUrlInBrowser?: (url: string) => void;
  onOpenAutoOrganize?: () => void;
  onPatchDisableScripts?: () => Promise<void>;
  onCheckAllModUpdates?: () => void;
  onRefreshVault?: () => Promise<void>;
  onNotify?: (msg: string, tone: 'info' | 'success' | 'error') => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export const HealthToolsView: React.FC<HealthToolsViewProps> = ({
  report,
  files,
  maxScriptDepth,
  maxPackageDepth,
  cacheReport,
  downloadCacheReport,
  dismissedConflicts,
  scanning,
  cleaningCache,
  cleaningDownloadCache,
  scanProgress,
  onRunScan,
  onFixDepth,
  onTrashFile,
  onDisableFile,
  onDismissConflict,
  onRestoreConflict,
  onClearDismissedConflicts,
  onCleanEmptyFolders,
  onRefreshCache,
  onCleanCache,
  onRefreshDownloadCache,
  onCleanDownloadCache,
  initialSubTab,
  gamePatchStatus,
  dismissedAdvisories = [],
  onDismissAdvisory,
  onRestoreAdvisory,
  dependenciesReport,
  trayReport,
  exceptionScanResult,
  onDependenciesReportChange,
  onTrayReportChange,
  onExceptionScanResultChange,
  onEnableFile,
  onOpenUrlInBrowser,
  onOpenAutoOrganize,
  onPatchDisableScripts,
  onCheckAllModUpdates,
  onRefreshVault,
  onNotify,
}) => {
  const [subTab, setSubTab] = useState<HealthSubTab>(initialSubTab ?? 'overview');
  const [includeExceptionLogs, setIncludeExceptionLogs] = useState(false);

  React.useEffect(() => {
    if (initialSubTab) {
      setSubTab(initialSubTab);
    }
  }, [initialSubTab]);

  // Instant depth warnings derived directly from the current Mods/ scan — available immediately
  // without waiting for a full duplicate/conflict Health Scan!
  const liveDepthIssues = useMemo<DepthIssue[]>(() => {
    if (report) return report.depthIssues;
    const issues: DepthIssue[] = [];
    for (const f of files) {
      if (!f.depthExceeded) continue;
      const maxAllowed = f.fileType === 'ts4script' ? maxScriptDepth : maxPackageDepth;
      const parts = toPosixRelPath(f.relPath).split('/').filter(Boolean);
      const topFolder = parts.length > 1 ? parts[0] : '';
      const suggestedDir =
        f.fileType === 'ts4script'
          ? topFolder || f.fileName.replace(/\.ts4script(OFF)?$/i, '')
          : parts.slice(0, maxAllowed).join('/');
      const suggestedRelPath = suggestedDir ? `${suggestedDir}/${f.fileName}` : f.fileName;
      const pairedRelPaths =
        f.fileType === 'ts4script'
          ? files
              .filter(
                (other) =>
                  other.id !== f.id &&
                  other.fileType === 'package' &&
                  other.folderRelPath.toLowerCase() === f.folderRelPath.toLowerCase()
              )
              .map((o) => o.relPath)
          : [];
      issues.push({
        fileId: f.id,
        relPath: f.relPath,
        fileName: f.fileName,
        fileType: f.fileType,
        isDisabled: f.isDisabled,
        currentDepth: f.depth,
        maxAllowedDepth: maxAllowed,
        suggestedRelPath,
        pairedRelPaths,
      });
    }
    return issues;
  }, [report, files, maxScriptDepth, maxPackageDepth]);
  const [conflictKindFilter, setConflictKindFilter] = useState<
    'override' | 'identical_shared' | 'dismissed' | 'all'
  >('override');
  const [conflictScopeFilter, setConflictScopeFilter] = useState<'all' | 'cross' | 'same'>('all');
  const [conflictTypeFilter, setConflictTypeFilter] = useState<string>('all');
  const [conflictSearch, setConflictSearch] = useState('');
  const [conflictVisibleCount, setConflictVisibleCount] = useState(50);

  const dismissedSet = useMemo(
    () => new Set(dismissedConflicts.map((d) => d.resourceKey)),
    [dismissedConflicts]
  );

  const conflictStats = useMemo(() => {
    const groups = report?.conflictGroups ?? [];
    let overrides = 0;
    let shared = 0;
    let dismissed = 0;
    let crossFolderOverrides = 0;
    const typeCounts = new Map<string, number>();

    for (const g of groups) {
      const isDismissed = dismissedSet.has(g.resourceKey);
      if (isDismissed) {
        dismissed += 1;
      } else if (g.conflictKind === 'identical_shared') {
        shared += 1;
      } else {
        overrides += 1;
        if (!g.sameFolder) crossFolderOverrides += 1;
      }

      const matchesTab =
        conflictKindFilter === 'all'
          ? true
          : conflictKindFilter === 'dismissed'
            ? isDismissed
            : !isDismissed && g.conflictKind === conflictKindFilter;

      if (matchesTab) {
        typeCounts.set(g.typeName, (typeCounts.get(g.typeName) ?? 0) + 1);
      }
    }

    const types = Array.from(typeCounts.entries()).sort((a, b) => b[1] - a[1]);
    return { total: groups.length, overrides, shared, dismissed, crossFolderOverrides, types };
  }, [report, conflictKindFilter, dismissedSet]);

  const filteredConflicts = useMemo(() => {
    const groups = report?.conflictGroups ?? [];
    const q = conflictSearch.trim().toLowerCase();
    return groups.filter((g) => {
      const isDismissed = dismissedSet.has(g.resourceKey);
      if (conflictKindFilter === 'dismissed') {
        if (!isDismissed) return false;
      } else if (conflictKindFilter !== 'all') {
        if (isDismissed || g.conflictKind !== conflictKindFilter) return false;
      }
      if (conflictScopeFilter === 'cross' && g.sameFolder) return false;
      if (conflictScopeFilter === 'same' && !g.sameFolder) return false;
      if (conflictTypeFilter !== 'all' && g.typeName !== conflictTypeFilter) return false;
      if (q) {
        const hitHeader =
          g.typeName.toLowerCase().includes(q) ||
          g.resourceKey.toLowerCase().includes(q) ||
          (g.hint ?? '').toLowerCase().includes(q);
        const hitFile = g.files.some((f) => f.relPath.toLowerCase().includes(q));
        if (!hitHeader && !hitFile) return false;
      }
      return true;
    });
  }, [report, conflictKindFilter, conflictScopeFilter, conflictTypeFilter, conflictSearch, dismissedSet]);

  const showProgress = scanning && scanProgress && scanProgress.job === 'health';
  const progressPct =
    showProgress && scanProgress.total > 0
      ? Math.min(100, Math.round((scanProgress.current / scanProgress.total) * 100))
      : null;

  const cacheItems = cacheReport?.items.filter((i) => i.kind === 'cache') ?? [];
  const exceptionItems = cacheReport?.items.filter((i) => i.kind === 'exception_log') ?? [];
  const cleanableBytes =
    (cacheReport?.totalCacheBytes ?? 0) +
    (includeExceptionLogs ? cacheReport?.totalExceptionBytes ?? 0 : 0);
  const hasAnythingToClean =
    cacheItems.some((i) => i.exists) || (includeExceptionLogs && exceptionItems.length > 0);

  return (
    <div className="flex-1 flex flex-col h-screen overflow-hidden">
      <header className="px-5 py-3.5 border-b border-slate-800 bg-slate-900/50 space-y-2.5 shrink-0">
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div>
            <h1 className="text-base font-semibold text-slate-100">Mod Health, Diagnostics &amp; Tools</h1>
            <p className="text-xs text-slate-400">
              Caches, conflicts, crash logs, missing meshes &amp; dependencies, Tray CC inspector,
              and Fresh Start backups.
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {report?.scannedAt && (
              <span className="inline-flex items-center gap-1 text-[11px] text-slate-400 mr-1">
                <Clock className="w-3 h-3 text-slate-500" />
                Last scanned{' '}
                {new Date(report.scannedAt).toLocaleString(undefined, {
                  month: 'short',
                  day: 'numeric',
                  hour: 'numeric',
                  minute: '2-digit',
                })}
              </span>
            )}
            {onOpenAutoOrganize && (
              <button
                type="button"
                onClick={onOpenAutoOrganize}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-medium text-xs cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5 text-violet-400" />
                Auto-Organize
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setSubTab('overview');
                onRunScan();
              }}
              disabled={scanning}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-semibold text-xs cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`} />
              {scanning ? 'Scanning Mods...' : 'Run Full Health Scan'}
            </button>
          </div>
        </div>

        {/* Phase 8 Sub-Tabs */}
        <div className="flex items-center gap-1.5 flex-wrap pt-1">
          {[
            { id: 'overview' as const, label: 'Health & Caches', icon: <ShieldAlert className="w-3.5 h-3.5" /> },
            { id: 'crashes' as const, label: 'Crash Analyzer', icon: <Bug className="w-3.5 h-3.5" /> },
            { id: 'dependencies' as const, label: 'Dependencies & Meshes', icon: <Link2 className="w-3.5 h-3.5" /> },
            { id: 'tray' as const, label: 'Tray CC Inspector', icon: <Home className="w-3.5 h-3.5" /> },
            { id: 'fresh_start' as const, label: 'Fresh Start & Backups', icon: <RotateCcw className="w-3.5 h-3.5" /> },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                subTab === tab.id
                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-200'
                  : 'bg-slate-950/60 border-slate-800 text-slate-400 hover:text-slate-200 hover:bg-slate-800/70'
              }`}
            >
              {tab.icon}
              {tab.label}
            </button>
          ))}
        </div>

        {/* Live Worker Health Scan Progress */}
        {showProgress && (
          <div className="rounded-lg bg-slate-950/90 border border-emerald-500/30 px-3 py-2 space-y-1.5">
            <div className="flex items-center justify-between text-[11px] text-emerald-200 gap-2">
              <span className="truncate font-medium">
                {scanProgress.phase}
                {scanProgress.detail ? ` — ${scanProgress.detail}` : ''}
              </span>
              <span className="tabular-nums text-emerald-300 shrink-0">
                {progressPct !== null
                  ? `${scanProgress.current.toLocaleString()} / ${scanProgress.total.toLocaleString()} (${progressPct}%)`
                  : 'Working...'}
              </span>
            </div>
            <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-emerald-400 transition-all duration-150"
                style={{ width: `${progressPct ?? 30}%` }}
              />
            </div>
          </div>
        )}
      </header>

      <div className="flex-1 overflow-y-auto p-5 space-y-5">
        {subTab === 'crashes' && (
          <CrashAnalyzerPanel
            result={exceptionScanResult}
            onResultChange={onExceptionScanResultChange}
            onDisableFile={onDisableFile}
            onOpenUrlInBrowser={(url) => onOpenUrlInBrowser?.(url)}
            onNotify={(msg, tone) => onNotify?.(msg, tone)}
          />
        )}

        {subTab === 'dependencies' && (
          <DependenciesMeshesPanel
            report={dependenciesReport}
            onReportChange={onDependenciesReportChange}
            onEnableFile={(fileId) => onEnableFile?.(fileId)}
            onOpenUrlInBrowser={(url) => onOpenUrlInBrowser?.(url)}
            onRefreshVault={onRefreshVault}
            onNotify={(msg, tone) => onNotify?.(msg, tone)}
          />
        )}

        {subTab === 'tray' && (
          <TrayInspectorPanel
            report={trayReport}
            onReportChange={onTrayReportChange}
            onEnableFile={(fileId) => onEnableFile?.(fileId)}
            onNotify={(msg, tone) => onNotify?.(msg, tone)}
          />
        )}

        {subTab === 'fresh_start' && (
          <FreshStartAndBackupsPanel
            onOpenUrlInBrowser={(url) => onOpenUrlInBrowser?.(url)}
            onRefreshVault={async () => {
              if (onRefreshVault) await onRefreshVault();
            }}
            onNotify={(msg, tone) => onNotify?.(msg, tone)}
          />
        )}

        {subTab === 'overview' && (
          <>
        {/* Patch Day Assistant Card */}
        {gamePatchStatus && (
          <section
            className={`rounded-xl border p-4 flex items-center justify-between gap-4 flex-wrap ${
              gamePatchStatus.patchDetected
                ? 'border-amber-500/45 bg-amber-500/10'
                : 'border-slate-800 bg-slate-900/60'
            }`}
          >
            <div className="space-y-0.5">
              <div className="text-sm font-semibold text-slate-100 flex items-center gap-2 flex-wrap">
                <FileCode2
                  className={`w-4 h-4 ${
                    gamePatchStatus.patchDetected ? 'text-amber-400' : 'text-sky-400'
                  }`}
                />
                Sims 4 Patch Day Assistant
                {gamePatchStatus.currentGameVersion && (
                  <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-slate-950 border border-slate-700 text-slate-200">
                    v{gamePatchStatus.currentGameVersion}
                  </span>
                )}
                {gamePatchStatus.installedGameVersion &&
                  gamePatchStatus.launchedGameVersion &&
                  gamePatchStatus.installedGameVersion !== gamePatchStatus.launchedGameVersion && (
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-500/40 text-amber-200 font-semibold">
                      Pre-Launch Patch (last launched v{gamePatchStatus.launchedGameVersion})
                    </span>
                  )}
              </div>
              <p className="text-[11px] text-slate-400">
                {gamePatchStatus.patchDetected
                  ? gamePatchStatus.installedGameVersion &&
                    gamePatchStatus.launchedGameVersion &&
                    gamePatchStatus.installedGameVersion !== gamePatchStatus.launchedGameVersion
                    ? `Installed game updated to v${gamePatchStatus.installedGameVersion} (last launched v${gamePatchStatus.launchedGameVersion})! Safely disable .ts4script mods before launching and check for updates.`
                    : `Game updated from v${gamePatchStatus.lastSeenGameVersion} → v${gamePatchStatus.currentGameVersion}! Safely disable .ts4script mods (auto-saves a Mod Profile first) and check for updates.`
                  : `${gamePatchStatus.enabledScriptCount} of ${gamePatchStatus.totalScriptCount} script mod(s) enabled. Run Patch Day prep anytime before or after a Sims 4 update.`}
              </p>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              {onPatchDisableScripts && gamePatchStatus.enabledScriptCount > 0 && (
                <button
                  type="button"
                  onClick={() => void onPatchDisableScripts()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-200 text-xs font-medium cursor-pointer"
                >
                  <PowerOff className="w-3.5 h-3.5" />
                  Disable Scripts (Safe Backup)
                </button>
              )}
              {onCheckAllModUpdates && (
                <button
                  type="button"
                  onClick={onCheckAllModUpdates}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-medium cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Check All Updates
                </button>
              )}
            </div>
          </section>
        )}

        {/* Safe Sims 4 Game Cache Cleaner (always accessible) */}
        <section className="rounded-xl border border-emerald-500/25 bg-slate-900/70 p-4 space-y-3">
          <div className="flex items-start justify-between gap-4 flex-wrap">
            <div>
              <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-emerald-400" />
                Sims 4 Game Cache Cleaner
              </h2>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Clear <code>localthumbcache.package</code> and temporary caches after updating or
                removing mods. Moves files safely to the Windows Recycle Bin — never touches{' '}
                <code>saves/</code>, <code>Tray/</code>, <code>Mods/</code>, or{' '}
                <code>Options.ini</code>.
              </p>
              {cacheReport?.gameDataDir && (
                <div className="text-[11px] text-slate-500 mt-1 flex items-center gap-1.5">
                  <HardDrive className="w-3 h-3" />
                  <span className="truncate">{cacheReport.gameDataDir}</span>
                </div>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={onRefreshCache}
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 cursor-pointer"
                title="Refresh cache sizes"
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                disabled={!hasAnythingToClean || cleaningCache}
                onClick={() => onCleanCache(includeExceptionLogs)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 font-semibold text-xs cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {cleaningCache
                  ? 'Cleaning...'
                  : hasAnythingToClean
                    ? `Clean Cache (${formatBytes(cleanableBytes)})`
                    : 'Cache Already Clean'}
              </button>
            </div>
          </div>

          {!cacheReport?.gameDataDir ? (
            <p className="text-xs text-slate-500">
              No Sims 4 user-data folder detected yet (usually{' '}
              <code>Documents\Electronic Arts\The Sims 4</code>).
            </p>
          ) : (
            <div className="space-y-2.5">
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
                {cacheItems.map((item) => (
                  <div
                    key={item.id}
                    className={`px-3 py-2 rounded-lg border text-xs flex items-center justify-between gap-2 ${
                      item.exists
                        ? 'bg-slate-950/70 border-slate-800 text-slate-200'
                        : 'bg-slate-950/30 border-slate-800/50 text-slate-500'
                    }`}
                    title={item.description}
                  >
                    <div className="min-w-0">
                      <div className="font-mono text-[11px] truncate">{item.label}</div>
                      <div className="text-[10px] text-slate-500">
                        {item.exists
                          ? `${item.fileCount} file${item.fileCount === 1 ? '' : 's'}`
                          : 'Clean'}
                      </div>
                    </div>
                    <span
                      className={`text-[11px] tabular-nums shrink-0 ${
                        item.exists ? 'text-emerald-300 font-medium' : 'text-slate-600'
                      }`}
                    >
                      {item.exists ? formatBytes(item.sizeBytes) : '0 B'}
                    </span>
                  </div>
                ))}
              </div>

              {exceptionItems.length > 0 && (
                <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none pt-0.5">
                  <input
                    type="checkbox"
                    checked={includeExceptionLogs}
                    onChange={(e) => setIncludeExceptionLogs(e.target.checked)}
                    className="accent-emerald-500"
                  />
                  <span>
                    Also clear <strong>{exceptionItems.length}</strong> old{' '}
                    <code>lastException*.txt</code> log{exceptionItems.length === 1 ? '' : 's'} (
                    {formatBytes(cacheReport.totalExceptionBytes)})
                  </span>
                </label>
              )}
            </div>
          )}
        </section>

        {/* Cached In-App Browser Downloads Cleaner */}
        <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 flex items-center justify-between gap-3 flex-wrap">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <HardDrive className="w-4 h-4 text-sky-400" />
              Cached In-App Downloads
            </h2>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Archives downloaded through the In-App Browser are cached so 1-click{' '}
              <strong>Reinstall</strong> works without re-downloading. Clear anytime to reclaim disk
              space (moves to Recycle Bin).
            </p>
            {downloadCacheReport && (
              <p className="text-[11px] text-slate-300 mt-1">
                {downloadCacheReport.fileCount === 0 ? (
                  <span className="text-slate-500">Download cache is empty (0 B).</span>
                ) : (
                  <>
                    <strong>{downloadCacheReport.folderCount}</strong> cached download
                    {downloadCacheReport.folderCount === 1 ? '' : 's'} (
                    <strong className="text-sky-300">
                      {formatBytes(downloadCacheReport.totalBytes)}
                    </strong>
                    )
                  </>
                )}
              </p>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onRefreshDownloadCache}
              className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 cursor-pointer"
              title="Refresh download cache size"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={
                cleaningDownloadCache ||
                !downloadCacheReport ||
                downloadCacheReport.fileCount === 0
              }
              onClick={onCleanDownloadCache}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 disabled:opacity-40 border border-sky-500/40 text-sky-200 font-semibold text-xs cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              {cleaningDownloadCache
                ? 'Clearing...'
                : downloadCacheReport && downloadCacheReport.fileCount > 0
                  ? `Clear Downloads (${formatBytes(downloadCacheReport.totalBytes)})`
                  : 'Cache Empty'}
            </button>
          </div>
        </section>

        {/* Instant Depth Warnings (available immediately from Mods/ scan even before a Full Health Scan) */}
        {!report && liveDepthIssues.length > 0 && (
          <section className="rounded-xl border border-amber-500/35 bg-slate-900/60 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div>
                <h2 className="text-sm font-semibold text-amber-200 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-400" />
                  Script &amp; Package Subfolder Depth Guard ({liveDepthIssues.length})
                </h2>
                <p className="text-[11px] text-slate-400">
                  Detected immediately from your last library scan — limits from Resource.cfg:{' '}
                  <code>.ts4script</code> max {maxScriptDepth} subfolder deep, <code>.package</code>{' '}
                  max {maxPackageDepth} subfolders deep.
                </p>
              </div>
            </div>
            <div className="space-y-2">
              {liveDepthIssues.map((issue) => (
                <div
                  key={issue.fileId}
                  className="flex items-center justify-between gap-3 p-3 rounded-lg bg-amber-950/20 border border-amber-500/30 text-xs"
                >
                  <div className="space-y-0.5 min-w-0">
                    <div className="font-mono text-amber-200 break-all">{issue.relPath}</div>
                    <div className="text-[11px] text-slate-400">
                      Depth <strong className="text-amber-300">{issue.currentDepth}</strong> (max{' '}
                      {issue.maxAllowedDepth}) → Suggested:{' '}
                      <code className="text-emerald-300">{issue.suggestedRelPath}</code>
                      {issue.pairedRelPaths.length > 0 && (
                        <span>
                          {' '}
                          (will also move {issue.pairedRelPaths.length} paired file
                          {issue.pairedRelPaths.length === 1 ? '' : 's'} together)
                        </span>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onFixDepth(issue.fileId)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs cursor-pointer shrink-0"
                  >
                    <Wrench className="w-3.5 h-3.5" />
                    1-Click Fix
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}

        {!report ? (
          <div className="rounded-xl border border-dashed border-slate-800 p-12 text-center space-y-3">
            <ShieldAlert className="w-10 h-10 text-slate-600 mx-auto" />
            <p className="text-sm text-slate-300 font-medium">Run a Full Health Scan</p>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              Checks for script mods buried too deep, byte-identical duplicate CC files, active DBPF
              &amp; <code>.ts4script</code> conflicts, and leftover empty folders in a background
              worker thread.
            </p>
          </div>
        ) : (
          <>
            {/* Summary Cards */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <StatCard
                label="Depth Warnings"
                value={report.depthIssues.length}
                tone={report.depthIssues.length > 0 ? 'amber' : 'emerald'}
                icon={<AlertTriangle className="w-4 h-4" />}
              />
              <StatCard
                label="Duplicate Groups"
                value={report.duplicateGroups.length}
                tone={report.duplicateGroups.length > 0 ? 'sky' : 'emerald'}
                icon={<Copy className="w-4 h-4" />}
              />
              <StatCard
                label="Real Mod Conflicts"
                value={conflictStats.overrides}
                sublabel={
                  conflictStats.shared > 0
                    ? `${conflictStats.shared.toLocaleString()} harmless shared`
                    : undefined
                }
                tone={conflictStats.overrides > 0 ? 'rose' : 'emerald'}
                icon={<Layers className="w-4 h-4" />}
              />
              <StatCard
                label="Empty Folders"
                value={report.emptyFolders.length}
                tone={report.emptyFolders.length > 0 ? 'slate' : 'emerald'}
                icon={<FolderMinus className="w-4 h-4" />}
              />
            </div>

            {/* Known Incompatibilities & Sim Skeleton Rig (_RIG) Advisories */}
            {(() => {
              const allAdv = report.compatibilityAdvisories ?? [];
              const dismissedAdvSet = new Set(dismissedAdvisories);
              const activeAdv = allAdv.filter((a) => !dismissedAdvSet.has(a.id));
              const hiddenAdv = allAdv.filter((a) => dismissedAdvSet.has(a.id));
              if (allAdv.length === 0) return null;
              return (
                <section className="rounded-xl border border-rose-500/35 bg-rose-950/15 p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div>
                      <h2 className="text-sm font-semibold text-rose-200 flex items-center gap-2">
                        <ShieldAlert className="w-4 h-4 text-rose-400" />
                        Known Mod Incompatibilities &amp; Sim Rig (_RIG) Advisories ({activeAdv.length})
                      </h2>
                      <p className="text-[11px] text-slate-400">
                        Context-aware compatibility warnings and binary Sim Skeleton Rig (<code>_RIG</code>)
                        conflict checks (only triggered when the conflicting mods are both active).
                      </p>
                    </div>
                    {hiddenAdv.length > 0 && onRestoreAdvisory && (
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {hiddenAdv.map((h) => (
                          <button
                            key={h.id}
                            type="button"
                            onClick={() => onRestoreAdvisory(h.id)}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[10px] text-slate-300 cursor-pointer"
                          >
                            <Eye className="w-3 h-3" />
                            Restore &ldquo;{h.title}&rdquo;
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {activeAdv.length === 0 ? (
                    <AllClear label="All compatibility advisories are currently dismissed." />
                  ) : (
                    <div className="space-y-2.5">
                      {activeAdv.map((adv) => (
                        <div
                          key={adv.id}
                          className={`rounded-lg border p-3 space-y-2 text-xs ${
                            adv.severity === 'high'
                              ? 'border-rose-500/45 bg-rose-950/35'
                              : 'border-amber-500/40 bg-amber-950/25'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-3 flex-wrap">
                            <div className="space-y-1 min-w-0 flex-1">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span
                                  className={`text-[10px] px-1.5 py-0.2 rounded-full font-semibold uppercase ${
                                    adv.severity === 'high'
                                      ? 'bg-rose-500/25 text-rose-200 border border-rose-500/40'
                                      : 'bg-amber-500/25 text-amber-200 border border-amber-500/40'
                                  }`}
                                >
                                  {adv.severity === 'high' ? 'High Risk' : 'Warning'}
                                </span>
                                <span className="font-semibold text-slate-100">{adv.title}</span>
                                {adv.triggerLabel && (
                                  <span className="text-[10px] px-1.5 py-0.2 rounded bg-slate-900/90 border border-slate-700 text-slate-300">
                                    Active: {adv.triggerLabel}
                                  </span>
                                )}
                              </div>
                              <p className="text-[11px] text-slate-300 leading-relaxed">
                                {adv.explanation}
                              </p>
                              {adv.guidanceNote && (
                                <p className="text-[11px] text-emerald-300/90">
                                  Tip: {adv.guidanceNote}
                                </p>
                              )}
                            </div>
                            {onDismissAdvisory && (
                              <button
                                type="button"
                                onClick={() => onDismissAdvisory(adv.id)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-900/80 hover:bg-slate-800 border border-slate-700 text-[10px] text-slate-400 hover:text-slate-200 cursor-pointer shrink-0"
                              >
                                <EyeOff className="w-3 h-3" />
                                Dismiss
                              </button>
                            )}
                          </div>

                          <div className="space-y-1.5 pt-1">
                            {adv.files.map((f) => (
                              <div
                                key={f.fileId}
                                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-slate-950/75 border border-slate-800"
                              >
                                <div className="min-w-0">
                                  <div className="font-mono text-[11px] text-slate-100 truncate">
                                    Mods/{f.relPath}
                                  </div>
                                  <div className="text-[10px] text-slate-400">{f.reason}</div>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  {!f.isDisabled && (
                                    <button
                                      type="button"
                                      onClick={() => onDisableFile(f.fileId)}
                                      className="inline-flex items-center gap-1 px-2 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-200 text-[11px] font-medium cursor-pointer"
                                    >
                                      <PowerOff className="w-3 h-3" />
                                      Disable (*OFF)
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => onTrashFile(f.fileId)}
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-rose-200 text-[11px] cursor-pointer"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                    Recycle Bin
                                  </button>
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              );
            })()}

            {/* 1. Script & Package Depth Guard */}
            <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-400" />
                    Script &amp; Package Subfolder Depth Guard
                  </h2>
                  <p className="text-[11px] text-slate-400">
                    Limits from Resource.cfg: <code>.ts4script</code> max {report.maxScriptDepth}{' '}
                    subfolder deep, <code>.package</code> max {report.maxPackageDepth} subfolders
                    deep.
                  </p>
                </div>
              </div>

              {report.depthIssues.length === 0 ? (
                <AllClear label="Every script mod and package file is within safe subfolder depth." />
              ) : (
                <div className="space-y-2">
                  {report.depthIssues.map((issue) => (
                    <div
                      key={issue.fileId}
                      className="flex items-center justify-between gap-3 p-3 rounded-lg bg-amber-950/20 border border-amber-500/30 text-xs"
                    >
                      <div className="space-y-0.5 min-w-0">
                        <div className="font-mono text-amber-200 break-all">{issue.relPath}</div>
                        <div className="text-[11px] text-slate-400">
                          Depth <strong className="text-amber-300">{issue.currentDepth}</strong>{' '}
                          (max {issue.maxAllowedDepth}) → Suggested:{' '}
                          <code className="text-emerald-300">{issue.suggestedRelPath}</code>
                          {issue.pairedRelPaths.length > 0 && (
                            <span>
                              {' '}
                              (will also move {issue.pairedRelPaths.length} paired file
                              {issue.pairedRelPaths.length === 1 ? '' : 's'} together)
                            </span>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onFixDepth(issue.fileId)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs cursor-pointer shrink-0"
                      >
                        <Wrench className="w-3.5 h-3.5" />
                        1-Click Fix
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* 2. Duplicate Finder */}
            <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 space-y-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                  <Copy className="w-4 h-4 text-sky-400" />
                  SHA-256 Duplicate Finder
                </h2>
                <p className="text-[11px] text-slate-400">
                  Compares actual file contents so renamed duplicates and duplicate{' '}
                  <code>*OFF</code> copies are caught automatically.
                </p>
              </div>

              {report.duplicateGroups.length === 0 ? (
                <AllClear label="No duplicate files detected." />
              ) : (
                <div className="space-y-3">
                  {report.duplicateGroups.map((group) => (
                    <div
                      key={group.sha256}
                      className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 space-y-2"
                    >
                      <div className="flex items-center justify-between text-[11px] text-slate-400">
                        <span>
                          {group.files.length} identical copies • {formatBytes(group.sizeBytes)}{' '}
                          each
                        </span>
                        <span className="font-mono text-[10px] text-slate-600">
                          SHA-256: {group.sha256.slice(0, 12)}…
                        </span>
                      </div>
                      <div className="space-y-1.5">
                        {group.files.map((f, idx) => (
                          <div
                            key={f.id}
                            className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-slate-900 text-xs"
                          >
                            <div className="font-mono text-[11px] text-slate-200 truncate flex items-center gap-2">
                              {idx === 0 && (
                                <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 font-sans text-[10px]">
                                  Keep?
                                </span>
                              )}
                              <span>{f.relPath}</span>
                              {f.isDisabled && (
                                <span className="px-1.5 py-0.5 rounded bg-violet-500/20 text-violet-300 font-sans text-[10px]">
                                  OFF
                                </span>
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={() => onTrashFile(f.id)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-200 text-[11px] cursor-pointer shrink-0"
                            >
                              <Trash2 className="w-3 h-3" />
                              Recycle
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* 3. DBPF TGI Conflict Scanner */}
            <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 space-y-3">
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div>
                  <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                    <Layers className="w-4 h-4 text-rose-400" />
                    DBPF &amp; Script Module Conflict Scanner
                  </h2>
                  <p className="text-[11px] text-slate-400">
                    Compares resource payloads inside active <code>.package</code> files and Python
                    modules inside active <code>.ts4script</code> archives to separate real
                    overriding or mutually exclusive variant conflicts from harmless shared files.
                  </p>
                </div>

                {report.conflictGroups.length > 0 && (
                  <div className="flex items-center gap-1 p-0.5 rounded-lg bg-slate-950 border border-slate-800 text-[11px]">
                    <button
                      type="button"
                      onClick={() => {
                        setConflictKindFilter('override');
                        setConflictTypeFilter('all');
                        setConflictVisibleCount(50);
                      }}
                      className={`px-2.5 py-1 rounded-md font-medium cursor-pointer transition-colors ${
                        conflictKindFilter === 'override'
                          ? 'bg-rose-500/20 text-rose-200 border border-rose-500/40'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Real Overrides ({conflictStats.overrides.toLocaleString()})
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setConflictKindFilter('identical_shared');
                        setConflictTypeFilter('all');
                        setConflictVisibleCount(50);
                      }}
                      className={`px-2.5 py-1 rounded-md font-medium cursor-pointer transition-colors ${
                        conflictKindFilter === 'identical_shared'
                          ? 'bg-sky-500/20 text-sky-200 border border-sky-500/40'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Harmless Shared ({conflictStats.shared.toLocaleString()})
                    </button>
                    {conflictStats.dismissed > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setConflictKindFilter('dismissed');
                          setConflictTypeFilter('all');
                          setConflictVisibleCount(50);
                        }}
                        className={`px-2.5 py-1 rounded-md font-medium cursor-pointer transition-colors ${
                          conflictKindFilter === 'dismissed'
                            ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/40'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        Expected / Dismissed ({conflictStats.dismissed.toLocaleString()})
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setConflictKindFilter('all');
                        setConflictTypeFilter('all');
                        setConflictVisibleCount(50);
                      }}
                      className={`px-2.5 py-1 rounded-md font-medium cursor-pointer transition-colors ${
                        conflictKindFilter === 'all'
                          ? 'bg-slate-800 text-slate-100 border border-slate-700'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      All ({conflictStats.total.toLocaleString()})
                    </button>
                  </div>
                )}
              </div>

              {conflictKindFilter === 'dismissed' && dismissedConflicts.length > 0 && (
                <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-emerald-950/25 border border-emerald-500/25 text-xs text-emerald-200">
                  <span>
                    Showing overrides you marked as intentional/expected (hidden from active warning
                    counts).
                  </span>
                  <button
                    type="button"
                    onClick={onClearDismissedConflicts}
                    className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-[11px] font-medium cursor-pointer shrink-0"
                  >
                    Restore All ({dismissedConflicts.length})
                  </button>
                </div>
              )}

              {report.conflictGroups.length > 0 && (
                <div className="flex items-center gap-2 flex-wrap">
                  <div className="relative flex-1 min-w-[200px]">
                    <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={conflictSearch}
                      onChange={(e) => {
                        setConflictSearch(e.target.value);
                        setConflictVisibleCount(50);
                      }}
                      placeholder="Filter conflicts by file, folder, creator, module name, or TGI hex..."
                      className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 focus:border-emerald-500/50 focus:outline-none text-xs text-slate-100 placeholder:text-slate-500"
                    />
                  </div>
                  <select
                    value={conflictTypeFilter}
                    onChange={(e) => {
                      setConflictTypeFilter(e.target.value);
                      setConflictVisibleCount(50);
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-300 focus:outline-none"
                  >
                    <option value="all">All Resource Types</option>
                    {conflictStats.types.map(([name, count]) => (
                      <option key={name} value={name}>
                        {name} ({count})
                      </option>
                    ))}
                  </select>
                  <select
                    value={conflictScopeFilter}
                    onChange={(e) => {
                      setConflictScopeFilter(e.target.value as 'all' | 'cross' | 'same');
                      setConflictVisibleCount(50);
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-300 focus:outline-none"
                  >
                    <option value="all">All Folders</option>
                    <option value="cross">Cross-Mod Conflicts Only</option>
                    <option value="same">Same-Folder Conflicts Only</option>
                  </select>
                </div>
              )}

              {report.conflictGroups.length === 0 ? (
                <AllClear label="No active DBPF or script module conflicts found." />
              ) : filteredConflicts.length === 0 ? (
                <AllClear
                  label={
                    conflictKindFilter === 'override' &&
                    !conflictSearch.trim() &&
                    conflictTypeFilter === 'all' &&
                    conflictScopeFilter === 'all'
                      ? `No real overriding conflicts found! (${conflictStats.shared.toLocaleString()} harmless identical shared resources hidden.)`
                      : 'No conflicts match the current filter.'
                  }
                />
              ) : (
                <div className="space-y-2.5">
                  {filteredConflicts.slice(0, conflictVisibleCount).map((conflict) => {
                    const isShared = conflict.conflictKind === 'identical_shared';
                    const isScriptConflict =
                      conflict.typeHex === 'SCRIPT' ||
                      conflict.resourceKey.toUpperCase().startsWith('SCRIPT:');
                    const isDismissed = dismissedSet.has(conflict.resourceKey);
                    return (
                      <div
                        key={conflict.resourceKey}
                        className={`rounded-lg border p-3 space-y-2 ${
                          isDismissed
                            ? 'border-emerald-500/25 bg-emerald-950/10'
                            : isShared
                              ? 'border-sky-500/25 bg-sky-950/10'
                              : 'border-rose-500/25 bg-rose-950/15'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 text-xs flex-wrap">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span
                              className={`font-semibold ${
                                isDismissed
                                  ? 'text-emerald-200'
                                  : isShared
                                    ? 'text-sky-200'
                                    : 'text-rose-200'
                              }`}
                            >
                              {conflict.typeName}
                            </span>
                            {isDismissed ? (
                              <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 font-medium">
                                Marked Expected Override
                              </span>
                            ) : isShared ? (
                              <span className="text-[10px] px-2 py-0.5 rounded-full bg-sky-500/15 border border-sky-500/35 text-sky-300 font-medium">
                                {isScriptConflict ? 'Shared Helper (Harmless)' : 'Identical Bytes (Harmless)'}
                              </span>
                            ) : (
                              <span className="text-[10px] px-2 py-0.5 rounded-full bg-rose-500/15 border border-rose-500/35 text-rose-300 font-medium">
                                {isScriptConflict ? 'Script Module Conflict' : 'Different Data (Override)'}
                              </span>
                            )}
                            <span className="text-[10px] px-2 py-0.5 rounded-full bg-slate-800 border border-slate-700 text-slate-400">
                              {conflict.sameFolder ? 'Same Top Folder' : 'Cross-Mod'} •{' '}
                              {conflict.files.length} files
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-[11px] text-slate-400">
                              {conflict.resourceKey}
                            </span>
                            {isDismissed ? (
                              <button
                                type="button"
                                onClick={() => onRestoreConflict(conflict.resourceKey)}
                                title="Restore this override to active Real Overrides warnings"
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-[11px] cursor-pointer"
                              >
                                <Eye className="w-3 h-3" />
                                Restore
                              </button>
                            ) : (
                              !isShared && (
                                <button
                                  type="button"
                                  onClick={() => onDismissConflict(conflict.resourceKey)}
                                  title="Mark this as an intentional addon override (hides it from active warnings; reversible anytime)"
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 hover:text-emerald-200 text-[11px] cursor-pointer"
                                >
                                  <EyeOff className="w-3 h-3" />
                                  Mark Expected
                                </button>
                              )
                            )}
                          </div>
                        </div>

                        {conflict.hint && (
                          <div
                            className={`flex items-start gap-1.5 px-2.5 py-1.5 rounded-md border text-[11px] ${
                              isShared
                                ? 'bg-sky-950/30 border-sky-500/25 text-sky-200/90'
                                : 'bg-amber-950/30 border-amber-500/30 text-amber-200/95'
                            }`}
                          >
                            <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                            <span>{conflict.hint}</span>
                          </div>
                        )}

                        <div className="space-y-1.5">
                          {conflict.files.map((f) => (
                            <div
                              key={f.fileId}
                              className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded text-xs ${
                                f.isLoadOrderWinner && !isShared
                                  ? 'bg-emerald-950/40 border border-emerald-500/30'
                                  : 'bg-slate-950/80'
                              }`}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <span
                                  className="font-mono text-[11px] text-slate-200 truncate"
                                  title={f.relPath}
                                >
                                  {f.relPath}
                                </span>
                                {f.isLoadOrderWinner && !isShared && (
                                  <span
                                    title="The Sims 4 loads .package files alphabetically by path, and the last file loaded wins this resource override (Z beats A)."
                                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-[10px] font-medium shrink-0"
                                  >
                                    <Crown className="w-2.5 h-2.5" />
                                    Load Order Winner
                                  </span>
                                )}
                              </div>
                              <button
                                type="button"
                                onClick={() => onDisableFile(f.fileId)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-violet-500/20 hover:bg-violet-500/30 border border-violet-500/40 text-violet-200 text-[11px] cursor-pointer shrink-0"
                              >
                                <PowerOff className="w-3 h-3" />
                                Disable (*OFF)
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })}

                  {filteredConflicts.length > conflictVisibleCount && (
                    <div className="flex items-center justify-between gap-3 pt-1 flex-wrap">
                      <p className="text-[11px] text-slate-400">
                        Showing {conflictVisibleCount.toLocaleString()} of{' '}
                        {filteredConflicts.length.toLocaleString()} matching conflict group
                        {filteredConflicts.length === 1 ? '' : 's'}.
                      </p>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setConflictVisibleCount((c) => c + 50)}
                          className="px-3 py-1 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-medium cursor-pointer"
                        >
                          Show 50 More
                        </button>
                        <button
                          type="button"
                          onClick={() => setConflictVisibleCount(filteredConflicts.length)}
                          className="px-3 py-1 rounded-md bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 text-xs cursor-pointer"
                        >
                          Show All ({filteredConflicts.length.toLocaleString()})
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* 4. Empty Folder Cleaner */}
            <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                    <FolderMinus className="w-4 h-4 text-slate-300" />
                    Empty Folder Cleaner
                  </h2>
                  <p className="text-[11px] text-slate-400">
                    Removes leftover empty subdirectories after deleting or reorganizing mods.
                  </p>
                </div>
                {report.emptyFolders.length > 0 && (
                  <button
                    type="button"
                    onClick={onCleanEmptyFolders}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 text-xs font-medium cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Remove All ({report.emptyFolders.length})
                  </button>
                )}
              </div>

              {report.emptyFolders.length === 0 ? (
                <AllClear label="No empty folders in your Mods directory." />
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {report.emptyFolders.map((dir) => (
                    <span
                      key={dir}
                      className="px-2 py-1 rounded bg-slate-950 border border-slate-800 font-mono text-[11px] text-slate-300"
                    >
                      {dir}/
                    </span>
                  ))}
                </div>
              )}
            </section>
          </>
        )}
          </>
        )}
      </div>
    </div>
  );
};

const StatCard: React.FC<{
  label: string;
  value: number;
  sublabel?: string;
  tone: 'emerald' | 'amber' | 'sky' | 'rose' | 'slate';
  icon: React.ReactNode;
}> = ({ label, value, sublabel, tone, icon }) => {
  const styles = {
    emerald: 'border-emerald-500/30 text-emerald-300 bg-emerald-500/5',
    amber: 'border-amber-500/40 text-amber-300 bg-amber-500/10',
    sky: 'border-sky-500/30 text-sky-300 bg-sky-500/10',
    rose: 'border-rose-500/30 text-rose-300 bg-rose-500/10',
    slate: 'border-slate-700 text-slate-300 bg-slate-900',
  }[tone];

  return (
    <div className={`rounded-xl border p-3.5 flex items-center justify-between ${styles}`}>
      <div>
        <div className="text-[11px] uppercase tracking-wider opacity-80">{label}</div>
        <div className="text-2xl font-bold tabular-nums mt-0.5">{value.toLocaleString()}</div>
        {sublabel && <div className="text-[10px] opacity-75 mt-0.5">{sublabel}</div>}
      </div>
      <div className="opacity-80">{icon}</div>
    </div>
  );
};

const AllClear: React.FC<{ label: string }> = ({ label }) => (
  <div className="flex items-center gap-2 text-xs text-emerald-400/90 py-1">
    <CheckCircle2 className="w-4 h-4 shrink-0" />
    <span>{label}</span>
  </div>
);
