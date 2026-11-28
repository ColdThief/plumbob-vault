import React, { useCallback, useEffect, useState } from 'react';
import type {
  AdBlockerStatus,
  ApplyUpdateInput,
  AppSettings,
  BrowserPageMetadata,
  DownloadEvent,
  FolderNode,
  GameCacheReport,
  HealthReport,
  ModCategory,
  ModFileRecord,
  ScanProgressEvent,
  ScanResult,
  TrackedModRecord,
  TrackModInput,
  UpdateHistoryRecord,
  UpdatePreview,
} from '../shared/types';
import { SetupWizard } from './components/SetupWizard';
import { Sidebar, type ActiveTab, type LibraryFilter } from './components/Sidebar';
import { ModLibrary } from './components/ModLibrary';
import { UpdatesView } from './components/UpdatesView';
import { BrowserPane, type BrowserNavRequest } from './components/BrowserPane';
import { HealthToolsView } from './components/HealthToolsView';
import { UpdatePreviewModal } from './components/UpdatePreviewModal';
import { TrackModModal, type SaveTrackedModOptions } from './components/TrackModModal';
import { SettingsModal } from './components/SettingsModal';
import { CurseForgeMatchModal } from './components/CurseForgeMatchModal';

interface Toast {
  id: number;
  message: string;
  tone: 'info' | 'success' | 'error';
}

function flattenFolderPaths(nodes: FolderNode[]): string[] {
  const out: string[] = [];
  const walk = (list: FolderNode[]) => {
    for (const node of list) {
      if (node.relPath) out.push(node.relPath);
      if (node.children.length > 0) walk(node.children);
    }
  };
  walk(nodes);
  return out;
}

export default function App() {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [scan, setScan] = useState<ScanResult | null>(null);
  const [history, setHistory] = useState<UpdateHistoryRecord[]>([]);
  const [healthReport, setHealthReport] = useState<HealthReport | null>(null);
  const [cacheReport, setCacheReport] = useState<GameCacheReport | null>(null);
  const [activeTab, setActiveTab] = useState<ActiveTab>('library');
  const [filter, setFilter] = useState<LibraryFilter>({ kind: 'all' });

  const [scanning, setScanning] = useState(false);
  const [healthScanning, setHealthScanning] = useState(false);
  const [cleaningCache, setCleaningCache] = useState(false);
  const [scanProgress, setScanProgress] = useState<ScanProgressEvent | null>(null);
  const [checkingAll, setCheckingAll] = useState(false);
  const [testingCfKey, setTestingCfKey] = useState(false);
  const [checkingIds, setCheckingIds] = useState<Set<number>>(() => new Set());
  const [downloadingIds, setDownloadingIds] = useState<Set<number>>(() => new Set());

  // Browser state
  const [browserNavRequest, setBrowserNavRequest] = useState<BrowserNavRequest>({
    url: 'https://wicked.cc/',
    nonce: 0,
  });
  const [activeBrowserModId, setActiveBrowserModId] = useState<number | null>(null);
  const [downloads, setDownloads] = useState<DownloadEvent[]>([]);
  const [adBlockerStatus, setAdBlockerStatus] = useState<AdBlockerStatus | null>(null);

  // Modals
  const [activePreview, setActivePreview] = useState<{
    preview: UpdatePreview;
    sourceUrl?: string;
    downloadOriginUrl?: string;
    overrideDetectedVersion?: string | null;
    pageMeta?: BrowserPageMetadata | null;
  } | null>(null);
  const [trackModalState, setTrackModalState] = useState<{
    open: boolean;
    editing?: TrackedModRecord | null;
    prefillFolder?: string;
    prefillFiles?: ModFileRecord[];
    prefillFromBrowser?: BrowserPageMetadata | null;
  }>({ open: false });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [cfMatchOpen, setCfMatchOpen] = useState(false);
  const [sandboxArchivesDir, setSandboxArchivesDir] = useState<string | null>(null);

  const [toasts, setToasts] = useState<Toast[]>([]);

  const pushToast = useCallback((message: string, tone: Toast['tone'] = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev.slice(-3), { id, message, tone }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  const refreshAll = useCallback(async () => {
    setScanning(true);
    try {
      const [scanRes, hist] = await Promise.all([
        window.api.scanMods(),
        window.api.listUpdateHistory(),
      ]);
      setScan(scanRes);
      setHistory(hist);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setScanning(false);
      setScanProgress((prev) => (prev?.job === 'scan' ? null : prev));
    }
  }, [pushToast]);

  // Initial load
  useEffect(() => {
    window.api
      .getSettings()
      .then((s) => {
        setSettings(s);
        if (s.modsDir) {
          void refreshAll();
        }
      })
      .catch((err) => pushToast(String(err), 'error'));
  }, [refreshAll, pushToast]);

  // Subscribe to live background Worker Thread scan/health progress events
  useEffect(() => {
    const unsub = window.api.onScanProgress((evt) => {
      setScanProgress(evt);
    });
    return unsub;
  }, []);

  // Subscribe to live Ad & Popup Shield status from main process
  useEffect(() => {
    void window.api
      .getAdBlockerStatus()
      .then((status) => setAdBlockerStatus(status))
      .catch(() => {});
    const unsub = window.api.onAdBlockerStatus((status) => {
      setAdBlockerStatus(status);
    });
    return unsub;
  }, []);

  // Subscribe to intercepted downloads from the persistent in-app browser
  useEffect(() => {
    const unsub = window.api.onDownloadEvent((evt) => {
      setDownloads((prev) => {
        const idx = prev.findIndex((d) => d.id === evt.id);
        if (idx === -1) return [evt, ...prev].slice(0, 15);
        const copy = [...prev];
        copy[idx] = evt;
        return copy;
      });

      if (evt.state === 'completed' && evt.savePath) {
        pushToast(`Downloaded "${evt.fileName}" — opening Update Preview...`, 'success');
        void window.api
          .prepareUpdateFromArchive(evt.savePath, evt.linkedTrackedModId ?? null)
          .then((preview) => {
            setActivePreview({
              preview,
              sourceUrl: evt.sourcePageUrl,
              downloadOriginUrl: evt.downloadOriginUrl,
              pageMeta: evt.pageMeta ?? null,
            });
          })
          .catch((err) => {
            pushToast(`Could not stage "${evt.fileName}": ${String(err)}`, 'error');
          });
      }
    });
    return unsub;
  }, [pushToast]);

  const handleSelectActiveBrowserMod = async (id: number | null) => {
    setActiveBrowserModId(id);
    await window.api.setActiveBrowserMod(id);
  };

  const handleToggleFile = async (fileId: number) => {
    try {
      const updated = await window.api.toggleFileDisabled(fileId);
      pushToast(
        `${updated.fileName} is now ${updated.isDisabled ? 'OFF (disabled)' : 'ON (enabled)'}`,
        'info'
      );
      await refreshAll();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleBulkToggle = async (fileIds: number[], disable: boolean) => {
    try {
      await window.api.toggleFilesDisabled(fileIds, disable);
      pushToast(
        `${disable ? 'Disabled' : 'Enabled'} ${fileIds.length} file(s)`,
        'success'
      );
      await refreshAll();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleBulkTrash = async (fileIds: number[]) => {
    try {
      const n = await window.api.trashFiles(fileIds);
      pushToast(`Moved ${n} file(s) to Recycle Bin`, 'success');
      await refreshAll();
      if (activeTab === 'health') {
        void handleRunHealthScan();
      }
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleSetFilesCategory = async (fileIds: number[], category: ModCategory | null) => {
    try {
      const count = await window.api.setFilesCategory(fileIds, category);
      pushToast(
        category
          ? `Updated category for ${count} file(s)`
          : `Reset ${count} file(s) to auto-detected category`,
        'success'
      );
      await refreshAll();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleToggleFolder = async (folderRelPath: string, disable: boolean) => {
    try {
      const count = await window.api.toggleFolderDisabled(folderRelPath, disable);
      pushToast(
        `${disable ? 'Disabled' : 'Enabled'} ${count} file(s) in ${folderRelPath}`,
        'success'
      );
      await refreshAll();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleInstallFromArchive = async (trackedModId: number | null) => {
    const picked = await window.api.pickArchiveFile();
    if (!picked) return;
    try {
      const preview = await window.api.prepareUpdateFromArchive(picked, trackedModId);
      setActivePreview({ preview });
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleApplyUpdate = async (input: ApplyUpdateInput) => {
    const res = await window.api.applyUpdate(input);
    setActivePreview(null);
    const kept = res.history.summary.keptDisabled;
    pushToast(
      `Updated "${res.trackedMod.name}"${kept > 0 ? ` (${kept} disabled file(s) kept OFF!)` : ''}`,
      'success'
    );
    await refreshAll();
  };

  const handleCancelPreview = async () => {
    if (activePreview) {
      await window.api.discardPreview(activePreview.preview.previewId);
    }
    setActivePreview(null);
  };

  const handleCheckOne = async (id: number) => {
    setCheckingIds((prev) => new Set(prev).add(id));
    try {
      const res = await window.api.checkModUpdate(id);
      pushToast(res.message, res.status === 'update_available' ? 'success' : 'info');
      await refreshAll();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setCheckingIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  };

  const handleCheckAll = async () => {
    setCheckingAll(true);
    try {
      const results = await window.api.checkAllModUpdates();
      const updates = results.filter((r) => r.status === 'update_available').length;
      const browserChecks = results.filter((r) => r.status === 'needs_browser_check').length;
      pushToast(
        `Checked ${results.length} mods: ${updates} update(s) found${
          browserChecks > 0 ? `, ${browserChecks} need In-App Browser` : ''
        }.`,
        updates > 0 ? 'success' : 'info'
      );
      await refreshAll();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setCheckingAll(false);
    }
  };

  const handleOpenModInBrowser = async (mod: TrackedModRecord) => {
    await handleSelectActiveBrowserMod(mod.id);
    if (mod.sourceUrl) {
      setBrowserNavRequest((prev) => ({ url: mod.sourceUrl, nonce: prev.nonce + 1 }));
    }
    setActiveTab('browser');
  };

  const handleTestCurseForgeKey = async () => {
    setTestingCfKey(true);
    try {
      const res = await window.api.testCurseForgeApiKey();
      pushToast(res.message, res.ok ? 'success' : 'error');
      if (res.ok && res.trackedChecked > 0) {
        await refreshAll();
      }
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setTestingCfKey(false);
    }
  };

  const handleDirectUpdateCurseForge = async (mod: TrackedModRecord) => {
    setDownloadingIds((prev) => new Set(prev).add(mod.id));
    try {
      const res = await window.api.downloadCurseForgeUpdate(mod.id);
      if (res.status === 'author_opt_out') {
        pushToast(res.message, 'info');
        void refreshAll();
        await handleSelectActiveBrowserMod(mod.id);
        const targetUrl = res.websiteUrl || mod.sourceUrl;
        if (targetUrl) {
          setBrowserNavRequest((prev) => ({ url: targetUrl, nonce: prev.nonce + 1 }));
        }
        setActiveTab('browser');
        return;
      }
      if (res.savePath) {
        pushToast(res.message, 'success');
        void refreshAll();
        const preview = await window.api.prepareUpdateFromArchive(res.savePath, mod.id);
        setActivePreview({
          preview,
          sourceUrl: res.websiteUrl || mod.sourceUrl,
          overrideDetectedVersion: res.version ?? mod.remoteVersion ?? null,
        });
      }
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setDownloadingIds((prev) => {
        const next = new Set(prev);
        next.delete(mod.id);
        return next;
      });
    }
  };

  const handleToggleAdBlocker = async (enabled: boolean) => {
    const status = await window.api.setAdBlockerEnabled(enabled);
    setAdBlockerStatus(status);
    setSettings((prev) => (prev ? { ...prev, adBlockerEnabled: enabled } : prev));
    pushToast(
      enabled
        ? 'Ad & Popup Shield enabled for in-app browser'
        : 'Ad & Popup Shield paused — click Shield Off anytime to re-enable',
      'info'
    );
  };

  const handleInspectBrowserPage = async (trackedModId: number, webContentsId: number) => {
    try {
      const meta = await window.api.inspectBrowserPage(webContentsId);
      const res = await window.api.applyBrowserPageCheck(trackedModId, meta);
      pushToast(res.message, res.status === 'update_available' ? 'success' : 'info');
      await refreshAll();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleLinkBrowserPageToMod = async (webContentsId: number) => {
    try {
      const meta = await window.api.inspectBrowserPage(webContentsId);
      setTrackModalState({
        open: true,
        prefillFromBrowser: meta,
      });
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleRefreshCache = useCallback(async () => {
    try {
      const rep = await window.api.inspectGameCache();
      setCacheReport(rep);
    } catch {
      // ignore if game folder unavailable
    }
  }, []);

  const handleCleanCache = async (includeExceptionLogs: boolean) => {
    setCleaningCache(true);
    try {
      const res = await window.api.cleanGameCache({ includeExceptionLogs });
      setCacheReport(res.report);
      pushToast(
        res.removedCount > 0
          ? `Moved ${res.removedCount} cache file(s) safely to Recycle Bin`
          : 'Game cache is already clean',
        'success'
      );
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setCleaningCache(false);
    }
  };

  const handleRunHealthScan = async () => {
    setHealthScanning(true);
    try {
      const [rep] = await Promise.all([
        window.api.runHealthScan(),
        handleRefreshCache(),
      ]);
      setHealthReport(rep);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setHealthScanning(false);
      setScanProgress((prev) => (prev?.job === 'health' ? null : prev));
    }
  };

  const handleSaveTrackedMod = async (
    input: TrackModInput,
    editingId?: number,
    options?: SaveTrackedModOptions
  ) => {
    let savedId: number;
    if (editingId != null) {
      const patch: Partial<Omit<TrackedModRecord, 'id' | 'filesCount' | 'disabledFilesCount'>> = {
        name: input.name,
        author: input.author,
        installRelDir: input.installRelDir,
        ownershipMode: input.ownershipMode,
        sourceSite: input.sourceSite,
        sourceUrl: input.sourceUrl,
        sourceExternalId: input.sourceExternalId ?? null,
        installedVersion: input.installedVersion ?? null,
        directDownloadStatus: input.directDownloadStatus ?? 'unknown',
        notes: input.notes ?? '',
      };
      if (options?.sourceChanged) {
        patch.remoteVersion = input.remoteVersion ?? null;
        patch.remoteUpdatedAt = input.remoteUpdatedAt ?? null;
        patch.updateStatus = 'unknown';
        patch.lastError = null;
      }
      await window.api.updateTrackedModMeta(editingId, patch);
      if (options?.unlinkFileIds && options.unlinkFileIds.length > 0) {
        await window.api.unassignFilesFromTrackedMod(options.unlinkFileIds);
      }
      if (options?.attachFileIds && options.attachFileIds.length > 0) {
        await window.api.attachFilesToTrackedMod(editingId, options.attachFileIds);
      }
      savedId = editingId;
      pushToast(`Updated match for "${input.name}"`, 'success');
    } else {
      const created = await window.api.createTrackedMod(input);
      savedId = created.id;
      pushToast(`Assigned match "${input.name}"`, 'success');
    }

    if (options?.checkImmediately && input.sourceUrl.trim()) {
      try {
        const res = await window.api.checkModUpdate(savedId);
        pushToast(res.message, res.status === 'update_available' ? 'success' : 'info');
      } catch {
        // non-fatal; card will show status
      }
    }
    await refreshAll();
  };

  const handleAttachFilesToTrackedMod = async (trackedModId: number, fileIds: number[]) => {
    const updated = await window.api.attachFilesToTrackedMod(trackedModId, fileIds);
    pushToast(`Attached ${fileIds.length} file(s) to "${updated.name}"`, 'success');
    await refreshAll();
  };

  const handleUnmatchFiles = async (fileIds: number[]) => {
    try {
      const count = await window.api.unassignFilesFromTrackedMod(fileIds);
      pushToast(
        `Unmatched ${count} file(s) (files in Mods/ were untouched)`,
        'info'
      );
      await refreshAll();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleRollback = async (historyId: number) => {
    try {
      await window.api.rollbackUpdate(historyId);
      pushToast('Rolled back mod to previous version and original *OFF states!', 'success');
      await refreshAll();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  if (!settings) {
    return (
      <div className="h-screen w-screen bg-slate-950 flex items-center justify-center text-slate-400 text-sm">
        Loading Plumbob Vault...
      </div>
    );
  }

  if (!settings.modsDir) {
    return (
      <SetupWizard
        onComplete={async (sandboxInfo) => {
          const updated = await window.api.getSettings();
          setSettings(updated);
          if (sandboxInfo) {
            setSandboxArchivesDir(sandboxInfo.sampleArchivesDir);
            pushToast(
              `Sandbox created! Sample update .zips are in: ${sandboxInfo.sampleArchivesDir}`,
              'success'
            );
          }
          await refreshAll();
        }}
      />
    );
  }

  const activeDownloadsCount = downloads.filter((d) => d.state === 'progressing').length;

  return (
    <div className="flex h-screen w-screen bg-slate-950 text-slate-100 overflow-hidden">
      <Sidebar
        activeTab={activeTab}
        onTabChange={(tab) => {
          setActiveTab(tab);
          if (tab === 'health') {
            void handleRefreshCache();
            if (!healthReport) {
              void handleRunHealthScan();
            }
          }
        }}
        filter={filter}
        onFilterChange={setFilter}
        scan={scan}
        sandboxMode={settings.sandboxMode}
        scanning={scanning}
        activeDownloadsCount={activeDownloadsCount}
        onRescan={() => void refreshAll()}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenModsFolder={() => void window.api.openInExplorer()}
        onTrackFolder={(relPath) =>
          setTrackModalState({ open: true, prefillFolder: relPath })
        }
        onToggleFolder={(relPath, disable) => void handleToggleFolder(relPath, disable)}
      />

      <main className="flex-1 flex flex-col min-w-0 overflow-hidden relative">
        {sandboxArchivesDir && activeTab === 'updates' && (
          <div className="px-5 py-2 bg-amber-500/10 border-b border-amber-500/30 text-[11px] text-amber-200 flex items-center justify-between gap-2">
            <span className="truncate">
              Sandbox tip: Click <strong>Update File...</strong> on WickedWhims, Anarcis, or Better
              Butler and pick a test zip from{' '}
              <code className="text-amber-100">{sandboxArchivesDir}</code>
            </span>
            <button
              type="button"
              onClick={() => setSandboxArchivesDir(null)}
              className="text-amber-300 hover:text-white cursor-pointer shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {activeTab === 'library' && (
          <ModLibrary
            files={scan?.files ?? []}
            trackedMods={scan?.trackedMods ?? []}
            filter={filter}
            scanning={scanning}
            scanProgress={scanProgress}
            onToggleFile={(id) => void handleToggleFile(id)}
            onBulkToggle={(ids, disable) => void handleBulkToggle(ids, disable)}
            onBulkTrash={(ids) => void handleBulkTrash(ids)}
            onSetFilesCategory={(ids, cat) => void handleSetFilesCategory(ids, cat)}
            onTrackSelectedFiles={(files) =>
              setTrackModalState({ open: true, prefillFiles: files })
            }
            onUnmatchFiles={(ids) => void handleUnmatchFiles(ids)}
            onEditTrackedMod={(mod) => setTrackModalState({ open: true, editing: mod })}
            onInstallArchive={(id) => void handleInstallFromArchive(id)}
            onOpenInExplorer={(relPath) => void window.api.openInExplorer(relPath)}
            onJumpToModUpdate={() => setActiveTab('updates')}
          />
        )}

        {activeTab === 'updates' && (
          <UpdatesView
            trackedMods={scan?.trackedMods ?? []}
            history={history}
            checkingIds={checkingIds}
            downloadingIds={downloadingIds}
            checkingAll={checkingAll}
            testingCfKey={testingCfKey}
            hasCurseForgeApiKey={Boolean(settings.curseforgeApiKey.trim())}
            onCheckOne={(id) => void handleCheckOne(id)}
            onCheckAll={() => void handleCheckAll()}
            onTestCurseForgeKey={() => void handleTestCurseForgeKey()}
            onDirectUpdateCurseForge={(mod) => void handleDirectUpdateCurseForge(mod)}
            onOpenInBrowser={(mod) => void handleOpenModInBrowser(mod)}
            onUpdateFromArchive={(mod) => void handleInstallFromArchive(mod.id)}
            onToggleModDisabled={async (mod) => {
              await window.api.toggleTrackedModDisabled(mod.id, !mod.isDisabled);
              pushToast(
                `${mod.name} is now ${!mod.isDisabled ? 'disabled (*OFF)' : 'enabled'}`,
                'info'
              );
              await refreshAll();
            }}
            onMarkUpToDate={async (mods) => {
              for (const m of mods) {
                await window.api.updateTrackedModMeta(m.id, {
                  installedVersion: m.remoteVersion ?? m.installedVersion,
                  updateStatus: 'up_to_date',
                  lastError: null,
                });
              }
              pushToast(
                `Marked ${mods.length} mod${mods.length === 1 ? '' : 's'} as Up to Date`,
                'success'
              );
              await refreshAll();
            }}
            onEditMod={(mod) => setTrackModalState({ open: true, editing: mod })}
            onDeleteMod={async (mod) => {
              await window.api.deleteTrackedMod(mod.id);
              pushToast(`Stopped tracking "${mod.name}" (files untouched)`, 'info');
              await refreshAll();
            }}
            onBulkDeleteMods={async (ids) => {
              for (const id of ids) {
                await window.api.deleteTrackedMod(id);
              }
              pushToast(
                `Removed ${ids.length} tracked match${ids.length === 1 ? '' : 'es'} (files on disk untouched)`,
                'info'
              );
              await refreshAll();
            }}
            onTrackNew={() => setTrackModalState({ open: true })}
            onMatchCurseForge={() => setCfMatchOpen(true)}
            onRollback={(historyId) => void handleRollback(historyId)}
          />
        )}

        {/* Keep BrowserPane mounted so login/page state persists when switching tabs */}
        <BrowserPane
          visible={activeTab === 'browser'}
          navRequest={browserNavRequest}
          trackedMods={scan?.trackedMods ?? []}
          activeModId={activeBrowserModId}
          downloads={downloads}
          adBlockerStatus={adBlockerStatus}
          onSelectActiveMod={(id) => void handleSelectActiveBrowserMod(id)}
          onInspectResult={handleInspectBrowserPage}
          onLinkPageToMod={handleLinkBrowserPageToMod}
          onOpenCompletedDownload={async (dl) => {
            if (!dl.savePath) return;
            try {
              const preview = await window.api.prepareUpdateFromArchive(
                dl.savePath,
                dl.linkedTrackedModId ?? activeBrowserModId
              );
              setActivePreview({
                preview,
                sourceUrl: dl.sourcePageUrl,
                downloadOriginUrl: dl.downloadOriginUrl,
                pageMeta: dl.pageMeta ?? null,
              });
            } catch (err) {
              pushToast(String(err), 'error');
            }
          }}
          onClearSession={async () => {
            await window.api.clearBrowserSession();
            pushToast('Cleared in-app browser login cookies & age-gate data', 'info');
          }}
          onToggleAdBlocker={handleToggleAdBlocker}
          onAllowPopupOnce={(url) => window.api.allowPopupHostOnce(url)}
          onDismissBlockedPopup={() => window.api.dismissBlockedPopup()}
        />

        {activeTab === 'health' && (
          <HealthToolsView
            report={healthReport}
            cacheReport={cacheReport}
            scanning={healthScanning}
            cleaningCache={cleaningCache}
            scanProgress={scanProgress}
            onRunScan={() => void handleRunHealthScan()}
            onFixDepth={async (fileId) => {
              try {
                await window.api.fixDepthIssue(fileId);
                pushToast('Moved script mod (and paired packages) up to depth 1!', 'success');
                await refreshAll();
                await handleRunHealthScan();
              } catch (err) {
                pushToast(err instanceof Error ? err.message : String(err), 'error');
              }
            }}
            onTrashFile={(fileId) => void handleBulkTrash([fileId])}
            onDisableFile={async (fileId) => {
              await handleToggleFile(fileId);
              await handleRunHealthScan();
            }}
            onCleanEmptyFolders={async () => {
              const removed = await window.api.cleanEmptyFolders();
              pushToast(`Removed ${removed.length} empty folder(s)`, 'success');
              await refreshAll();
              await handleRunHealthScan();
            }}
            onRefreshCache={() => void handleRefreshCache()}
            onCleanCache={(includeLogs) => void handleCleanCache(includeLogs)}
          />
        )}

        {/* Toasts */}
        {toasts.length > 0 && (
          <div className="fixed bottom-4 right-4 z-50 space-y-2 max-w-sm pointer-events-none">
            {toasts.map((t) => (
              <div
                key={t.id}
                className={`px-3.5 py-2.5 rounded-xl border shadow-lg text-xs font-medium pointer-events-auto ${
                  t.tone === 'error'
                    ? 'bg-rose-950/95 border-rose-500/50 text-rose-100'
                    : t.tone === 'success'
                      ? 'bg-emerald-950/95 border-emerald-500/50 text-emerald-100'
                      : 'bg-slate-900/95 border-slate-700 text-slate-100'
                }`}
              >
                {t.message}
              </div>
            ))}
          </div>
        )}
      </main>

      {/* Modals */}
      {activePreview && (
        <UpdatePreviewModal
          preview={activePreview.preview}
          defaultSourceUrl={activePreview.sourceUrl}
          downloadOriginUrl={activePreview.downloadOriginUrl}
          overrideDetectedVersion={activePreview.overrideDetectedVersion}
          pageMeta={activePreview.pageMeta}
          existingFolders={flattenFolderPaths(scan?.folders ?? [])}
          onApply={handleApplyUpdate}
          onCancel={() => void handleCancelPreview()}
        />
      )}

      {trackModalState.open && (
        <TrackModModal
          editing={trackModalState.editing}
          prefillFolder={trackModalState.prefillFolder}
          prefillFiles={trackModalState.prefillFiles}
          prefillFromBrowser={trackModalState.prefillFromBrowser}
          allFiles={scan?.files ?? []}
          existingFolders={flattenFolderPaths(scan?.folders ?? [])}
          trackedMods={scan?.trackedMods ?? []}
          hasCurseForgeApiKey={Boolean(settings.curseforgeApiKey.trim())}
          onSave={handleSaveTrackedMod}
          onAttachToExisting={handleAttachFilesToTrackedMod}
          onDeleteMatch={async (id) => {
            const target = scan?.trackedMods.find((m) => m.id === id);
            await window.api.deleteTrackedMod(id);
            pushToast(
              `Removed match "${target?.name ?? 'mod'}" (files on disk untouched)`,
              'info'
            );
            await refreshAll();
          }}
          onOpenInBrowserUrl={(url) => {
            setBrowserNavRequest((prev) => ({ url, nonce: prev.nonce + 1 }));
            setActiveTab('browser');
          }}
          onClose={() => setTrackModalState({ open: false })}
        />
      )}

      {cfMatchOpen && (
        <CurseForgeMatchModal
          apiKeyConfigured={Boolean(settings.curseforgeApiKey.trim())}
          scanProgress={scanProgress}
          onSaveApiKey={async (key) => {
            const updated = await window.api.updateSettings({ curseforgeApiKey: key });
            setSettings(updated);
          }}
          onApplied={async (count) => {
            pushToast(`Tracked ${count} CurseForge mod(s) cleanly!`, 'success');
            await refreshAll();
          }}
          onOpenExternalUrl={(url) => {
            setBrowserNavRequest((prev) => ({ url, nonce: prev.nonce + 1 }));
            setActiveTab('browser');
          }}
          onClose={() => {
            setCfMatchOpen(false);
            setScanProgress((prev) => (prev?.job === 'curseforge' ? null : prev));
          }}
        />
      )}

      {settingsOpen && (
        <SettingsModal
          settings={settings}
          onSave={async (partial) => {
            const dirChanged =
              partial.modsDir !== undefined && partial.modsDir !== settings.modsDir;
            const updated = await window.api.updateSettings(partial);
            setSettings(updated);
            if (dirChanged) {
              setHealthReport(null);
              setFilter({ kind: 'all' });
            }
            pushToast(
              dirChanged ? 'Connected Mods folder — indexing in background...' : 'Settings saved',
              'success'
            );
            if (updated.modsDir) await refreshAll();
            void handleRefreshCache();
          }}
          onCreateSandbox={async () => {
            const res = await window.api.createSandboxMods();
            const updated = await window.api.getSettings();
            setSettings(updated);
            setSandboxArchivesDir(res.sampleArchivesDir);
            pushToast(`Fresh sandbox ready! Sample zips in ${res.sampleArchivesDir}`, 'success');
            await refreshAll();
          }}
          onClearBrowserSession={async () => {
            await window.api.clearBrowserSession();
            pushToast('In-app browser cookies cleared', 'info');
          }}
          onCurseForgeTested={async () => {
            await refreshAll();
          }}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </div>
  );
}
