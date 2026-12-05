import React, { useMemo, useState } from 'react';
import { FolderInput, X, AlertTriangle, Folder, FileCode2, PowerOff, FolderTree } from 'lucide-react';
import type { ModFileRecord, MoveFilesOptions } from '../../shared/types';
import {
  computeCommonFolderRelPath,
  computeSubfolderDepth,
  toPosixRelPath,
} from '../../shared/normalize';

interface MoveFilesModalProps {
  files: ModFileRecord[];
  existingFolders: string[];
  maxScriptDepth: number;
  maxPackageDepth: number;
  modalTitle?: string;
  initialTargetFolder?: string;
  initialPreserveSubfolders?: boolean;
  sourceBaseFolderRelPath?: string;
  trackedModId?: number | null;
  onMove: (
    fileIds: number[],
    targetFolderRelPath: string,
    options: MoveFilesOptions
  ) => Promise<void>;
  onClose: () => void;
}

export const MoveFilesModal: React.FC<MoveFilesModalProps> = ({
  files,
  existingFolders,
  maxScriptDepth,
  maxPackageDepth,
  modalTitle,
  initialTargetFolder,
  initialPreserveSubfolders,
  sourceBaseFolderRelPath,
  trackedModId,
  onMove,
  onClose,
}) => {
  const commonBase = useMemo(
    () =>
      toPosixRelPath(
        sourceBaseFolderRelPath ?? computeCommonFolderRelPath(files.map((f) => f.folderRelPath))
      ),
    [files, sourceBaseFolderRelPath]
  );
  const hasNestedSubfolders = useMemo(
    () => files.some((f) => toPosixRelPath(f.folderRelPath).toLowerCase() !== commonBase.toLowerCase()),
    [files, commonBase]
  );

  const [targetFolder, setTargetFolder] = useState<string>(initialTargetFolder ?? '');
  const [preserveSubfolders, setPreserveSubfolders] = useState<boolean>(
    initialPreserveSubfolders ?? hasNestedSubfolders
  );
  const [cleanEmpty, setCleanEmpty] = useState(true);
  const [moving, setMoving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cleanTarget = useMemo(() => toPosixRelPath(targetFolder.trim()), [targetFolder]);

  const plannedPreview = useMemo(() => {
    const baseLower = commonBase.toLowerCase();
    return files.map((f) => {
      let relUnderBase = f.fileName;
      if (preserveSubfolders) {
        if (baseLower && toPosixRelPath(f.relPath).toLowerCase().startsWith(`${baseLower}/`)) {
          relUnderBase = toPosixRelPath(f.relPath).slice(commonBase.length + 1);
        } else if (!baseLower) {
          relUnderBase = toPosixRelPath(f.relPath);
        }
      }
      const destRelPath = toPosixRelPath(
        cleanTarget ? `${cleanTarget}/${relUnderBase}` : relUnderBase
      );
      return {
        file: f,
        destRelPath,
        destDepth: computeSubfolderDepth(destRelPath),
      };
    });
  }, [files, cleanTarget, preserveSubfolders, commonBase]);

  const maxDestScriptDepth = useMemo(() => {
    let maxD = 0;
    for (const p of plannedPreview) {
      if (p.file.fileType === 'ts4script' && p.destDepth > maxD) maxD = p.destDepth;
    }
    return maxD;
  }, [plannedPreview]);

  const maxDestPackageDepth = useMemo(() => {
    let maxD = 0;
    for (const p of plannedPreview) {
      if (p.file.fileType === 'package' && p.destDepth > maxD) maxD = p.destDepth;
    }
    return maxD;
  }, [plannedPreview]);

  const targetDepth = cleanTarget ? cleanTarget.split('/').filter(Boolean).length : 0;

  const scriptFiles = useMemo(() => files.filter((f) => f.fileType === 'ts4script'), [files]);
  const disabledCount = useMemo(() => files.filter((f) => f.isDisabled).length, [files]);

  const scriptDepthRisk = scriptFiles.length > 0 && maxDestScriptDepth > maxScriptDepth;
  const packageDepthRisk =
    files.some((f) => f.fileType === 'package') && maxDestPackageDepth > maxPackageDepth;

  const sortedFolders = useMemo(
    () => [...existingFolders].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })),
    [existingFolders]
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMoving(true);
    try {
      await onMove(
        files.map((f) => f.id),
        cleanTarget,
        {
          cleanEmptySourceFolders: cleanEmpty,
          preserveSubfolders,
          sourceBaseFolderRelPath: preserveSubfolders ? commonBase : undefined,
          trackedModId: trackedModId ?? null,
        }
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setMoving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-lg rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <FolderInput className="w-4 h-4 text-sky-400" />
            <h2 className="text-sm font-semibold text-slate-100">
              {modalTitle ||
                `Move ${files.length.toLocaleString()} File${files.length === 1 ? '' : 's'} Inside Mods/`}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-md text-slate-400 hover:text-slate-100 hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {/* File Preview */}
          <div className="rounded-lg bg-slate-950/80 border border-slate-800 p-3 space-y-1.5">
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>Selected files</span>
              <div className="flex items-center gap-2">
                {scriptFiles.length > 0 && (
                  <span className="inline-flex items-center gap-1 text-sky-300">
                    <FileCode2 className="w-3 h-3" />
                    {scriptFiles.length} script{scriptFiles.length === 1 ? '' : 's'}
                  </span>
                )}
                {disabledCount > 0 && (
                  <span className="inline-flex items-center gap-1 text-violet-300">
                    <PowerOff className="w-3 h-3" />
                    {disabledCount} OFF (preserved)
                  </span>
                )}
              </div>
            </div>
            <div className="max-h-28 overflow-y-auto space-y-0.5 font-mono text-[11px] text-slate-300">
              {plannedPreview.slice(0, 20).map(({ file: f, destRelPath }) => (
                <div key={f.id} className="truncate" title={`${f.relPath} → ${destRelPath}`}>
                  <span className="text-slate-400">{f.relPath}</span>
                  {destRelPath.toLowerCase() !== f.relPath.toLowerCase() && (
                    <span className="text-sky-300"> → {destRelPath}</span>
                  )}
                </div>
              ))}
              {files.length > 20 && (
                <div className="text-slate-500 font-sans">
                  …and {(files.length - 20).toLocaleString()} more
                </div>
              )}
            </div>
          </div>

          {/* Existing Folder Picker */}
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-slate-300 block">
              Pick an Existing Subfolder
            </label>
            <select
              value={existingFolders.includes(cleanTarget) ? cleanTarget : '__custom__'}
              onChange={(e) => {
                if (e.target.value === '__root__') setTargetFolder('');
                else if (e.target.value !== '__custom__') setTargetFolder(e.target.value);
              }}
              className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-200 focus:outline-none focus:border-sky-500/50"
            >
              <option value="__root__">Mods/ (Root Folder — Depth 0)</option>
              {sortedFolders.map((dir) => {
                const depth = computeSubfolderDepth(`${dir}/x.package`);
                return (
                  <option key={dir} value={dir}>
                    Mods/{dir} (Depth {depth})
                  </option>
                );
              })}
              {cleanTarget && !existingFolders.includes(cleanTarget) && (
                <option value="__custom__">+ New Folder: Mods/{cleanTarget}</option>
              )}
            </select>
          </div>

          {/* Custom / New Subfolder Path */}
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-slate-300 block">
              Or Type a Subfolder Path (creates new folders automatically)
            </label>
            <div className="flex items-center rounded-lg bg-slate-950 border border-slate-800 focus-within:border-sky-500/50 overflow-hidden">
              <span className="px-2.5 py-2 bg-slate-900 border-r border-slate-800 text-[11px] font-mono text-slate-400 inline-flex items-center gap-1 shrink-0">
                <Folder className="w-3 h-3" />
                Mods/
              </span>
              <input
                type="text"
                value={targetFolder}
                onChange={(e) => setTargetFolder(e.target.value)}
                placeholder="e.g. CAS/Hair or SpinningPlumbobs (leave blank for root)"
                className="flex-1 px-3 py-2 bg-transparent text-xs font-mono text-slate-100 placeholder:text-slate-600 focus:outline-none"
              />
            </div>
            <p className="text-[11px] text-slate-500">
              Destination depth: <strong className="text-slate-300">{targetDepth}</strong> •
              Tracked mod manifests and <code>*OFF</code> disabled states stay automatically synced.
            </p>
          </div>

          {/* Live Depth Safety Warning */}
          {(scriptDepthRisk || packageDepthRisk) && (
            <div className="flex items-start gap-2 px-3 py-2.5 rounded-lg bg-amber-950/40 border border-amber-500/40 text-xs text-amber-200">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                {scriptDepthRisk && (
                  <p>
                    <strong>Script Mod Depth Warning:</strong> Moving {scriptFiles.length}{' '}
                    <code>.ts4script</code> file{scriptFiles.length === 1 ? '' : 's'} would reach
                    depth {maxDestScriptDepth}. The Sims 4 only loads script mods up to{' '}
                    <strong>depth {maxScriptDepth}</strong> (1 subfolder deep)!
                  </p>
                )}
                {packageDepthRisk && (
                  <p>
                    <strong>Package Depth Warning:</strong> Resulting depth {maxDestPackageDepth}{' '}
                    exceeds your <code>Resource.cfg</code> package limit ({maxPackageDepth}).
                  </p>
                )}
              </div>
            </div>
          )}

          <div className="space-y-2">
            {(hasNestedSubfolders || Boolean(initialPreserveSubfolders)) && (
              <label className="flex items-start gap-2 text-xs text-slate-200 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={preserveSubfolders}
                  onChange={(e) => setPreserveSubfolders(e.target.checked)}
                  className="accent-sky-400 mt-0.5"
                />
                <span>
                  <span className="inline-flex items-center gap-1 font-medium text-sky-200">
                    <FolderTree className="w-3.5 h-3.5" />
                    Preserve nested subfolder structure
                  </span>
                  <span className="block text-[11px] text-slate-400">
                    Keeps nested subfolders under{' '}
                    <code>Mods/{commonBase || '(root)'}</code> intact instead of flattening all
                    files into one folder.
                  </span>
                </span>
              </label>
            )}

            <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={cleanEmpty}
                onChange={(e) => setCleanEmpty(e.target.checked)}
                className="accent-sky-400"
              />
              <span>Automatically remove now-empty source folders</span>
            </label>
          </div>

          {error && (
            <div className="px-3 py-2 rounded-lg bg-rose-950/60 border border-rose-500/40 text-xs text-rose-200">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-medium cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={moving}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 font-semibold text-xs cursor-pointer"
            >
              <FolderInput className="w-3.5 h-3.5" />
              {moving ? 'Moving...' : `Move to Mods/${cleanTarget}`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
