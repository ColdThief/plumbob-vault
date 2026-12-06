import React, { useEffect, useState } from 'react';
import {
  X,
  FolderOpen,
  FlaskConical,
  KeyRound,
  Trash2,
  Search,
  ShieldCheck,
  AlertTriangle,
  HardDrive,
  CheckCircle2,
  XCircle,
  RefreshCw,
  Download,
  Sparkles,
  Package,
  ChevronDown,
  ChevronRight,
  Database,
  ExternalLink,
  Plus,
  Bug,
} from 'lucide-react';
import type {
  AdShieldMode,
  AppSettings,
  AppUpdateCheckResult,
  CommunityDbStatus,
  CurseForgeApiTestResult,
  DiscoveredPackRecord,
  ModsFolderPreview,
} from '../../shared/types';
import { SIMS4_PACKS, SIMS4_PACK_BY_CODE } from '../../shared/sims4-packs';
import { APP_VERSION_LABEL } from '../../shared/version';

interface SettingsModalProps {
  settings: AppSettings;
  lastAppUpdateCheck?: AppUpdateCheckResult | null;
  onAppUpdateChecked?: (result: AppUpdateCheckResult) => void;
  onOpenAppUpdateModal?: (result: AppUpdateCheckResult) => void;
  onSave: (partial: Partial<AppSettings>) => Promise<void>;
  onCreateSandbox: () => Promise<void>;
  onClearBrowserSession: () => Promise<void>;
  onCurseForgeTested?: () => Promise<void>;
  onClose: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  settings,
  lastAppUpdateCheck,
  onAppUpdateChecked,
  onOpenAppUpdateModal,
  onSave,
  onCreateSandbox,
  onClearBrowserSession,
  onCurseForgeTested,
  onClose,
}) => {
  const [modsDir, setModsDir] = useState(settings.modsDir ?? '');
  const [curseforgeApiKey, setCurseforgeApiKey] = useState(settings.curseforgeApiKey);
  const [cfTesting, setCfTesting] = useState(false);
  const [cfTestResult, setCfTestResult] = useState<CurseForgeApiTestResult | null>(null);
  const [autoFlattenArchives, setAutoFlattenArchives] = useState(settings.autoFlattenArchives);
  const [adShieldMode, setAdShieldMode] = useState<AdShieldMode>(
    settings.adShieldMode ?? (settings.adBlockerEnabled ? 'popups_only' : 'off')
  );
  const [userAllowlist, setUserAllowlist] = useState<string[]>(
    () => settings.adShieldUserAllowlist ?? []
  );
  const [newAllowHost, setNewAllowHost] = useState('');
  const [communityDbAutoSync, setCommunityDbAutoSync] = useState(
    settings.communityDbAutoSync !== false
  );
  const [communityDbStatus, setCommunityDbStatus] = useState<CommunityDbStatus | null>(null);
  const [syncingCommunityDb, setSyncingCommunityDb] = useState(false);
  const [showAdvancedUpdater, setShowAdvancedUpdater] = useState(false);
  const [appUpdateRepoUrl, setAppUpdateRepoUrl] = useState(settings.appUpdateRepoUrl);
  const [appUpdateToken, setAppUpdateToken] = useState(settings.appUpdateToken);
  const [appUpdateAutoCheck, setAppUpdateAutoCheck] = useState(settings.appUpdateAutoCheck);
  const [autoCheckModUpdatesOnLaunch, setAutoCheckModUpdatesOnLaunch] = useState(
    settings.autoCheckModUpdatesOnLaunch
  );
  const [gameInstallDir, setGameInstallDir] = useState(settings.gameInstallDir ?? '');
  const [ownedPackCodes, setOwnedPackCodes] = useState<string[]>(
    () => settings.ownedPackCodes ?? []
  );
  const [discoveredPacks, setDiscoveredPacks] = useState<DiscoveredPackRecord[]>(
    () => settings.discoveredPacks ?? []
  );
  const [autoDetectPacksOnLaunch, setAutoDetectPacksOnLaunch] = useState(
    settings.autoDetectPacksOnLaunch !== false
  );
  const [packsExpanded, setPacksExpanded] = useState(false);
  const [detectingPacks, setDetectingPacks] = useState(false);
  const [packDetectMsg, setPackDetectMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [checkingAppUpdate, setCheckingAppUpdate] = useState(false);
  const [appUpdateResult, setAppUpdateResult] = useState<AppUpdateCheckResult | null>(
    lastAppUpdateCheck ?? null
  );
  const [detectedRealModsDir, setDetectedRealModsDir] = useState<string | null>(null);
  const [preview, setPreview] = useState<ModsFolderPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    window.api
      .detectDefaultModsDir()
      .then((res) => setDetectedRealModsDir(res.modsDir))
      .catch(() => {});
    window.api
      .getCommunityDbStatus()
      .then((st) => setCommunityDbStatus(st))
      .catch(() => {});
  }, []);

  const handleSyncCommunityDb = async () => {
    setSyncingCommunityDb(true);
    try {
      const st = await window.api.syncCommunityDb(true);
      setCommunityDbStatus(st);
    } finally {
      setSyncingCommunityDb(false);
    }
  };

  const handleAddAllowHost = () => {
    const clean = newAllowHost
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/\/.*$/, '')
      .replace(/^www\./, '');
    if (!clean || !clean.includes('.')) return;
    if (!userAllowlist.includes(clean)) {
      setUserAllowlist((prev) => [...prev, clean].sort());
    }
    setNewAllowHost('');
  };

  const runDryRunPreview = async (dir: string) => {
    const clean = dir.trim();
    if (!clean) return;
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const res = await window.api.previewModsFolder(clean);
      setPreview(res);
    } catch (err) {
      setPreview(null);
      setPreviewError(err instanceof Error ? err.message : String(err));
    } finally {
      setPreviewLoading(false);
    }
  };

  const handlePickModsDir = async () => {
    const dir = await window.api.pickDirectory('Select Sims 4 Mods Folder');
    if (dir) {
      setModsDir(dir);
      void runDryRunPreview(dir);
    }
  };

  const handleSelectRealFolder = () => {
    if (!detectedRealModsDir) return;
    setModsDir(detectedRealModsDir);
    void runDryRunPreview(detectedRealModsDir);
  };

  const handleSelectSavedSandbox = () => {
    if (!settings.sandboxModsDir) return;
    setModsDir(settings.sandboxModsDir);
    void runDryRunPreview(settings.sandboxModsDir);
  };

  const isSwitchingDir =
    modsDir.trim().toLowerCase() !== (settings.modsDir ?? '').trim().toLowerCase();
  const isTargetSandbox = Boolean(
    settings.sandboxModsDir &&
      modsDir.trim().toLowerCase() === settings.sandboxModsDir.trim().toLowerCase()
  );

  const handleTestCurseForgeKey = async () => {
    setCfTesting(true);
    setCfTestResult(null);
    try {
      const res = await window.api.testCurseForgeApiKey(curseforgeApiKey.trim());
      setCfTestResult(res);
      if (res.ok && res.trackedChecked > 0 && onCurseForgeTested) {
        await onCurseForgeTested();
      }
    } catch (err) {
      setCfTestResult({
        ok: false,
        statusCode: 0,
        trackedChecked: 0,
        directAllowedCount: 0,
        optOutCount: 0,
        sampleDirectAllowedNames: [],
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setCfTesting(false);
    }
  };

  const handleCheckAppUpdates = async () => {
    setCheckingAppUpdate(true);
    try {
      const res = await window.api.checkAppUpdate({
        repoUrl: appUpdateRepoUrl.trim(),
        token: appUpdateToken.trim(),
      });
      setAppUpdateResult(res);
      onAppUpdateChecked?.(res);
    } catch (err) {
      setAppUpdateResult({
        status: 'error',
        currentVersion: APP_VERSION_LABEL.replace(/^v/i, ''),
        latestVersion: null,
        tagName: null,
        releaseName: null,
        releaseNotes: null,
        releaseUrl: null,
        publishedAt: null,
        platform: '',
        arch: '',
        buildFlavor: 'dev',
        recommendedAsset: null,
        allAssets: [],
        checkedAt: new Date().toISOString(),
        errorMessage: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setCheckingAppUpdate(false);
    }
  };

  const handleAutoDetectPacks = async (customDir?: string | null) => {
    setDetectingPacks(true);
    setPackDetectMsg(null);
    try {
      const res = await window.api.detectOwnedPacks(customDir);
      if (res.installDir) {
        setGameInstallDir(res.installDir);
      }
      if (res.discoveredPacks && res.discoveredPacks.length > 0) {
        setDiscoveredPacks((prev) => {
          const map = new Map(prev.map((p) => [p.code.toUpperCase(), p]));
          for (const p of res.discoveredPacks ?? []) {
            map.set(p.code.toUpperCase(), p);
          }
          return [...map.values()];
        });
      }
      if (res.detectedPackCodes.length > 0) {
        setOwnedPackCodes(res.detectedPackCodes);
        setPackDetectMsg({ text: res.message, ok: true });
      } else {
        setPackDetectMsg({ text: res.message, ok: false });
      }
    } catch (err) {
      setPackDetectMsg({
        text: err instanceof Error ? err.message : String(err),
        ok: false,
      });
    } finally {
      setDetectingPacks(false);
    }
  };

  const handlePickGameInstallDir = async () => {
    const dir = await window.api.pickGameInstallFolder();
    if (dir) {
      setGameInstallDir(dir);
      void handleAutoDetectPacks(dir);
    }
  };

  const togglePackCode = (code: string) => {
    setOwnedPackCodes((prev) =>
      prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code]
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const nextModsDir = modsDir.trim() || null;
      const nextSandboxMode = isSwitchingDir ? isTargetSandbox : settings.sandboxMode;
      const nextGameDataDir =
        preview && preview.modsDir.toLowerCase() === (nextModsDir ?? '').toLowerCase()
          ? preview.gameDataDir
          : isSwitchingDir
            ? null
            : settings.gameDataDir;

      await onSave({
        modsDir: nextModsDir,
        gameDataDir: nextGameDataDir,
        gameInstallDir: gameInstallDir.trim() || null,
        ownedPackCodes,
        discoveredPacks,
        autoDetectPacksOnLaunch,
        curseforgeApiKey: curseforgeApiKey.trim(),
        autoFlattenArchives,
        adBlockerEnabled: adShieldMode !== 'off',
        adShieldMode,
        adShieldUserAllowlist: userAllowlist,
        communityDbAutoSync,
        sandboxMode: nextSandboxMode,
        appUpdateRepoUrl:
          appUpdateRepoUrl.trim() || 'https://github.com/ColdThief/plumbob-vault',
        appUpdateToken: appUpdateToken.trim(),
        appUpdateAutoCheck,
        autoCheckModUpdatesOnLaunch,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-6">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-2xl max-h-[90vh] rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl flex flex-col overflow-hidden"
      >
        <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-bold text-slate-100">Settings &amp; Mods Folder Switcher</h2>
            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-400">
              {APP_VERSION_LABEL}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-slate-800 text-slate-400 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
          {/* Safe Mods Directory Switcher */}
          <div className="space-y-2.5 p-3.5 rounded-xl bg-slate-950/70 border border-slate-800">
            <div className="flex items-center justify-between gap-2">
              <label className="text-slate-200 font-semibold">Active Sims 4 Mods Directory</label>
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                  settings.sandboxMode
                    ? 'bg-amber-500/15 border-amber-500/35 text-amber-300'
                    : 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                }`}
              >
                {settings.sandboxMode ? 'Currently: Sandbox Mode' : 'Currently: Real Mods Folder'}
              </span>
            </div>

            <div className="flex gap-2">
              <input
                value={modsDir}
                onChange={(e) => {
                  setModsDir(e.target.value);
                  setPreview(null);
                  setPreviewError(null);
                }}
                className="flex-1 px-2.5 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-slate-100"
              />
              <button
                type="button"
                onClick={handlePickModsDir}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                Browse
              </button>
              <button
                type="button"
                disabled={!modsDir.trim() || previewLoading}
                onClick={() => void runDryRunPreview(modsDir)}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-sky-500/15 hover:bg-sky-500/25 disabled:opacity-40 border border-sky-500/35 text-sky-200 cursor-pointer"
                title="Run a read-only dry-run preview before connecting"
              >
                <Search className="w-3.5 h-3.5" />
                {previewLoading ? 'Inspecting...' : 'Preview'}
              </button>
            </div>

            {/* Quick Switch Buttons */}
            <div className="flex items-center gap-2 flex-wrap">
              {detectedRealModsDir &&
                detectedRealModsDir.toLowerCase() !== modsDir.trim().toLowerCase() && (
                  <button
                    type="button"
                    onClick={handleSelectRealFolder}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-200 text-[11px] font-medium cursor-pointer"
                  >
                    <HardDrive className="w-3.5 h-3.5" />
                    Preview Real Sims 4 Mods Folder
                  </button>
                )}

              {settings.sandboxModsDir &&
                settings.sandboxModsDir.toLowerCase() !== modsDir.trim().toLowerCase() && (
                  <button
                    type="button"
                    onClick={handleSelectSavedSandbox}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-amber-200 text-[11px] font-medium cursor-pointer"
                  >
                    <FlaskConical className="w-3.5 h-3.5" />
                    Switch Back to Sandbox
                  </button>
                )}

              <button
                type="button"
                onClick={async () => {
                  await onCreateSandbox();
                  onClose();
                }}
                className="inline-flex items-center gap-1 text-[11px] text-amber-300/90 hover:text-amber-200 cursor-pointer ml-auto"
              >
                <FlaskConical className="w-3.5 h-3.5" />
                Generate Fresh Sandbox
              </button>
            </div>

            {previewError && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-[11px] text-rose-200">
                {previewError}
              </div>
            )}

            {/* Read-Only Pre-Scan Dry-Run Summary Card */}
            {preview && (
              <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/20 p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-emerald-300 font-semibold text-[11px]">
                    <ShieldCheck className="w-4 h-4 shrink-0" />
                    Read-Only Dry-Run Preview Complete
                  </div>
                  <span className="text-[11px] text-slate-400 tabular-nums">
                    {formatBytes(preview.totalSizeBytes)}
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
                  <div className="rounded bg-slate-900/90 border border-slate-800 px-2 py-1.5">
                    <div className="text-sm font-bold text-slate-100 tabular-nums">
                      {preview.totalFiles.toLocaleString()}
                    </div>
                    <div className="text-[10px] text-slate-400">Total Files</div>
                  </div>
                  <div className="rounded bg-slate-900/90 border border-slate-800 px-2 py-1.5">
                    <div className="text-sm font-bold text-violet-300 tabular-nums">
                      {preview.disabledFiles.toLocaleString()}
                    </div>
                    <div className="text-[10px] text-slate-400">Already *OFF</div>
                  </div>
                  <div className="rounded bg-slate-900/90 border border-slate-800 px-2 py-1.5">
                    <div className="text-sm font-bold text-sky-300 tabular-nums">
                      {preview.scriptFiles.toLocaleString()}
                    </div>
                    <div className="text-[10px] text-slate-400">Script Mods</div>
                  </div>
                  <div className="rounded bg-slate-900/90 border border-slate-800 px-2 py-1.5">
                    <div
                      className={`text-sm font-bold tabular-nums ${
                        preview.depthWarnings > 0 ? 'text-amber-300' : 'text-emerald-300'
                      }`}
                    >
                      {preview.depthWarnings.toLocaleString()}
                    </div>
                    <div className="text-[10px] text-slate-400">Depth Warnings</div>
                  </div>
                </div>

                {preview.sampleFolders.length > 0 && (
                  <div className="text-[11px] text-slate-400">
                    Top-level folders ({preview.topLevelFolders}):{' '}
                    <span className="text-slate-300">
                      {preview.sampleFolders.join(', ')}
                      {preview.topLevelFolders > preview.sampleFolders.length ? ', …' : ''}
                    </span>
                  </div>
                )}

                {preview.depthWarnings > 0 && (
                  <div className="flex items-center gap-1.5 text-[11px] text-amber-300">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      Found {preview.depthWarnings} file(s) exceeding Sims 4 depth limits — you can
                      fix them in Health &amp; Tools after connecting.
                    </span>
                  </div>
                )}

                <p className="text-[11px] text-emerald-200/80">
                  Connecting only indexes your folder into Plumbob Vault — no files will be renamed,
                  moved, or deleted.
                </p>
              </div>
            )}
          </div>

          {/* Archive Flattening */}
          <label className="flex items-start gap-2.5 p-3 rounded-lg bg-slate-950/70 border border-slate-800 cursor-pointer">
            <input
              type="checkbox"
              checked={autoFlattenArchives}
              onChange={(e) => setAutoFlattenArchives(e.target.checked)}
              className="mt-0.5 accent-emerald-500"
            />
            <div>
              <div className="text-slate-200 font-medium">
                Auto-flatten redundant wrapper folders in archives
              </div>
              <div className="text-[11px] text-slate-500">
                Strips extra top-level folders like <code>ModName_v2.4/</code> when extracting so{' '}
                <code>.ts4script</code> files don&apos;t accidentally end up nested &gt; 1 folder
                deep.
              </div>
            </div>
          </label>

          {/* Creator-Friendly In-App Browser Ad & Popup Shield */}
          <div className="space-y-2.5 p-3.5 rounded-xl bg-slate-950/70 border border-slate-800">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1.5 text-slate-200 font-semibold">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                <span>In-App Browser Ad &amp; Popup Shield</span>
              </div>
              <button
                type="button"
                onClick={() => void window.api.openCommunitySubmission({ kind: 'ad_opt_out' })}
                className="inline-flex items-center gap-1 text-[10px] text-sky-300 hover:text-sky-200 cursor-pointer"
              >
                <ExternalLink className="w-3 h-3" />
                Creator Site Opt-Out Registry ({communityDbStatus?.allowlistCount ?? 14})
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {(
                [
                  {
                    id: 'popups_only' as const,
                    title: 'Popup & Redirect Shield',
                    badge: 'Recommended',
                    desc: 'Blocks popunders, click-hijacks & fake downloads while allowing standard creator display ads.',
                  },
                  {
                    id: 'full' as const,
                    title: 'Full Ad & Tracker Shield',
                    badge: 'Opt-In',
                    desc: 'Blocks ad networks & trackers too, while honoring the Creator Opt-Out Registry & your allowlist.',
                  },
                  {
                    id: 'off' as const,
                    title: 'Shield Paused',
                    badge: null,
                    desc: 'Disables popup and ad filtering in the In-App Browser.',
                  },
                ] as const
              ).map((opt) => {
                const active = adShieldMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setAdShieldMode(opt.id)}
                    className={`text-left p-2.5 rounded-lg border transition-colors cursor-pointer space-y-1 ${
                      active
                        ? 'bg-emerald-500/12 border-emerald-500/45 text-slate-100'
                        : 'bg-slate-900/70 border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-semibold text-[11px]">{opt.title}</span>
                      {opt.badge && (
                        <span
                          className={`text-[9px] px-1.5 py-0.2 rounded-full font-semibold ${
                            opt.id === 'popups_only'
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : 'bg-sky-500/20 text-sky-300'
                          }`}
                        >
                          {opt.badge}
                        </span>
                      )}
                    </div>
                    <p className="text-[10px] leading-snug text-slate-400">{opt.desc}</p>
                  </button>
                );
              })}
            </div>

            {/* Personal Display-Ad Allowlist */}
            <div className="pt-1 space-y-1.5">
              <div className="text-[10px] text-slate-400">
                Your Allowed Creator Sites (standard display ads always allowed):
              </div>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={newAllowHost}
                  onChange={(e) => setNewAllowHost(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddAllowHost();
                    }
                  }}
                  placeholder="e.g. myfavoritecreator.com"
                  className="flex-1 px-2.5 py-1 rounded-md bg-slate-900 border border-slate-700 text-[11px] text-slate-100"
                />
                <button
                  type="button"
                  onClick={handleAddAllowHost}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] text-slate-200 cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                  Add
                </button>
              </div>
              {userAllowlist.length > 0 && (
                <div className="flex items-center gap-1.5 flex-wrap">
                  {userAllowlist.map((host) => (
                    <span
                      key={host}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-900 border border-slate-700 text-[10px] text-slate-300 font-mono"
                    >
                      {host}
                      <button
                        type="button"
                        onClick={() =>
                          setUserAllowlist((prev) => prev.filter((h) => h !== host))
                        }
                        className="text-slate-500 hover:text-rose-300 cursor-pointer"
                      >
                        <X className="w-2.5 h-2.5" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Auto-Check Mod Updates on Launch */}
          <label className="flex items-start gap-2.5 p-3 rounded-lg bg-slate-950/70 border border-slate-800 cursor-pointer">
            <input
              type="checkbox"
              checked={autoCheckModUpdatesOnLaunch}
              onChange={(e) => setAutoCheckModUpdatesOnLaunch(e.target.checked)}
              className="mt-0.5 accent-emerald-500"
            />
            <div>
              <div className="text-slate-200 font-medium">
                Automatically check tracked mods for updates on launch
              </div>
              <div className="text-[11px] text-slate-500">
                Quietly runs a background update check for your tracked mods right after Plumbob
                Vault finishes its startup folder scan (reusing session metadata for shared URLs).
              </div>
            </div>
          </label>

          {/* Owned Sims 4 Packs (Requirements Check) */}
          <div className="space-y-2.5 p-3.5 rounded-xl bg-slate-950/70 border border-slate-800">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => setPacksExpanded((v) => !v)}
                className="flex items-center gap-1.5 text-slate-200 font-semibold cursor-pointer hover:text-emerald-300"
              >
                {packsExpanded ? (
                  <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                )}
                <Package className="w-3.5 h-3.5 text-emerald-400" />
                <span>Owned Sims 4 Packs</span>
                <span className="text-[10px] font-normal px-2 py-0.5 rounded-full bg-slate-800 border border-slate-700 text-slate-300">
                  Base Game + {ownedPackCodes.length} pack{ownedPackCodes.length === 1 ? '' : 's'}
                </span>
              </button>
              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  type="button"
                  disabled={detectingPacks}
                  onClick={() => void handleAutoDetectPacks(null)}
                  title="Scan standard EA App / Origin / Steam Sims 4 install paths for installed EP/GP/SP folders"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-emerald-500/15 hover:bg-emerald-500/25 disabled:opacity-40 border border-emerald-500/35 text-emerald-200 text-[11px] font-medium cursor-pointer"
                >
                  <RefreshCw className={`w-3 h-3 ${detectingPacks ? 'animate-spin' : ''}`} />
                  {detectingPacks ? 'Scanning...' : 'Auto-Detect Packs'}
                </button>
                <button
                  type="button"
                  disabled={detectingPacks}
                  onClick={() => void handlePickGameInstallDir()}
                  title="Select your Sims 4 game installation directory (where EP01, GP01, SP01 folders live)"
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-[11px] cursor-pointer"
                >
                  <FolderOpen className="w-3 h-3" />
                  Pick Game Folder...
                </button>
              </div>
            </div>

            <p className="text-[11px] text-slate-500">
              Used by Update Preview&apos;s Requirements Check so Base Game and owned Expansion /
              Game / Stuff Packs &amp; Kits show as installed instead of missing mods.
            </p>

            <label className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={autoDetectPacksOnLaunch}
                onChange={(e) => setAutoDetectPacksOnLaunch(e.target.checked)}
                className="accent-emerald-500"
              />
              <span>Automatically detect newly installed packs &amp; Kits on startup</span>
            </label>

            {gameInstallDir && (
              <div className="text-[10px] text-slate-400 truncate">
                Game install folder: <code className="text-slate-300">{gameInstallDir}</code>
              </div>
            )}

            {packDetectMsg && (
              <div
                className={`rounded-lg border px-2.5 py-1.5 text-[11px] flex items-center gap-1.5 ${
                  packDetectMsg.ok
                    ? 'border-emerald-500/35 bg-emerald-950/30 text-emerald-200'
                    : 'border-amber-500/35 bg-amber-950/30 text-amber-200'
                }`}
              >
                {packDetectMsg.ok ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                ) : (
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                )}
                <span>{packDetectMsg.text}</span>
              </div>
            )}

            {packsExpanded && (
              <div className="space-y-3 pt-2 border-t border-slate-800">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="text-slate-400">
                    Check or uncheck individual packs manually:
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const extraCodes = Array.from(
                          new Set([
                            ...discoveredPacks.map((p) => p.code),
                            ...ownedPackCodes,
                          ])
                        );
                        setOwnedPackCodes(
                          Array.from(new Set([...SIMS4_PACKS.map((p) => p.code), ...extraCodes]))
                        );
                      }}
                      className="text-emerald-300 hover:text-emerald-200 cursor-pointer"
                    >
                      Select All
                    </button>
                    <span className="text-slate-700">•</span>
                    <button
                      type="button"
                      onClick={() => setOwnedPackCodes([])}
                      className="text-slate-400 hover:text-slate-200 cursor-pointer"
                    >
                      Clear All
                    </button>
                  </div>
                </div>

                {(
                  [
                    { kind: 'expansion', label: 'Expansion Packs' },
                    { kind: 'game', label: 'Game Packs' },
                    { kind: 'stuff', label: 'Stuff Packs' },
                  ] as const
                ).map(({ kind, label }) => {
                  const group = SIMS4_PACKS.filter((p) => p.kind === kind);
                  const ownedInGroup = group.filter((p) => ownedPackCodes.includes(p.code)).length;
                  return (
                    <div key={kind} className="space-y-1.5">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 flex items-center justify-between">
                        <span>{label}</span>
                        <span className="font-normal text-slate-500">
                          {ownedInGroup}/{group.length}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-1">
                        {group.map((pack) => {
                          const checked = ownedPackCodes.includes(pack.code);
                          return (
                            <label
                              key={pack.code}
                              className={`flex items-center gap-1.5 px-2 py-1 rounded border text-[11px] cursor-pointer transition-colors ${
                                checked
                                  ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-200'
                                  : 'bg-slate-900/70 border-slate-800 text-slate-400 hover:text-slate-200'
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => togglePackCode(pack.code)}
                                className="accent-emerald-500 shrink-0"
                              />
                              <span className="font-mono text-[9px] text-slate-500 shrink-0">
                                {pack.code}
                              </span>
                              <span className="truncate">{pack.name}</span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}

                {(() => {
                  const extraMap = new Map<string, string>();
                  for (const dp of discoveredPacks) {
                    const code = dp.code.toUpperCase();
                    if (!SIMS4_PACK_BY_CODE.has(code)) extraMap.set(code, dp.name);
                  }
                  for (const code of ownedPackCodes) {
                    const upper = code.toUpperCase();
                    if (!SIMS4_PACK_BY_CODE.has(upper) && !extraMap.has(upper)) {
                      extraMap.set(upper, upper);
                    }
                  }
                  const extras = [...extraMap.entries()].sort((a, b) =>
                    a[0].localeCompare(b[0], undefined, { numeric: true })
                  );
                  if (extras.length === 0) return null;
                  const ownedExtras = extras.filter(([c]) => ownedPackCodes.includes(c)).length;
                  return (
                    <div className="space-y-1.5">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 flex items-center justify-between">
                        <span>Kits &amp; Other Detected Packs</span>
                        <span className="font-normal text-slate-500">
                          {ownedExtras}/{extras.length}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-1">
                        {extras.map(([code, name]) => {
                          const checked = ownedPackCodes.includes(code);
                          return (
                            <label
                              key={code}
                              className={`flex items-center gap-1.5 px-2 py-1 rounded border text-[11px] cursor-pointer transition-colors ${
                                checked
                                  ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-200'
                                  : 'bg-slate-900/70 border-slate-800 text-slate-400 hover:text-slate-200'
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => togglePackCode(code)}
                                className="accent-emerald-500 shrink-0"
                              />
                              <span className="font-mono text-[9px] text-slate-500 shrink-0">
                                {code}
                              </span>
                              <span className="truncate">{name}</span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  );
                })()}
              </div>
            )}
          </div>

          {/* Optional Power-User CurseForge API Key */}
          <div className="space-y-2 p-3.5 rounded-xl bg-slate-950/70 border border-slate-800">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <label className="flex items-center gap-1.5 text-slate-200 font-semibold">
                <KeyRound className="w-3.5 h-3.5 text-amber-400" />
                CurseForge Integration (Optional Power-User API Key)
              </label>
              <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
                Works without a key
              </span>
            </div>
            <p className="text-[11px] text-slate-400">
              No API key is required — browsing CurseForge, auto-intercepting downloads, preserving{' '}
              <code>*OFF</code> states, and checking updates via Browser Queue all work out of the
              box. Adding a free personal key from <code>console.curseforge.com</code> unlocks
              instant background MurmurHash2 matching and full creator catalog lookups.
            </p>
            <div className="flex gap-2">
              <input
                type="password"
                value={curseforgeApiKey}
                onChange={(e) => {
                  setCurseforgeApiKey(e.target.value);
                  setCfTestResult(null);
                }}
                placeholder="Paste personal x-api-key from console.curseforge.com (leave blank to use browser)"
                className="flex-1 px-2.5 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-slate-100"
              />
              <button
                type="button"
                disabled={!curseforgeApiKey.trim() || cfTesting}
                onClick={() => void handleTestCurseForgeKey()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-amber-500/15 hover:bg-amber-500/25 disabled:opacity-40 border border-amber-500/35 text-amber-200 font-medium cursor-pointer shrink-0"
                title="Verify your x-api-key against CurseForge and check which tracked mods allow Direct API downloads"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${cfTesting ? 'animate-spin' : ''}`} />
                {cfTesting ? 'Testing...' : 'Test Key'}
              </button>
            </div>
            {cfTestResult && (
              <div
                className={`rounded-lg border px-3 py-2.5 space-y-1.5 text-[11px] ${
                  cfTestResult.ok
                    ? 'border-emerald-500/35 bg-emerald-950/30 text-emerald-200'
                    : 'border-rose-500/40 bg-rose-950/40 text-rose-200'
                }`}
              >
                <div className="flex items-start gap-2 font-medium">
                  {cfTestResult.ok ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  ) : (
                    <XCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                  )}
                  <span>{cfTestResult.message}</span>
                </div>
                {cfTestResult.ok && cfTestResult.trackedChecked > 0 && (
                  <div className="pl-6 space-y-1 text-[11px]">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 font-semibold">
                        {cfTestResult.directAllowedCount} Direct API
                      </span>
                      <span className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/35 text-amber-200 font-semibold">
                        {cfTestResult.optOutCount} Browser-Only (Creator Opt-Out)
                      </span>
                    </div>
                    {cfTestResult.sampleDirectAllowedNames.length > 0 ? (
                      <p className="text-emerald-200/80">
                        Good mods to test 1-click Direct Update on:{' '}
                        <strong className="text-emerald-100">
                          {cfTestResult.sampleDirectAllowedNames.join(', ')}
                        </strong>
                      </p>
                    ) : (
                      <p className="text-amber-200/80">
                        Your API key is working fine — all currently tracked CurseForge mods have
                        3rd-party distribution disabled by their creators on CurseForge.
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}
            <p className="text-[11px] text-slate-500">
              No ads are required for personal tools. Note that individual CurseForge creators can
              opt out of 3rd-party API downloads — those mods automatically open in the In-App
              Browser instead.
            </p>
          </div>

          {/* Community Mod, Category, Alias & Compatibility Database (GitHub-Hosted) */}
          <div className="space-y-2.5 p-3.5 rounded-xl bg-slate-950/70 border border-slate-800">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1.5 text-slate-200 font-semibold">
                <Database className="w-3.5 h-3.5 text-violet-400" />
                <span>Community Database (GitHub-Hosted)</span>
                {communityDbStatus && (
                  <span className="text-[10px] font-normal px-2 py-0.5 rounded-full bg-slate-800 border border-slate-700 text-slate-300">
                    {communityDbStatus.source === 'github_cached' ? 'Synced' : 'Bundled'}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  type="button"
                  disabled={syncingCommunityDb}
                  onClick={() => void handleSyncCommunityDb()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-violet-500/15 hover:bg-violet-500/25 disabled:opacity-40 border border-violet-500/35 text-violet-200 text-[11px] font-medium cursor-pointer"
                >
                  <RefreshCw className={`w-3 h-3 ${syncingCommunityDb ? 'animate-spin' : ''}`} />
                  {syncingCommunityDb ? 'Syncing...' : 'Sync Now'}
                </button>
                <button
                  type="button"
                  onClick={() => void window.api.openCommunitySubmission({ kind: 'mod' })}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-[11px] cursor-pointer"
                >
                  <ExternalLink className="w-3 h-3" />
                  Submit Entry
                </button>
              </div>
            </div>
            <p className="text-[11px] text-slate-400">
              Open community metadata (links, filename patterns, creator aliases, category hints,
              and compatibility advisories — never redistributing mod files). Works offline using
              the bundled dataset and syncs quietly via GitHub ETag caching.
            </p>
            {communityDbStatus && (
              <div className="flex items-center gap-2 flex-wrap text-[10px] text-slate-400">
                <span className="px-2 py-0.5 rounded bg-slate-900 border border-slate-800">
                  {communityDbStatus.modsCount} mod matches
                </span>
                <span className="px-2 py-0.5 rounded bg-slate-900 border border-slate-800">
                  {communityDbStatus.aliasesCount} creator aliases
                </span>
                <span className="px-2 py-0.5 rounded bg-slate-900 border border-slate-800">
                  {communityDbStatus.categoriesCount} category hints
                </span>
                <span className="px-2 py-0.5 rounded bg-slate-900 border border-slate-800">
                  {communityDbStatus.compatRulesCount} compat rules
                </span>
                <span className="px-2 py-0.5 rounded bg-slate-900 border border-slate-800">
                  {communityDbStatus.allowlistCount} creator sites allowed
                </span>
              </div>
            )}
            <label className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={communityDbAutoSync}
                onChange={(e) => setCommunityDbAutoSync(e.target.checked)}
                className="accent-violet-500"
              />
              <span>Quietly sync Community Database updates from GitHub on startup</span>
            </label>
          </div>

          {/* Plumbob Vault App Updates (GitHub Releases) */}
          <div className="space-y-2.5 p-3.5 rounded-xl bg-slate-950/70 border border-slate-800">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1.5 text-slate-200 font-semibold">
                <Download className="w-3.5 h-3.5 text-emerald-400" />
                <span>Plumbob Vault App Updates (GitHub)</span>
                <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-slate-800 border border-slate-700 text-slate-400">
                  {APP_VERSION_LABEL}
                </span>
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  type="button"
                  onClick={() => void window.api.openGitHubIssues()}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-[11px] cursor-pointer"
                >
                  <Bug className="w-3 h-3 text-sky-400" />
                  Report Issue
                </button>
                <button
                  type="button"
                  disabled={checkingAppUpdate}
                  onClick={() => void handleCheckAppUpdates()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-emerald-500/15 hover:bg-emerald-500/25 disabled:opacity-40 border border-emerald-500/35 text-emerald-200 font-medium cursor-pointer shrink-0"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${checkingAppUpdate ? 'animate-spin' : ''}`} />
                  {checkingAppUpdate ? 'Checking...' : 'Check for Updates'}
                </button>
              </div>
            </div>

            {appUpdateResult && (
              <div
                className={`rounded-lg border px-3 py-2.5 text-[11px] flex items-center justify-between gap-2 flex-wrap ${
                  appUpdateResult.status === 'update_available'
                    ? 'border-emerald-500/40 bg-emerald-950/30 text-emerald-200'
                    : appUpdateResult.status === 'up_to_date'
                      ? 'border-slate-700 bg-slate-900/80 text-slate-300'
                      : 'border-rose-500/40 bg-rose-950/40 text-rose-200'
                }`}
              >
                <div className="flex items-start gap-2 min-w-0">
                  {appUpdateResult.status === 'update_available' ? (
                    <Sparkles className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  ) : appUpdateResult.status === 'up_to_date' ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  ) : (
                    <XCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                  )}
                  <span className="leading-snug">
                    {appUpdateResult.status === 'update_available'
                      ? `Plumbob Vault v${appUpdateResult.latestVersion} is available! (Installed: v${appUpdateResult.currentVersion})`
                      : appUpdateResult.status === 'up_to_date'
                        ? `You are up to date (v${appUpdateResult.currentVersion}).`
                        : appUpdateResult.errorMessage || 'Could not check for updates.'}
                  </span>
                </div>
                {appUpdateResult.status === 'update_available' && onOpenAppUpdateModal && (
                  <button
                    type="button"
                    onClick={() => {
                      onOpenAppUpdateModal(appUpdateResult);
                      onClose();
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-[11px] cursor-pointer shrink-0"
                  >
                    View &amp; Download →
                  </button>
                )}
              </div>
            )}

            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={appUpdateAutoCheck}
                onChange={(e) => setAppUpdateAutoCheck(e.target.checked)}
                className="accent-emerald-500"
              />
              <span className="text-slate-300">
                Automatically check for new Plumbob Vault releases on startup
              </span>
            </label>

            <button
              type="button"
              onClick={() => setShowAdvancedUpdater((v) => !v)}
              className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-slate-200 cursor-pointer"
            >
              {showAdvancedUpdater ? (
                <ChevronDown className="w-3 h-3" />
              ) : (
                <ChevronRight className="w-3 h-3" />
              )}
              Advanced: Custom release repository URL
            </button>

            {showAdvancedUpdater && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                <div className="space-y-1">
                  <label className="text-[11px] text-slate-400">Release Repository URL</label>
                  <input
                    value={appUpdateRepoUrl}
                    onChange={(e) => setAppUpdateRepoUrl(e.target.value)}
                    placeholder="https://github.com/ColdThief/plumbob-vault"
                    className="w-full px-2.5 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-slate-100 text-[11px]"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-slate-400">
                    Access Token (Optional — private forks only)
                  </label>
                  <input
                    type="password"
                    value={appUpdateToken}
                    onChange={(e) => setAppUpdateToken(e.target.value)}
                    placeholder="Leave blank for public GitHub releases"
                    className="w-full px-2.5 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-slate-100 text-[11px]"
                  />
                </div>
              </div>
            )}
            <p className="text-[11px] text-slate-500">
              Checks GitHub Releases across Windows Installer, Windows Portable, and macOS builds
              and verifies SHA-256 checksums automatically before installing.
            </p>
          </div>

          {/* Browser Session */}
          <div className="flex items-center justify-between p-3 rounded-lg bg-slate-950/70 border border-slate-800">
            <div>
              <div className="text-slate-200 font-medium">In-App Browser Session Cookies</div>
              <div className="text-[11px] text-slate-500">
                Clears saved logins (LoversLab / CurseForge) and 18+ age-gate consents.
              </div>
            </div>
            <button
              type="button"
              onClick={onClearBrowserSession}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-200 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Clear Cookies
            </button>
          </div>
        </div>

        <div className="px-5 py-3 border-t border-slate-800 bg-slate-950/60 flex justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="px-4 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs cursor-pointer"
          >
            {saving
              ? 'Applying...'
              : isSwitchingDir
                ? 'Connect & Index Folder'
                : 'Save Settings'}
          </button>
        </div>
      </form>
    </div>
  );
};
