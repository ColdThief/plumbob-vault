import React, { useMemo, useState } from 'react';
import {
  Layers,
  FlaskConical,
  Save,
  Play,
  RefreshCw,
  Trash2,
  Power,
  PowerOff,
  FileCode2,
  CheckCircle2,
  AlertTriangle,
  Bug,
  Undo2,
  RotateCcw,
  ExternalLink,
  Search,
  Sparkles,
} from 'lucide-react';
import type {
  ModFileRecord,
  ModProfileRecord,
  TroubleshootScope,
  TroubleshootSessionRecord,
} from '../../shared/types';

interface ProfilesTroubleshootViewProps {
  files: ModFileRecord[];
  existingFolders: string[];
  profiles: ModProfileRecord[];
  session: TroubleshootSessionRecord | null;
  busy: boolean;
  onSaveProfile: (input: {
    name: string;
    description?: string;
    overwriteId?: number | null;
  }) => Promise<void>;
  onApplyProfile: (profileId: number) => Promise<void>;
  onDeleteProfile: (profileId: number) => Promise<void>;
  onQuickPreset: (preset: 'enable_all' | 'disable_all' | 'disable_scripts_only') => Promise<void>;
  onStart5050: (input: { scope: TroubleshootScope; folderRelPath?: string }) => Promise<void>;
  onRecord5050: (outcome: 'broken' | 'fixed') => Promise<void>;
  onUndo5050: () => Promise<void>;
  onFinish5050: (mode: 'restore_all' | 'keep_culprit_off') => Promise<void>;
  onOpenInExplorer: (relPath: string) => void;
}

export const ProfilesTroubleshootView: React.FC<ProfilesTroubleshootViewProps> = ({
  files,
  existingFolders,
  profiles,
  session,
  busy,
  onSaveProfile,
  onApplyProfile,
  onDeleteProfile,
  onQuickPreset,
  onStart5050,
  onRecord5050,
  onUndo5050,
  onFinish5050,
  onOpenInExplorer,
}) => {
  const [subTab, setSubTab] = useState<'profiles' | 'troubleshoot'>(() =>
    session ? 'troubleshoot' : 'profiles'
  );
  const [profileName, setProfileName] = useState('');
  const [profileDesc, setProfileDesc] = useState('');

  const [scope, setScope] = useState<TroubleshootScope>('all_enabled');
  const [scopeFolder, setScopeFolder] = useState<string>(existingFolders[0] ?? '');
  const [halfSearch, setHalfSearch] = useState('');

  const enabledCount = useMemo(() => files.filter((f) => !f.isDisabled).length, [files]);
  const disabledCount = files.length - enabledCount;
  const enabledScriptsCount = useMemo(
    () => files.filter((f) => !f.isDisabled && f.fileType === 'ts4script').length,
    [files]
  );
  const enabledPackagesCount = enabledCount - enabledScriptsCount;

  const scopePreviewCount = useMemo(() => {
    if (scope === 'all_enabled') return enabledCount;
    if (scope === 'scripts_only') return enabledScriptsCount;
    if (scope === 'packages_only') return enabledPackagesCount;
    if (scope === 'folder') {
      const target = scopeFolder.toLowerCase();
      if (!target) return enabledCount;
      return files.filter(
        (f) =>
          !f.isDisabled &&
          (f.folderRelPath.toLowerCase() === target ||
            f.folderRelPath.toLowerCase().startsWith(`${target}/`))
      ).length;
    }
    return 0;
  }, [scope, scopeFolder, files, enabledCount, enabledScriptsCount, enabledPackagesCount]);

  const estimatedRounds =
    scopePreviewCount <= 1 ? 0 : Math.ceil(Math.log2(scopePreviewCount));

  const filteredActiveHalf = useMemo(() => {
    if (!session) return [];
    const q = halfSearch.trim().toLowerCase();
    return q
      ? session.activeHalf.filter((p) => p.toLowerCase().includes(q))
      : session.activeHalf;
  }, [session, halfSearch]);

  const filteredParkedHalf = useMemo(() => {
    if (!session) return [];
    const q = halfSearch.trim().toLowerCase();
    return q
      ? session.parkedHalf.filter((p) => p.toLowerCase().includes(q))
      : session.parkedHalf;
  }, [session, halfSearch]);

  const handleCreateProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profileName.trim()) return;
    await onSaveProfile({ name: profileName.trim(), description: profileDesc.trim() });
    setProfileName('');
    setProfileDesc('');
  };

  return (
    <div className="flex-1 flex flex-col h-screen overflow-hidden">
      {/* Header */}
      <header className="px-5 py-3.5 border-b border-slate-800 bg-slate-900/50 space-y-3 shrink-0">
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div>
            <h1 className="text-base font-semibold text-slate-100">
              Mod Profiles &amp; 50/50 Troubleshooter
            </h1>
            <p className="text-xs text-slate-400">
              Switch between saved <code>*OFF</code> loadouts in one click, or isolate a broken mod
              after a Sims 4 patch via guided binary search.
            </p>
          </div>

          <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-950 border border-slate-800 text-xs">
            <button
              type="button"
              onClick={() => setSubTab('profiles')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md font-medium cursor-pointer transition-colors ${
                subTab === 'profiles'
                  ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/40'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              Mod Profiles ({profiles.length})
            </button>
            <button
              type="button"
              onClick={() => setSubTab('troubleshoot')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md font-medium cursor-pointer transition-colors ${
                subTab === 'troubleshoot'
                  ? 'bg-amber-500/20 text-amber-200 border border-amber-500/40'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <FlaskConical className="w-3.5 h-3.5" />
              50/50 Troubleshooter
              {session && (
                <span className="px-1.5 py-0.2 rounded-full bg-amber-500/30 text-amber-100 text-[10px] font-semibold">
                  {session.status === 'found' ? 'FOUND' : `R${session.roundNumber}`}
                </span>
              )}
            </button>
          </div>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto p-5 space-y-5">
        {subTab === 'profiles' ? (
          <>
            {session && (
              <div className="flex items-center justify-between gap-3 px-4 py-3 rounded-xl bg-amber-950/30 border border-amber-500/40 text-xs text-amber-200">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                  <span>
                    A <strong>50/50 Troubleshooter</strong> session is currently active (Round{' '}
                    {session.roundNumber}). Finish or restore it before switching Mod Profiles so
                    your baseline stays protected.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setSubTab('troubleshoot')}
                  className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold cursor-pointer shrink-0"
                >
                  Open 50/50 Session →
                </button>
              </div>
            )}

            {/* Save Current Setup */}
            <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 space-y-3">
              <div className="flex items-start justify-between gap-4 flex-wrap">
                <div>
                  <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                    <Save className="w-4 h-4 text-emerald-400" />
                    Save Current Mod Setup as a Profile
                  </h2>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Snapshots which files are currently ON ({enabledCount.toLocaleString()}) vs.
                    disabled <code>*OFF</code> ({disabledCount.toLocaleString()}). Switching
                    profiles toggles suffixes in place without duplicating files.
                  </p>
                </div>
              </div>

              <form onSubmit={handleCreateProfile} className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
                <input
                  type="text"
                  value={profileName}
                  onChange={(e) => setProfileName(e.target.value)}
                  placeholder="Profile name (e.g. Full Modded, Patch Day Safe, Builder Only)"
                  className="md:col-span-5 px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 focus:border-emerald-500/50 focus:outline-none text-xs text-slate-100 placeholder:text-slate-500"
                />
                <input
                  type="text"
                  value={profileDesc}
                  onChange={(e) => setProfileDesc(e.target.value)}
                  placeholder="Optional note (e.g. No heavy scripts, CAS + Build/Buy active)"
                  className="md:col-span-5 px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 focus:border-emerald-500/50 focus:outline-none text-xs text-slate-100 placeholder:text-slate-500"
                />
                <button
                  type="submit"
                  disabled={busy || !profileName.trim() || files.length === 0}
                  className="md:col-span-2 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 font-semibold text-xs cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  Save Profile
                </button>
              </form>
            </section>

            {/* Quick Bulk Presets */}
            <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div>
                  <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-sky-400" />
                    Quick One-Click Presets
                  </h2>
                  <p className="text-[11px] text-slate-400">
                    Tip: Save a backup profile of your normal setup above before using bulk toggles!
                  </p>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    disabled={busy || Boolean(session) || enabledScriptsCount === 0}
                    onClick={() => void onQuickPreset('disable_scripts_only')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 disabled:opacity-40 border border-sky-500/35 text-sky-200 text-xs font-medium cursor-pointer"
                  >
                    <FileCode2 className="w-3.5 h-3.5" />
                    Patch Day: Disable All Scripts ({enabledScriptsCount})
                  </button>
                  <button
                    type="button"
                    disabled={busy || Boolean(session) || disabledCount === 0}
                    onClick={() => void onQuickPreset('enable_all')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 disabled:opacity-40 border border-emerald-500/35 text-emerald-200 text-xs font-medium cursor-pointer"
                  >
                    <Power className="w-3.5 h-3.5" />
                    Enable All ({files.length.toLocaleString()})
                  </button>
                  <button
                    type="button"
                    disabled={busy || Boolean(session) || enabledCount === 0}
                    onClick={() => void onQuickPreset('disable_all')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-violet-500/15 hover:bg-violet-500/25 disabled:opacity-40 border border-violet-500/35 text-violet-200 text-xs font-medium cursor-pointer"
                  >
                    <PowerOff className="w-3.5 h-3.5" />
                    Disable All (Vanilla Test)
                  </button>
                </div>
              </div>
            </section>

            {/* Saved Profiles List */}
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-200">
                  Saved Loadouts ({profiles.length})
                </h2>
              </div>

              {profiles.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-800 p-10 text-center space-y-2">
                  <Layers className="w-9 h-9 text-slate-600 mx-auto" />
                  <p className="text-sm font-medium text-slate-300">No Mod Profiles Saved Yet</p>
                  <p className="text-xs text-slate-500 max-w-md mx-auto">
                    Save your current setup as a baseline loadout above (for example,{' '}
                    <strong>Main Save</strong>) so you can safely experiment with script-free or
                    builder setups and jump right back in one click.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                  {profiles.map((p) => (
                    <div
                      key={p.id}
                      className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 flex flex-col justify-between gap-3"
                    >
                      <div className="space-y-1.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-sm font-semibold text-slate-100 truncate">
                              {p.name}
                            </div>
                            {p.description && (
                              <p className="text-xs text-slate-400 mt-0.5">{p.description}</p>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0 text-[10px]">
                            <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-medium tabular-nums">
                              {p.enabledCount.toLocaleString()} ON
                            </span>
                            <span className="px-2 py-0.5 rounded-full bg-violet-500/15 border border-violet-500/30 text-violet-300 font-medium tabular-nums">
                              {p.disabledCount.toLocaleString()} OFF
                            </span>
                          </div>
                        </div>

                        <div className="text-[11px] text-slate-500 flex items-center gap-3 flex-wrap">
                          <span>Updated {new Date(p.updatedAt).toLocaleString()}</span>
                          {p.lastAppliedAt && (
                            <span className="text-emerald-400/80">
                              Last applied {new Date(p.lastAppliedAt).toLocaleString()}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-800/80">
                        <button
                          type="button"
                          disabled={busy || Boolean(session)}
                          onClick={() => void onApplyProfile(p.id)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 font-semibold text-xs cursor-pointer"
                        >
                          <Play className="w-3.5 h-3.5" />
                          Apply Loadout
                        </button>

                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void onSaveProfile({
                                overwriteId: p.id,
                                name: p.name,
                                description: p.description,
                              })
                            }
                            title="Update this profile with your current on-disk enabled/disabled mod state"
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs cursor-pointer"
                          >
                            <RefreshCw className="w-3 h-3" />
                            Update Snapshot
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void onDeleteProfile(p.id)}
                            title="Delete this saved profile"
                            className="p-1.5 rounded-lg bg-slate-800 hover:bg-rose-950 border border-slate-700 hover:border-rose-500/40 text-slate-400 hover:text-rose-200 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </>
        ) : (
          /* ==================== 50/50 Broken Mod Troubleshooter ==================== */
          <>
            {!session ? (
              <section className="rounded-xl border border-amber-500/25 bg-slate-900/70 p-5 space-y-4">
                <div className="space-y-1">
                  <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                    <FlaskConical className="w-4 h-4 text-amber-400" />
                    Start a Guided 50/50 Binary Search
                  </h2>
                  <p className="text-xs text-slate-400 max-w-2xl">
                    Plumbob Vault snapshots every file that is already disabled (<code>*OFF</code>),
                    disables half of your active mods each round, and narrows even 2,000+ mods down
                    to the exact broken file in about 11 launches — then restores your full setup in
                    one click.
                  </p>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <label
                    className={`p-3 rounded-lg border cursor-pointer transition-colors ${
                      scope === 'all_enabled'
                        ? 'bg-amber-500/10 border-amber-500/40 text-slate-100'
                        : 'bg-slate-950/60 border-slate-800 text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <input
                        type="radio"
                        name="t5050-scope"
                        checked={scope === 'all_enabled'}
                        onChange={() => setScope('all_enabled')}
                        className="accent-amber-400"
                      />
                      <span className="text-xs font-semibold">All Enabled Mods &amp; CC</span>
                      <span className="ml-auto text-[11px] text-slate-400 tabular-nums">
                        {enabledCount.toLocaleString()} files
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-400 mt-1 pl-5">
                      Tests every active <code>.package</code> and <code>.ts4script</code> file
                      while remembering your existing <code>*OFF</code> files.
                    </p>
                  </label>

                  <label
                    className={`p-3 rounded-lg border cursor-pointer transition-colors ${
                      scope === 'scripts_only'
                        ? 'bg-amber-500/10 border-amber-500/40 text-slate-100'
                        : 'bg-slate-950/60 border-slate-800 text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <input
                        type="radio"
                        name="t5050-scope"
                        checked={scope === 'scripts_only'}
                        onChange={() => setScope('scripts_only')}
                        className="accent-amber-400"
                      />
                      <span className="text-xs font-semibold">
                        Script Mods Only (.ts4script)
                      </span>
                      <span className="ml-auto text-[11px] text-sky-300 tabular-nums">
                        {enabledScriptsCount.toLocaleString()} files
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-400 mt-1 pl-5">
                      Fastest first check after a Sims 4 patch or LastException error — leaves CC
                      packages untouched.
                    </p>
                  </label>

                  <label
                    className={`p-3 rounded-lg border cursor-pointer transition-colors ${
                      scope === 'packages_only'
                        ? 'bg-amber-500/10 border-amber-500/40 text-slate-100'
                        : 'bg-slate-950/60 border-slate-800 text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <input
                        type="radio"
                        name="t5050-scope"
                        checked={scope === 'packages_only'}
                        onChange={() => setScope('packages_only')}
                        className="accent-amber-400"
                      />
                      <span className="text-xs font-semibold">Packages Only (.package)</span>
                      <span className="ml-auto text-[11px] text-slate-400 tabular-nums">
                        {enabledPackagesCount.toLocaleString()} files
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-400 mt-1 pl-5">
                      Ideal for broken CAS textures, invisible limbs, UI glitches, or broken Build
                      Buy objects.
                    </p>
                  </label>

                  <label
                    className={`p-3 rounded-lg border cursor-pointer transition-colors ${
                      scope === 'folder'
                        ? 'bg-amber-500/10 border-amber-500/40 text-slate-100'
                        : 'bg-slate-950/60 border-slate-800 text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <input
                        type="radio"
                        name="t5050-scope"
                        checked={scope === 'folder'}
                        onChange={() => setScope('folder')}
                        className="accent-amber-400"
                      />
                      <span className="text-xs font-semibold">Specific Subfolder</span>
                    </div>
                    <div className="mt-1.5 pl-5">
                      <select
                        value={scopeFolder}
                        onFocus={() => setScope('folder')}
                        onChange={(e) => {
                          setScope('folder');
                          setScopeFolder(e.target.value);
                        }}
                        className="w-full px-2.5 py-1.5 rounded-md bg-slate-950 border border-slate-700 text-xs text-slate-200 focus:outline-none"
                      >
                        {existingFolders.length === 0 ? (
                          <option value="">(Root Mods folder)</option>
                        ) : (
                          existingFolders.map((dir) => (
                            <option key={dir} value={dir}>
                              Mods/{dir}
                            </option>
                          ))
                        )}
                      </select>
                    </div>
                  </label>
                </div>

                <div className="flex items-center justify-between gap-4 pt-2 border-t border-slate-800 flex-wrap">
                  <div className="text-xs text-slate-400">
                    Selected pool:{' '}
                    <strong className="text-slate-100 tabular-nums">
                      {scopePreviewCount.toLocaleString()} enabled file
                      {scopePreviewCount === 1 ? '' : 's'}
                    </strong>{' '}
                    • Estimated max rounds:{' '}
                    <strong className="text-amber-300 tabular-nums">{estimatedRounds}</strong>
                  </div>

                  <button
                    type="button"
                    disabled={busy || scopePreviewCount === 0}
                    onClick={() =>
                      void onStart5050({
                        scope,
                        folderRelPath: scope === 'folder' ? scopeFolder : undefined,
                      })
                    }
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 font-semibold text-xs cursor-pointer"
                  >
                    <FlaskConical className="w-4 h-4" />
                    Start 50/50 Session
                  </button>
                </div>
              </section>
            ) : session.status === 'found' ? (
              /* ==================== Culprit Isolated! ==================== */
              <section className="rounded-xl border border-emerald-500/40 bg-emerald-950/20 p-5 space-y-4">
                <div className="flex items-start justify-between gap-4 flex-wrap">
                  <div className="space-y-1">
                    <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-500/40 text-emerald-200 text-[11px] font-semibold">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Culprit Isolated in {session.history.length} Round
                      {session.history.length === 1 ? '' : 's'}!
                    </div>
                    <h2 className="text-base font-bold text-slate-100 mt-1">
                      Suspected Broken Mod File Found
                    </h2>
                    <p className="text-xs text-slate-300">
                      Out of {(session.cleared.length + 1).toLocaleString()} tested files in{' '}
                      <strong>{session.scopeLabel}</strong>, your 50/50 search narrowed down to:
                    </p>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3 px-4 py-3 rounded-lg bg-slate-950 border border-emerald-500/35">
                  <div className="flex items-center gap-2 min-w-0">
                    <Bug className="w-4 h-4 text-rose-400 shrink-0" />
                    <code className="text-xs text-emerald-200 break-all font-mono">
                      {session.culpritPath}
                    </code>
                  </div>
                  {session.culpritPath && (
                    <button
                      type="button"
                      onClick={() => onOpenInExplorer(session.culpritPath!)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs cursor-pointer shrink-0"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Show in Explorer
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-2.5 flex-wrap pt-1">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void onFinish5050('keep_culprit_off')}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 font-semibold text-xs cursor-pointer"
                  >
                    <PowerOff className="w-3.5 h-3.5" />
                    Restore All Other Mods (Keep Culprit OFF)
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void onFinish5050('restore_all')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-medium cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Restore Everything to Baseline
                  </button>
                  {session.history.length > 0 && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void onUndo5050()}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 text-xs cursor-pointer"
                    >
                      <Undo2 className="w-3.5 h-3.5" />
                      Undo Last Step
                    </button>
                  )}
                </div>
              </section>
            ) : (
              /* ==================== Active Round ==================== */
              <>
                <section className="rounded-xl border border-amber-500/35 bg-slate-900/75 p-5 space-y-4">
                  <div className="flex items-start justify-between gap-4 flex-wrap">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="px-2.5 py-0.5 rounded-full bg-amber-500/20 border border-amber-500/40 text-amber-200 text-[11px] font-semibold">
                          Round {session.roundNumber}
                        </span>
                        <span className="text-xs text-slate-400">{session.scopeLabel}</span>
                      </div>
                      <h2 className="text-base font-semibold text-slate-100">
                        Launch The Sims 4 and test with the Active Half
                      </h2>
                      <p className="text-xs text-slate-400">
                        <strong className="text-slate-200">
                          {session.suspects.length.toLocaleString()}
                        </strong>{' '}
                        suspects remaining (~{session.estimatedRoundsLeft} round
                        {session.estimatedRoundsLeft === 1 ? '' : 's'} left) •{' '}
                        <strong className="text-emerald-300">
                          {session.cleared.length.toLocaleString()}
                        </strong>{' '}
                        already cleared •{' '}
                        <strong className="text-violet-300">
                          {session.baselineDisabledPaths.length.toLocaleString()}
                        </strong>{' '}
                        baseline <code>*OFF</code> files safely remembered.
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {session.history.length > 0 && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void onUndo5050()}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs cursor-pointer"
                        >
                          <Undo2 className="w-3.5 h-3.5" />
                          Undo Round
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void onFinish5050('restore_all')}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-rose-950 border border-slate-700 hover:border-rose-500/40 text-slate-300 hover:text-rose-200 text-xs cursor-pointer"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        Cancel &amp; Restore All
                      </button>
                    </div>
                  </div>

                  {/* Primary Test Outcome Buttons */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void onRecord5050('broken')}
                      className="p-4 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 disabled:opacity-40 border border-rose-500/40 text-left space-y-1 cursor-pointer transition-colors"
                    >
                      <div className="flex items-center gap-2 text-sm font-semibold text-rose-200">
                        <Bug className="w-4 h-4 text-rose-400" />
                        Bug Still Happened (Still Broken)
                      </div>
                      <p className="text-[11px] text-rose-200/80">
                        The culprit is inside the{' '}
                        <strong>{session.activeHalf.length.toLocaleString()} Active Half</strong>{' '}
                        files. Clears the Parked Half and splits Active Half in two.
                      </p>
                    </button>

                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void onRecord5050('fixed')}
                      className="p-4 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 disabled:opacity-40 border border-emerald-500/40 text-left space-y-1 cursor-pointer transition-colors"
                    >
                      <div className="flex items-center gap-2 text-sm font-semibold text-emerald-200">
                        <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                        Bug Is Gone! (Game Worked Fine)
                      </div>
                      <p className="text-[11px] text-emerald-200/80">
                        Active Half is clean! Clears it and splits the{' '}
                        <strong>{session.parkedHalf.length.toLocaleString()} Parked Half</strong>{' '}
                        files for the next round.
                      </p>
                    </button>
                  </div>

                  {/* Inspect Active vs Parked Halves */}
                  <div className="space-y-2.5 pt-2 border-t border-slate-800">
                    <div className="relative max-w-md">
                      <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={halfSearch}
                        onChange={(e) => setHalfSearch(e.target.value)}
                        placeholder="Search files in Active / Parked halves..."
                        className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-amber-500/40"
                      />
                    </div>

                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                      <div className="rounded-lg border border-emerald-500/25 bg-slate-950/70 p-3 space-y-2">
                        <div className="text-xs font-semibold text-emerald-300 flex items-center justify-between">
                          <span>Active Half — Enabled for Test</span>
                          <span className="tabular-nums text-[11px]">
                            {session.activeHalf.length.toLocaleString()} files
                          </span>
                        </div>
                        <div className="max-h-48 overflow-y-auto space-y-1 font-mono text-[11px] text-slate-300">
                          {filteredActiveHalf.slice(0, 120).map((p) => (
                            <div key={p} className="truncate" title={p}>
                              {p}
                            </div>
                          ))}
                          {filteredActiveHalf.length > 120 && (
                            <div className="text-slate-500 font-sans">
                              …and {(filteredActiveHalf.length - 120).toLocaleString()} more
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="rounded-lg border border-violet-500/25 bg-slate-950/70 p-3 space-y-2">
                        <div className="text-xs font-semibold text-violet-300 flex items-center justify-between">
                          <span>Parked Half — Temporarily OFF</span>
                          <span className="tabular-nums text-[11px]">
                            {session.parkedHalf.length.toLocaleString()} files
                          </span>
                        </div>
                        <div className="max-h-48 overflow-y-auto space-y-1 font-mono text-[11px] text-slate-400">
                          {filteredParkedHalf.slice(0, 120).map((p) => (
                            <div key={p} className="truncate" title={p}>
                              {p}
                            </div>
                          ))}
                          {filteredParkedHalf.length > 120 && (
                            <div className="text-slate-500 font-sans">
                              …and {(filteredParkedHalf.length - 120).toLocaleString()} more
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                </section>

                {/* Round History */}
                {session.history.length > 0 && (
                  <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 space-y-2">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                      Round History
                    </h3>
                    <div className="space-y-1.5">
                      {[...session.history].reverse().map((h) => (
                        <div
                          key={h.round}
                          className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-slate-950/60 text-xs"
                        >
                          <span className="text-slate-300">
                            <strong>Round {h.round}:</strong> Tested {h.activeCount} ON vs{' '}
                            {h.parkedCount} OFF →{' '}
                            <span
                              className={
                                h.outcome === 'broken'
                                  ? 'text-rose-300 font-medium'
                                  : 'text-emerald-300 font-medium'
                              }
                            >
                              {h.outcome === 'broken' ? 'Still Broken' : 'Fixed / No Bug'}
                            </span>
                          </span>
                          <span className="text-[11px] text-slate-500 tabular-nums">
                            {h.remainingSuspects} suspect{h.remainingSuspects === 1 ? '' : 's'} left
                          </span>
                        </div>
                      ))}
                    </div>
                  </section>
                )}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
};
