import React, { useEffect, useMemo, useState } from 'react';
import {
  Bug,
  RefreshCw,
  Trash2,
  PowerOff,
  Power,
  ExternalLink,
  AlertTriangle,
  CheckCircle2,
  Package,
  Home,
  Users,
  Box,
  Search,
  RotateCcw,
  FolderOpen,
  ShieldCheck,
  Download,
  Upload,
  Share2,
  HardDrive,
  FileCode2,
  Loader2,
  Sparkles,
  Link2,
  X,
  Clock,
} from 'lucide-react';
import type {
  DependencyCheckReport,
  ExceptionScanResult,
  FreshStartInspectReport,
  FreshStartSnapshotManifest,
  ModListImportComparison,
  TrayInspectReport,
  TrayItemKind,
} from '../../shared/types';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatScannedAt(iso?: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

// ==================== 1. Crash Analyzer Panel ====================

interface CrashAnalyzerPanelProps {
  result?: ExceptionScanResult | null;
  onResultChange?: (res: ExceptionScanResult) => void;
  onDisableFile: (fileId: number) => void;
  onOpenUrlInBrowser: (url: string) => void;
  onNotify: (msg: string, tone: 'info' | 'success' | 'error') => void;
}

export const CrashAnalyzerPanel: React.FC<CrashAnalyzerPanelProps> = ({
  result: controlledResult,
  onResultChange,
  onDisableFile,
  onOpenUrlInBrowser,
  onNotify,
}) => {
  const [loading, setLoading] = useState(false);
  const [internalResult, setInternalResult] = useState<ExceptionScanResult | null>(null);
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null);

  const result = controlledResult !== undefined ? controlledResult : internalResult;
  const updateResult = (next: ExceptionScanResult) => {
    setInternalResult(next);
    onResultChange?.(next);
  };

  const runScan = async () => {
    setLoading(true);
    try {
      const res = await window.api.scanExceptionLogs();
      updateResult(res);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!result) {
      void runScan();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const lastScannedLabel = formatScannedAt(result?.scannedAt);

  const handleTrashLog = async (absPath: string, fileName: string) => {
    try {
      const ok = await window.api.trashExceptionLog(absPath);
      if (ok) {
        onNotify(`Moved ${fileName} to Recycle Bin.`, 'success');
        await runScan();
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
            <Bug className="w-4 h-4 text-rose-400" />
            LastException &amp; LastUIException Crash Analyzer
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Parses <code className="text-slate-300">lastException*.txt</code>,{' '}
            <code className="text-slate-300">lastUIException*.txt</code>, and BetterExceptions
            reports in your Sims 4 folder to pinpoint implicated mods.
          </p>
        </div>
        <div className="flex items-center gap-2.5 flex-wrap">
          {lastScannedLabel && (
            <span className="inline-flex items-center gap-1 text-[11px] text-slate-400">
              <Clock className="w-3 h-3 text-slate-500" />
              Last scanned {lastScannedLabel}
            </span>
          )}
          <button
            type="button"
            disabled={loading}
            onClick={() => void runScan()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 font-medium cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            {loading ? 'Scanning Logs...' : 'Rescan Exception Logs'}
          </button>
        </div>
      </div>

      {!result || result.logs.length === 0 ? (
        <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-8 text-center space-y-2">
          <CheckCircle2 className="w-8 h-8 text-emerald-400 mx-auto" />
          <div className="text-sm font-semibold text-slate-200">No Exception Crash Logs Found</div>
          <p className="text-xs text-slate-400">
            {result?.gameDataDir
              ? `No lastException or lastUIException files detected in ${result.gameDataDir}.`
              : 'Configure your Sims 4 user data folder in Settings to inspect crash logs.'}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {result.logs.map((log) => {
            const expanded = expandedLogId === log.id;
            return (
              <div
                key={log.id}
                className="rounded-xl border border-slate-800 bg-slate-900/70 overflow-hidden"
              >
                <div className="px-4 py-3 flex items-start justify-between gap-3 flex-wrap">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs font-semibold text-slate-100 font-mono">
                        {log.fileName}
                      </span>
                      <span className="text-[10px] px-1.5 py-0.2 rounded bg-rose-500/15 border border-rose-500/30 text-rose-300 font-medium">
                        {log.kind}
                      </span>
                      {log.gameVersion && (
                        <span className="text-[10px] px-1.5 py-0.2 rounded bg-slate-800 text-slate-300 font-mono">
                          Game {log.gameVersion}
                        </span>
                      )}
                      <span className="text-[10px] text-slate-500">
                        {new Date(log.mtimeMs).toLocaleString()} • {formatBytes(log.sizeBytes)}
                      </span>
                    </div>
                    <div className="text-xs text-rose-200/90 font-mono truncate">{log.summary}</div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => setExpandedLogId(expanded ? null : log.id)}
                      className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-300 cursor-pointer"
                    >
                      {expanded ? 'Hide Trace' : 'View Trace'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleTrashLog(log.absPath, log.fileName)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-[11px] text-rose-200 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                      Recycle Bin
                    </button>
                  </div>
                </div>

                {/* Implicated Suspects */}
                <div className="px-4 py-2.5 border-t border-slate-800/80 bg-slate-950/50 space-y-2">
                  {log.suspects.length === 0 ? (
                    <div className="text-[11px] text-slate-400">
                      No custom mod file matched directly in this stack trace (may be a base-game or
                      tuning-only error). Click <strong>View Trace</strong> to inspect the raw
                      traceback.
                    </div>
                  ) : (
                    <>
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-amber-300">
                        Implicated Mods ({log.suspects.length})
                      </div>
                      {log.suspects.map((s, idx) => (
                        <div
                          key={`${log.id}-${idx}`}
                          className="rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2 flex items-center justify-between gap-2 flex-wrap"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span
                                className={`text-[10px] px-1.5 py-0.2 rounded-full font-semibold uppercase ${
                                  s.confidence === 'high'
                                    ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                                    : s.confidence === 'medium'
                                      ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                                      : 'bg-slate-700 text-slate-300'
                                }`}
                              >
                                {s.confidence}
                              </span>
                              <span className="text-xs font-semibold text-slate-100">
                                {s.trackedModName || s.fileName || s.moduleOrHint}
                              </span>
                              {s.author && (
                                <span className="text-[11px] text-slate-400">by {s.author}</span>
                              )}
                              {s.isDisabled && (
                                <span className="text-[10px] px-1.5 py-0.2 rounded bg-violet-500/20 text-violet-300">
                                  Already OFF
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-400 mt-0.5">{s.reason}</div>
                            {s.relPath && (
                              <div className="text-[10px] text-slate-500 font-mono truncate">
                                Mods/{s.relPath}
                              </div>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {s.fileId !== null && !s.isDisabled && (
                              <button
                                type="button"
                                onClick={() => onDisableFile(s.fileId!)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-[11px] text-amber-200 font-medium cursor-pointer"
                              >
                                <PowerOff className="w-3 h-3" />
                                Disable (*OFF)
                              </button>
                            )}
                            {s.sourceUrl && (
                              <button
                                type="button"
                                onClick={() => onOpenUrlInBrowser(s.sourceUrl!)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-sky-500/20 hover:bg-sky-500/30 border border-sky-500/40 text-[11px] text-sky-200 cursor-pointer"
                              >
                                <ExternalLink className="w-3 h-3" />
                                Open Page
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </>
                  )}

                  {expanded && (
                    <pre className="mt-2 p-3 rounded-lg bg-slate-950 border border-slate-800 text-[11px] text-slate-300 font-mono overflow-x-auto max-h-64 whitespace-pre-wrap">
                      {log.excerpt}
                    </pre>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

// ==================== 2. Dependency & Missing Mesh Checker Panel ====================

interface DependenciesMeshesPanelProps {
  report?: DependencyCheckReport | null;
  onReportChange?: (res: DependencyCheckReport) => void;
  onEnableFile: (fileId: number) => void;
  onOpenUrlInBrowser: (url: string) => void;
  onRefreshVault?: () => Promise<void>;
  onNotify: (msg: string, tone: 'info' | 'success' | 'error') => void;
}

export const DependenciesMeshesPanel: React.FC<DependenciesMeshesPanelProps> = ({
  report: controlledReport,
  onReportChange,
  onEnableFile,
  onOpenUrlInBrowser,
  onRefreshVault,
  onNotify,
}) => {
  const [loading, setLoading] = useState(false);
  const [internalReport, setInternalReport] = useState<DependencyCheckReport | null>(null);
  const [removingKey, setRemovingKey] = useState<string | null>(null);

  const report = controlledReport !== undefined ? controlledReport : internalReport;
  const updateReport = (next: DependencyCheckReport) => {
    setInternalReport(next);
    onReportChange?.(next);
  };

  const runCheck = async () => {
    setLoading(true);
    try {
      const res = await window.api.runDependencyAndMeshCheck();
      updateReport(res);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleRemoveDependency = async (
    trackedModId: number,
    trackedModName: string,
    dependencyName: string
  ) => {
    const key = `${trackedModId}:${dependencyName}`;
    setRemovingKey(key);
    try {
      await window.api.removeTrackedModDependency(trackedModId, dependencyName);
      onNotify(`Removed "${dependencyName}" from ${trackedModName}.`, 'info');
      const res = await window.api.runDependencyAndMeshCheck();
      updateReport(res);
      await onRefreshVault?.();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setRemovingKey(null);
    }
  };

  const lastScannedLabel = formatScannedAt(report?.scannedAt);

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
            <Link2 className="w-4 h-4 text-sky-400" />
            Mod Dependencies &amp; Missing Parent Mesh Checker
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Verifies creator-listed &amp; CurseForge required mods (e.g. XML Injector, Lot51 Core
            Library) and scans CAS/Build-Buy recolor <code className="text-slate-300">.package</code>{' '}
            files for missing or disabled (<code className="text-violet-300">*OFF</code>) custom
            parent meshes.
          </p>
        </div>
        <div className="flex items-center gap-2.5 flex-wrap">
          {lastScannedLabel && (
            <span className="inline-flex items-center gap-1 text-[11px] text-slate-400">
              <Clock className="w-3 h-3 text-slate-500" />
              Last scanned {lastScannedLabel}
            </span>
          )}
          <button
            type="button"
            disabled={loading}
            onClick={() => void runCheck()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 font-semibold text-xs cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            {loading ? 'Checking Dependencies & Meshes...' : 'Run Dependency & Mesh Check'}
          </button>
        </div>
      </div>

      {!report ? (
        <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-8 text-center space-y-2">
          <Package className="w-8 h-8 text-slate-600 mx-auto" />
          <div className="text-sm font-medium text-slate-300">Ready to scan your vault</div>
          <p className="text-xs text-slate-500">
            Click <strong>Run Dependency &amp; Mesh Check</strong> to inspect tracked mod
            requirements and DBPF custom mesh references (EA base-game meshes are ignored
            automatically).
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="text-xs text-slate-400">
            Checked <strong className="text-slate-200">{report.checkedTrackedMods}</strong> tracked
            mods and <strong className="text-slate-200">{report.checkedPackages}</strong> active
            packages.
          </div>

          {/* Explicit Mod Dependencies */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
              <div className="text-xs font-semibold text-slate-100">
                Missing / Disabled Required Mods ({report.missingDependencies.length})
              </div>
            </div>
            {report.missingDependencies.length === 0 ? (
              <div className="p-4 text-xs text-emerald-300 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                All recorded mod dependencies are installed and enabled.
              </div>
            ) : (
              <div className="divide-y divide-slate-800">
                {report.missingDependencies.map((d, idx) => (
                  <div
                    key={`${d.trackedModId}-${idx}`}
                    className="px-4 py-2.5 flex items-center justify-between gap-3 flex-wrap text-xs"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span
                          className={`text-[10px] px-1.5 py-0.2 rounded-full font-semibold ${
                            d.status === 'disabled'
                              ? 'bg-violet-500/20 text-violet-300 border border-violet-500/35'
                              : 'bg-amber-500/20 text-amber-300 border border-amber-500/35'
                          }`}
                        >
                          {d.status === 'disabled' ? 'Disabled (*OFF)' : 'Missing'}
                        </span>
                        <span className="font-semibold text-slate-100">{d.dependencyName}</span>
                        <span className="text-slate-400">
                          required by <strong className="text-slate-200">{d.trackedModName}</strong>
                        </span>
                      </div>
                      {d.matchedRelPath && (
                        <div className="text-[11px] text-slate-500 font-mono mt-0.5">
                          Mods/{d.matchedRelPath}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {d.status === 'disabled' && d.matchedFileId !== null && (
                        <button
                          type="button"
                          onClick={async () => {
                            onEnableFile(d.matchedFileId!);
                            setTimeout(() => void runCheck(), 350);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-[11px] text-emerald-200 font-medium cursor-pointer"
                        >
                          <Power className="w-3 h-3" />
                          Enable
                        </button>
                      )}
                      {d.dependencyUrl && (
                        <button
                          type="button"
                          onClick={() => onOpenUrlInBrowser(d.dependencyUrl!)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-sky-500/20 hover:bg-sky-500/30 border border-sky-500/40 text-[11px] text-sky-200 cursor-pointer"
                        >
                          <ExternalLink className="w-3 h-3" />
                          Get Requirement
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={removingKey === `${d.trackedModId}:${d.dependencyName}`}
                        onClick={() =>
                          void handleRemoveDependency(
                            d.trackedModId,
                            d.trackedModName,
                            d.dependencyName
                          )
                        }
                        title="Remove false-positive or unwanted requirement from this tracked mod"
                        className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-800 hover:bg-rose-500/20 border border-slate-700 hover:border-rose-500/40 text-[11px] text-slate-400 hover:text-rose-200 disabled:opacity-50 cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                        Remove
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Missing DBPF Parent Meshes */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
              <div className="text-xs font-semibold text-slate-100">
                Missing / Disabled Custom Parent Meshes ({report.missingMeshes.length})
              </div>
            </div>
            {report.missingMeshes.length === 0 ? (
              <div className="p-4 text-xs text-emerald-300 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                No missing or disabled custom parent meshes detected across active packages.
              </div>
            ) : (
              <div className="divide-y divide-slate-800 max-h-[420px] overflow-y-auto">
                {report.missingMeshes.map((m) => (
                  <div
                    key={`${m.fileId}-${m.resourceKind}`}
                    className="px-4 py-2.5 flex items-center justify-between gap-3 flex-wrap text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span
                          className={`text-[10px] px-1.5 py-0.2 rounded-full font-semibold ${
                            m.status === 'disabled'
                              ? 'bg-violet-500/20 text-violet-300 border border-violet-500/35'
                              : 'bg-amber-500/20 text-amber-300 border border-amber-500/35'
                          }`}
                        >
                          {m.status === 'disabled' ? 'Mesh Disabled (*OFF)' : 'Missing Mesh'}
                        </span>
                        <span className="font-mono text-slate-100 truncate">{m.relPath}</span>
                        <span className="text-[10px] px-1.5 py-0.2 rounded bg-slate-800 text-slate-400">
                          {m.resourceKind === 'CASP_GEOM' ? 'CAS Recolor' : 'Object Recolor'}
                        </span>
                      </div>
                      {m.disabledProviderRelPath ? (
                        <div className="text-[11px] text-violet-300 mt-0.5">
                          Parent mesh found disabled in:{' '}
                          <code className="font-mono">Mods/{m.disabledProviderRelPath}</code>
                        </div>
                      ) : (
                        <div className="text-[10px] text-slate-500 font-mono mt-0.5 truncate">
                          Unresolved TGI: {m.missingKeys.join(', ')}
                        </div>
                      )}
                    </div>
                    {m.status === 'disabled' && m.disabledProviderFileId !== null && (
                      <button
                        type="button"
                        onClick={() => {
                          onEnableFile(m.disabledProviderFileId!);
                          setTimeout(() => void runCheck(), 350);
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-[11px] text-emerald-200 font-medium cursor-pointer shrink-0"
                      >
                        <Power className="w-3 h-3" />
                        Enable Parent Mesh
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

// ==================== 3. Tray / Household & Lot CC Inspector Panel ====================

interface TrayInspectorPanelProps {
  report?: TrayInspectReport | null;
  onReportChange?: (res: TrayInspectReport) => void;
  onEnableFile: (fileId: number) => void;
  onNotify: (msg: string, tone: 'info' | 'success' | 'error') => void;
}

export const TrayInspectorPanel: React.FC<TrayInspectorPanelProps> = ({
  report: controlledReport,
  onReportChange,
  onEnableFile,
  onNotify,
}) => {
  const [loading, setLoading] = useState(false);
  const [internalReport, setInternalReport] = useState<TrayInspectReport | null>(null);
  const [kindFilter, setKindFilter] = useState<'all' | TrayItemKind>('all');
  const [search, setSearch] = useState('');
  const [selectedTrayId, setSelectedTrayId] = useState<string | null>(null);

  const report = controlledReport !== undefined ? controlledReport : internalReport;
  const updateReport = (next: TrayInspectReport) => {
    setInternalReport(next);
    onReportChange?.(next);
  };

  const runInspect = async () => {
    setLoading(true);
    try {
      const res = await window.api.inspectTrayItems();
      updateReport(res);
      if (res.items.length > 0 && !selectedTrayId) {
        setSelectedTrayId(res.items[0].trayId);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setLoading(false);
    }
  };

  const filtered = useMemo(() => {
    const items = report?.items ?? [];
    const q = search.trim().toLowerCase();
    return items.filter((i) => {
      if (kindFilter !== 'all' && i.kind !== kindFilter) return false;
      if (q) {
        const hitName = i.name.toLowerCase().includes(q);
        const hitCreator = i.creatorName.toLowerCase().includes(q);
        const hitSim = (i.simNames ?? []).some((s) => s.toLowerCase().includes(q));
        const hitCc = i.matchedCc.some((c) => c.fileName.toLowerCase().includes(q));
        if (!hitName && !hitCreator && !hitSim && !hitCc) return false;
      }
      return true;
    });
  }, [report, kindFilter, search]);

  const activeItem =
    filtered.find((i) => i.trayId === selectedTrayId) ?? filtered[0] ?? null;

  const lastScannedLabel = formatScannedAt(report?.scannedAt);

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
            <Home className="w-4 h-4 text-emerald-400" />
            Tray / Household &amp; Lot CC Inspector
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Reads saved Households, Lots, and Rooms from your Sims 4{' '}
            <code className="text-slate-300">Tray/</code> folder and cross-references exact CC{' '}
            <code className="text-slate-300">.package</code> files used from{' '}
            <code className="text-slate-300">Mods/</code> (flagging any disabled{' '}
            <code className="text-violet-300">*OFF</code> CC).
          </p>
        </div>
        <div className="flex items-center gap-2.5 flex-wrap">
          {lastScannedLabel && (
            <span className="inline-flex items-center gap-1 text-[11px] text-slate-400">
              <Clock className="w-3 h-3 text-slate-500" />
              Last scanned {lastScannedLabel}
            </span>
          )}
          <button
            type="button"
            disabled={loading}
            onClick={() => void runInspect()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-semibold text-xs cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            {loading ? 'Indexing Tray & Mods...' : 'Scan Tray Folder'}
          </button>
        </div>
      </div>

      {!report ? (
        <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-8 text-center space-y-2">
          <Home className="w-8 h-8 text-slate-600 mx-auto" />
          <div className="text-sm font-medium text-slate-300">
            Inspect which CC packages your Sims &amp; Lots actually use
          </div>
          <p className="text-xs text-slate-500">
            Click <strong>Scan Tray Folder</strong> to cross-reference your{' '}
            <code>Tray/</code> library against your indexed <code>Mods/</code> DBPF resources.
          </p>
        </div>
      ) : report.items.length === 0 ? (
        <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-8 text-center text-xs text-slate-400">
          No saved Households, Lots, or Rooms found in{' '}
          <code>{report.trayDir || 'The Sims 4/Tray'}</code>.
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex items-center gap-2 flex-wrap">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search Households, Lots, creators, or CC filenames..."
                className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-100 focus:border-emerald-500/60 focus:outline-none"
              />
            </div>
            {(['all', 'household', 'lot', 'room'] as const).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setKindFilter(k)}
                className={`px-2.5 py-1 rounded-full text-[11px] font-medium border cursor-pointer capitalize ${
                  kindFilter === k
                    ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-200'
                    : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
                }`}
              >
                {k === 'all' ? `All (${report.items.length})` : `${k}s`}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
            {/* Left list of Tray items */}
            <div className="lg:col-span-5 rounded-xl border border-slate-800 bg-slate-900/60 divide-y divide-slate-800/80 max-h-[520px] overflow-y-auto">
              {filtered.map((item) => {
                const selected = activeItem?.trayId === item.trayId;
                const metaSnippet =
                  item.kind === 'household'
                    ? item.simCount
                      ? `${item.simCount} Sim${item.simCount === 1 ? '' : 's'}`
                      : null
                    : item.lotSize ?? null;
                return (
                  <button
                    key={item.trayId}
                    type="button"
                    onClick={() => setSelectedTrayId(item.trayId)}
                    className={`w-full text-left px-3 py-2.5 transition-colors cursor-pointer flex items-center gap-3 ${
                      selected ? 'bg-emerald-500/15' : 'hover:bg-slate-800/60'
                    }`}
                  >
                    {item.thumbnailDataUrl ? (
                      <img
                        src={item.thumbnailDataUrl}
                        alt={item.name}
                        className="w-11 h-11 rounded-lg object-cover border border-slate-700/80 bg-slate-950 shrink-0"
                      />
                    ) : (
                      <div className="w-11 h-11 rounded-lg border border-slate-800 bg-slate-950 flex items-center justify-center shrink-0">
                        {item.kind === 'household' ? (
                          <Users className="w-4 h-4 text-violet-400" />
                        ) : item.kind === 'lot' ? (
                          <Home className="w-4 h-4 text-emerald-400" />
                        ) : (
                          <Box className="w-4 h-4 text-sky-400" />
                        )}
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-100 truncate">
                          {item.name}
                        </span>
                        <div className="flex items-center gap-1 shrink-0">
                          {item.usesModdedContent && (
                            <span className="text-[9px] px-1.5 py-0.2 rounded bg-sky-500/20 border border-sky-500/35 text-sky-300 font-semibold">
                              CC
                            </span>
                          )}
                          <span className="text-[10px] px-1.5 py-0.2 rounded bg-slate-800 text-slate-300 tabular-nums">
                            {item.matchedCc.length} CC
                          </span>
                        </div>
                      </div>
                      <div className="flex items-center justify-between gap-2 mt-1 text-[11px] text-slate-400">
                        <span className="truncate">
                          {item.creatorName ? `by ${item.creatorName}` : item.kind}
                          {metaSnippet ? ` • ${metaSnippet}` : ''}
                        </span>
                        {item.disabledCcCount > 0 && (
                          <span className="text-violet-300 font-medium shrink-0">
                            {item.disabledCcCount} OFF
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Right detail pane */}
            <div className="lg:col-span-7 rounded-xl border border-slate-800 bg-slate-900/60 p-4 space-y-3 max-h-[520px] overflow-y-auto">
              {activeItem ? (
                <>
                  <div className="flex items-start gap-3.5">
                    {activeItem.thumbnailDataUrl ? (
                      <img
                        src={activeItem.thumbnailDataUrl}
                        alt={activeItem.name}
                        className="w-24 h-24 rounded-xl object-cover border border-slate-700/80 bg-slate-950 shrink-0 shadow-md"
                      />
                    ) : (
                      <div className="w-20 h-20 rounded-xl border border-slate-800 bg-slate-950 flex items-center justify-center shrink-0">
                        {activeItem.kind === 'household' ? (
                          <Users className="w-7 h-7 text-violet-400" />
                        ) : activeItem.kind === 'lot' ? (
                          <Home className="w-7 h-7 text-emerald-400" />
                        ) : (
                          <Box className="w-7 h-7 text-sky-400" />
                        )}
                      </div>
                    )}
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex items-start justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2 flex-wrap">
                          <h3 className="text-sm font-bold text-slate-100">{activeItem.name}</h3>
                          <span className="text-[10px] px-1.5 py-0.2 rounded bg-slate-800 text-slate-300 capitalize">
                            {activeItem.kind}
                          </span>
                          {activeItem.usesModdedContent && (
                            <span className="text-[10px] px-1.5 py-0.2 rounded bg-sky-500/20 border border-sky-500/35 text-sky-300 font-semibold">
                              Uses Custom Content
                            </span>
                          )}
                        </div>
                        <span className="text-[10px] font-mono text-slate-500">
                          {activeItem.trayId} • {formatBytes(activeItem.totalSizeBytes)}
                        </span>
                      </div>

                      {activeItem.creatorName && (
                        <div className="text-xs text-slate-400">
                          Creator:{' '}
                          <strong className="text-slate-200">{activeItem.creatorName}</strong>
                        </div>
                      )}

                      {/* Rich Household / Lot Metadata Chips */}
                      <div className="flex items-center gap-1.5 flex-wrap text-[11px]">
                        {activeItem.simCount != null && activeItem.simCount > 0 && (
                          <span className="px-2 py-0.5 rounded bg-violet-500/15 border border-violet-500/30 text-violet-200">
                            {activeItem.simCount} Sim{activeItem.simCount === 1 ? '' : 's'}
                          </span>
                        )}
                        {activeItem.householdFunds != null && (
                          <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-200 tabular-nums">
                            §{activeItem.householdFunds.toLocaleString()}
                          </span>
                        )}
                        {activeItem.lotSize && (
                          <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-200">
                            {activeItem.lotSize}
                          </span>
                        )}
                        {activeItem.lotPrice != null && activeItem.lotPrice > 0 && (
                          <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-amber-200 tabular-nums">
                            §{activeItem.lotPrice.toLocaleString()}
                          </span>
                        )}
                        {activeItem.bedrooms != null && activeItem.bedrooms > 0 && (
                          <span className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-300">
                            {activeItem.bedrooms} Bed
                          </span>
                        )}
                        {activeItem.bathrooms != null && activeItem.bathrooms > 0 && (
                          <span className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-300">
                            {activeItem.bathrooms} Bath
                          </span>
                        )}
                      </div>

                      {activeItem.simNames && activeItem.simNames.length > 0 && (
                        <div className="text-[11px] text-slate-300">
                          <span className="text-slate-500">Sims:</span>{' '}
                          {activeItem.simNames.join(', ')}
                        </div>
                      )}

                      {activeItem.description && (
                        <p className="text-xs text-slate-400 mt-1 whitespace-pre-line">
                          {activeItem.description}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      Matched Custom Content in Mods/ ({activeItem.matchedCc.length})
                    </div>
                    {activeItem.matchedCc.length === 0 ? (
                      <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-4 text-xs text-slate-400">
                        No installed CC packages in <code>Mods/</code> matched this item (base-game
                        / pack items only, or its CC is not currently installed).
                      </div>
                    ) : (
                      <div className="divide-y divide-slate-800/80 rounded-lg border border-slate-800 bg-slate-950/50">
                        {activeItem.matchedCc.map((cc) => (
                          <div
                            key={cc.fileId}
                            className="px-3 py-2 flex items-center justify-between gap-2 text-xs"
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="font-mono text-slate-100 truncate">
                                  {cc.fileName}
                                </span>
                                {cc.isDisabled && (
                                  <span className="text-[10px] px-1.5 py-0.2 rounded bg-violet-500/20 border border-violet-500/35 text-violet-300 font-semibold">
                                    Disabled (*OFF)
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-slate-500 truncate">
                                Mods/{cc.relPath}
                                {cc.trackedModName ? ` • Tracked: ${cc.trackedModName}` : ''}
                                {cc.author ? ` (${cc.author})` : ''}
                              </div>
                            </div>
                            {cc.isDisabled && (
                              <button
                                type="button"
                                onClick={() => {
                                  onEnableFile(cc.fileId);
                                  setTimeout(() => void runInspect(), 350);
                                }}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-[11px] text-emerald-200 font-medium cursor-pointer shrink-0"
                              >
                                <Power className="w-3 h-3" />
                                Enable
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              ) : null}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

// ==================== 4. Fresh Start Wizard & Portable Vault Backups Panel ====================

interface FreshStartAndBackupsPanelProps {
  onOpenUrlInBrowser: (url: string) => void;
  onRefreshVault: () => Promise<void>;
  onNotify: (msg: string, tone: 'info' | 'success' | 'error') => void;
}

export const FreshStartAndBackupsPanel: React.FC<FreshStartAndBackupsPanelProps> = ({
  onOpenUrlInBrowser,
  onRefreshVault,
  onNotify,
}) => {
  const [inspect, setInspect] = useState<FreshStartInspectReport | null>(null);
  const [snapshots, setSnapshots] = useState<FreshStartSnapshotManifest[]>([]);
  const [loading, setLoading] = useState(false);
  const [running, setRunning] = useState(false);
  const [restoringDir, setRestoringDir] = useState<string | null>(null);

  const [snapshotName, setSnapshotName] = useState(
    () => `Playthrough Backup ${new Date().toISOString().slice(0, 10)}`
  );
  const [customBackupsDir, setCustomBackupsDir] = useState<string | null>(null);
  const [clearSaves, setClearSaves] = useState(true);
  const [clearModPreferences, setClearModPreferences] = useState(true);
  const [clearTray, setClearTray] = useState(false);
  const [clearOptionsIni, setClearOptionsIni] = useState(false);
  const [clearScreenshots, setClearScreenshots] = useState(false);
  const [clearCaches, setClearCaches] = useState(true);
  const [showPrefList, setShowPrefList] = useState(false);
  const [excludedPrefs, setExcludedPrefs] = useState<Set<string>>(() => new Set());

  // Portable Mod List Comparison state
  const [importComparison, setImportComparison] = useState<ModListImportComparison | null>(null);
  const [busyExport, setBusyExport] = useState(false);

  const refreshAll = async (overrideBackupsDir?: string | null) => {
    setLoading(true);
    try {
      const [rep, snaps] = await Promise.all([
        window.api.inspectFreshStart(overrideBackupsDir),
        window.api.listFreshStartSnapshots(overrideBackupsDir),
      ]);
      setInspect(rep);
      setSnapshots(snaps);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refreshAll();
  }, []);

  const handlePickBackupsDir = async () => {
    const dir = await window.api.pickDirectory('Choose Fresh Start Snapshots Backup Folder');
    if (dir) {
      setCustomBackupsDir(dir);
      await refreshAll(dir);
    }
  };

  const handleRunFreshStart = async () => {
    if (!inspect) return;
    setRunning(true);
    try {
      const selectedPrefPaths = inspect.modPreferences.files
        .filter((f) => !excludedPrefs.has(f.relPath))
        .map((f) => f.relPath);
      const res = await window.api.runFreshStartWizard({
        snapshotName: snapshotName.trim() || 'Fresh Start Backup',
        backupsRootDir: customBackupsDir ?? inspect.backupsRootDir,
        clearSaves,
        clearModPreferences,
        clearTray,
        clearOptionsIni,
        clearScreenshots,
        clearCaches,
        selectedModPrefRelPaths: selectedPrefPaths,
      });
      onNotify(
        `Verified backup "${res.manifest.name}" saved (${res.manifest.totalFiles} files) and cleared ${res.clearedFilesCount} active file(s). Ready for a fresh start!`,
        'success'
      );
      await refreshAll(customBackupsDir);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setRunning(false);
    }
  };

  const handleRestoreSnapshot = async (snap: FreshStartSnapshotManifest) => {
    setRestoringDir(snap.snapshotDir);
    try {
      const res = await window.api.restoreFreshStartSnapshot(snap.snapshotDir);
      onNotify(
        `Restored "${res.restoredSnapshotName}" (${res.restoredFilesCount} files).${
          res.safetyBackupManifest
            ? ` Current state safely backed up as "${res.safetyBackupManifest.name}".`
            : ''
        }`,
        'success'
      );
      await refreshAll(customBackupsDir);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setRestoringDir(null);
    }
  };

  const handleExportModList = async (format: 'json' | 'markdown' | 'html') => {
    setBusyExport(true);
    try {
      const res = await window.api.exportPortableModList(format);
      if (!res.cancelled && res.savedPath) {
        onNotify(`Exported ${res.modCount} tracked mod(s) to ${res.savedPath}`, 'success');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusyExport(false);
    }
  };

  const handleImportModList = async () => {
    try {
      const comp = await window.api.pickAndCompareModList();
      if (comp) {
        setImportComparison(comp);
        onNotify(
          `Compared ${comp.totalCount} mods from ${comp.sourceFileName}: ${comp.missingCount} missing.`,
          'info'
        );
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleExportVaultBackup = async () => {
    setBusyExport(true);
    try {
      const res = await window.api.exportVaultBackup();
      if (!res.cancelled && res.savedPath) {
        onNotify(
          `Saved full Vault Backup (${res.summary?.trackedMods ?? 0} tracked mods, ${res.summary?.profiles ?? 0} profiles).`,
          'success'
        );
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusyExport(false);
    }
  };

  const handleRestoreVaultBackup = async () => {
    setBusyExport(true);
    try {
      const res = await window.api.pickAndRestoreVaultBackup();
      if (res) {
        await onRefreshVault();
        onNotify(
          `Restored Vault Backup: ${res.restoredTrackedMods} added, ${res.updatedTrackedMods} updated, ${res.restoredProfiles} profiles. ${res.backupNote}`,
          'success'
        );
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusyExport(false);
    }
  };

  const selectedModPrefsCount = inspect
    ? inspect.modPreferences.files.filter((f) => !excludedPrefs.has(f.relPath)).length
    : 0;

  return (
    <div className="space-y-5">
      {/* Fresh Start Wizard Card */}
      <div className="rounded-xl border border-emerald-500/30 bg-slate-900/70 p-4 space-y-4">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <h2 className="text-sm font-bold text-slate-100 flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-emerald-400" />
              Fresh Start Wizard — Backup Playthrough &amp; Reset Mod Preferences
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Always creates a <strong className="text-emerald-300">verified timestamped backup</strong>{' '}
              before removing anything, keeps all your <code className="text-slate-300">.package</code>{' '}
              &amp; <code className="text-slate-300">.ts4script</code> mods intact, and lets you{' '}
              <strong className="text-slate-200">1-Click Restore</strong> any playthrough losslessly.
            </p>
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() => void refreshAll(customBackupsDir)}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh Sizes
          </button>
        </div>

        {/* Snapshot Name + Destination */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="text-[11px] font-medium text-slate-300">Backup Snapshot Name</label>
            <input
              type="text"
              value={snapshotName}
              onChange={(e) => setSnapshotName(e.target.value)}
              placeholder="e.g. Legacy Family Before Fresh Start"
              className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
            />
          </div>
          <div className="space-y-1">
            <label className="text-[11px] font-medium text-slate-300">
              Snapshot Backup Directory
            </label>
            <div className="flex items-center gap-1.5">
              <div className="flex-1 px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-[11px] text-slate-300 font-mono truncate">
                {customBackupsDir || inspect?.backupsRootDir || 'Not resolved yet'}
              </div>
              <button
                type="button"
                onClick={() => void handlePickBackupsDir()}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 cursor-pointer shrink-0"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                Change
              </button>
            </div>
          </div>
        </div>

        {/* Preview-First Checklist */}
        {inspect && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            <FreshStartCheckRow
              checked={clearSaves}
              onChange={setClearSaves}
              title="Saves Folder (saves/)"
              subtitle="All Slot_*.save* files & mod save folders (e.g. WickedWhims .wws)"
              fileCount={inspect.saves.fileCount}
              sizeBytes={inspect.saves.sizeBytes}
            />
            <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 space-y-2">
              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={clearModPreferences}
                  onChange={(e) => setClearModPreferences(e.target.checked)}
                  className="mt-0.5 accent-emerald-500"
                />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-100">
                      Saved Mod Preferences in Mods/
                    </span>
                    <span className="text-[11px] text-slate-400 tabular-nums">
                      {selectedModPrefsCount} file(s) • {formatBytes(inspect.modPreferences.sizeBytes)}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5">
                    MCCC/WW/creator <code>.cfg</code>, <code>.ini</code>, <code>.json</code>,{' '}
                    <code>.settings</code>, <code>.wws</code> configs (never touches{' '}
                    <code>Resource.cfg</code>, <code>.package</code>, or <code>.ts4script</code>).
                  </div>
                </div>
              </label>
              {inspect.modPreferences.files.length > 0 && (
                <div>
                  <button
                    type="button"
                    onClick={() => setShowPrefList((v) => !v)}
                    className="text-[11px] text-sky-300 hover:underline cursor-pointer"
                  >
                    {showPrefList
                      ? 'Hide detected preference files'
                      : `Review ${inspect.modPreferences.files.length} detected preference file(s)...`}
                  </button>
                  {showPrefList && (
                    <div className="mt-2 max-h-36 overflow-y-auto space-y-1 border-t border-slate-800 pt-2">
                      {inspect.modPreferences.files.map((pf) => {
                        const included = !excludedPrefs.has(pf.relPath);
                        return (
                          <label
                            key={pf.relPath}
                            className="flex items-center gap-2 text-[11px] text-slate-300 font-mono cursor-pointer"
                          >
                            <input
                              type="checkbox"
                              checked={included}
                              onChange={(e) => {
                                setExcludedPrefs((prev) => {
                                  const next = new Set(prev);
                                  if (e.target.checked) next.delete(pf.relPath);
                                  else next.add(pf.relPath);
                                  return next;
                                });
                              }}
                              className="accent-emerald-500"
                            />
                            <span className="truncate flex-1">{pf.relPath}</span>
                            <span className="text-slate-500 shrink-0">
                              {formatBytes(pf.sizeBytes)}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>

            <FreshStartCheckRow
              checked={clearTray}
              onChange={setClearTray}
              title="Tray Library (Tray/)"
              subtitle="Saved Households, Sims, Lots, and Rooms (opt-in)"
              fileCount={inspect.tray.fileCount}
              sizeBytes={inspect.tray.sizeBytes}
            />
            <FreshStartCheckRow
              checked={clearOptionsIni}
              onChange={setClearOptionsIni}
              title="Game Options (Options.ini)"
              subtitle="Warning: resetting Options.ini requires re-enabling Script Mods in Sims 4!"
              warning={clearOptionsIni}
              fileCount={inspect.optionsIni.fileCount}
              sizeBytes={inspect.optionsIni.sizeBytes}
            />
            <FreshStartCheckRow
              checked={clearScreenshots}
              onChange={setClearScreenshots}
              title="Screenshots (Screenshots/)"
              subtitle="In-game screenshots (off by default)"
              fileCount={inspect.screenshots.fileCount}
              sizeBytes={inspect.screenshots.sizeBytes}
            />
            <FreshStartCheckRow
              checked={clearCaches}
              onChange={setClearCaches}
              title="Sims 4 Caches & Crash Logs"
              subtitle="localthumbcache.package, cache/, cachestr/, lastException*.txt (sent to Recycle Bin)"
              fileCount={inspect.caches.fileCount}
              sizeBytes={inspect.caches.sizeBytes}
            />
          </div>
        )}

        <div className="flex items-center justify-between gap-3 pt-1 flex-wrap">
          <div className="text-[11px] text-emerald-300/90 flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4 shrink-0" />
            Mandatory backup is verified on disk before a single file is removed.
          </div>
          <button
            type="button"
            disabled={running || !inspect?.gameDataDir}
            onClick={() => void handleRunFreshStart()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 font-semibold text-xs cursor-pointer"
          >
            {running && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {running ? 'Backing Up & Resetting...' : 'Back Up & Start Fresh'}
          </button>
        </div>
      </div>

      {/* Saved Fresh Start Snapshots */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/60 overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
          <div className="text-xs font-semibold text-slate-100 flex items-center gap-2">
            <HardDrive className="w-4 h-4 text-sky-400" />
            Saved Playthrough Snapshots ({snapshots.length})
          </div>
          <span className="text-[11px] text-slate-400">
            Restoring automatically backs up your current state first (100% lossless)
          </span>
        </div>
        {snapshots.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">
            No playthrough snapshots yet. Run the Fresh Start Wizard above to create your first
            verified snapshot.
          </div>
        ) : (
          <div className="divide-y divide-slate-800">
            {snapshots.map((snap) => (
              <div
                key={snap.snapshotDir}
                className="px-4 py-3 flex items-center justify-between gap-3 flex-wrap text-xs"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-semibold text-slate-100">{snap.name}</span>
                    {snap.gameVersion && (
                      <span className="text-[10px] px-1.5 py-0.2 rounded bg-slate-800 text-slate-300 font-mono">
                        Sims {snap.gameVersion}
                      </span>
                    )}
                    <span className="text-[11px] text-slate-500">
                      {new Date(snap.createdAt).toLocaleString()}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5 flex items-center gap-2 flex-wrap">
                    <span>
                      {snap.totalFiles} files • {formatBytes(snap.totalBytes)}
                    </span>
                    {snap.included.saves && (
                      <span className="px-1.5 py-0.2 rounded bg-slate-800 text-slate-300">
                        Saves ({snap.counts.savesFiles})
                      </span>
                    )}
                    {snap.included.modPreferences && (
                      <span className="px-1.5 py-0.2 rounded bg-slate-800 text-slate-300">
                        Mod Prefs ({snap.counts.modPrefFiles})
                      </span>
                    )}
                    {snap.included.tray && (
                      <span className="px-1.5 py-0.2 rounded bg-slate-800 text-slate-300">
                        Tray ({snap.counts.trayFiles})
                      </span>
                    )}
                    {snap.included.optionsIni && (
                      <span className="px-1.5 py-0.2 rounded bg-slate-800 text-slate-300">
                        Options.ini
                      </span>
                    )}
                    {snap.included.screenshots && (
                      <span className="px-1.5 py-0.2 rounded bg-slate-800 text-slate-300">
                        Screenshots ({snap.counts.screenshotFiles})
                      </span>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={restoringDir !== null}
                  onClick={() => void handleRestoreSnapshot(snap)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 disabled:opacity-40 border border-sky-500/40 text-sky-200 font-medium text-xs cursor-pointer shrink-0"
                >
                  <RotateCcw
                    className={`w-3.5 h-3.5 ${restoringDir === snap.snapshotDir ? 'animate-spin' : ''}`}
                  />
                  {restoringDir === snap.snapshotDir ? 'Restoring...' : '1-Click Restore'}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Portable Mod List Sharing & Full Vault Metadata Backup */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 space-y-3">
          <div>
            <h3 className="text-xs font-bold text-slate-100 flex items-center gap-2">
              <Share2 className="w-4 h-4 text-violet-400" />
              Shareable Mod List (Links Only — Creator Safe)
            </h3>
            <p className="text-[11px] text-slate-400 mt-1">
              Share your tracked mod links with friends without ever redistributing copyrighted{' '}
              <code>.package</code> or <code>.ts4script</code> files, or import someone else&apos;s{' '}
              <code>.pvlist.json</code> to see what you&apos;re missing.
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              disabled={busyExport}
              onClick={() => void handleExportModList('json')}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-violet-500/20 hover:bg-violet-500/30 border border-violet-500/40 text-xs text-violet-200 font-medium cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Export .pvlist.json
            </button>
            <button
              type="button"
              disabled={busyExport}
              onClick={() => void handleExportModList('markdown')}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 cursor-pointer"
            >
              Markdown (.md)
            </button>
            <button
              type="button"
              disabled={busyExport}
              onClick={() => void handleExportModList('html')}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 cursor-pointer"
            >
              Web Page (.html)
            </button>
            <button
              type="button"
              disabled={busyExport}
              onClick={() => void handleImportModList()}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-500/40 text-xs text-sky-200 font-medium cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              Import &amp; Compare...
            </button>
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 space-y-3">
          <div>
            <h3 className="text-xs font-bold text-slate-100 flex items-center gap-2">
              <FileCode2 className="w-4 h-4 text-emerald-400" />
              Portable Plumbob Vault Backup (Move to a New PC)
            </h3>
            <p className="text-[11px] text-slate-400 mt-1">
              Exports your tracked mods, category overrides, Mod Profiles, Creators Directory
              collections, and preferences into one portable <code>.pvbackup.json</code> file
              (excluding private API keys). Restoring automatically backs up your SQLite database
              first.
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              disabled={busyExport}
              onClick={() => void handleExportVaultBackup()}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-xs text-emerald-200 font-medium cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Export Vault Backup
            </button>
            <button
              type="button"
              disabled={busyExport}
              onClick={() => void handleRestoreVaultBackup()}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              Restore Vault Backup...
            </button>
          </div>
        </div>
      </div>

      {/* Imported Mod List Comparison Results */}
      {importComparison && (
        <div className="rounded-xl border border-violet-500/35 bg-slate-900/80 overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2 flex-wrap">
            <div className="text-xs font-semibold text-violet-200">
              Imported Mod List: {importComparison.sourceFileName} —{' '}
              <span className="text-emerald-300">
                {importComparison.alreadyTrackedCount} tracked
              </span>
              ,{' '}
              <span className="text-sky-300">
                {importComparison.possiblyLocalCount} possibly local
              </span>
              ,{' '}
              <span className="text-amber-300">{importComparison.missingCount} missing</span>
            </div>
            <button
              type="button"
              onClick={() => setImportComparison(null)}
              className="text-xs text-slate-400 hover:text-slate-200 cursor-pointer"
            >
              Dismiss
            </button>
          </div>
          <div className="divide-y divide-slate-800/80 max-h-72 overflow-y-auto">
            {importComparison.items.map((row, idx) => (
              <div
                key={`${row.item.name}-${idx}`}
                className="px-4 py-2 flex items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span
                      className={`text-[10px] px-1.5 py-0.2 rounded-full font-semibold ${
                        row.status === 'already_tracked'
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : row.status === 'possibly_local'
                            ? 'bg-sky-500/15 text-sky-300'
                            : 'bg-amber-500/15 text-amber-300'
                      }`}
                    >
                      {row.status === 'already_tracked'
                        ? 'Installed'
                        : row.status === 'possibly_local'
                          ? 'Possibly Local'
                          : 'Missing'}
                    </span>
                    <span className="font-medium text-slate-100">{row.item.name}</span>
                    {row.item.author && (
                      <span className="text-slate-400">by {row.item.author}</span>
                    )}
                  </div>
                  {row.matchedLocalHint && (
                    <div className="text-[10px] text-sky-300/80 font-mono">
                      Local match hint: {row.matchedLocalHint}
                    </div>
                  )}
                </div>
                {row.item.sourceUrl && row.status !== 'already_tracked' && (
                  <button
                    type="button"
                    onClick={() => onOpenUrlInBrowser(row.item.sourceUrl)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-sky-500/20 hover:bg-sky-500/30 border border-sky-500/35 text-[11px] text-sky-200 cursor-pointer shrink-0"
                  >
                    <ExternalLink className="w-3 h-3" />
                    Open in Browser
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

const FreshStartCheckRow: React.FC<{
  checked: boolean;
  onChange: (val: boolean) => void;
  title: string;
  subtitle: string;
  fileCount: number;
  sizeBytes: number;
  warning?: boolean;
}> = ({ checked, onChange, title, subtitle, fileCount, sizeBytes, warning }) => (
  <label
    className={`rounded-lg border p-3 flex items-start gap-2.5 cursor-pointer transition-colors ${
      warning
        ? 'border-amber-500/50 bg-amber-500/10'
        : 'border-slate-800 bg-slate-950/60 hover:border-slate-700'
    }`}
  >
    <input
      type="checkbox"
      checked={checked}
      onChange={(e) => onChange(e.target.checked)}
      className="mt-0.5 accent-emerald-500"
    />
    <div className="flex-1 min-w-0">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-slate-100 flex items-center gap-1.5">
          {warning && <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />}
          {title}
        </span>
        <span className="text-[11px] text-slate-400 tabular-nums shrink-0">
          {fileCount} file(s) • {formatBytes(sizeBytes)}
        </span>
      </div>
      <div className={`text-[11px] mt-0.5 ${warning ? 'text-amber-200' : 'text-slate-400'}`}>
        {subtitle}
      </div>
    </div>
  </label>
);
