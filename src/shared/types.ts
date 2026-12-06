export type SourceSite =
  | 'loverslab'
  | 'wickedcc'
  | 'curseforge'
  | 'patreon'
  | 'modthesims'
  | 'simfileshare'
  | 'mediafire'
  | 'tsr'
  | 'generic';

export type ModFileType = 'package' | 'ts4script';

export type ModCategory =
  | 'script'
  | 'cas'
  | 'build_buy'
  | 'animations'
  | 'gameplay'
  | 'overrides'
  | 'other';

export type OwnershipMode = 'folder' | 'manifest';

export type UpdateStatus =
  | 'unknown'
  | 'up_to_date'
  | 'update_available'
  | 'needs_browser_check'
  | 'error';

export type DirectDownloadStatus = 'unknown' | 'allowed' | 'opt_out';

export interface ModFileRecord {
  id: number;
  trackedModId: number | null;
  relPath: string;
  activeRelPath: string;
  fileName: string;
  canonicalName: string;
  folderRelPath: string;
  fileType: ModFileType;
  isDisabled: boolean;
  sizeBytes: number;
  sha256: string | null;
  mtimeMs: number;
  depth: number;
  depthExceeded: boolean;
  dbpfFingerprint: string[];
  cfFingerprint?: number | null;
  category: ModCategory;
  categoryOverridden: boolean;
  thumbnailUrl?: string | null;
}

export interface TrackedModRecord {
  id: number;
  name: string;
  author: string;
  installRelDir: string;
  ownershipMode: OwnershipMode;
  sourceSite: SourceSite;
  sourceUrl: string;
  sourceExternalId: string | null;
  sourceFilePattern?: string | null;
  installedVersion: string | null;
  remoteVersion: string | null;
  remoteUpdatedAt: string | null;
  /** Remote upload timestamp acknowledged as current via Mark Up to Date or Plumbob Vault install */
  acknowledgedRemoteUpdatedAt?: string | null;
  lastCheckedAt: string | null;
  updateStatus: UpdateStatus;
  directDownloadStatus: DirectDownloadStatus;
  lastError: string | null;
  isPaywalled?: boolean;
  ignoreWhilePaywalled?: boolean;
  isDisabled: boolean;
  notes: string;
  filesCount: number;
  disabledFilesCount: number;
  /** Newest on-disk file modification timestamp (ms since epoch) across owned files */
  localMtimeMs?: number | null;
  /** Last archive path installed/applied for this tracked mod (for 1-click Reinstall) */
  lastArchivePath?: string | null;
  /** True when lastArchivePath still exists on disk */
  lastArchiveExists?: boolean;
  /** Explicit creator/user-listed mod dependencies (e.g. XML Injector, Lot51 Core Library) */
  dependencies?: ModRequirement[];
}

export interface FolderNode {
  relPath: string;
  name: string;
  depth: number;
  fileCount: number;
  disabledCount: number;
  warningCount: number;
  children: FolderNode[];
}

export interface UpdateDiffSummary {
  replaced: number;
  keptDisabled: number;
  added: number;
  removed: number;
  depthWarnings: number;
}

export type MatchReason =
  | 'exact_path'
  | 'canonical_name'
  | 'dbpf_fingerprint'
  | 'mod_disabled'
  | 'user_override';

export interface UpdateDiffItem {
  id: string;
  action: 'replace' | 'keep_disabled' | 'add' | 'remove';
  stagedAbsPath?: string;
  targetActiveRelPath: string;
  finalRelPath: string;
  fileType: ModFileType;
  willBeDisabled: boolean;
  matchedFromRelPath?: string;
  matchReason?: MatchReason;
  depth: number;
  depthWarning: boolean;
  sizeBytes: number;
}

export interface ArchiveReadmeFile {
  fileName: string;
  relPath: string;
  stagedAbsPath: string;
  content: string | null;
  truncated: boolean;
  isUrgent: boolean;
  sizeBytes: number;
}

export interface InArchiveConflictGroup {
  itemIds: string[];
  fileNames: string[];
  sharedResourceCount: number;
}

export type CompanionFileKind = 'mccc_config' | 'mod_config' | 'tray_file';

export interface StagedCompanionFile {
  id: string;
  fileName: string;
  archiveRelPath: string;
  stagedAbsPath: string;
  sizeBytes: number;
  kind: CompanionFileKind;
  /** Suggested relative destination label (e.g. "Mods/Deaderpool/mc_dresser.cfg" or "Tray/...") */
  suggestedTargetLabel: string;
  /** Destination directory target kind */
  targetScope: 'mods' | 'tray';
  /** Relative path within Mods/ (for mods) or Tray/ (for tray) */
  suggestedTargetRelPath: string;
  targetExistsOnDisk: boolean;
  existingTargetAbsPath?: string | null;
  canSafeJsonMerge?: boolean;
  note?: string;
}

export type CompanionFileAction = 'skip' | 'install' | 'merge_json' | 'backup_and_replace';

export interface ArchiveCompatibilityWarning {
  ruleId: string;
  severity: 'high' | 'warning';
  title: string;
  explanation: string;
  matchedArchiveFiles: string[];
  activeTriggerLabel: string;
}

export interface UpdatePreview {
  previewId: string;
  trackedModId: number | null;
  modName: string;
  author: string;
  targetRelDir: string;
  ownershipMode: OwnershipMode;
  archivePath: string;
  archiveFileName: string;
  stagingDir: string;
  detectedVersion: string | null;
  flattenedFrom: string | null;
  items: UpdateDiffItem[];
  readmeFiles?: ArchiveReadmeFile[];
  companionFiles?: StagedCompanionFile[];
  compatibilityWarnings?: ArchiveCompatibilityWarning[];
  inArchiveConflicts?: InArchiveConflictGroup[];
  warnings: string[];
  summary: UpdateDiffSummary;
}

export interface ApplyUpdateInput {
  previewId: string;
  targetRelDir?: string;
  modName?: string;
  author?: string;
  sourceUrl?: string;
  sourceSite?: SourceSite;
  sourceExternalId?: string | null;
  dependencies?: ModRequirement[];
  newVersion?: string | null;
  ownershipMode?: OwnershipMode;
  /** Map of UpdateDiffItem.id -> willBeDisabled override */
  disabledOverrides?: Record<string, boolean>;
  /** Optional list of UpdateDiffItem.id to skip installing */
  excludedIds?: string[];
  /** Optional extra existing files in the target folder explicitly marked for rollback-safe removal */
  extraRemoveRelPaths?: string[];
  /** Flatten depth-exceeding .ts4script files (and paired .package files in the same subfolder) up to targetRelDir */
  flattenDeepScripts?: boolean;
  /** Optional opt-in actions for bundled companion files (.cfg / Tray) */
  companionActions?: Record<string, CompanionFileAction>;
}

export interface UpdateHistoryRecord {
  id: number;
  trackedModId: number;
  modName: string;
  fromVersion: string | null;
  toVersion: string | null;
  appliedAt: string;
  backupDir: string;
  canRollback: boolean;
  summary: UpdateDiffSummary;
}

export interface DepthIssue {
  fileId: number;
  relPath: string;
  fileName: string;
  fileType: ModFileType;
  isDisabled: boolean;
  currentDepth: number;
  maxAllowedDepth: number;
  suggestedRelPath: string;
  pairedRelPaths: string[];
}

export interface DuplicateGroup {
  sha256: string;
  sizeBytes: number;
  files: ModFileRecord[];
}

export type ConflictKind = 'override' | 'identical_shared';

export interface ConflictGroup {
  resourceKey: string;
  typeHex: string;
  typeName: string;
  conflictKind: ConflictKind;
  sameFolder: boolean;
  hint?: string | null;
  winnerFileId?: number | null;
  files: Array<{
    fileId: number;
    relPath: string;
    isDisabled: boolean;
    isLoadOrderWinner?: boolean;
  }>;
}

export interface DismissedConflictRecord {
  resourceKey: string;
  note: string;
  dismissedAt: string;
}

export interface ModProfileRecord {
  id: number;
  name: string;
  description: string;
  disabledActivePaths: string[];
  enabledActivePaths: string[];
  enabledCount: number;
  disabledCount: number;
  createdAt: string;
  updatedAt: string;
  lastAppliedAt: string | null;
}

export interface ApplyProfileResult {
  profileId: number;
  profileName: string;
  enabledNow: number;
  disabledNow: number;
  unchangedCount: number;
  newFilesUntouched: number;
  skippedErrors: string[];
}

export type TroubleshootScope = 'all_enabled' | 'scripts_only' | 'packages_only' | 'folder';

export interface TroubleshootRoundRecord {
  round: number;
  activeCount: number;
  parkedCount: number;
  outcome: 'broken' | 'fixed';
  remainingSuspects: number;
  timestamp: string;
  prevSuspects: string[];
  prevCleared: string[];
  prevActiveHalf: string[];
  prevParkedHalf: string[];
}

export interface TroubleshootSessionRecord {
  id: number;
  status: 'active' | 'found' | 'restored' | 'cancelled';
  scopeLabel: string;
  baselineDisabledPaths: string[];
  suspects: string[];
  cleared: string[];
  activeHalf: string[];
  parkedHalf: string[];
  roundNumber: number;
  estimatedRoundsLeft: number;
  history: TroubleshootRoundRecord[];
  culpritPath: string | null;
  startedAt: string;
  updatedAt: string;
}

export interface FinishTroubleshootResult {
  mode: 'restore_all' | 'keep_culprit_off';
  reEnabled: number;
  reDisabled: number;
  culpritPath: string | null;
  skippedErrors: string[];
}

export interface MoveFilesOptions {
  cleanEmptySourceFolders?: boolean;
  preserveSubfolders?: boolean;
  sourceBaseFolderRelPath?: string;
  trackedModId?: number | null;
}

export interface MoveFilesResult {
  movedCount: number;
  destinationFolder: string;
  depthWarnings: string[];
  cleanedEmptyFolders: string[];
  updatedTrackedMods: number;
}

export interface DownloadCacheReport {
  downloadsDir: string;
  folderCount: number;
  fileCount: number;
  totalBytes: number;
}

export interface CompatibilityAdvisory {
  id: string;
  ruleId: string;
  severity: 'high' | 'warning';
  title: string;
  explanation: string;
  triggerLabel?: string | null;
  guidanceNote?: string | null;
  source: 'builtin' | 'community';
  files: Array<{
    fileId: number;
    relPath: string;
    fileName: string;
    isDisabled: boolean;
    reason: string;
  }>;
}

export interface HealthReport {
  depthIssues: DepthIssue[];
  duplicateGroups: DuplicateGroup[];
  conflictGroups: ConflictGroup[];
  compatibilityAdvisories?: CompatibilityAdvisory[];
  emptyFolders: string[];
  maxScriptDepth: number;
  maxPackageDepth: number;
  scannedAt: string;
}

export type AdShieldMode = 'popups_only' | 'full' | 'off';

export interface DiscoveredPackRecord {
  code: string;
  name: string;
}

export interface AppSettings {
  modsDir: string | null;
  gameDataDir: string | null;
  gameInstallDir?: string | null;
  ownedPackCodes?: string[];
  discoveredPacks?: DiscoveredPackRecord[];
  autoDetectPacksOnLaunch?: boolean;
  sandboxModsDir?: string | null;
  curseforgeApiKey: string;
  autoFlattenArchives: boolean;
  sandboxMode: boolean;
  adBlockerEnabled: boolean;
  /** Creator-friendly Ad & Popup Shield mode (default: 'popups_only') */
  adShieldMode?: AdShieldMode;
  /** User-specified domains where standard ads are always allowed */
  adShieldUserAllowlist?: string[];
  /** Quietly sync public Community DB metadata from GitHub (ETag cached) */
  communityDbAutoSync?: boolean;
  appUpdateRepoUrl: string;
  appUpdateToken: string;
  appUpdateAutoCheck: boolean;
  appUpdateSkippedVersion: string | null;
  autoCheckModUpdatesOnLaunch: boolean;
  /** Last Sims 4 patch version observed in GameVersion.txt (for Patch Day Assistant) */
  lastSeenGameVersion?: string | null;
  /** Optional custom directory where Fresh Start snapshots are stored */
  freshStartBackupsDir?: string | null;
}

export interface DetectPacksResult {
  installDir: string | null;
  detectedPackCodes: string[];
  discoveredPacks?: DiscoveredPackRecord[];
  searchedPaths: string[];
  message: string;
}

export type AppBuildFlavor =
  | 'win-installer'
  | 'win-portable'
  | 'mac-arm64'
  | 'mac-x64'
  | 'dev';

export interface AppReleaseAsset {
  id: number;
  name: string;
  size: number;
  downloadUrl: string;
  sha256?: string | null;
}

export interface AppUpdateCheckResult {
  status: 'up_to_date' | 'update_available' | 'error';
  currentVersion: string;
  latestVersion: string | null;
  tagName: string | null;
  releaseName: string | null;
  releaseNotes: string | null;
  releaseUrl: string | null;
  publishedAt: string | null;
  platform: string;
  arch: string;
  buildFlavor: AppBuildFlavor;
  recommendedAsset: AppReleaseAsset | null;
  allAssets: AppReleaseAsset[];
  checkedAt: string;
  errorMessage?: string | null;
}

export interface AppUpdateDownloadProgress {
  state: 'downloading' | 'verifying' | 'ready' | 'error';
  fileName: string;
  receivedBytes: number;
  totalBytes: number;
  savedPath?: string;
  sha256Verified?: boolean;
  errorMessage?: string;
}

export interface ScanProgressEvent {
  job: 'scan' | 'health' | 'preview' | 'curseforge';
  phase: string;
  current: number;
  total: number;
  detail?: string;
}

export interface CurseForgeMatchCandidate {
  cfModId: number;
  name: string;
  author: string;
  slug: string;
  websiteUrl: string;
  summary: string;
  logoUrl: string | null;
  matchType: 'exact' | 'partial';
  installedVersion: string | null;
  remoteVersion: string | null;
  remoteUpdatedAt: string | null;
  hasUpdate: boolean;
  directDownloadUrl: string | null;
  directDownloadStatus: DirectDownloadStatus;
  installRelDir: string;
  ownershipMode: OwnershipMode;
  alreadyTrackedModId: number | null;
  matchedFiles: Array<{
    fileId: number;
    relPath: string;
    fileName: string;
    isDisabled: boolean;
  }>;
}

export interface CurseForgeScanResult {
  scannedFiles: number;
  fingerprintedNow: number;
  matches: CurseForgeMatchCandidate[];
  unmatchedCount: number;
  filteredFalseMatches?: number;
}

export interface CurseForgeDirectDownloadResult {
  status: 'downloaded' | 'author_opt_out';
  trackedModId: number;
  reason?: 'downloaded' | 'allow_mod_distribution_false' | 'no_download_url' | 'mod_not_found' | 'missing_api_key';
  fileName?: string;
  savePath?: string;
  version?: string | null;
  websiteUrl?: string;
  message: string;
}

export interface CurseForgeApiTestResult {
  ok: boolean;
  statusCode: number;
  gameName?: string;
  trackedChecked: number;
  directAllowedCount: number;
  optOutCount: number;
  sampleDirectAllowedNames: string[];
  message: string;
}

export interface CurseForgeSearchItem {
  cfModId: number;
  name: string;
  author: string;
  slug: string;
  websiteUrl: string;
  summary: string;
  logoUrl: string | null;
  latestVersion: string | null;
  latestUpdatedAt: string | null;
  directDownloadStatus: DirectDownloadStatus;
}

export interface RemoteFileCandidate {
  fileName: string;
  version: string | null;
  updatedAt?: string | null;
}

export interface UrlProbeResult {
  ok: boolean;
  canonicalUrl: string;
  sourceSite: SourceSite;
  sourceExternalId: string | null;
  title: string | null;
  author: string | null;
  version: string | null;
  updatedAt: string | null;
  remoteFiles?: RemoteFileCandidate[];
  requirements?: ModRequirement[];
  directDownloadStatus: DirectDownloadStatus;
  requiresBrowser: boolean;
  fromCache?: boolean;
  isPaywalled?: boolean;
  message: string;
}

export interface ModsFolderPreview {
  modsDir: string;
  gameDataDir: string | null;
  totalFiles: number;
  enabledFiles: number;
  disabledFiles: number;
  scriptFiles: number;
  packageFiles: number;
  depthWarnings: number;
  totalSizeBytes: number;
  topLevelFolders: number;
  sampleFolders: string[];
  hasResourceCfg: boolean;
  maxScriptDepth: number;
  maxPackageDepth: number;
}

export interface GameCacheItem {
  id: string;
  label: string;
  description: string;
  relPath: string;
  absPath: string;
  kind: 'cache' | 'exception_log';
  fileCount: number;
  sizeBytes: number;
  exists: boolean;
}

export interface GameCacheReport {
  gameDataDir: string | null;
  items: GameCacheItem[];
  totalCacheBytes: number;
  totalExceptionBytes: number;
}

export interface BlockedPopupInfo {
  url: string;
  host: string;
  isKnownAd: boolean;
  timestamp: number;
}

export interface AdBlockerStatus {
  enabled: boolean;
  mode: AdShieldMode;
  engineReady: boolean;
  rulesSource: 'builtin' | 'easylist_cached' | 'easylist_live';
  blockedRequests: number;
  blockedPopups: number;
  creatorAllowlistCount: number;
  userAllowlist: string[];
  lastBlockedPopup: BlockedPopupInfo | null;
}

export interface SiteCheckResult {
  trackedModId: number;
  status: UpdateStatus;
  remoteVersion: string | null;
  remoteUpdatedAt: string | null;
  detectedTitle?: string | null;
  directDownloadUrl?: string | null;
  isPaywalled?: boolean;
  message: string;
}

export interface ModRequirement {
  name: string;
  url?: string | null;
}

export interface BrowserPageMetadata {
  url: string;
  site: SourceSite;
  title: string | null;
  author: string | null;
  version: string | null;
  updatedAt: string | null;
  sourceExternalId?: string | null;
  remoteFiles?: RemoteFileCandidate[];
  requirements?: ModRequirement[];
  isAuthOrChallengePage: boolean;
  isPaywalled?: boolean;
}

export interface BrowserNoticeEvent {
  message: string;
  tone: 'info' | 'success' | 'error';
}

export interface DownloadEvent {
  id: string;
  fileName: string;
  url: string;
  downloadOriginUrl?: string;
  sourcePageUrl: string;
  receivedBytes: number;
  totalBytes: number;
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted';
  savePath?: string;
  linkedTrackedModId?: number | null;
  pageMeta?: BrowserPageMetadata | null;
}

export interface TrackModInput {
  name: string;
  author: string;
  installRelDir: string;
  ownershipMode: OwnershipMode;
  sourceSite: SourceSite;
  sourceUrl: string;
  sourceExternalId?: string | null;
  sourceFilePattern?: string | null;
  installedVersion?: string | null;
  remoteVersion?: string | null;
  remoteUpdatedAt?: string | null;
  directDownloadStatus?: DirectDownloadStatus;
  notes?: string;
  /** File IDs to associate when ownershipMode === 'manifest' */
  fileIds?: number[];
  /** Explicit mod dependencies (auto-populated from scraped requirements or user-edited) */
  dependencies?: ModRequirement[];
}

export interface ScanResult {
  files: ModFileRecord[];
  folders: FolderNode[];
  trackedMods: TrackedModRecord[];
  maxScriptDepth: number;
  maxPackageDepth: number;
  stats: {
    totalFiles: number;
    enabledFiles: number;
    disabledFiles: number;
    scriptFiles: number;
    packageFiles: number;
    depthWarnings: number;
    trackedCount: number;
    updatesAvailable: number;
    categoryCounts: Record<ModCategory, number>;
  };
}

export interface ElectronAPI {
  // Setup & settings
  getSettings: () => Promise<AppSettings>;
  updateSettings: (partial: Partial<AppSettings>) => Promise<AppSettings>;
  pickDirectory: (title?: string) => Promise<string | null>;
  pickArchiveFile: () => Promise<string | null>;
  createSandboxMods: (customDir?: string) => Promise<{
    modsDir: string;
    sampleArchivesDir: string;
    createdFiles: number;
  }>;
  detectDefaultModsDir: () => Promise<{ modsDir: string | null; gameDataDir: string | null }>;
  pickGameInstallFolder: () => Promise<string | null>;
  detectOwnedPacks: (customInstallDir?: string | null) => Promise<DetectPacksResult>;

  // Scanning & library
  scanMods: () => Promise<ScanResult>;
  previewModsFolder: (modsDir: string) => Promise<ModsFolderPreview>;
  onScanProgress: (callback: (evt: ScanProgressEvent) => void) => () => void;
  toggleFileDisabled: (fileId: number, disable?: boolean) => Promise<ModFileRecord>;
  toggleFilesDisabled: (fileIds: number[], disable: boolean) => Promise<ModFileRecord[]>;
  toggleTrackedModDisabled: (trackedModId: number, disable: boolean) => Promise<TrackedModRecord>;
  toggleFolderDisabled: (folderRelPath: string, disable: boolean) => Promise<number>;
  trashFiles: (fileIds: number[]) => Promise<number>;
  setFilesCategory: (fileIds: number[], category: ModCategory | null) => Promise<number>;
  openInExplorer: (relPath?: string) => Promise<void>;
  getThumbnail: (fileId: number) => Promise<string | null>;

  // Tracked mods & updates
  listTrackedMods: () => Promise<TrackedModRecord[]>;
  createTrackedMod: (input: TrackModInput) => Promise<TrackedModRecord>;
  updateTrackedModMeta: (
    id: number,
    patch: Partial<Omit<TrackedModRecord, 'id' | 'filesCount' | 'disabledFilesCount'>>
  ) => Promise<TrackedModRecord>;
  deleteTrackedMod: (id: number) => Promise<void>;
  attachFilesToTrackedMod: (trackedModId: number, fileIds: number[]) => Promise<TrackedModRecord>;
  unassignFilesFromTrackedMod: (fileIds: number[]) => Promise<number>;
  checkModUpdate: (trackedModId: number) => Promise<SiteCheckResult>;
  checkAllModUpdates: () => Promise<SiteCheckResult[]>;
  probeModUrl: (url: string, forceRefresh?: boolean) => Promise<UrlProbeResult>;
  getCachedModUrl: (url: string) => Promise<UrlProbeResult | null>;
  matchCurseForgeInstalled: () => Promise<CurseForgeScanResult>;
  applyCurseForgeMatches: (matches: CurseForgeMatchCandidate[]) => Promise<TrackedModRecord[]>;
  searchCurseForgeMods: (query: string) => Promise<CurseForgeSearchItem[]>;
  downloadCurseForgeUpdate: (trackedModId: number) => Promise<CurseForgeDirectDownloadResult>;
  testCurseForgeApiKey: (apiKeyOverride?: string) => Promise<CurseForgeApiTestResult>;
  applyBrowserPageCheck: (
    trackedModId: number,
    meta: BrowserPageMetadata
  ) => Promise<SiteCheckResult>;
  syncBrowserPageMetadata: (meta: BrowserPageMetadata) => Promise<SiteCheckResult[]>;
  prepareUpdateFromArchive: (
    archivePath: string,
    trackedModId: number | null,
    targetRelDir?: string
  ) => Promise<UpdatePreview>;
  applyUpdate: (input: ApplyUpdateInput) => Promise<{
    history: UpdateHistoryRecord;
    trackedMod: TrackedModRecord;
  }>;
  discardPreview: (previewId: string) => Promise<void>;
  openStagedFile: (stagedAbsPath: string) => Promise<void>;
  listUpdateHistory: () => Promise<UpdateHistoryRecord[]>;
  rollbackUpdate: (historyId: number) => Promise<void>;

  // Browser session & downloads
  getWebviewPreloadUrl: () => Promise<string | null>;
  browserGetHistoryIndex: (webContentsId: number) => Promise<number>;
  browserGoBack: (webContentsId: number, minIndex?: number) => Promise<boolean>;
  browserGoForward: (webContentsId: number) => Promise<boolean>;
  browserClickNextPage: (webContentsId: number) => Promise<boolean>;
  setActiveBrowserMod: (trackedModId: number | null) => Promise<void>;
  inspectBrowserPage: (webContentsId: number) => Promise<BrowserPageMetadata>;
  clearBrowserSession: () => Promise<void>;
  onDownloadEvent: (callback: (evt: DownloadEvent) => void) => () => void;
  onBrowserNotice: (callback: (notice: BrowserNoticeEvent) => void) => () => void;
  onBrowserNavCommand: (callback: (direction: 'back' | 'forward') => void) => () => void;
  getAdBlockerStatus: () => Promise<AdBlockerStatus>;
  setAdBlockerEnabled: (enabled: boolean) => Promise<AdBlockerStatus>;
  setAdShieldMode: (mode: AdShieldMode) => Promise<AdBlockerStatus>;
  setAdShieldUserAllowlist: (hosts: string[]) => Promise<AdBlockerStatus>;
  allowPopupHostOnce: (url: string) => Promise<void>;
  dismissBlockedPopup: () => Promise<void>;
  onAdBlockerStatus: (callback: (status: AdBlockerStatus) => void) => () => void;

  // Health tools
  runHealthScan: () => Promise<HealthReport>;
  fixDepthIssue: (fileId: number) => Promise<void>;
  cleanEmptyFolders: () => Promise<string[]>;
  inspectGameCache: () => Promise<GameCacheReport>;
  cleanGameCache: (options: { includeExceptionLogs: boolean }) => Promise<{
    removedCount: number;
    freedBytes: number;
    report: GameCacheReport;
  }>;
  inspectDownloadCache: () => Promise<DownloadCacheReport>;
  clearDownloadCache: () => Promise<{
    removedFolders: number;
    freedBytes: number;
    report: DownloadCacheReport;
  }>;
  listDismissedConflicts: () => Promise<DismissedConflictRecord[]>;
  dismissConflict: (resourceKey: string, note?: string) => Promise<DismissedConflictRecord>;
  restoreDismissedConflict: (resourceKey: string) => Promise<void>;
  clearDismissedConflicts: () => Promise<number>;
  listDismissedAdvisories: () => Promise<string[]>;
  dismissAdvisory: (advisoryId: string) => Promise<string[]>;
  restoreDismissedAdvisory: (advisoryId: string) => Promise<string[]>;

  // Phase 6: Mod Profiles, 50/50 Troubleshooter, and In-App File Mover
  moveFilesToFolder: (
    fileIds: number[],
    targetFolderRelPath: string,
    options?: boolean | MoveFilesOptions
  ) => Promise<MoveFilesResult>;
  listProfiles: () => Promise<ModProfileRecord[]>;
  saveProfileFromCurrent: (input: {
    name: string;
    description?: string;
    overwriteId?: number | null;
  }) => Promise<ModProfileRecord>;
  applyProfile: (profileId: number) => Promise<ApplyProfileResult>;
  deleteProfile: (profileId: number) => Promise<void>;
  applyQuickPreset: (
    preset: 'enable_all' | 'disable_all' | 'disable_scripts_only'
  ) => Promise<{ enabledNow: number; disabledNow: number; skippedErrors: string[] }>;

  getActiveTroubleshootSession: () => Promise<TroubleshootSessionRecord | null>;
  startTroubleshootSession: (input: {
    scope: TroubleshootScope;
    folderRelPath?: string;
  }) => Promise<TroubleshootSessionRecord>;
  recordTroubleshootOutcome: (
    outcome: 'broken' | 'fixed'
  ) => Promise<TroubleshootSessionRecord>;
  undoTroubleshootStep: () => Promise<TroubleshootSessionRecord>;
  finishTroubleshootSession: (
    mode: 'restore_all' | 'keep_culprit_off'
  ) => Promise<FinishTroubleshootResult>;

  // App self-update checker (Gitea Releases — all platforms & build flavors)
  checkAppUpdate: (overrides?: {
    repoUrl?: string;
    token?: string;
  }) => Promise<AppUpdateCheckResult>;
  downloadAppUpdate: (
    asset: AppReleaseAsset
  ) => Promise<{ savedPath: string; sha256Verified: boolean }>;
  installAppUpdate: (input: {
    savedPath: string;
    quitApp: boolean;
  }) => Promise<{ ok: boolean; error?: string }>;
  revealAppUpdateFile: (savedPath: string) => Promise<void>;
  openExternalUrl: (url: string) => Promise<void>;
  onAppUpdateProgress: (callback: (evt: AppUpdateDownloadProgress) => void) => () => void;

  // Phase 8: Creators Directory & Collection Comparator
  listCreatorCollections: () => Promise<CreatorCollectionRecord[]>;
  saveCreatorCollection: (input: {
    authorName: string;
    catalogUrl?: string;
    catalogUrls?: CreatorCatalogLink[];
    platform?: SourceSite;
    notes?: string;
    ignoredItems?: string[];
  }) => Promise<CreatorCollectionRecord>;
  deleteCreatorCollection: (authorKey: string) => Promise<void>;
  renameOrMergeAuthor: (
    fromAuthorName: string,
    toAuthorName: string
  ) => Promise<{ updatedMods: number; targetAuthorName: string }>;
  searchCurseForgeModsByAuthor: (input: {
    authorName: string;
    knownCfModIds?: string[];
  }) => Promise<CurseForgeAuthorSearchResult>;
  inspectBrowserCatalog: (webContentsId: number) => Promise<BrowserCatalogExtract>;
  compareCreatorCatalog: (input: {
    authorName: string;
    pageUrl: string;
    items: BrowserCatalogItem[];
  }) => Promise<CreatorCollectionCompareResult>;
  toggleCreatorIgnoredItem: (
    authorName: string,
    itemKey: string,
    ignored: boolean
  ) => Promise<CreatorCollectionRecord>;

  // Phase 8: Sims 4 Patch Day Assistant
  inspectGamePatchStatus: () => Promise<GamePatchStatus>;
  acknowledgeGamePatch: (version: string) => Promise<GamePatchStatus>;
  runPatchDayDisableScripts: (gameVersion?: string | null) => Promise<PatchDayDisableScriptsResult>;

  // Phase 8: LastException / LastUIException Crash Analyzer
  scanExceptionLogs: () => Promise<ExceptionScanResult>;
  trashExceptionLog: (absPath: string) => Promise<boolean>;

  // Phase 8: Dependency & Missing Mesh Checker
  runDependencyAndMeshCheck: () => Promise<DependencyCheckReport>;
  removeTrackedModDependency: (trackedModId: number, dependencyName: string) => Promise<void>;

  // Phase 8: Tray / Household & Lot CC Inspector
  inspectTrayItems: () => Promise<TrayInspectReport>;

  // v0.8.1: Persisted per-vault diagnostic reports
  getCachedReports: () => Promise<CachedReportsBundle>;

  // v0.8.2: Persisted per-creator Compare Page catalog cache
  listCreatorCatalogCaches: () => Promise<CreatorCatalogCacheRecord[]>;
  getCreatorCatalogCache: (authorKeyOrName: string) => Promise<CreatorCatalogCacheRecord | null>;
  saveCreatorCatalogCache: (input: {
    authorName: string;
    originUrl: string;
    items: BrowserCatalogItem[];
    pagesScanned: number;
    nextPageUrl?: string | null;
    patreonPostsUrl?: string | null;
    patreonCollections?: PatreonCollectionLink[];
  }) => Promise<CreatorCatalogCacheRecord>;
  deleteCreatorCatalogCache: (authorKeyOrName: string) => Promise<void>;

  // v0.8.2: Community Database (GitHub-hosted metadata + offline fallback)
  getCommunityDbStatus: () => Promise<CommunityDbStatus>;
  syncCommunityDb: (force?: boolean) => Promise<CommunityDbStatus>;
  matchCommunityModsLocal: () => Promise<CommunityModMatchHint[]>;
  applyCommunityModMatches: (matches: CommunityModMatchHint[]) => Promise<TrackedModRecord[]>;
  openCommunitySubmission: (payload?: {
    kind?: 'mod' | 'alias' | 'compat' | 'ad_opt_out';
    modName?: string;
    author?: string;
    sourceUrl?: string;
    fileStem?: string;
  }) => Promise<void>;
  openGitHubIssues: () => Promise<void>;

  // Phase 8: Auto-Organize Loose Files by Author (Preview-First)
  planAutoOrganizeByAuthor: (scopeFolderRelPath?: string) => Promise<AutoOrganizePlan>;
  applyAutoOrganizeByAuthor: (input: AutoOrganizeApplyInput) => Promise<AutoOrganizeResult>;

  // Phase 8: Mod List Sharing & Portable Vault Backup / Restore
  exportPortableModList: (format: 'json' | 'markdown' | 'html') => Promise<{
    cancelled: boolean;
    savedPath?: string;
    modCount: number;
  }>;
  pickAndCompareModList: () => Promise<ModListImportComparison | null>;
  exportVaultBackup: () => Promise<{
    cancelled: boolean;
    savedPath?: string;
    summary?: { trackedMods: number; profiles: number; creatorCollections: number };
  }>;
  pickAndRestoreVaultBackup: () => Promise<VaultRestoreResult | null>;

  // Phase 8: Fresh Start Wizard & Snapshot Restore
  inspectFreshStart: (customBackupsDir?: string | null) => Promise<FreshStartInspectReport>;
  listFreshStartSnapshots: (
    customBackupsDir?: string | null
  ) => Promise<FreshStartSnapshotManifest[]>;
  runFreshStartWizard: (options: FreshStartRunOptions) => Promise<FreshStartRunResult>;
  restoreFreshStartSnapshot: (snapshotDir: string) => Promise<FreshStartRestoreResult>;
}

// ==================== Phase 8 Types ====================

export interface CreatorCatalogLink {
  url: string;
  label?: string;
  platform: SourceSite;
}

export interface CreatorCollectionRecord {
  id: number;
  authorKey: string;
  authorName: string;
  /** Primary catalog URL (kept in sync with catalogUrls[0] for backward compatibility) */
  catalogUrl: string;
  /** All saved catalog/collection URLs across platforms (Patreon, LoversLab, wicked.cc, site, etc.) */
  catalogUrls: CreatorCatalogLink[];
  platform: SourceSite;
  notes: string;
  ignoredItems: string[];
  updatedAt: string;
}

export interface CurseForgeAuthorSearchResult {
  authorId: number | null;
  matchedAuthorName: string | null;
  totalCount: number;
  items: CurseForgeSearchItem[];
}

export interface BrowserCatalogItem {
  title: string;
  url: string;
  dateText?: string | null;
  qualityVariant?: string | null;
  isLocked?: boolean;
}

export interface PatreonCollectionLink {
  title: string;
  url: string;
  countText?: string | null;
}

export interface BrowserCatalogExtract {
  pageUrl: string;
  pageTitle: string | null;
  author: string | null;
  site: SourceSite;
  items: BrowserCatalogItem[];
  nextPageUrl?: string | null;
  hasNextPageButton?: boolean;
  patreonPostsUrl?: string | null;
  patreonCollections?: PatreonCollectionLink[];
}

export type CreatorCompareStatus =
  | 'installed_tracked'
  | 'installed_untracked'
  | 'missing'
  | 'ignored';

export interface CreatorCompareEntry {
  itemKey: string;
  title: string;
  url: string;
  dateText: string | null;
  qualityVariant: string | null;
  isLocked?: boolean;
  status: CreatorCompareStatus;
  matchedTrackedModId: number | null;
  matchedTrackedModName: string | null;
  matchedFileIds: number[];
  matchedRelPaths: string[];
}

export interface CreatorCollectionCompareResult {
  authorName: string;
  pageUrl: string;
  totalFound: number;
  installedTrackedCount: number;
  installedUntrackedCount: number;
  missingCount: number;
  ignoredCount: number;
  entries: CreatorCompareEntry[];
}

export interface GamePatchStatus {
  gameDataDir: string | null;
  gameInstallDir?: string | null;
  gameVersionFileExists: boolean;
  currentGameVersion: string | null;
  /** Version installed on disk in the game folder (updated by EA App / Steam before launching) */
  installedGameVersion?: string | null;
  /** Version last launched by the player (written to Documents/.../GameVersion.txt on launch) */
  launchedGameVersion?: string | null;
  versionSource?: 'install_dir' | 'game_version_txt' | null;
  lastSeenGameVersion: string | null;
  patchDetected: boolean;
  enabledScriptCount: number;
  totalScriptCount: number;
  checkedAt: string;
}

export interface PatchDayDisableScriptsResult {
  snapshotProfileName: string;
  snapshotCreated: boolean;
  disabledNow: number;
  alreadyDisabled: number;
  skippedErrors: string[];
}

export interface ExceptionSuspect {
  confidence: 'high' | 'medium' | 'low';
  reason: string;
  moduleOrHint: string;
  fileId: number | null;
  relPath: string | null;
  fileName: string | null;
  isDisabled: boolean;
  trackedModId: number | null;
  trackedModName: string | null;
  author: string | null;
  sourceUrl: string | null;
}

export interface ExceptionLogEntry {
  id: string;
  fileName: string;
  absPath: string;
  kind: 'lastException' | 'lastUIException' | 'betterExceptions' | 'lastCrash';
  mtimeMs: number;
  sizeBytes: number;
  gameVersion: string | null;
  category: string | null;
  summary: string;
  excerpt: string;
  suspects: ExceptionSuspect[];
}

export interface ExceptionScanResult {
  gameDataDir: string | null;
  logs: ExceptionLogEntry[];
  scannedAt: string;
}

export interface MissingDependencyIssue {
  trackedModId: number;
  trackedModName: string;
  trackedModAuthor: string;
  dependencyName: string;
  dependencyUrl: string | null;
  status: 'missing' | 'disabled';
  matchedRelPath: string | null;
  matchedFileId: number | null;
}

export interface MissingMeshIssue {
  fileId: number;
  relPath: string;
  fileName: string;
  trackedModId: number | null;
  trackedModName: string | null;
  resourceKind: 'CASP_GEOM' | 'COBJ_OBJD';
  missingKeys: string[];
  status: 'missing' | 'disabled';
  disabledProviderFileId: number | null;
  disabledProviderRelPath: string | null;
}

export interface DependencyCheckReport {
  missingDependencies: MissingDependencyIssue[];
  missingMeshes: MissingMeshIssue[];
  checkedTrackedMods: number;
  checkedPackages: number;
  scannedAt: string;
}

export type TrayItemKind = 'household' | 'lot' | 'room' | 'unknown';

export interface TrayCcMatch {
  fileId: number;
  relPath: string;
  fileName: string;
  isDisabled: boolean;
  category: ModCategory;
  trackedModId: number | null;
  trackedModName: string | null;
  author: string | null;
  matchedResourceCount: number;
}

export interface TrayEntryRecord {
  trayId: string;
  kind: TrayItemKind;
  name: string;
  creatorName: string;
  description: string;
  modifiedMs: number;
  trayFiles: string[];
  totalSizeBytes: number;
  matchedCc: TrayCcMatch[];
  disabledCcCount: number;
  unmatchedCustomIdCount: number;
  /** Real embedded Gallery JPEG preview thumbnail (data:image/jpeg;base64,...) extracted from .hhi/.bpi/.rmi/.sgi */
  thumbnailDataUrl?: string | null;
  /** True when EA's .trayitem metadata flags the Household/Lot/Room as containing Custom Content */
  usesModdedContent?: boolean;
  /** Extracted Household details */
  simNames?: string[];
  simCount?: number | null;
  householdFunds?: number | null;
  /** Extracted Lot / Room details */
  lotSize?: string | null;
  lotPrice?: number | null;
  bedrooms?: number | null;
  bathrooms?: number | null;
}

export type CachedReportKind = 'health' | 'dependencies' | 'tray' | 'exceptions';

export interface CachedReportsBundle {
  health: HealthReport | null;
  dependencies: DependencyCheckReport | null;
  tray: TrayInspectReport | null;
  exceptions: ExceptionScanResult | null;
}

export interface TrayInspectReport {
  gameDataDir: string | null;
  trayDir: string | null;
  items: TrayEntryRecord[];
  indexedPackageCount: number;
  scannedAt: string;
}

export interface AutoOrganizeGroup {
  authorKey: string;
  authorName: string;
  proposedFolder: string;
  existingMatchedFolder: string | null;
  isNewFolder: boolean;
  defaultSelected: boolean;
  hasScripts: boolean;
  fileIds: number[];
  files: Array<{
    id: number;
    relPath: string;
    fileName: string;
    fileType: ModFileType;
    isDisabled: boolean;
    trackedModId: number | null;
    trackedModName: string | null;
  }>;
}

export interface AutoOrganizePlan {
  scopeFolderRelPath: string;
  existingTopFolders: string[];
  groups: AutoOrganizeGroup[];
  skippedNoAuthorCount: number;
  skippedAlreadyOrganizedCount: number;
  totalCandidateFiles: number;
}

export interface AutoOrganizeApplyInput {
  selections: Array<{
    authorKey: string;
    targetFolder: string;
    fileIds: number[];
  }>;
  cleanEmptySourceFolders?: boolean;
}

export interface AutoOrganizeResult {
  movedFilesCount: number;
  movedGroupsCount: number;
  createdFolders: string[];
  depthWarnings: string[];
  cleanedEmptyFolders: string[];
  errors: string[];
}

export interface PortableModListItem {
  name: string;
  author: string;
  sourceSite: SourceSite;
  sourceUrl: string;
  sourceExternalId?: string | null;
  sourceFilePattern?: string | null;
  installedVersion?: string | null;
  notes?: string;
}

export interface PortableModList {
  format: 'plumbob-vault-modlist-v1';
  exportedAt: string;
  appVersion: string;
  modCount: number;
  mods: PortableModListItem[];
}

export interface ModListImportItemResult {
  item: PortableModListItem;
  status: 'already_tracked' | 'possibly_local' | 'missing';
  matchedTrackedModId: number | null;
  matchedTrackedModName: string | null;
  matchedLocalHint: string | null;
}

export interface ModListImportComparison {
  sourceFileName: string;
  exportedAt: string | null;
  totalCount: number;
  alreadyTrackedCount: number;
  possiblyLocalCount: number;
  missingCount: number;
  items: ModListImportItemResult[];
}

export interface VaultBackupBundle {
  format: 'plumbob-vault-backup-v1';
  exportedAt: string;
  appVersion: string;
  trackedMods: Array<{
    name: string;
    author: string;
    installRelDir: string;
    ownershipMode: OwnershipMode;
    sourceSite: SourceSite;
    sourceUrl: string;
    sourceExternalId: string | null;
    sourceFilePattern: string | null;
    installedVersion: string | null;
    remoteVersion: string | null;
    remoteUpdatedAt: string | null;
    acknowledgedRemoteUpdatedAt: string | null;
    directDownloadStatus: DirectDownloadStatus;
    isPaywalled: boolean;
    ignoreWhilePaywalled: boolean;
    notes: string;
    dependencies: ModRequirement[];
    ownedActiveRelPaths: string[];
  }>;
  profiles: Array<{
    name: string;
    description: string;
    disabledActivePaths: string[];
    enabledActivePaths: string[];
  }>;
  creatorCollections: Array<{
    authorName: string;
    catalogUrl: string;
    catalogUrls?: CreatorCatalogLink[];
    platform: SourceSite;
    notes: string;
    ignoredItems: string[];
  }>;
  dismissedConflicts: Array<{ resourceKey: string; note: string }>;
  categoryOverrides: Array<{ activeRelPath: string; category: ModCategory }>;
  portableSettings: {
    autoFlattenArchives?: boolean;
    adBlockerEnabled?: boolean;
    autoDetectPacksOnLaunch?: boolean;
    autoCheckModUpdatesOnLaunch?: boolean;
    ownedPackCodes?: string[];
  };
}

export interface VaultRestoreResult {
  sourceFileName: string;
  restoredTrackedMods: number;
  updatedTrackedMods: number;
  restoredProfiles: number;
  restoredCreatorCollections: number;
  restoredCategoryOverrides: number;
  restoredDismissedConflicts: number;
  backupNote: string;
}

export interface FreshStartPrefFile {
  relPath: string;
  absPath: string;
  sizeBytes: number;
  mtimeMs: number;
}

export interface FreshStartCategorySummary {
  exists: boolean;
  fileCount: number;
  sizeBytes: number;
  sampleFiles: string[];
}

export interface FreshStartInspectReport {
  gameDataDir: string | null;
  modsDir: string | null;
  backupsRootDir: string | null;
  saves: FreshStartCategorySummary;
  modPreferences: FreshStartCategorySummary & { files: FreshStartPrefFile[] };
  tray: FreshStartCategorySummary;
  optionsIni: FreshStartCategorySummary;
  screenshots: FreshStartCategorySummary;
  caches: FreshStartCategorySummary;
}

export interface FreshStartRunOptions {
  snapshotName: string;
  backupsRootDir?: string | null;
  clearSaves: boolean;
  clearModPreferences: boolean;
  clearTray: boolean;
  clearOptionsIni: boolean;
  clearScreenshots: boolean;
  clearCaches: boolean;
  /** Optional explicit subset of mod preference relPaths to back up & reset (defaults to all detected) */
  selectedModPrefRelPaths?: string[];
}

export interface FreshStartSnapshotManifest {
  id: string;
  name: string;
  createdAt: string;
  snapshotDir: string;
  gameDataDir: string;
  modsDir: string | null;
  gameVersion: string | null;
  totalFiles: number;
  totalBytes: number;
  included: {
    saves: boolean;
    modPreferences: boolean;
    tray: boolean;
    optionsIni: boolean;
    screenshots: boolean;
  };
  counts: {
    savesFiles: number;
    modPrefFiles: number;
    trayFiles: number;
    optionsIniFiles: number;
    screenshotFiles: number;
  };
}

export interface FreshStartRunResult {
  manifest: FreshStartSnapshotManifest;
  clearedFilesCount: number;
  freedCacheBytes: number;
  warnings: string[];
}

export interface FreshStartRestoreResult {
  restoredSnapshotName: string;
  safetyBackupManifest: FreshStartSnapshotManifest | null;
  restoredFilesCount: number;
  warnings: string[];
}

export interface WindowBoundsState {
  width: number;
  height: number;
  x?: number;
  y?: number;
  isMaximized: boolean;
}

// ==================== v0.8.2 Types (Compare Cache & Community DB) ====================

export interface CreatorCatalogCacheRecord {
  authorKey: string;
  authorName: string;
  originUrl: string;
  originHost: string;
  items: BrowserCatalogItem[];
  pagesScanned: number;
  nextPageUrl: string | null;
  patreonPostsUrl: string | null;
  patreonCollections: PatreonCollectionLink[];
  updatedAt: string;
}

export interface CommunityDbStatus {
  repoUrl: string;
  lastSyncedAt: string | null;
  source: 'bundled' | 'github_cached';
  modsCount: number;
  categoriesCount: number;
  aliasesCount: number;
  compatRulesCount: number;
  allowlistCount: number;
  lastError: string | null;
}

export interface CommunityModMatchHint {
  entryId: string;
  name: string;
  author: string;
  sourceSite: SourceSite;
  sourceUrl: string;
  notes?: string;
  dependencies?: ModRequirement[];
  installRelDir: string;
  ownershipMode: OwnershipMode;
  matchedFiles: Array<{
    fileId: number;
    relPath: string;
    fileName: string;
    isDisabled: boolean;
  }>;
}
