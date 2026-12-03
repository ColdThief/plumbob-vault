import React, { useEffect, useState } from 'react';
import {
  X,
  Download,
  ExternalLink,
  CheckCircle2,
  ShieldCheck,
  FolderOpen,
  Play,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  SkipForward,
  Sparkles,
} from 'lucide-react';
import type {
  AppBuildFlavor,
  AppReleaseAsset,
  AppUpdateCheckResult,
  AppUpdateDownloadProgress,
} from '../../shared/types';

interface AppUpdateModalProps {
  update: AppUpdateCheckResult;
  onSkipVersion: (version: string) => Promise<void>;
  onClose: () => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function flavorLabel(flavor: AppBuildFlavor): string {
  switch (flavor) {
    case 'win-installer':
      return 'Windows Installer';
    case 'win-portable':
      return 'Windows Portable';
    case 'mac-arm64':
      return 'macOS (Apple Silicon)';
    case 'mac-x64':
      return 'macOS (Intel)';
    default:
      return 'Development Build';
  }
}

function formatReleaseDate(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

const INLINE_MD_TOKEN_RE = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\))/g;

function renderInlineMarkdown(text: string, keyPrefix: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  let tokenIdx = 0;
  INLINE_MD_TOKEN_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = INLINE_MD_TOKEN_RE.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    const key = `${keyPrefix}-t${tokenIdx++}`;
    if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code
          key={key}
          className="px-1 py-0.5 rounded bg-slate-800/90 border border-slate-700/70 text-emerald-200 font-mono text-[10px]"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(
        <strong key={key} className="font-semibold text-slate-100">
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith('[')) {
      const linkMatch = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/.exec(token);
      if (linkMatch) {
        const [, label, href] = linkMatch;
        parts.push(
          <button
            key={key}
            type="button"
            onClick={() => void window.api.openExternalUrl(href)}
            className="text-sky-400 hover:text-sky-300 underline underline-offset-2 cursor-pointer"
          >
            {label}
          </button>
        );
      } else {
        parts.push(token);
      }
    } else {
      parts.push(token);
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

function renderReleaseNotesMarkdown(rawNotes: string): React.ReactNode {
  const lines = rawNotes.replace(/\r\n/g, '\n').split('\n');
  const nodes: React.ReactNode[] = [];

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      nodes.push(<hr key={`hr-${i}`} className="border-slate-800 my-1.5" />);
      continue;
    }

    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1].length;
      nodes.push(
        <div
          key={`h-${i}`}
          className={`font-semibold ${
            level <= 2
              ? 'text-xs text-slate-100 pt-1.5 first:pt-0'
              : 'text-[11px] text-emerald-300 pt-1.5 first:pt-0'
          }`}
        >
          {renderInlineMarkdown(headingMatch[2], `h-${i}`)}
        </div>
      );
      continue;
    }

    const bulletMatch = /^(\s*)[-*+]\s+(.+)$/.exec(rawLine);
    if (bulletMatch) {
      const indentSpaces = bulletMatch[1].replace(/\t/g, '  ').length;
      const depth = Math.min(2, Math.floor(indentSpaces / 2));
      const indentClass = depth === 0 ? '' : depth === 1 ? 'pl-4' : 'pl-8';
      nodes.push(
        <div
          key={`b-${i}`}
          className={`flex items-start gap-2 text-[11px] leading-relaxed text-slate-300 ${indentClass}`}
        >
          <span
            className={`mt-1.5 shrink-0 rounded-full ${
              depth === 0 ? 'w-1.5 h-1.5 bg-emerald-400/80' : 'w-1 h-1 bg-slate-500'
            }`}
          />
          <span className="min-w-0 flex-1">{renderInlineMarkdown(bulletMatch[2], `b-${i}`)}</span>
        </div>
      );
      continue;
    }

    nodes.push(
      <p key={`p-${i}`} className="text-[11px] leading-relaxed text-slate-300">
        {renderInlineMarkdown(trimmed, `p-${i}`)}
      </p>
    );
  }

  return nodes;
}

export const AppUpdateModal: React.FC<AppUpdateModalProps> = ({
  update,
  onSkipVersion,
  onClose,
}) => {
  const [selectedAsset, setSelectedAsset] = useState<AppReleaseAsset | null>(
    update.recommendedAsset ?? update.allAssets[0] ?? null
  );
  const [showAllAssets, setShowAllAssets] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [progress, setProgress] = useState<AppUpdateDownloadProgress | null>(null);
  const [downloadedPath, setDownloadedPath] = useState<string | null>(null);
  const [sha256Verified, setSha256Verified] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [launching, setLaunching] = useState(false);

  useEffect(() => {
    const unsub = window.api.onAppUpdateProgress((evt) => {
      setProgress(evt);
    });
    return unsub;
  }, []);

  const handleDownload = async (asset: AppReleaseAsset) => {
    setSelectedAsset(asset);
    setDownloading(true);
    setErrorMsg(null);
    setDownloadedPath(null);
    setSha256Verified(false);
    setProgress({
      state: 'downloading',
      fileName: asset.name,
      receivedBytes: 0,
      totalBytes: asset.size,
    });
    try {
      const res = await window.api.downloadAppUpdate(asset);
      setDownloadedPath(res.savedPath);
      setSha256Verified(res.sha256Verified);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setDownloading(false);
    }
  };

  const handleInstall = async (quitApp: boolean) => {
    if (!downloadedPath) return;
    setLaunching(true);
    setErrorMsg(null);
    try {
      const res = await window.api.installAppUpdate({ savedPath: downloadedPath, quitApp });
      if (!res.ok) {
        setErrorMsg(res.error || 'Could not launch the downloaded installer.');
        setLaunching(false);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setLaunching(false);
    }
  };

  const pct =
    progress && progress.totalBytes > 0
      ? Math.min(100, Math.round((progress.receivedBytes / progress.totalBytes) * 100))
      : null;

  const isSelectedSetupExe = Boolean(
    selectedAsset &&
      selectedAsset.name.toLowerCase().endsWith('.exe') &&
      !selectedAsset.name.toLowerCase().includes('portable')
  );
  const isSelectedMacDmg = Boolean(
    selectedAsset && selectedAsset.name.toLowerCase().endsWith('.dmg')
  );
  const publishedLabel = formatReleaseDate(update.publishedAt);

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-6">
      <div className="w-full max-w-xl max-h-[88vh] rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <img
              src="./icon.png"
              alt="Plumbob Vault"
              className="w-10 h-10 rounded-xl shrink-0"
              draggable={false}
            />
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-sm font-bold text-slate-100">
                  Plumbob Vault Update Available
                </h2>
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-[10px] font-semibold">
                  <Sparkles className="w-3 h-3" />
                  v{update.latestVersion}
                </span>
              </div>
              <div className="text-[11px] text-slate-400 flex items-center gap-2 flex-wrap mt-0.5">
                <span>
                  Installed: <strong className="text-slate-300">v{update.currentVersion}</strong>
                </span>
                <span>•</span>
                <span>{flavorLabel(update.buildFlavor)}</span>
                {publishedLabel && (
                  <>
                    <span>•</span>
                    <span>Released {publishedLabel}</span>
                  </>
                )}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
          {/* Release Notes */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold tracking-wide text-slate-300">
                What&apos;s New in {update.releaseName || `Plumbob Vault v${update.latestVersion}`}
              </span>
              {update.releaseUrl && (
                <button
                  type="button"
                  onClick={() => void window.api.openExternalUrl(update.releaseUrl!)}
                  className="inline-flex items-center gap-1 text-[11px] text-emerald-400 hover:text-emerald-300 cursor-pointer"
                >
                  Open on Gitea
                  <ExternalLink className="w-3 h-3" />
                </button>
              )}
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5 max-h-56 overflow-y-auto space-y-1.5 font-sans">
              {update.releaseNotes?.trim() ? (
                renderReleaseNotesMarkdown(update.releaseNotes)
              ) : (
                <p className="text-[11px] text-slate-400">
                  No release notes provided for this version.
                </p>
              )}
            </div>
          </div>

          {/* Primary Matched Download Card */}
          {selectedAsset ? (
            <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-3.5 space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-slate-200 font-semibold truncate">{selectedAsset.name}</div>
                  <div className="text-[11px] text-slate-400 flex items-center gap-2 flex-wrap mt-0.5">
                    <span>{formatBytes(selectedAsset.size)}</span>
                    {selectedAsset.sha256 && (
                      <span className="inline-flex items-center gap-1 text-emerald-400/90">
                        <ShieldCheck className="w-3 h-3" />
                        SHA-256 checksum available
                      </span>
                    )}
                  </div>
                </div>

                {!downloadedPath && (
                  <button
                    type="button"
                    disabled={downloading}
                    onClick={() => void handleDownload(selectedAsset)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-semibold text-xs cursor-pointer shrink-0"
                  >
                    <Download className="w-3.5 h-3.5" />
                    {downloading ? 'Downloading...' : 'Download Update'}
                  </button>
                )}
              </div>

              {/* Download Progress Bar */}
              {downloading && progress && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] text-slate-300 tabular-nums">
                    <span>
                      {progress.state === 'verifying'
                        ? 'Verifying SHA-256 checksum...'
                        : `Downloading ${formatBytes(progress.receivedBytes)} / ${formatBytes(progress.totalBytes)}`}
                    </span>
                    {pct !== null && <span className="font-semibold text-emerald-400">{pct}%</span>}
                  </div>
                  <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
                    <div
                      className="h-full bg-emerald-500 transition-all duration-150"
                      style={{ width: `${pct ?? 35}%` }}
                    />
                  </div>
                </div>
              )}

              {/* Ready to Install State */}
              {downloadedPath && (
                <div className="rounded-lg border border-emerald-500/35 bg-emerald-950/25 p-3 space-y-2.5">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-1.5 text-emerald-300 font-semibold text-[11px]">
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      Download Complete
                    </div>
                    {sha256Verified && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-[10px] font-semibold">
                        <ShieldCheck className="w-3 h-3" />
                        SHA-256 Verified
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-slate-400 break-all">{downloadedPath}</div>
                  <div className="flex items-center gap-2 flex-wrap">
                    {isSelectedSetupExe ? (
                      <button
                        type="button"
                        disabled={launching}
                        onClick={() => void handleInstall(true)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-semibold text-xs cursor-pointer"
                      >
                        <Play className="w-3.5 h-3.5" />
                        {launching ? 'Launching Installer...' : 'Run Installer & Quit'}
                      </button>
                    ) : isSelectedMacDmg ? (
                      <button
                        type="button"
                        disabled={launching}
                        onClick={() => void handleInstall(false)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-semibold text-xs cursor-pointer"
                      >
                        <Play className="w-3.5 h-3.5" />
                        Open DMG Installer
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={launching}
                        onClick={() => void handleInstall(false)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-semibold text-xs cursor-pointer"
                      >
                        <Play className="w-3.5 h-3.5" />
                        Launch Downloaded File
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => void window.api.revealAppUpdateFile(downloadedPath)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs cursor-pointer"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      Show in Downloads
                    </button>
                  </div>
                </div>
              )}

              {errorMsg && (
                <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-[11px] text-rose-200 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
                  <span>{errorMsg}</span>
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-xl border border-amber-500/35 bg-amber-950/20 p-3.5 text-[11px] text-amber-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
              <span>
                No direct installer file for your platform was attached to this release yet. You
                can open the release page on Gitea to inspect available files.
              </span>
            </div>
          )}

          {/* Other Downloads in This Release */}
          {update.allAssets.length > 1 && (
            <div className="rounded-xl border border-slate-800 bg-slate-950/50 overflow-hidden">
              <button
                type="button"
                onClick={() => setShowAllAssets((v) => !v)}
                className="w-full px-3.5 py-2.5 flex items-center justify-between text-[11px] font-medium text-slate-300 hover:bg-slate-800/40 cursor-pointer"
              >
                <span>All Downloads for v{update.latestVersion} ({update.allAssets.length})</span>
                {showAllAssets ? (
                  <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                )}
              </button>
              {showAllAssets && (
                <div className="border-t border-slate-800 divide-y divide-slate-800/70">
                  {update.allAssets.map((asset) => {
                    const isRec = update.recommendedAsset?.name === asset.name;
                    return (
                      <div
                        key={asset.name}
                        className="px-3.5 py-2 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-slate-200 truncate">{asset.name}</span>
                            {isRec && (
                              <span className="px-1.5 py-0.2 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-[9px] font-semibold">
                                Recommended
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] text-slate-500">
                            {formatBytes(asset.size)}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={downloading}
                          onClick={() => void handleDownload(asset)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 disabled:opacity-50 border border-slate-700 text-slate-200 text-[11px] cursor-pointer shrink-0"
                        >
                          <Download className="w-3 h-3" />
                          Download
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-slate-800 bg-slate-950/60 flex items-center justify-between gap-2 shrink-0">
          {update.latestVersion ? (
            <button
              type="button"
              onClick={async () => {
                await onSkipVersion(update.latestVersion!);
                onClose();
              }}
              className="inline-flex items-center gap-1.5 text-[11px] text-slate-400 hover:text-slate-200 cursor-pointer"
            >
              <SkipForward className="w-3.5 h-3.5" />
              Skip v{update.latestVersion}
            </button>
          ) : (
            <span />
          )}

          <div className="flex items-center gap-2">
            {update.releaseUrl && (
              <button
                type="button"
                onClick={() => void window.api.openExternalUrl(update.releaseUrl!)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                Release Page
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
