import React, { useEffect, useState } from 'react';
import {
  X,
  Sparkles,
  FolderPlus,
  FolderCheck,
  FileCode2,
  Package,
  AlertTriangle,
  CheckCircle2,
  Loader2,
} from 'lucide-react';
import type { AutoOrganizePlan, AutoOrganizeResult } from '../../shared/types';

interface AutoOrganizeModalProps {
  scopeFolderRelPath?: string;
  onClose: () => void;
  onApplied: (result: AutoOrganizeResult) => Promise<void>;
}

interface GroupDraft {
  selected: boolean;
  targetFolder: string;
}

export const AutoOrganizeModal: React.FC<AutoOrganizeModalProps> = ({
  scopeFolderRelPath = '',
  onClose,
  onApplied,
}) => {
  const [loading, setLoading] = useState(true);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [plan, setPlan] = useState<AutoOrganizePlan | null>(null);
  const [drafts, setDrafts] = useState<Record<string, GroupDraft>>({});

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    window.api
      .planAutoOrganizeByAuthor(scopeFolderRelPath)
      .then((res) => {
        if (cancelled) return;
        setPlan(res);
        const init: Record<string, GroupDraft> = {};
        for (const g of res.groups) {
          init[g.authorKey] = {
            selected: g.defaultSelected,
            targetFolder: g.proposedFolder,
          };
        }
        setDrafts(init);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [scopeFolderRelPath]);

  const selectedGroups = (plan?.groups ?? []).filter((g) => drafts[g.authorKey]?.selected);
  const selectedFileCount = selectedGroups.reduce((acc, g) => acc + g.fileIds.length, 0);

  const setGroupDraft = (authorKey: string, patch: Partial<GroupDraft>) => {
    setDrafts((prev) => ({
      ...prev,
      [authorKey]: { ...prev[authorKey], ...patch },
    }));
  };

  const handleApply = async () => {
    if (!plan || selectedGroups.length === 0) return;
    setApplying(true);
    setError(null);
    try {
      const selections = selectedGroups.map((g) => ({
        authorKey: g.authorKey,
        targetFolder: drafts[g.authorKey]?.targetFolder?.trim() || g.proposedFolder,
        fileIds: g.fileIds,
      }));
      const res = await window.api.applyAutoOrganizeByAuthor({
        selections,
        cleanEmptySourceFolders: true,
      });
      await onApplied(res);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setApplying(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-6">
      <div className="w-full max-w-3xl max-h-[88vh] rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl flex flex-col overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-100 flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-violet-400" />
              Auto-Organize Loose Files by Author
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Scope:{' '}
              <code className="text-slate-200">
                Mods/{scopeFolderRelPath ? `${scopeFolderRelPath}/` : '(Root)'}
              </code>{' '}
              — Preview every move before creating any folder. Preserves{' '}
              <code className="text-violet-300">*OFF</code> states and{' '}
              <code className="text-sky-300">.ts4script</code> depth-1 safety.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-slate-200 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {loading ? (
            <div className="py-12 flex items-center justify-center gap-2 text-xs text-slate-400">
              <Loader2 className="w-4 h-4 animate-spin text-violet-400" />
              Scanning loose files and matching existing author folders...
            </div>
          ) : error ? (
            <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-4 text-xs text-rose-200">
              {error}
            </div>
          ) : !plan || plan.groups.length === 0 ? (
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-8 text-center space-y-2">
              <CheckCircle2 className="w-8 h-8 text-emerald-400 mx-auto" />
              <div className="text-sm font-semibold text-slate-200">
                Nothing to organize in Mods/{scopeFolderRelPath || '(Root)'}
              </div>
              <p className="text-xs text-slate-400 max-w-md mx-auto">
                {plan && plan.skippedNoAuthorCount > 0
                  ? `${plan.skippedNoAuthorCount} loose file(s) don't have a linked Tracked Mod Author yet. Link them first (with Author metadata) to organize automatically.`
                  : 'All tracked files in this folder are already neatly organized.'}
              </p>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2 text-xs text-slate-400 flex-wrap">
                <div>
                  Found <strong className="text-slate-100">{plan.groups.length}</strong> author
                  group(s) covering{' '}
                  <strong className="text-slate-100">{plan.totalCandidateFiles}</strong> file(s)
                  {plan.skippedNoAuthorCount > 0
                    ? ` • ${plan.skippedNoAuthorCount} file(s) without Author metadata left untouched`
                    : ''}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const next: Record<string, GroupDraft> = {};
                      for (const g of plan.groups) {
                        next[g.authorKey] = {
                          ...(drafts[g.authorKey] ?? { targetFolder: g.proposedFolder }),
                          selected: true,
                        };
                      }
                      setDrafts(next);
                    }}
                    className="text-[11px] text-violet-300 hover:underline cursor-pointer"
                  >
                    Select All
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const next: Record<string, GroupDraft> = {};
                      for (const g of plan.groups) {
                        next[g.authorKey] = {
                          ...(drafts[g.authorKey] ?? { targetFolder: g.proposedFolder }),
                          selected: !g.isNewFolder,
                        };
                      }
                      setDrafts(next);
                    }}
                    className="text-[11px] text-slate-400 hover:underline cursor-pointer"
                  >
                    Existing Folders Only
                  </button>
                </div>
              </div>

              <div className="space-y-2.5">
                {plan.groups.map((g) => {
                  const draft = drafts[g.authorKey] ?? {
                    selected: g.defaultSelected,
                    targetFolder: g.proposedFolder,
                  };
                  const normalizedTarget = draft.targetFolder.trim();
                  const isCurrentlyExisting = plan.existingTopFolders.some(
                    (f) => f.toLowerCase() === normalizedTarget.toLowerCase()
                  );
                  const willCreateNew = Boolean(normalizedTarget) && !isCurrentlyExisting;
                  const scriptDepthWarning = g.hasScripts && normalizedTarget.includes('/');

                  return (
                    <div
                      key={g.authorKey}
                      className={`rounded-xl border p-3.5 space-y-2.5 transition-colors ${
                        draft.selected
                          ? 'border-violet-500/40 bg-slate-950/75'
                          : 'border-slate-800 bg-slate-950/35 opacity-80'
                      }`}
                    >
                      <div className="flex items-start gap-3">
                        <input
                          type="checkbox"
                          checked={draft.selected}
                          onChange={(e) =>
                            setGroupDraft(g.authorKey, { selected: e.target.checked })
                          }
                          className="mt-1 accent-violet-500 cursor-pointer"
                        />
                        <div className="flex-1 min-w-0 space-y-2">
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-xs font-semibold text-slate-100">
                                {g.authorName}
                              </span>
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
                                {g.files.length} file{g.files.length === 1 ? '' : 's'}
                              </span>
                              {willCreateNew ? (
                                <span className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/35 text-amber-300 font-semibold">
                                  <FolderPlus className="w-3 h-3" />
                                  New Folder (opt-in)
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 font-semibold">
                                  <FolderCheck className="w-3 h-3" />
                                  Existing Folder
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-[11px] text-slate-400">Move to Mods/</span>
                            <input
                              type="text"
                              value={draft.targetFolder}
                              onChange={(e) =>
                                setGroupDraft(g.authorKey, { targetFolder: e.target.value })
                              }
                              className="flex-1 min-w-[180px] px-2.5 py-1 rounded-md bg-slate-900 border border-slate-700 focus:border-violet-500 focus:outline-none text-xs text-slate-100 font-mono"
                            />
                            {plan.existingTopFolders.length > 0 && (
                              <select
                                value={
                                  isCurrentlyExisting
                                    ? plan.existingTopFolders.find(
                                        (f) => f.toLowerCase() === normalizedTarget.toLowerCase()
                                      ) ?? ''
                                    : ''
                                }
                                onChange={(e) => {
                                  if (e.target.value) {
                                    setGroupDraft(g.authorKey, {
                                      targetFolder: e.target.value,
                                      selected: true,
                                    });
                                  }
                                }}
                                className="px-2 py-1 rounded-md bg-slate-900 border border-slate-700 text-xs text-slate-300 max-w-[180px]"
                              >
                                <option value="">Pick existing folder...</option>
                                {plan.existingTopFolders.map((f) => (
                                  <option key={f} value={f}>
                                    Mods/{f}/
                                  </option>
                                ))}
                              </select>
                            )}
                          </div>

                          {scriptDepthWarning && (
                            <div className="flex items-center gap-1.5 text-[11px] text-amber-300">
                              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                              Contains .ts4script file(s): keep destination to a single top-level
                              folder (no nested slashes) so Sims 4 can load it.
                            </div>
                          )}

                          <div className="space-y-0.5 max-h-28 overflow-y-auto">
                            {g.files.map((f) => (
                              <div
                                key={f.id}
                                className="flex items-center gap-1.5 text-[11px] text-slate-400 font-mono"
                              >
                                {f.fileType === 'ts4script' ? (
                                  <FileCode2 className="w-3 h-3 text-sky-400 shrink-0" />
                                ) : (
                                  <Package className="w-3 h-3 text-slate-500 shrink-0" />
                                )}
                                <span className="truncate">{f.fileName}</span>
                                {f.isDisabled && (
                                  <span className="text-[9px] px-1 rounded bg-violet-500/20 text-violet-300">
                                    OFF
                                  </span>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-slate-800 bg-slate-950/60 flex items-center justify-between gap-3">
          <div className="text-xs text-slate-400">
            {selectedGroups.length > 0
              ? `Ready to move ${selectedFileCount} file(s) across ${selectedGroups.length} author folder(s).`
              : 'Select at least one author group to move.'}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={applying || selectedGroups.length === 0}
              onClick={() => void handleApply()}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-violet-500 hover:bg-violet-400 disabled:opacity-40 text-slate-950 font-semibold text-xs cursor-pointer"
            >
              {applying && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {applying ? 'Organizing...' : `Move ${selectedFileCount} File(s)`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
