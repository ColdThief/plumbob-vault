import { contextBridge, ipcRenderer } from 'electron';
import type {
  AdBlockerStatus,
  AdShieldMode,
  ApplyUpdateInput,
  AppReleaseAsset,
  AppSettings,
  AppUpdateDownloadProgress,
  AutoOrganizeApplyInput,
  BrowserCatalogItem,
  BrowserNoticeEvent,
  BrowserPageMetadata,
  CommunityModMatchHint,
  CreatorCatalogLink,
  CurseForgeMatchCandidate,
  DownloadEvent,
  ElectronAPI,
  FreshStartRunOptions,
  ModCategory,
  MoveFilesOptions,
  PatreonCollectionLink,
  ScanProgressEvent,
  SourceSite,
  TrackModInput,
  TrackedModRecord,
  TroubleshootScope,
} from '../shared/types';

const api: ElectronAPI = {
  // Setup & settings
  getSettings: () => ipcRenderer.invoke('settings:get'),
  updateSettings: (partial: Partial<AppSettings>) => ipcRenderer.invoke('settings:update', partial),
  pickDirectory: (title?: string) => ipcRenderer.invoke('dialog:pick-dir', title),
  pickArchiveFile: () => ipcRenderer.invoke('dialog:pick-archive'),
  createSandboxMods: (customDir?: string) => ipcRenderer.invoke('sandbox:create', customDir),
  detectDefaultModsDir: () => ipcRenderer.invoke('settings:detect-default-mods'),
  pickGameInstallFolder: () => ipcRenderer.invoke('settings:pick-game-install-folder'),
  detectOwnedPacks: (customInstallDir?: string | null) =>
    ipcRenderer.invoke('settings:detect-owned-packs', customInstallDir),

  // Scanning & library
  scanMods: () => ipcRenderer.invoke('mods:scan'),
  previewModsFolder: (modsDir: string) => ipcRenderer.invoke('mods:preview-folder', modsDir),
  onScanProgress: (callback: (evt: ScanProgressEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: ScanProgressEvent) => {
      callback(payload);
    };
    ipcRenderer.on('scan:progress', listener);
    return () => {
      ipcRenderer.removeListener('scan:progress', listener);
    };
  },
  toggleFileDisabled: (fileId: number, disable?: boolean) =>
    ipcRenderer.invoke('mods:toggle-file', fileId, disable),
  toggleFilesDisabled: (fileIds: number[], disable: boolean) =>
    ipcRenderer.invoke('mods:toggle-files', fileIds, disable),
  toggleTrackedModDisabled: (trackedModId: number, disable: boolean) =>
    ipcRenderer.invoke('mods:toggle-tracked-mod', trackedModId, disable),
  toggleFolderDisabled: (folderRelPath: string, disable: boolean) =>
    ipcRenderer.invoke('mods:toggle-folder', folderRelPath, disable),
  trashFiles: (fileIds: number[]) => ipcRenderer.invoke('mods:trash-files', fileIds),
  setFilesCategory: (fileIds: number[], category: ModCategory | null) =>
    ipcRenderer.invoke('mods:set-category', fileIds, category),
  openInExplorer: (relPath?: string) => ipcRenderer.invoke('mods:open-in-explorer', relPath),
  getThumbnail: (fileId: number) => ipcRenderer.invoke('mods:get-thumbnail', fileId),

  // Tracked mods & updates
  listTrackedMods: () => ipcRenderer.invoke('tracked:list'),
  createTrackedMod: (input: TrackModInput) => ipcRenderer.invoke('tracked:create', input),
  updateTrackedModMeta: (
    id: number,
    patch: Partial<Omit<TrackedModRecord, 'id' | 'filesCount' | 'disabledFilesCount'>>
  ) => ipcRenderer.invoke('tracked:update-meta', id, patch),
  deleteTrackedMod: (id: number) => ipcRenderer.invoke('tracked:delete', id),
  attachFilesToTrackedMod: (trackedModId: number, fileIds: number[]) =>
    ipcRenderer.invoke('tracked:attach-files', trackedModId, fileIds),
  unassignFilesFromTrackedMod: (fileIds: number[]) =>
    ipcRenderer.invoke('tracked:unassign-files', fileIds),
  checkModUpdate: (trackedModId: number) => ipcRenderer.invoke('updates:check-one', trackedModId),
  checkAllModUpdates: () => ipcRenderer.invoke('updates:check-all'),
  probeModUrl: (url: string, forceRefresh = false) =>
    ipcRenderer.invoke('updates:probe-url', url, forceRefresh),
  getCachedModUrl: (url: string) => ipcRenderer.invoke('updates:get-cached-url', url),
  matchCurseForgeInstalled: () => ipcRenderer.invoke('curseforge:match-installed'),
  applyCurseForgeMatches: (matches: CurseForgeMatchCandidate[]) =>
    ipcRenderer.invoke('curseforge:apply-matches', matches),
  searchCurseForgeMods: (query: string) => ipcRenderer.invoke('curseforge:search', query),
  downloadCurseForgeUpdate: (trackedModId: number) =>
    ipcRenderer.invoke('curseforge:download-update', trackedModId),
  testCurseForgeApiKey: (apiKeyOverride?: string) =>
    ipcRenderer.invoke('curseforge:test-api-key', apiKeyOverride),
  applyBrowserPageCheck: (trackedModId: number, meta: BrowserPageMetadata) =>
    ipcRenderer.invoke('updates:apply-browser-check', trackedModId, meta),
  syncBrowserPageMetadata: (meta: BrowserPageMetadata) =>
    ipcRenderer.invoke('updates:sync-browser-meta', meta),
  prepareUpdateFromArchive: (
    archivePath: string,
    trackedModId: number | null,
    targetRelDir?: string
  ) => ipcRenderer.invoke('updates:prepare-preview', archivePath, trackedModId, targetRelDir),
  applyUpdate: (input: ApplyUpdateInput) => ipcRenderer.invoke('updates:apply', input),
  discardPreview: (previewId: string) => ipcRenderer.invoke('updates:discard-preview', previewId),
  openStagedFile: (stagedAbsPath: string) =>
    ipcRenderer.invoke('updates:open-staged-file', stagedAbsPath),
  listUpdateHistory: () => ipcRenderer.invoke('updates:history'),
  rollbackUpdate: (historyId: number) => ipcRenderer.invoke('updates:rollback', historyId),

  // Browser session & downloads
  getWebviewPreloadUrl: () => ipcRenderer.invoke('browser:get-webview-preload-url'),
  browserGetHistoryIndex: (webContentsId: number) =>
    ipcRenderer.invoke('browser:get-history-index', webContentsId),
  browserGoBack: (webContentsId: number, minIndex?: number) =>
    ipcRenderer.invoke('browser:go-back', webContentsId, minIndex),
  browserGoForward: (webContentsId: number) =>
    ipcRenderer.invoke('browser:go-forward', webContentsId),
  browserClickNextPage: (webContentsId: number) =>
    ipcRenderer.invoke('browser:click-next-page', webContentsId),
  setActiveBrowserMod: (trackedModId: number | null) =>
    ipcRenderer.invoke('browser:set-active-mod', trackedModId),
  inspectBrowserPage: (webContentsId: number) =>
    ipcRenderer.invoke('browser:inspect-page', webContentsId),
  clearBrowserSession: () => ipcRenderer.invoke('browser:clear-session'),
  onDownloadEvent: (callback: (evt: DownloadEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: DownloadEvent) => {
      callback(payload);
    };
    ipcRenderer.on('download:event', listener);
    return () => {
      ipcRenderer.removeListener('download:event', listener);
    };
  },
  onBrowserNotice: (callback: (notice: BrowserNoticeEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: BrowserNoticeEvent) => {
      callback(payload);
    };
    ipcRenderer.on('browser:notice', listener);
    return () => {
      ipcRenderer.removeListener('browser:notice', listener);
    };
  },
  onBrowserNavCommand: (callback: (direction: 'back' | 'forward') => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: 'back' | 'forward') => {
      callback(payload);
    };
    ipcRenderer.on('browser:nav-command', listener);
    return () => {
      ipcRenderer.removeListener('browser:nav-command', listener);
    };
  },
  getAdBlockerStatus: () => ipcRenderer.invoke('browser:adblock-status'),
  setAdBlockerEnabled: (enabled: boolean) =>
    ipcRenderer.invoke('browser:adblock-set-enabled', enabled),
  setAdShieldMode: (mode: AdShieldMode) => ipcRenderer.invoke('browser:adblock-set-mode', mode),
  setAdShieldUserAllowlist: (hosts: string[]) =>
    ipcRenderer.invoke('browser:adblock-set-allowlist', hosts),
  allowPopupHostOnce: (url: string) =>
    ipcRenderer.invoke('browser:adblock-allow-popup-host', url),
  dismissBlockedPopup: () => ipcRenderer.invoke('browser:adblock-dismiss-popup'),
  onAdBlockerStatus: (callback: (status: AdBlockerStatus) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: AdBlockerStatus) => {
      callback(payload);
    };
    ipcRenderer.on('browser:adblock-status', listener);
    return () => {
      ipcRenderer.removeListener('browser:adblock-status', listener);
    };
  },

  // Health tools
  runHealthScan: () => ipcRenderer.invoke('health:scan'),
  fixDepthIssue: (fileId: number) => ipcRenderer.invoke('health:fix-depth', fileId),
  cleanEmptyFolders: () => ipcRenderer.invoke('health:clean-empty-folders'),
  inspectGameCache: () => ipcRenderer.invoke('health:inspect-cache'),
  cleanGameCache: (options: { includeExceptionLogs: boolean }) =>
    ipcRenderer.invoke('health:clean-cache', options),
  inspectDownloadCache: () => ipcRenderer.invoke('downloads:inspect-cache'),
  clearDownloadCache: () => ipcRenderer.invoke('downloads:clear-cache'),
  listDismissedConflicts: () => ipcRenderer.invoke('health:list-dismissed-conflicts'),
  dismissConflict: (resourceKey: string, note?: string) =>
    ipcRenderer.invoke('health:dismiss-conflict', resourceKey, note),
  restoreDismissedConflict: (resourceKey: string) =>
    ipcRenderer.invoke('health:restore-dismissed-conflict', resourceKey),
  clearDismissedConflicts: () => ipcRenderer.invoke('health:clear-dismissed-conflicts'),
  listDismissedAdvisories: () => ipcRenderer.invoke('health:list-dismissed-advisories'),
  dismissAdvisory: (advisoryId: string) =>
    ipcRenderer.invoke('health:dismiss-advisory', advisoryId),
  restoreDismissedAdvisory: (advisoryId: string) =>
    ipcRenderer.invoke('health:restore-dismissed-advisory', advisoryId),

  // Phase 6: Mod Profiles, 50/50 Troubleshooter, and In-App File Mover
  moveFilesToFolder: (
    fileIds: number[],
    targetFolderRelPath: string,
    options: boolean | MoveFilesOptions = true
  ) =>
    ipcRenderer.invoke(
      'mods:move-to-folder',
      fileIds,
      targetFolderRelPath,
      options
    ),
  listProfiles: () => ipcRenderer.invoke('profiles:list'),
  saveProfileFromCurrent: (input: {
    name: string;
    description?: string;
    overwriteId?: number | null;
  }) => ipcRenderer.invoke('profiles:save', input),
  applyProfile: (profileId: number) => ipcRenderer.invoke('profiles:apply', profileId),
  deleteProfile: (profileId: number) => ipcRenderer.invoke('profiles:delete', profileId),
  applyQuickPreset: (preset: 'enable_all' | 'disable_all' | 'disable_scripts_only') =>
    ipcRenderer.invoke('profiles:quick-preset', preset),

  getActiveTroubleshootSession: () => ipcRenderer.invoke('troubleshoot:get-active'),
  startTroubleshootSession: (input: { scope: TroubleshootScope; folderRelPath?: string }) =>
    ipcRenderer.invoke('troubleshoot:start', input),
  recordTroubleshootOutcome: (outcome: 'broken' | 'fixed') =>
    ipcRenderer.invoke('troubleshoot:record', outcome),
  undoTroubleshootStep: () => ipcRenderer.invoke('troubleshoot:undo'),
  finishTroubleshootSession: (mode: 'restore_all' | 'keep_culprit_off') =>
    ipcRenderer.invoke('troubleshoot:finish', mode),

  // App self-update checker
  checkAppUpdate: (overrides?: { repoUrl?: string; token?: string }) =>
    ipcRenderer.invoke('appUpdate:check', overrides),
  downloadAppUpdate: (asset: AppReleaseAsset) =>
    ipcRenderer.invoke('appUpdate:download', asset),
  installAppUpdate: (input: { savedPath: string; quitApp: boolean }) =>
    ipcRenderer.invoke('appUpdate:install', input),
  revealAppUpdateFile: (savedPath: string) =>
    ipcRenderer.invoke('appUpdate:reveal', savedPath),
  openExternalUrl: (url: string) => ipcRenderer.invoke('shell:open-external', url),
  onAppUpdateProgress: (callback: (evt: AppUpdateDownloadProgress) => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      payload: AppUpdateDownloadProgress
    ) => {
      callback(payload);
    };
    ipcRenderer.on('appUpdate:progress', listener);
    return () => {
      ipcRenderer.removeListener('appUpdate:progress', listener);
    };
  },

  // Phase 8: Creators Directory & Collection Comparator
  listCreatorCollections: () => ipcRenderer.invoke('creators:list-collections'),
  saveCreatorCollection: (input: {
    authorName: string;
    catalogUrl?: string;
    catalogUrls?: CreatorCatalogLink[];
    platform?: SourceSite;
    notes?: string;
    ignoredItems?: string[];
  }) => ipcRenderer.invoke('creators:save-collection', input),
  deleteCreatorCollection: (authorKey: string) =>
    ipcRenderer.invoke('creators:delete-collection', authorKey),
  renameOrMergeAuthor: (fromAuthorName: string, toAuthorName: string) =>
    ipcRenderer.invoke('creators:rename-author', fromAuthorName, toAuthorName),
  searchCurseForgeModsByAuthor: (input: { authorName: string; knownCfModIds?: string[] }) =>
    ipcRenderer.invoke('creators:search-cf-author', input),
  inspectBrowserCatalog: (webContentsId: number) =>
    ipcRenderer.invoke('browser:inspect-catalog', webContentsId),
  compareCreatorCatalog: (input: {
    authorName: string;
    pageUrl: string;
    items: BrowserCatalogItem[];
  }) => ipcRenderer.invoke('creators:compare-catalog', input),
  toggleCreatorIgnoredItem: (authorName: string, itemKey: string, ignored: boolean) =>
    ipcRenderer.invoke('creators:toggle-ignored', authorName, itemKey, ignored),

  // Phase 8: Sims 4 Patch Day Assistant
  inspectGamePatchStatus: () => ipcRenderer.invoke('patch:inspect'),
  acknowledgeGamePatch: (version: string) => ipcRenderer.invoke('patch:acknowledge', version),
  runPatchDayDisableScripts: (gameVersion?: string | null) =>
    ipcRenderer.invoke('patch:disable-scripts', gameVersion),

  // Phase 8: LastException / LastUIException Crash Analyzer
  scanExceptionLogs: () => ipcRenderer.invoke('exceptions:scan'),
  trashExceptionLog: (absPath: string) => ipcRenderer.invoke('exceptions:trash', absPath),

  // Phase 8: Dependency & Missing Mesh Checker
  runDependencyAndMeshCheck: () => ipcRenderer.invoke('health:check-dependencies'),
  removeTrackedModDependency: (trackedModId: number, dependencyName: string) =>
    ipcRenderer.invoke('health:remove-dependency', trackedModId, dependencyName),

  // Phase 8: Tray / Household & Lot CC Inspector
  inspectTrayItems: () => ipcRenderer.invoke('tray:inspect'),
  getCachedReports: () => ipcRenderer.invoke('reports:get-cached'),

  // v0.8.2: Persisted per-creator Compare Page catalog cache
  listCreatorCatalogCaches: () => ipcRenderer.invoke('creators:list-catalog-caches'),
  getCreatorCatalogCache: (authorKeyOrName: string) =>
    ipcRenderer.invoke('creators:get-catalog-cache', authorKeyOrName),
  saveCreatorCatalogCache: (input: {
    authorName: string;
    originUrl: string;
    items: BrowserCatalogItem[];
    pagesScanned: number;
    nextPageUrl?: string | null;
    patreonPostsUrl?: string | null;
    patreonCollections?: PatreonCollectionLink[];
  }) => ipcRenderer.invoke('creators:save-catalog-cache', input),
  deleteCreatorCatalogCache: (authorKeyOrName: string) =>
    ipcRenderer.invoke('creators:delete-catalog-cache', authorKeyOrName),

  // v0.8.2: Community Database
  getCommunityDbStatus: () => ipcRenderer.invoke('communityDb:status'),
  syncCommunityDb: (force?: boolean) => ipcRenderer.invoke('communityDb:sync', force),
  matchCommunityModsLocal: () => ipcRenderer.invoke('communityDb:match-local'),
  applyCommunityModMatches: (matches: CommunityModMatchHint[]) =>
    ipcRenderer.invoke('communityDb:apply-matches', matches),
  openCommunitySubmission: (payload?: {
    kind?: 'mod' | 'alias' | 'compat' | 'ad_opt_out';
    modName?: string;
    author?: string;
    sourceUrl?: string;
    fileStem?: string;
  }) => ipcRenderer.invoke('communityDb:open-submission', payload),
  openGitHubIssues: () => ipcRenderer.invoke('app:open-github-issues'),

  // Phase 8: Auto-Organize Loose Files by Author
  planAutoOrganizeByAuthor: (scopeFolderRelPath?: string) =>
    ipcRenderer.invoke('organize:plan', scopeFolderRelPath),
  applyAutoOrganizeByAuthor: (input: AutoOrganizeApplyInput) =>
    ipcRenderer.invoke('organize:apply', input),

  // Phase 8: Mod List Sharing & Vault Backup / Restore
  exportPortableModList: (format: 'json' | 'markdown' | 'html') =>
    ipcRenderer.invoke('vault:export-modlist', format),
  pickAndCompareModList: () => ipcRenderer.invoke('vault:import-compare-modlist'),
  exportVaultBackup: () => ipcRenderer.invoke('vault:export-backup'),
  pickAndRestoreVaultBackup: () => ipcRenderer.invoke('vault:restore-backup'),

  // Phase 8: Fresh Start Wizard & Snapshot Restore
  inspectFreshStart: (customBackupsDir?: string | null) =>
    ipcRenderer.invoke('freshStart:inspect', customBackupsDir),
  listFreshStartSnapshots: (customBackupsDir?: string | null) =>
    ipcRenderer.invoke('freshStart:list-snapshots', customBackupsDir),
  runFreshStartWizard: (options: FreshStartRunOptions) =>
    ipcRenderer.invoke('freshStart:run', options),
  restoreFreshStartSnapshot: (snapshotDir: string) =>
    ipcRenderer.invoke('freshStart:restore', snapshotDir),
};

contextBridge.exposeInMainWorld('api', api);
