import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AdBlockerStatus,
  ApplyUpdateInput,
  AppSettings,
  AppUpdateCheckResult,
  BrowserPageMetadata,
  CreatorCatalogCacheRecord,
  CreatorCollectionRecord,
  CreatorCompareEntry,
  DependencyCheckReport,
  DismissedConflictRecord,
  DownloadCacheReport,
  DownloadEvent,
  ExceptionScanResult,
  FolderNode,
  GameCacheReport,
  GamePatchStatus,
  HealthReport,
  ModCategory,
  ModFileRecord,
  ModProfileRecord,
  MoveFilesOptions,
  ScanProgressEvent,
  ScanResult,
  TrackedModRecord,
  TrackModInput,
  TrayInspectReport,
  TroubleshootScope,
  TroubleshootSessionRecord,
  UpdateHistoryRecord,
  UpdatePreview,
} from '../shared/types';
import { countActionableUpdates, detectSourceSite, isIgnoredPaywalledMod } from '../shared/normalize';
import { SetupWizard } from './components/SetupWizard';
import { Sidebar, type ActiveTab, type LibraryFilter } from './components/Sidebar';
import { ModLibrary } from './components/ModLibrary';
import { UpdatesView } from './components/UpdatesView';
import { CreatorsView } from './components/CreatorsView';
import {
  BrowserPane,
  type BrowserNavRequest,
  type BrowserPaneHandle,
} from './components/BrowserPane';
import { ProfilesTroubleshootView } from './components/ProfilesTroubleshootView';
import { HealthToolsView, type HealthSubTab } from './components/HealthToolsView';
import { UpdatePreviewModal } from './components/UpdatePreviewModal';
import { TrackModModal, type SaveTrackedModOptions } from './components/TrackModModal';
import { MoveFilesModal } from './components/MoveFilesModal';
import { AutoOrganizeModal } from './components/AutoOrganizeModal';
import { SettingsModal } from './components/SettingsModal';
import { CurseForgeMatchModal } from './components/CurseForgeMatchModal';
import { AppUpdateModal } from './components/AppUpdateModal';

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
  const [dependenciesReport, setDependenciesReport] = useState<DependencyCheckReport | null>(null);
  const [trayReport, setTrayReport] = useState<TrayInspectReport | null>(null);
  const [exceptionScanResult, setExceptionScanResult] = useState<ExceptionScanResult | null>(null);
  const [cacheReport, setCacheReport] = useState<GameCacheReport | null>(null);
  const [downloadCacheReport, setDownloadCacheReport] = useState<DownloadCacheReport | null>(null);
  const [dismissedConflicts, setDismissedConflicts] = useState<DismissedConflictRecord[]>([]);
  const [dismissedAdvisories, setDismissedAdvisories] = useState<string[]>([]);
  const [profiles, setProfiles] = useState<ModProfileRecord[]>([]);
  const [creatorCollections, setCreatorCollections] = useState<CreatorCollectionRecord[]>([]);
  const [creatorCatalogCaches, setCreatorCatalogCaches] = useState<CreatorCatalogCacheRecord[]>([]);
  const [gamePatchStatus, setGamePatchStatus] = useState<GamePatchStatus | null>(null);
  const [patchBannerDismissed, setPatchBannerDismissed] = useState(false);
  const [healthSubTab, setHealthSubTab] = useState<HealthSubTab>('overview');
  const [autoOrganizeScope, setAutoOrganizeScope] = useState<string | null>(null);
  const [troubleshootSession, setTroubleshootSession] =
    useState<TroubleshootSessionRecord | null>(null);
  const [phase6Busy, setPhase6Busy] = useState(false);
  const [activeTab, setActiveTab] = useState<ActiveTab>('library');
  const [filter, setFilter] = useState<LibraryFilter>({ kind: 'all' });

  // Unified app-wide Back / Forward navigation history chained cleanly with In-App Browser pages
  const browserPaneRef = useRef<BrowserPaneHandle | null>(null);
  const activeTabRef = useRef<ActiveTab>('library');
  activeTabRef.current = activeTab;
  const navHistoryRef = useRef<ActiveTab[]>(['library']);
  const navIndexRef = useRef<number>(0);
  const browserEntryIndexRef = useRef<number>(0);
  const awaitingBrowserEntryRef = useRef<boolean>(false);
  const lastGlobalNavAtRef = useRef<number>(0);

  const navigateToTab = useCallback(
    (nextTab: ActiveTab, options?: { expectNewBrowserUrl?: boolean }) => {
      if (nextTab === 'browser') {
        if (options?.expectNewBrowserUrl) {
          awaitingBrowserEntryRef.current = true;
        } else {
          awaitingBrowserEntryRef.current = false;
          void browserPaneRef.current
            ?.getHistoryIndex()
            .then((idx) => {
              browserEntryIndexRef.current = idx;
            })
            .catch(() => {});
        }
      }
      if (nextTab === activeTabRef.current) return;
      const sliced = navHistoryRef.current.slice(0, navIndexRef.current + 1);
      sliced.push(nextTab);
      if (sliced.length > 50) {
        sliced.splice(0, sliced.length - 50);
      }
      navHistoryRef.current = sliced;
      navIndexRef.current = sliced.length - 1;
      activeTabRef.current = nextTab;
      setActiveTab(nextTab);
    },
    []
  );

  const [scanning, setScanning] = useState(false);
  const [healthScanning, setHealthScanning] = useState(false);
  const [cleaningCache, setCleaningCache] = useState(false);
  const [cleaningDownloadCache, setCleaningDownloadCache] = useState(false);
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
  const [browserQueueIds, setBrowserQueueIds] = useState<number[]>([]);
  const [browserQueueIndex, setBrowserQueueIndex] = useState<number>(0);
  const [autoInspectQueue, setAutoInspectQueue] = useState<boolean>(true);
  const [downloads, setDownloads] = useState<DownloadEvent[]>([]);
  const [adBlockerStatus, setAdBlockerStatus] = useState<AdBlockerStatus | null>(null);

  // Modals
  const [moveModalState, setMoveModalState] = useState<{
    files: ModFileRecord[];
    modalTitle?: string;
    initialTargetFolder?: string;
    initialPreserveSubfolders?: boolean;
    sourceBaseFolderRelPath?: string;
    trackedModId?: number | null;
  } | null>(null);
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
  const [appUpdateInfo, setAppUpdateInfo] = useState<AppUpdateCheckResult | null>(null);
  const [appUpdateModalOpen, setAppUpdateModalOpen] = useState(false);
  const [sandboxArchivesDir, setSandboxArchivesDir] = useState<string | null>(null);
  const lastAutoCheckedModsVaultRef = useRef<string | null>(null);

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
      const [
        scanRes,
        hist,
        profList,
        activeSession,
        dismissed,
        dismissedAdv,
        collections,
        catalogCaches,
        patchStat,
        cachedReports,
      ] = await Promise.all([
        window.api.scanMods(),
        window.api.listUpdateHistory(),
        window.api.listProfiles(),
        window.api.getActiveTroubleshootSession(),
        window.api.listDismissedConflicts(),
        window.api.listDismissedAdvisories().catch(() => [] as string[]),
        window.api.listCreatorCollections(),
        window.api.listCreatorCatalogCaches().catch(() => [] as CreatorCatalogCacheRecord[]),
        window.api.inspectGamePatchStatus().catch(() => null),
        window.api.getCachedReports().catch(() => null),
      ]);
      setScan(scanRes);
      setHistory(hist);
      setProfiles(profList);
      setTroubleshootSession(activeSession);
      setDismissedConflicts(dismissed);
      setDismissedAdvisories(dismissedAdv);
      setCreatorCollections(collections);
      setCreatorCatalogCaches(catalogCaches);
      if (patchStat) setGamePatchStatus(patchStat);
      if (cachedReports) {
        if (cachedReports.health) setHealthReport(cachedReports.health);
        if (cachedReports.dependencies) setDependenciesReport(cachedReports.dependencies);
        if (cachedReports.tray) setTrayReport(cachedReports.tray);
        if (cachedReports.exceptions) setExceptionScanResult(cachedReports.exceptions);
      }
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setScanning(false);
      setScanProgress((prev) => (prev?.job === 'scan' ? null : prev));
    }
  }, [pushToast]);

  // Initial load + quiet background Sims 4 pack/Kit auto-detection
  useEffect(() => {
    window.api
      .getSettings()
      .then((s) => {
        setSettings(s);
        if (s.modsDir) {
          void refreshAll();
        }
        if (s.autoDetectPacksOnLaunch !== false) {
          void window.api
            .detectOwnedPacks(s.gameInstallDir ?? null)
            .then(async (res) => {
              if (!res.installDir && res.detectedPackCodes.length === 0) return;
              const existingCodes = new Set((s.ownedPackCodes ?? []).map((c) => c.toUpperCase()));
              const mergedCodes = Array.from(
                new Set([...existingCodes, ...res.detectedPackCodes.map((c) => c.toUpperCase())])
              ).sort();
              const existingDiscovered = new Map(
                (s.discoveredPacks ?? []).map((p) => [p.code.toUpperCase(), p])
              );
              let discoveredChanged = false;
              for (const dp of res.discoveredPacks ?? []) {
                const key = dp.code.toUpperCase();
                if (existingDiscovered.get(key)?.name !== dp.name) {
                  existingDiscovered.set(key, { code: key, name: dp.name });
                  discoveredChanged = true;
                }
              }
              const codesChanged = mergedCodes.length !== existingCodes.size;
              const dirChanged = Boolean(res.installDir && !s.gameInstallDir);
              if (codesChanged || discoveredChanged || dirChanged) {
                const updated = await window.api.updateSettings({
                  ...(dirChanged ? { gameInstallDir: res.installDir } : {}),
                  ...(codesChanged ? { ownedPackCodes: mergedCodes } : {}),
                  ...(discoveredChanged ? { discoveredPacks: [...existingDiscovered.values()] } : {}),
                });
                setSettings(updated);
              }
            })
            .catch(() => {});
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

  // Subscribe to browser notices (e.g. intercepted curseforge:// Install links)
  useEffect(() => {
    const unsub = window.api.onBrowserNotice((notice) => {
      pushToast(notice.message, notice.tone);
    });
    return unsub;
  }, [pushToast]);

  // App-wide Back / Forward navigation (Mouse4/Mouse5, Windows WM_APPCOMMAND, macOS swipe,
  // guest <webview> thumb buttons, and Alt+Left / Alt+Right) chained seamlessly with Browser history
  const handleGlobalNav = useCallback(async (direction: 'back' | 'forward') => {
    const now = Date.now();
    if (now - lastGlobalNavAtRef.current < 200) return;
    lastGlobalNavAtRef.current = now;

    if (direction === 'back') {
      if (activeTabRef.current === 'browser' && browserPaneRef.current) {
        const minIdx = navIndexRef.current > 0 ? browserEntryIndexRef.current : 0;
        const movedInWebview = await browserPaneRef.current.goBackInBrowser(minIdx);
        if (movedInWebview) return;
      }
      if (navIndexRef.current > 0) {
        navIndexRef.current -= 1;
        const prevTab = navHistoryRef.current[navIndexRef.current];
        activeTabRef.current = prevTab;
        setActiveTab(prevTab);
        if (prevTab === 'browser') {
          awaitingBrowserEntryRef.current = false;
          void browserPaneRef.current
            ?.getHistoryIndex()
            .then((idx) => {
              browserEntryIndexRef.current = idx;
            })
            .catch(() => {});
        }
      }
      return;
    }

    // Forward
    if (activeTabRef.current === 'browser' && browserPaneRef.current) {
      const movedInWebview = await browserPaneRef.current.goForwardInBrowser();
      if (movedInWebview) return;
    }
    if (navIndexRef.current < navHistoryRef.current.length - 1) {
      navIndexRef.current += 1;
      const nextTab = navHistoryRef.current[navIndexRef.current];
      activeTabRef.current = nextTab;
      setActiveTab(nextTab);
      if (nextTab === 'browser') {
        awaitingBrowserEntryRef.current = false;
        void browserPaneRef.current
          ?.getHistoryIndex()
          .then((idx) => {
            browserEntryIndexRef.current = idx;
          })
          .catch(() => {});
      }
    }
  }, []);

  useEffect(() => {
    const unsubIpc = window.api.onBrowserNavCommand((dir) => {
      void handleGlobalNav(dir);
    });

    const onMouseDown = (e: MouseEvent) => {
      if (e.button === 3 || e.button === 4) {
        e.preventDefault();
      }
    };

    const onMouseUp = (e: MouseEvent) => {
      if (e.button === 3) {
        e.preventDefault();
        void handleGlobalNav('back');
      } else if (e.button === 4) {
        e.preventDefault();
        void handleGlobalNav('forward');
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        void handleGlobalNav('back');
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        void handleGlobalNav('forward');
      }
    };

    window.addEventListener('mousedown', onMouseDown, true);
    window.addEventListener('mouseup', onMouseUp, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      unsubIpc();
      window.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('mouseup', onMouseUp, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [handleGlobalNav]);

  // Quiet background check for new Plumbob Vault app releases shortly after startup
  const autoCheckEnabled = settings?.appUpdateAutoCheck ?? false;
  const appUpdateRepoUrl = settings?.appUpdateRepoUrl ?? '';
  useEffect(() => {
    if (!autoCheckEnabled || !appUpdateRepoUrl) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void window.api
        .checkAppUpdate()
        .then((res) => {
          if (!cancelled && res.status !== 'error') {
            setAppUpdateInfo(res);
          }
        })
        .catch(() => {
          // silent fail when offline
        });
    }, 2500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [autoCheckEnabled, appUpdateRepoUrl]);

  // Automatic background mod update check once per vault on launch
  const autoCheckModsEnabled = settings?.autoCheckModUpdatesOnLaunch ?? false;
  const activeModsDir = settings?.modsDir ?? null;
  const trackedModsCount = scan?.trackedMods.length ?? 0;
  useEffect(() => {
    if (!autoCheckModsEnabled || !activeModsDir || trackedModsCount === 0) return;
    if (lastAutoCheckedModsVaultRef.current === activeModsDir) return;
    lastAutoCheckedModsVaultRef.current = activeModsDir;

    let cancelled = false;
    const timer = setTimeout(() => {
      if (cancelled) return;
      setCheckingAll(true);
      void window.api
        .checkAllModUpdates()
        .then(async (results) => {
          if (cancelled) return;
          const updatedTracked = await window.api.listTrackedMods();
          if (cancelled) return;
          const updatesNow = countActionableUpdates(updatedTracked);
          const trackedById = new Map(updatedTracked.map((m) => [m.id, m]));
          setScan((prev) =>
            prev
              ? {
                  ...prev,
                  trackedMods: updatedTracked,
                  stats: {
                    ...prev.stats,
                    trackedCount: updatedTracked.length,
                    updatesAvailable: updatesNow,
                  },
                }
              : prev
          );
          const foundUpdates = results.filter((r) => {
            if (r.status !== 'update_available') return false;
            const mod = trackedById.get(r.trackedModId);
            return !mod || !isIgnoredPaywalledMod(mod);
          }).length;
          if (foundUpdates > 0) {
            pushToast(
              `Startup check found ${foundUpdates} tracked mod update${foundUpdates === 1 ? '' : 's'} available!`,
              'success'
            );
          }
        })
        .catch(() => {
          // silent fail if offline at startup
        })
        .finally(() => {
          if (!cancelled) setCheckingAll(false);
        });
    }, 1500);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [autoCheckModsEnabled, activeModsDir, trackedModsCount, pushToast]);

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
      const updatedTracked = await window.api.listTrackedMods();
      const trackedById = new Map(updatedTracked.map((m) => [m.id, m]));
      const updates = results.filter((r) => {
        if (r.status !== 'update_available') return false;
        const mod = trackedById.get(r.trackedModId);
        return !mod || !isIgnoredPaywalledMod(mod);
      }).length;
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
    navigateToTab('browser', { expectNewBrowserUrl: Boolean(mod.sourceUrl) });
  };

  const queueMods = useMemo(() => {
    if (browserQueueIds.length === 0 || !scan) return [];
    const byId = new Map(scan.trackedMods.map((m) => [m.id, m]));
    return browserQueueIds
      .map((id) => byId.get(id))
      .filter((m): m is TrackedModRecord => Boolean(m));
  }, [browserQueueIds, scan]);

  const handleStartBrowserQueue = async (mods: TrackedModRecord[]) => {
    const valid = mods.filter((m) => m.sourceUrl.trim());
    if (valid.length === 0) {
      pushToast('No mods with source URLs to queue in the In-App Browser.', 'info');
      return;
    }
    setBrowserQueueIds(valid.map((m) => m.id));
    setBrowserQueueIndex(0);
    await handleOpenModInBrowser(valid[0]);
    pushToast(
      `Browser Update Queue started (${valid.length} mod${valid.length === 1 ? '' : 's'})`,
      'info'
    );
  };

  const handleQueueNavigate = async (nextIndex: number) => {
    if (nextIndex < 0 || nextIndex >= queueMods.length) return;
    const mod = queueMods[nextIndex];
    setBrowserQueueIndex(nextIndex);
    await handleOpenModInBrowser(mod);
  };

  const handleExitBrowserQueue = () => {
    setBrowserQueueIds([]);
    setBrowserQueueIndex(0);
  };

  const handleMoveFilesToFolder = async (
    fileIds: number[],
    targetFolderRelPath: string,
    options: MoveFilesOptions
  ) => {
    const res = await window.api.moveFilesToFolder(
      fileIds,
      targetFolderRelPath,
      options
    );
    const destLabel = res.destinationFolder ? `Mods/${res.destinationFolder}` : 'Mods/ (root)';
    if (res.movedCount === 0) {
      pushToast(`Selected files are already in ${destLabel}.`, 'info');
    } else if (res.depthWarnings.length > 0) {
      pushToast(
        `Moved ${res.movedCount} file(s) to ${destLabel} — warning: ${res.depthWarnings[0]}`,
        'info'
      );
    } else {
      pushToast(
        `Moved ${res.movedCount} file(s) to ${destLabel}${
          res.cleanedEmptyFolders.length > 0
            ? ` (removed ${res.cleanedEmptyFolders.length} empty folder${res.cleanedEmptyFolders.length === 1 ? '' : 's'})`
            : ''
        }`,
        'success'
      );
    }
    await refreshAll();
  };

  const handleSaveProfile = async (input: {
    name: string;
    description?: string;
    overwriteId?: number | null;
  }) => {
    setPhase6Busy(true);
    try {
      const saved = await window.api.saveProfileFromCurrent(input);
      pushToast(
        input.overwriteId != null
          ? `Updated profile snapshot "${saved.name}"`
          : `Saved Mod Profile "${saved.name}" (${saved.enabledCount} ON / ${saved.disabledCount} OFF)`,
        'success'
      );
      await refreshAll();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setPhase6Busy(false);
    }
  };

  const handleApplyProfile = async (profileId: number) => {
    setPhase6Busy(true);
    try {
      const res = await window.api.applyProfile(profileId);
      pushToast(
        `Applied "${res.profileName}": enabled ${res.enabledNow}, disabled ${res.disabledNow}${
          res.newFilesUntouched > 0 ? ` (${res.newFilesUntouched} newer file(s) untouched)` : ''
        }`,
        'success'
      );
      await refreshAll();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setPhase6Busy(false);
    }
  };

  const handleDeleteProfile = async (profileId: number) => {
    setPhase6Busy(true);
    try {
      await window.api.deleteProfile(profileId);
      pushToast('Deleted Mod Profile (files on disk untouched)', 'info');
      await refreshAll();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setPhase6Busy(false);
    }
  };

  const handleQuickPreset = async (
    preset: 'enable_all' | 'disable_all' | 'disable_scripts_only'
  ) => {
    setPhase6Busy(true);
    try {
      const res = await window.api.applyQuickPreset(preset);
      const label =
        preset === 'enable_all'
          ? 'Enabled all mods'
          : preset === 'disable_all'
            ? 'Disabled all mods (Vanilla Test)'
            : 'Disabled all script mods (.ts4scriptOFF)';
      pushToast(
        `${label}: ${res.enabledNow} enabled, ${res.disabledNow} disabled`,
        'success'
      );
      await refreshAll();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setPhase6Busy(false);
    }
  };

  const handleStart5050 = async (input: {
    scope: TroubleshootScope;
    folderRelPath?: string;
  }) => {
    setPhase6Busy(true);
    try {
      const sess = await window.api.startTroubleshootSession(input);
      setTroubleshootSession(sess);
      pushToast(
        sess.status === 'found'
          ? `Only 1 enabled file in scope: ${sess.culpritPath}`
          : `50/50 Round 1 ready: ${sess.activeHalf.length} ON, ${sess.parkedHalf.length} OFF — launch The Sims 4 to test!`,
        'success'
      );
      await refreshAll();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setPhase6Busy(false);
    }
  };

  const handleRecord5050 = async (outcome: 'broken' | 'fixed') => {
    setPhase6Busy(true);
    try {
      const sess = await window.api.recordTroubleshootOutcome(outcome);
      setTroubleshootSession(sess);
      pushToast(
        sess.status === 'found'
          ? `Culprit isolated: ${sess.culpritPath}!`
          : `Round ${sess.roundNumber} ready: ${sess.activeHalf.length} ON, ${sess.parkedHalf.length} OFF`,
        'success'
      );
      await refreshAll();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setPhase6Busy(false);
    }
  };

  const handleUndo5050 = async () => {
    setPhase6Busy(true);
    try {
      const sess = await window.api.undoTroubleshootStep();
      setTroubleshootSession(sess);
      pushToast(`Reverted back to Round ${sess.roundNumber}`, 'info');
      await refreshAll();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setPhase6Busy(false);
    }
  };

  const handleFinish5050 = async (mode: 'restore_all' | 'keep_culprit_off') => {
    setPhase6Busy(true);
    try {
      const res = await window.api.finishTroubleshootSession(mode);
      setTroubleshootSession(null);
      pushToast(
        mode === 'keep_culprit_off' && res.culpritPath
          ? `Restored your mods and kept "${res.culpritPath}" disabled (*OFF)!`
          : `Restored all mods to your original pre-50/50 baseline (${res.reEnabled} re-enabled, ${res.reDisabled} kept OFF).`,
        'success'
      );
      await refreshAll();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setPhase6Busy(false);
    }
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
        navigateToTab('browser', { expectNewBrowserUrl: Boolean(targetUrl) });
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
    setSettings((prev) =>
      prev ? { ...prev, adBlockerEnabled: status.enabled, adShieldMode: status.mode } : prev
    );
    pushToast(
      enabled
        ? status.mode === 'full'
          ? 'Full Ad & Tracker Shield enabled for in-app browser'
          : 'Popup & Redirect Shield enabled (supports creator display ads)'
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

  const handleAutoSyncLoadedBrowserPage = useCallback(
    async (webContentsId: number) => {
      try {
        const meta = await window.api.inspectBrowserPage(webContentsId);
        if (!meta || meta.isAuthOrChallengePage) return;
        const results = await window.api.syncBrowserPageMetadata(meta);
        if (results.length === 0) return;
        const updatedTracked = await window.api.listTrackedMods();
        const updatesNow = countActionableUpdates(updatedTracked);
        const trackedById = new Map(updatedTracked.map((m) => [m.id, m]));
        setScan((prev) =>
          prev
            ? {
                ...prev,
                trackedMods: updatedTracked,
                stats: {
                  ...prev.stats,
                  trackedCount: updatedTracked.length,
                  updatesAvailable: updatesNow,
                },
              }
            : prev
        );
        const resolved = results.filter(
          (r) => r.status === 'up_to_date' || r.status === 'update_available'
        );
        if (resolved.length > 0) {
          const updateCount = resolved.filter((r) => {
            if (r.status !== 'update_available') return false;
            const mod = trackedById.get(r.trackedModId);
            return !mod || !isIgnoredPaywalledMod(mod);
          }).length;
          pushToast(
            resolved.length === 1
              ? `Synced from In-App Browser: ${resolved[0].message}`
              : `Synced ${resolved.length} tracked mods from In-App Browser${
                  updateCount > 0 ? ` (${updateCount} update available)` : ' (all up to date)'
                }`,
            updateCount > 0 ? 'success' : 'info'
          );
        }
      } catch {
        // silently ignore transient webview/navigation errors during background auto-sync
      }
    },
    [pushToast]
  );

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

  const handleRefreshDownloadCache = useCallback(async () => {
    try {
      const rep = await window.api.inspectDownloadCache();
      setDownloadCacheReport(rep);
    } catch {
      // ignore
    }
  }, []);

  const handleCleanDownloadCache = async () => {
    setCleaningDownloadCache(true);
    try {
      const res = await window.api.clearDownloadCache();
      setDownloadCacheReport(res.report);
      pushToast(
        res.removedFolders > 0
          ? `Moved ${res.removedFolders} cached download(s) safely to Recycle Bin`
          : 'Download cache is already empty',
        'success'
      );
      await refreshAll();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setCleaningDownloadCache(false);
    }
  };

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
        sourceFilePattern: input.sourceFilePattern ?? null,
        installedVersion: input.installedVersion ?? null,
        directDownloadStatus: input.directDownloadStatus ?? 'unknown',
        notes: input.notes ?? '',
        dependencies: input.dependencies,
      };
      if (options?.sourceChanged) {
        patch.remoteVersion = input.remoteVersion ?? null;
        patch.remoteUpdatedAt = input.remoteUpdatedAt ?? null;
        patch.updateStatus = 'unknown';
        patch.lastError = null;
        patch.isPaywalled = false;
        patch.ignoreWhilePaywalled = false;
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

    if (
      options?.moveRootFilesToFolder &&
      options.moveRootFilesToFolder.fileIds.length > 0 &&
      options.moveRootFilesToFolder.targetFolder.trim()
    ) {
      try {
        const moveRes = await window.api.moveFilesToFolder(
          options.moveRootFilesToFolder.fileIds,
          options.moveRootFilesToFolder.targetFolder.trim(),
          { cleanEmptySourceFolders: true, trackedModId: savedId }
        );
        if (moveRes.movedCount > 0) {
          pushToast(
            `Moved ${moveRes.movedCount} loose root file(s) into Mods/${moveRes.destinationFolder}/`,
            'success'
          );
        }
      } catch (err) {
        pushToast(err instanceof Error ? err.message : String(err), 'error');
      }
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
          navigateToTab(tab);
          if (tab === 'health') {
            void handleRefreshCache();
            void handleRefreshDownloadCache();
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
        activeTroubleshootRound={troubleshootSession?.roundNumber ?? null}
        profilesCount={profiles.length}
        availableAppUpdate={
          appUpdateInfo?.status === 'update_available' &&
          appUpdateInfo.latestVersion &&
          appUpdateInfo.latestVersion !== settings.appUpdateSkippedVersion
            ? appUpdateInfo
            : null
        }
        onOpenAppUpdate={() => setAppUpdateModalOpen(true)}
        onRescan={() => void refreshAll()}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenModsFolder={() => void window.api.openInExplorer()}
        onTrackFolder={(relPath) =>
          setTrackModalState({ open: true, prefillFolder: relPath })
        }
        onToggleFolder={(relPath, disable) => void handleToggleFolder(relPath, disable)}
        onMoveFolder={(relPath) => {
          const targetLower = relPath.toLowerCase();
          const folderFiles = (scan?.files ?? []).filter((f) => {
            const folder = f.folderRelPath.toLowerCase();
            return folder === targetLower || folder.startsWith(`${targetLower}/`);
          });
          if (folderFiles.length === 0) {
            pushToast(`No mod files inside Mods/${relPath} to move.`, 'info');
            return;
          }
          const parentFolder = relPath.includes('/')
            ? relPath.slice(0, relPath.lastIndexOf('/'))
            : '';
          setMoveModalState({
            files: folderFiles,
            modalTitle: `Relocate Folder: Mods/${relPath}`,
            initialTargetFolder: parentFolder,
            initialPreserveSubfolders: true,
            sourceBaseFolderRelPath: relPath,
          });
        }}
      />

      <main className="flex-1 flex flex-col min-w-0 overflow-hidden relative">
        {/* Sims 4 Game Patch Detector Banner */}
        {gamePatchStatus?.patchDetected &&
          gamePatchStatus.currentGameVersion &&
          !patchBannerDismissed && (
            <div className="px-5 py-2.5 bg-amber-500/15 border-b border-amber-500/40 text-xs text-amber-100 flex items-center justify-between gap-3 flex-wrap">
              <div className="min-w-0">
                <strong className="text-amber-300">Sims 4 Patch Detected!</strong>{' '}
                {gamePatchStatus.installedGameVersion &&
                gamePatchStatus.launchedGameVersion &&
                gamePatchStatus.installedGameVersion !== gamePatchStatus.launchedGameVersion ? (
                  <>
                    Installed game updated to{' '}
                    <code className="text-amber-200">v{gamePatchStatus.installedGameVersion}</code>{' '}
                    (last launched{' '}
                    <code className="text-amber-200">v{gamePatchStatus.launchedGameVersion}</code>)
                    — detected before launch! Prep your mods safely:
                  </>
                ) : (
                  <>
                    Game updated from{' '}
                    <code className="text-amber-200">v{gamePatchStatus.lastSeenGameVersion}</code> →{' '}
                    <code className="text-amber-200">v{gamePatchStatus.currentGameVersion}</code>.
                    Prep your mods safely:
                  </>
                )}
              </div>
              <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                {gamePatchStatus.enabledScriptCount > 0 && (
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const res = await window.api.runPatchDayDisableScripts(
                          gamePatchStatus.currentGameVersion
                        );
                        pushToast(
                          `Saved "${res.snapshotProfileName}" and disabled ${res.disabledNow} script mod(s) to *OFF.`,
                          'success'
                        );
                        await refreshAll();
                      } catch (err) {
                        pushToast(err instanceof Error ? err.message : String(err), 'error');
                      }
                    }}
                    className="px-2.5 py-1 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-[11px] cursor-pointer"
                  >
                    1. Disable Scripts ({gamePatchStatus.enabledScriptCount})
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    navigateToTab('updates');
                    void handleCheckAll();
                  }}
                  className="px-2.5 py-1 rounded bg-slate-900/80 hover:bg-slate-800 border border-amber-400/40 text-amber-100 font-medium text-[11px] cursor-pointer"
                >
                  2. Check All Updates
                </button>
                <button
                  type="button"
                  onClick={() => void handleCleanCache(false)}
                  className="px-2.5 py-1 rounded bg-slate-900/80 hover:bg-slate-800 border border-amber-400/40 text-amber-100 font-medium text-[11px] cursor-pointer"
                >
                  3. Clear Cache
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    const updated = await window.api.acknowledgeGamePatch(
                      gamePatchStatus.currentGameVersion!
                    );
                    setGamePatchStatus(updated);
                    setPatchBannerDismissed(true);
                    pushToast(
                      `Acknowledged Sims 4 v${gamePatchStatus.currentGameVersion}`,
                      'info'
                    );
                  }}
                  className="px-2 py-1 rounded text-amber-300 hover:text-white text-[11px] cursor-pointer"
                >
                  Done / Dismiss
                </button>
              </div>
            </div>
          )}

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
            onMoveFiles={(filesToMove) => setMoveModalState({ files: filesToMove })}
            onTrackSelectedFiles={(files) =>
              setTrackModalState({ open: true, prefillFiles: files })
            }
            onUnmatchFiles={(ids) => void handleUnmatchFiles(ids)}
            onEditTrackedMod={(mod) => setTrackModalState({ open: true, editing: mod })}
            onInstallArchive={(id) => void handleInstallFromArchive(id)}
            onOpenInExplorer={(relPath) => void window.api.openInExplorer(relPath)}
            onJumpToModUpdate={() => navigateToTab('updates')}
            onOpenAutoOrganize={(scope) => setAutoOrganizeScope(scope ?? '')}
          />
        )}

        {activeTab === 'creators' && (
          <CreatorsView
            trackedMods={scan?.trackedMods ?? []}
            files={scan?.files ?? []}
            collections={creatorCollections}
            catalogCaches={creatorCatalogCaches}
            hasCurseForgeApiKey={Boolean(settings.curseforgeApiKey.trim())}
            onFilterLibraryByAuthor={(authorKey, authorLabel) => {
              setFilter({ kind: 'author', authorKey, authorLabel });
              navigateToTab('library');
            }}
            onOpenUrlInBrowser={(url, restoreCompareAuthor) => {
              setBrowserNavRequest((prev) => ({
                url,
                nonce: prev.nonce + 1,
                restoreCompareAuthor: restoreCompareAuthor ?? null,
              }));
              navigateToTab('browser', { expectNewBrowserUrl: true });
            }}
            onOpenModInBrowser={(mod) => void handleOpenModInBrowser(mod)}
            onSaveCollection={async (input) => {
              await window.api.saveCreatorCollection(input);
              const next = await window.api.listCreatorCollections();
              setCreatorCollections(next);
              pushToast(`Saved catalog links for ${input.authorName}`, 'success');
            }}
            onRenameOrMergeAuthor={async (fromAuthorName, toAuthorName) => {
              const res = await window.api.renameOrMergeAuthor(fromAuthorName, toAuthorName);
              pushToast(
                `Merged "${fromAuthorName}" → "${res.targetAuthorName}" (${res.updatedMods} mod${res.updatedMods === 1 ? '' : 's'} updated)`,
                'success'
              );
              await refreshAll();
            }}
            onCheckMod={(id) => void handleCheckOne(id)}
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
            onStartBrowserQueue={(mods) => void handleStartBrowserQueue(mods)}
            onUpdateFromArchive={(mod) => void handleInstallFromArchive(mod.id)}
            onReinstallFromArchive={async (mod) => {
              if (!mod.lastArchivePath) {
                pushToast('No saved archive found for this mod — use Update File... instead.', 'info');
                return;
              }
              try {
                const preview = await window.api.prepareUpdateFromArchive(
                  mod.lastArchivePath,
                  mod.id
                );
                setActivePreview({
                  preview,
                  sourceUrl: mod.sourceUrl || undefined,
                  overrideDetectedVersion: mod.installedVersion ?? mod.remoteVersion ?? null,
                });
              } catch (err) {
                pushToast(err instanceof Error ? err.message : String(err), 'error');
              }
            }}
            onMoveModFolder={(mod) => {
              const owned = (scan?.files ?? []).filter((f) => f.trackedModId === mod.id);
              if (owned.length === 0) {
                pushToast(`No files currently linked to "${mod.name}".`, 'info');
                return;
              }
              const baseDir = mod.installRelDir;
              const parentDir = baseDir.includes('/')
                ? baseDir.slice(0, baseDir.lastIndexOf('/'))
                : baseDir;
              setMoveModalState({
                files: owned,
                modalTitle: `Relocate Mod: ${mod.name}`,
                initialTargetFolder: parentDir,
                initialPreserveSubfolders: true,
                sourceBaseFolderRelPath: baseDir,
                trackedModId: mod.id,
              });
            }}
            onToggleModDisabled={async (mod) => {
              await window.api.toggleTrackedModDisabled(mod.id, !mod.isDisabled);
              pushToast(
                `${mod.name} is now ${!mod.isDisabled ? 'disabled (*OFF)' : 'enabled'}`,
                'info'
              );
              await refreshAll();
            }}
            onMarkUpToDate={async (mods) => {
              const nowIso = new Date().toISOString();
              for (const m of mods) {
                await window.api.updateTrackedModMeta(m.id, {
                  installedVersion: m.remoteVersion ?? m.installedVersion,
                  acknowledgedRemoteUpdatedAt: m.remoteUpdatedAt ?? nowIso,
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
            onSetIgnorePaywalled={async (mods, ignore) => {
              for (const m of mods) {
                await window.api.updateTrackedModMeta(m.id, {
                  ...(ignore && !m.isPaywalled ? { isPaywalled: true } : {}),
                  ignoreWhilePaywalled: ignore,
                });
              }
              pushToast(
                ignore
                  ? `Ignored ${mods.length} locked Patreon mod${mods.length === 1 ? '' : 's'} until subscribed or unlocked`
                  : `Un-ignored ${mods.length} Patreon mod${mods.length === 1 ? '' : 's'}`,
                'info'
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
            onMatchCommunityDb={async () => {
              try {
                const hints = await window.api.matchCommunityModsLocal();
                if (hints.length === 0) {
                  pushToast(
                    'All matching Community DB mods in your folder are already tracked!',
                    'info'
                  );
                  return;
                }
                const created = await window.api.applyCommunityModMatches(hints);
                pushToast(
                  `Community DB matched & tracked ${created.length} mod${created.length === 1 ? '' : 's'}: ${created.map((m) => m.name).slice(0, 4).join(', ')}${created.length > 4 ? '…' : ''}`,
                  'success'
                );
                await refreshAll();
              } catch (err) {
                pushToast(err instanceof Error ? err.message : String(err), 'error');
              }
            }}
            onRollback={(historyId) => void handleRollback(historyId)}
            onOpenShareExport={() => {
              setHealthSubTab('fresh_start');
              navigateToTab('health');
            }}
          />
        )}

        {/* Keep BrowserPane mounted so login/page state persists when switching tabs */}
        <BrowserPane
          ref={browserPaneRef}
          visible={activeTab === 'browser'}
          navRequest={browserNavRequest}
          trackedMods={scan?.trackedMods ?? []}
          allFiles={scan?.files ?? []}
          activeModId={activeBrowserModId}
          downloads={downloads}
          adBlockerStatus={adBlockerStatus}
          queueMods={queueMods}
          queueIndex={browserQueueIndex}
          autoInspectQueue={autoInspectQueue}
          onQueueNavigate={(idx) => void handleQueueNavigate(idx)}
          onExitQueue={handleExitBrowserQueue}
          onIgnoreQueueModPaywalled={async (mod) => {
            await window.api.updateTrackedModMeta(mod.id, {
              isPaywalled: true,
              ignoreWhilePaywalled: true,
            });
            pushToast(
              `Ignored "${mod.name}" until subscribed or unlocked`,
              'info'
            );
            const remainingIds = browserQueueIds.filter((id) => id !== mod.id);
            setBrowserQueueIds(remainingIds);
            if (remainingIds.length === 0) {
              setBrowserQueueIndex(0);
              void handleSelectActiveBrowserMod(null);
            } else {
              const nextIdx = Math.min(browserQueueIndex, remainingIds.length - 1);
              setBrowserQueueIndex(nextIdx);
              const nextMod = scan?.trackedMods.find((m) => m.id === remainingIds[nextIdx]);
              if (nextMod) {
                await handleSelectActiveBrowserMod(nextMod.id);
                if (nextMod.sourceUrl.trim()) {
                  setBrowserNavRequest((prev) => ({
                    url: nextMod.sourceUrl.trim(),
                    nonce: prev.nonce + 1,
                  }));
                }
              }
            }
            await refreshAll();
          }}
          onToggleAutoInspectQueue={setAutoInspectQueue}
          onSelectActiveMod={(id) => void handleSelectActiveBrowserMod(id)}
          onInspectResult={handleInspectBrowserPage}
          onAutoSyncLoadedPage={handleAutoSyncLoadedBrowserPage}
          onEntryNavigationSettled={(idx) => {
            if (awaitingBrowserEntryRef.current) {
              browserEntryIndexRef.current = idx;
              awaitingBrowserEntryRef.current = false;
            }
          }}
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
          onCompareCacheChanged={() => {
            void window.api
              .listCreatorCatalogCaches()
              .then((list) => setCreatorCatalogCaches(list))
              .catch(() => {});
          }}
          onLinkUntrackedCompareItem={(entry: CreatorCompareEntry, authorName: string) => {
            const matchedFiles = (scan?.files ?? []).filter((f) =>
              entry.matchedFileIds.includes(f.id)
            );
            setTrackModalState({
              open: true,
              prefillFiles: matchedFiles,
              prefillFromBrowser: {
                url: entry.url,
                site: detectSourceSite(entry.url),
                title: entry.title,
                author: authorName,
                version: null,
                updatedAt: entry.dateText,
                isAuthOrChallengePage: false,
              },
            });
          }}
        />

        {activeTab === 'profiles' && (
          <ProfilesTroubleshootView
            files={scan?.files ?? []}
            existingFolders={flattenFolderPaths(scan?.folders ?? [])}
            profiles={profiles}
            session={troubleshootSession}
            busy={phase6Busy}
            onSaveProfile={handleSaveProfile}
            onApplyProfile={handleApplyProfile}
            onDeleteProfile={handleDeleteProfile}
            onQuickPreset={handleQuickPreset}
            onStart5050={handleStart5050}
            onRecord5050={handleRecord5050}
            onUndo5050={handleUndo5050}
            onFinish5050={handleFinish5050}
            onOpenInExplorer={(relPath) => void window.api.openInExplorer(relPath)}
          />
        )}

        {activeTab === 'health' && (
          <HealthToolsView
            report={healthReport}
            files={scan?.files ?? []}
            maxScriptDepth={scan?.maxScriptDepth ?? 1}
            maxPackageDepth={scan?.maxPackageDepth ?? 5}
            cacheReport={cacheReport}
            downloadCacheReport={downloadCacheReport}
            dismissedConflicts={dismissedConflicts}
            scanning={healthScanning}
            cleaningCache={cleaningCache}
            cleaningDownloadCache={cleaningDownloadCache}
            scanProgress={scanProgress}
            onRunScan={() => void handleRunHealthScan()}
            onFixDepth={async (fileId) => {
              try {
                await window.api.fixDepthIssue(fileId);
                pushToast('Moved script mod (and paired packages) up to depth 1!', 'success');
                await refreshAll();
                if (healthReport) {
                  await handleRunHealthScan();
                }
              } catch (err) {
                pushToast(err instanceof Error ? err.message : String(err), 'error');
              }
            }}
            onTrashFile={(fileId) => void handleBulkTrash([fileId])}
            onDisableFile={async (fileId) => {
              await handleToggleFile(fileId);
              await handleRunHealthScan();
            }}
            onDismissConflict={async (resourceKey) => {
              await window.api.dismissConflict(resourceKey);
              const list = await window.api.listDismissedConflicts();
              setDismissedConflicts(list);
              pushToast('Marked override as expected (hidden from active warnings)', 'info');
            }}
            onRestoreConflict={async (resourceKey) => {
              await window.api.restoreDismissedConflict(resourceKey);
              const list = await window.api.listDismissedConflicts();
              setDismissedConflicts(list);
              pushToast('Restored conflict to active Real Overrides', 'info');
            }}
            onClearDismissedConflicts={async () => {
              const count = await window.api.clearDismissedConflicts();
              setDismissedConflicts([]);
              pushToast(`Restored ${count} dismissed override(s)`, 'info');
            }}
            onCleanEmptyFolders={async () => {
              const removed = await window.api.cleanEmptyFolders();
              pushToast(`Removed ${removed.length} empty folder(s)`, 'success');
              await refreshAll();
              await handleRunHealthScan();
            }}
            onRefreshCache={() => void handleRefreshCache()}
            onCleanCache={(includeLogs) => void handleCleanCache(includeLogs)}
            onRefreshDownloadCache={() => void handleRefreshDownloadCache()}
            onCleanDownloadCache={() => void handleCleanDownloadCache()}
            initialSubTab={healthSubTab}
            gamePatchStatus={gamePatchStatus}
            dismissedAdvisories={dismissedAdvisories}
            onDismissAdvisory={async (id) => {
              const next = await window.api.dismissAdvisory(id);
              setDismissedAdvisories(next);
              pushToast('Dismissed compatibility advisory', 'info');
            }}
            onRestoreAdvisory={async (id) => {
              const next = await window.api.restoreDismissedAdvisory(id);
              setDismissedAdvisories(next);
              pushToast('Restored compatibility advisory', 'info');
            }}
            dependenciesReport={dependenciesReport}
            trayReport={trayReport}
            exceptionScanResult={exceptionScanResult}
            onDependenciesReportChange={setDependenciesReport}
            onTrayReportChange={setTrayReport}
            onExceptionScanResultChange={setExceptionScanResult}
            onEnableFile={async (fileId) => {
              try {
                await window.api.toggleFileDisabled(fileId, false);
                pushToast('Re-enabled file (*OFF → active)!', 'success');
                await refreshAll();
              } catch (err) {
                pushToast(err instanceof Error ? err.message : String(err), 'error');
              }
            }}
            onOpenUrlInBrowser={(url) => {
              setBrowserNavRequest((prev) => ({ url, nonce: prev.nonce + 1 }));
              navigateToTab('browser', { expectNewBrowserUrl: true });
            }}
            onOpenAutoOrganize={() => setAutoOrganizeScope('')}
            onPatchDisableScripts={async () => {
              try {
                const res = await window.api.runPatchDayDisableScripts(
                  gamePatchStatus?.currentGameVersion
                );
                pushToast(
                  `Saved "${res.snapshotProfileName}" and disabled ${res.disabledNow} script mod(s).`,
                  'success'
                );
                await refreshAll();
              } catch (err) {
                pushToast(err instanceof Error ? err.message : String(err), 'error');
              }
            }}
            onCheckAllModUpdates={() => {
              navigateToTab('updates');
              void handleCheckAll();
            }}
            onRefreshVault={refreshAll}
            onNotify={pushToast}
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
          key={activePreview.preview.previewId}
          preview={activePreview.preview}
          defaultSourceUrl={activePreview.sourceUrl}
          downloadOriginUrl={activePreview.downloadOriginUrl}
          overrideDetectedVersion={activePreview.overrideDetectedVersion}
          pageMeta={activePreview.pageMeta}
          existingFolders={flattenFolderPaths(scan?.folders ?? [])}
          installedTrackedMods={scan?.trackedMods ?? []}
          installedFiles={scan?.files ?? []}
          ownedPackCodes={settings.ownedPackCodes ?? []}
          discoveredPacks={settings.discoveredPacks ?? []}
          onSwitchToNewInstall={async () => {
            const cur = activePreview;
            await window.api.discardPreview(cur.preview.previewId);
            const freshPreview = await window.api.prepareUpdateFromArchive(
              cur.preview.archivePath,
              null
            );
            setActivePreview({
              preview: freshPreview,
              sourceUrl: cur.sourceUrl,
              downloadOriginUrl: cur.downloadOriginUrl,
              overrideDetectedVersion: cur.overrideDetectedVersion,
              pageMeta: cur.pageMeta,
            });
            pushToast('Switched to Install as Separate New Mod (existing files protected)', 'info');
          }}
          onOpenRequirementUrl={(url) => {
            void handleCancelPreview();
            setBrowserNavRequest((prev) => ({ url, nonce: prev.nonce + 1 }));
            navigateToTab('browser', { expectNewBrowserUrl: true });
          }}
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
            navigateToTab('browser', { expectNewBrowserUrl: true });
          }}
          onClose={() => setTrackModalState({ open: false })}
        />
      )}

      {moveModalState && (
        <MoveFilesModal
          files={moveModalState.files}
          existingFolders={flattenFolderPaths(scan?.folders ?? [])}
          maxScriptDepth={scan?.maxScriptDepth ?? 1}
          maxPackageDepth={scan?.maxPackageDepth ?? 5}
          modalTitle={moveModalState.modalTitle}
          initialTargetFolder={moveModalState.initialTargetFolder}
          initialPreserveSubfolders={moveModalState.initialPreserveSubfolders}
          sourceBaseFolderRelPath={moveModalState.sourceBaseFolderRelPath}
          trackedModId={moveModalState.trackedModId}
          onMove={handleMoveFilesToFolder}
          onClose={() => setMoveModalState(null)}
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
            navigateToTab('browser', { expectNewBrowserUrl: true });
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
          lastAppUpdateCheck={appUpdateInfo}
          onAppUpdateChecked={(res) => setAppUpdateInfo(res)}
          onOpenAppUpdateModal={(res) => {
            setAppUpdateInfo(res);
            setAppUpdateModalOpen(true);
          }}
          onSave={async (partial) => {
            const dirChanged =
              partial.modsDir !== undefined && partial.modsDir !== settings.modsDir;
            const updated = await window.api.updateSettings(partial);
            setSettings(updated);
            if (dirChanged) {
              setHealthReport(null);
              setDependenciesReport(null);
              setTrayReport(null);
              setExceptionScanResult(null);
              setFilter({ kind: 'all' });
              setBrowserQueueIds([]);
              setBrowserQueueIndex(0);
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
            setHealthReport(null);
            setDependenciesReport(null);
            setTrayReport(null);
            setExceptionScanResult(null);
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

      {autoOrganizeScope !== null && (
        <AutoOrganizeModal
          scopeFolderRelPath={autoOrganizeScope}
          onClose={() => setAutoOrganizeScope(null)}
          onApplied={async (res) => {
            pushToast(
              `Organized ${res.movedFilesCount} file(s) into ${res.movedGroupsCount} author folder(s)${
                res.createdFolders.length > 0
                  ? ` (${res.createdFolders.length} new folder created)`
                  : ''
              }.`,
              res.errors.length > 0 ? 'info' : 'success'
            );
            if (res.errors.length > 0) {
              pushToast(res.errors[0], 'error');
            }
            await refreshAll();
          }}
        />
      )}

      {appUpdateModalOpen && appUpdateInfo && (
        <AppUpdateModal
          update={appUpdateInfo}
          onSkipVersion={async (ver) => {
            const updated = await window.api.updateSettings({ appUpdateSkippedVersion: ver });
            setSettings(updated);
            pushToast(`Skipped Plumbob Vault v${ver} notification`, 'info');
          }}
          onClose={() => setAppUpdateModalOpen(false)}
        />
      )}
    </div>
  );
}
