import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  Sparkles,
  KeyRound,
  RefreshCw,
  CheckSquare,
  Square,
  CheckCircle2,
  AlertCircle,
  FileStack,
  FolderGit2,
  ExternalLink,
  Zap,
  ShieldAlert,
} from 'lucide-react';
import type {
  CurseForgeMatchCandidate,
  CurseForgeScanResult,
  ScanProgressEvent,
} from '../../shared/types';

interface CurseForgeMatchModalProps {
  apiKeyConfigured: boolean;
  scanProgress: ScanProgressEvent | null;
  onSaveApiKey: (apiKey: string) => Promise<void>;
  onApplied: (count: number) => Promise<void>;
  onOpenExternalUrl?: (url: string) => void;
  onClose: () => void;
}

export const CurseForgeMatchModal: React.FC<CurseForgeMatchModalProps> = ({
  apiKeyConfigured,
  scanProgress,
  onSaveApiKey,
  onApplied,
  onOpenExternalUrl,
  onClose,
}) => {
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [hasKey, setHasKey] = useState(apiKeyConfigured);
  const [scanning, setScanning] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CurseForgeScanResult | null>(null);
  const [selectedModIds, setSelectedModIds] = useState<Set<number>>(() => new Set());
  const [search, setSearch] = useState('');

  const runMatchScan = async () => {
    setScanning(true);
    setError(null);
    try {
      const res = await window.api.matchCurseForgeInstalled();
      setResult(res);
      // Pre-select all matched mods that aren't already tracked (or all if all are updates)
      const initial = new Set<number>();
      for (const m of res.matches) {
        if (m.alreadyTrackedModId === null || m.hasUpdate) {
          initial.add(m.cfModId);
        }
      }
      setSelectedModIds(initial);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setScanning(false);
    }
  };

  // Auto-start scan when opening if API key is already saved
  useEffect(() => {
    if (apiKeyConfigured) {
      void runMatchScan();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSaveKeyAndScan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!apiKeyInput.trim()) return;
    setError(null);
    await onSaveApiKey(apiKeyInput.trim());
    setHasKey(true);
    await runMatchScan();
  };

  const visibleMatches = useMemo(() => {
    if (!result) return [];
    const q = search.trim().toLowerCase();
    if (!q) return result.matches;
    return result.matches.filter(
      (m) =>
        m.name.toLowerCase().includes(q) ||
        m.author.toLowerCase().includes(q) ||
        m.installRelDir.toLowerCase().includes(q)
    );
  }, [result, search]);

  const toggleSelect = (cfModId: number) => {
    setSelectedModIds((prev) => {
      const next = new Set(prev);
      if (next.has(cfModId)) next.delete(cfModId);
      else next.add(cfModId);
      return next;
    });
  };

  const selectedCandidates = useMemo(
    () => (result ? result.matches.filter((m) => selectedModIds.has(m.cfModId)) : []),
    [result, selectedModIds]
  );

  const handleApply = async () => {
    if (selectedCandidates.length === 0) return;
    setApplying(true);
    setError(null);
    try {
      const saved = await window.api.applyCurseForgeMatches(selectedCandidates);
      await onApplied(saved.length);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setApplying(false);
    }
  };

  const cfProgress = scanProgress?.job === 'curseforge' ? scanProgress : null;
  const pct =
    cfProgress && cfProgress.total > 0
      ? Math.min(100, Math.round((cfProgress.current / cfProgress.total) * 100))
      : null;

  const updatesCount = result ? result.matches.filter((m) => m.hasUpdate).length : 0;
  const directAllowedCount = result
    ? result.matches.filter((m) => m.directDownloadStatus === 'allowed').length
    : 0;
  const optOutCount = result
    ? result.matches.filter((m) => m.directDownloadStatus === 'opt_out').length
    : 0;

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-6">
      <div className="w-full max-w-4xl max-h-[90vh] rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between gap-4 shrink-0">
          <div>
            <h2 className="text-base font-bold text-slate-100 flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-amber-400" />
              Auto-Match Installed Mods on CurseForge
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Computes CurseForge MurmurHash2 fingerprints locally (cached in SQLite) and matches
              both standalone packages and extracted zip mods against CurseForge&apos;s Sims 4
              catalog.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-950/50 p-3 text-xs text-rose-200 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {!hasKey ? (
            <form
              onSubmit={handleSaveKeyAndScan}
              className="rounded-xl border border-amber-500/30 bg-amber-950/15 p-5 space-y-4 text-xs"
            >
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-lg bg-amber-500/15 border border-amber-500/30 flex items-center justify-center shrink-0">
                  <KeyRound className="w-4 h-4 text-amber-400" />
                </div>
                <div className="space-y-1">
                  <h3 className="text-sm font-semibold text-slate-100">
                    Connect Your Personal CurseForge Core API Key
                  </h3>
                  <p className="text-slate-300 leading-relaxed">
                    CurseForge&apos;s official fingerprint endpoint (
                    <code>api.curseforge.com/v1/fingerprints/78062</code>) requires a free personal{' '}
                    <code>x-api-key</code> from <code>console.curseforge.com</code> (no ads are
                    required for personal tools). Once saved, Plumbob Vault will automatically match
                    and track your CurseForge mods in seconds.
                  </p>
                </div>
              </div>

              <div className="flex gap-2">
                <input
                  type="password"
                  required
                  value={apiKeyInput}
                  onChange={(e) => setApiKeyInput(e.target.value)}
                  placeholder="Paste your CurseForge x-api-key..."
                  className="flex-1 px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-xs focus:border-amber-400/60 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={!apiKeyInput.trim() || scanning}
                  className="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-semibold text-xs cursor-pointer shrink-0"
                >
                  Save Key &amp; Scan Mods
                </button>
              </div>
            </form>
          ) : scanning ? (
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-8 space-y-3 text-center">
              <RefreshCw className="w-7 h-7 text-amber-400 animate-spin mx-auto" />
              <div className="text-sm font-medium text-slate-100">
                {cfProgress?.phase || 'Scanning installed mods against CurseForge...'}
              </div>
              {cfProgress?.detail && (
                <div className="text-xs text-slate-500 truncate max-w-md mx-auto">
                  {cfProgress.detail}
                </div>
              )}
              <div className="max-w-md mx-auto space-y-1">
                <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
                  <div
                    className="h-full bg-amber-400 transition-all duration-150"
                    style={{ width: `${pct ?? 25}%` }}
                  />
                </div>
                {pct !== null && cfProgress && (
                  <div className="text-[11px] text-slate-400 tabular-nums">
                    {cfProgress.current.toLocaleString()} / {cfProgress.total.toLocaleString()} (
                    {pct}%)
                  </div>
                )}
              </div>
            </div>
          ) : result ? (
            <>
              {/* Summary Bar */}
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <div className="flex items-center gap-2 flex-wrap text-xs">
                  <span className="px-2.5 py-1 rounded-full bg-amber-500/15 border border-amber-500/35 text-amber-200 font-semibold">
                    {result.matches.length} CurseForge Mod{result.matches.length === 1 ? '' : 's'}{' '}
                    Matched
                  </span>
                  {updatesCount > 0 && (
                    <span className="px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 font-semibold">
                      {updatesCount} Update{updatesCount === 1 ? '' : 's'} Available
                    </span>
                  )}
                  {result.matches.length > 0 && (
                    <span className="px-2.5 py-1 rounded-full bg-slate-800 border border-slate-700 text-slate-300 text-[11px]">
                      {directAllowedCount} Direct API · {optOutCount} Browser-Only
                    </span>
                  )}
                  {(result.filteredFalseMatches ?? 0) > 0 && (
                    <span
                      title="Skipped CurseForge Sim/Lot/Room Tray packs and weak multi-creator CC bundle partial collisions"
                      className="px-2.5 py-1 rounded-full bg-slate-800/80 border border-slate-700/80 text-slate-400 text-[11px]"
                    >
                      {result.filteredFalseMatches} Tray/Bundle False Match
                      {result.filteredFalseMatches === 1 ? '' : 'es'} Ignored
                    </span>
                  )}
                  <span className="text-[11px] text-slate-400">
                    Scanned {result.scannedFiles.toLocaleString()} files (
                    {result.unmatchedCount.toLocaleString()} non-CurseForge / LoversLab / wicked.cc
                    / Patreon)
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void runMatchScan()}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" />
                    Re-Scan
                  </button>
                  <button
                    type="button"
                    onClick={() => setHasKey(false)}
                    className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-slate-200 text-xs cursor-pointer"
                  >
                    Change Key
                  </button>
                </div>
              </div>

              {result.matches.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-800 p-10 text-center space-y-2 text-xs text-slate-400">
                  <p className="text-sm text-slate-200 font-medium">
                    No fingerprint matches found on CurseForge
                  </p>
                  <p className="max-w-lg mx-auto">
                    Your installed files may be from Patreon, LoversLab, wicked.cc, Tumblr, or older
                    builds whose hashes are no longer indexed on CurseForge. You can still track any
                    mod manually via <strong>Track Mod</strong> or the <strong>In-App Browser</strong>.
                  </p>
                </div>
              ) : (
                <>
                  {/* Filter & Selection Controls */}
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <input
                      type="text"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Filter matched CurseForge mods..."
                      className="flex-1 min-w-[200px] px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-100 focus:border-amber-400/50 focus:outline-none"
                    />
                    <div className="flex items-center gap-1.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedModIds(new Set(result.matches.map((m) => m.cfModId)))
                        }
                        className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                      >
                        Select All
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedModIds(
                            new Set(
                              result.matches
                                .filter((m) => m.alreadyTrackedModId === null)
                                .map((m) => m.cfModId)
                            )
                          )
                        }
                        className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                      >
                        New Only
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedModIds(new Set())}
                        className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-400 cursor-pointer"
                      >
                        Clear
                      </button>
                    </div>
                  </div>

                  {/* Match List */}
                  <div className="space-y-2">
                    {visibleMatches.map((m: CurseForgeMatchCandidate) => {
                      const checked = selectedModIds.has(m.cfModId);
                      return (
                        <div
                          key={m.cfModId}
                          onClick={() => toggleSelect(m.cfModId)}
                          className={`rounded-xl border p-3 flex items-start gap-3 cursor-pointer transition-colors ${
                            checked
                              ? 'border-amber-500/40 bg-amber-500/5'
                              : 'border-slate-800 bg-slate-950/50 hover:border-slate-700'
                          }`}
                        >
                          <div className="pt-0.5 text-slate-300 shrink-0">
                            {checked ? (
                              <CheckSquare className="w-4 h-4 text-amber-400" />
                            ) : (
                              <Square className="w-4 h-4 text-slate-500" />
                            )}
                          </div>

                          {m.logoUrl && (
                            <img
                              src={m.logoUrl}
                              alt={m.name}
                              className="w-10 h-10 rounded-lg object-cover bg-slate-950 border border-slate-800 shrink-0"
                            />
                          )}

                          <div className="flex-1 min-w-0 space-y-1 text-xs">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-semibold text-slate-100">{m.name}</span>
                              <span className="text-slate-400">by {m.author}</span>
                              {m.hasUpdate ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 text-[10px] font-semibold">
                                  <Sparkles className="w-2.5 h-2.5" /> Update Available
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-800 text-emerald-400 text-[10px]">
                                  <CheckCircle2 className="w-2.5 h-2.5" /> Up to Date
                                </span>
                              )}
                              {m.alreadyTrackedModId !== null && (
                                <span className="px-2 py-0.5 rounded-full bg-sky-500/15 text-sky-300 border border-sky-500/30 text-[10px]">
                                  Already Tracked
                                </span>
                              )}
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 text-[10px]">
                                {m.ownershipMode === 'manifest' ? (
                                  <>
                                    <FileStack className="w-2.5 h-2.5 text-sky-400" /> Manifest
                                  </>
                                ) : (
                                  <>
                                    <FolderGit2 className="w-2.5 h-2.5 text-emerald-400" /> Folder
                                  </>
                                )}
                              </span>
                              {m.directDownloadStatus === 'allowed' && (
                                <span
                                  title="Creator allows 1-click CurseForge API direct downloads"
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-[10px]"
                                >
                                  <Zap className="w-2.5 h-2.5" /> Direct API
                                </span>
                              )}
                              {m.directDownloadStatus === 'opt_out' && (
                                <span
                                  title="Creator disabled 3rd-party API downloads on CurseForge"
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-800 border border-amber-500/30 text-amber-300/90 text-[10px]"
                                >
                                  <ShieldAlert className="w-2.5 h-2.5" /> Browser Only
                                </span>
                              )}
                            </div>

                            <div className="flex items-center gap-3 text-[11px] text-slate-400 flex-wrap">
                              <span>
                                Folder:{' '}
                                <code className="text-slate-300">
                                  Mods/{m.installRelDir || '(root)'}
                                </code>
                              </span>
                              <span>
                                Matched files:{' '}
                                <strong className="text-slate-200">{m.matchedFiles.length}</strong>
                              </span>
                              <span>
                                Installed:{' '}
                                <strong className="text-slate-200">
                                  {m.installedVersion ?? 'unknown'}
                                </strong>
                              </span>
                              {m.hasUpdate && m.remoteVersion && (
                                <span>
                                  Latest:{' '}
                                  <strong className="text-emerald-300">{m.remoteVersion}</strong>
                                </span>
                              )}
                              {m.websiteUrl && onOpenExternalUrl && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onOpenExternalUrl(m.websiteUrl);
                                    onClose();
                                  }}
                                  className="inline-flex items-center gap-1 text-amber-300 hover:text-amber-200 cursor-pointer"
                                >
                                  <ExternalLink className="w-3 h-3" /> Open Page
                                </button>
                              )}
                            </div>

                            <div className="text-[10px] text-slate-500 truncate">
                              {m.matchedFiles.map((f) => f.fileName).join(', ')}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </>
          ) : null}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-800 bg-slate-950/60 flex items-center justify-between gap-4 shrink-0">
          <span className="text-xs text-slate-400">
            {selectedCandidates.length > 0
              ? `${selectedCandidates.length} mod(s) selected to track & sync`
              : 'Select matched mods to track in Plumbob Vault'}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs cursor-pointer"
            >
              Close
            </button>
            {result && result.matches.length > 0 && (
              <button
                type="button"
                disabled={selectedCandidates.length === 0 || applying}
                onClick={() => void handleApply()}
                className="px-4 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 font-semibold text-xs cursor-pointer"
              >
                {applying
                  ? 'Tracking...'
                  : `Track Selected Mods (${selectedCandidates.length})`}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
