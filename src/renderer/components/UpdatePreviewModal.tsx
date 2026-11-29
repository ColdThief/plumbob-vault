import React, { useMemo, useState } from 'react';
import {
  X,
  ShieldCheck,
  PowerOff,
  Power,
  AlertTriangle,
  PlusCircle,
  RefreshCw,
  Trash2,
  FolderTree,
  Sparkles,
  Info,
  CheckCircle2,
  ExternalLink,
  ShieldAlert,
} from 'lucide-react';
import type {
  ApplyUpdateInput,
  BrowserPageMetadata,
  ModFileRecord,
  OwnershipMode,
  SourceSite,
  TrackedModRecord,
  UpdateDiffItem,
  UpdatePreview,
} from '../../shared/types';
import {
  checkRequirementInstalled,
  computeSubfolderDepth,
  detectSourceSite,
  doesPageMetaMatchArchive,
  findMatchingExistingAuthorFolder,
  parseArchiveNaming,
  setOffSuffix,
  toPosixRelPath,
} from '../../shared/normalize';

type FolderPlacementMode =
  | 'dedicated'
  | 'existing_shared'
  | 'existing_subfolder'
  | 'custom';

interface UpdatePreviewModalProps {
  preview: UpdatePreview;
  defaultSourceUrl?: string;
  downloadOriginUrl?: string;
  overrideDetectedVersion?: string | null;
  pageMeta?: BrowserPageMetadata | null;
  existingFolders?: string[];
  installedTrackedMods?: TrackedModRecord[];
  installedFiles?: ModFileRecord[];
  onSwitchToNewInstall?: () => Promise<void>;
  onOpenRequirementUrl?: (url: string) => void;
  onApply: (input: ApplyUpdateInput) => Promise<void>;
  onCancel: () => void;
}

const MATCH_REASON_LABELS: Record<string, string> = {
  exact_path: 'Matched exact path',
  canonical_name: 'Matched normalized filename',
  dbpf_fingerprint: 'Matched internal DBPF IDs',
  mod_disabled: 'Parent mod is disabled',
  user_override: 'Manual override',
};

function isUsableMirrorUrl(url: string | undefined): boolean {
  if (!url || !/^https?:\/\//i.test(url)) return false;
  // Avoid saving temporary signed CDN URLs with long token query strings
  if (/[?&](Signature|X-Amz-Signature|token|expires|Policy)=/i.test(url)) return false;
  return true;
}

function sanitizeSubfolderLeaf(raw: string): string {
  return raw
    .replace(/[<>:"/\\|?*]+/g, '_')
    .replace(/^\/+|\/+$/g, '')
    .trim();
}

export const UpdatePreviewModal: React.FC<UpdatePreviewModalProps> = ({
  preview,
  defaultSourceUrl = '',
  downloadOriginUrl = '',
  overrideDetectedVersion = null,
  pageMeta = null,
  existingFolders = [],
  installedTrackedMods = [],
  installedFiles = [],
  onSwitchToNewInstall,
  onOpenRequirementUrl,
  onApply,
  onCancel,
}) => {
  const isNewInstall = preview.trackedModId === null;
  const [switchingToNew, setSwitchingToNew] = useState(false);

  // Analyze archive filename & verify whether open browser page metadata actually matches it
  const initialContext = useMemo(() => {
    const archiveNaming = parseArchiveNaming(preview.archiveFileName);
    const metaCheck =
      isNewInstall && pageMeta
        ? doesPageMetaMatchArchive({
            archiveFileName: preview.archiveFileName,
            pageTitle: pageMeta.title,
            pageAuthor: pageMeta.author,
            pageUrl: defaultSourceUrl || pageMeta.url,
            downloadUrl: downloadOriginUrl,
          })
        : { matches: true, reason: 'not_applicable' };

    const pageMetaSkipped = isNewInstall && Boolean(pageMeta) && !metaCheck.matches;
    const usePageMeta = isNewInstall && Boolean(pageMeta) && metaCheck.matches;

    const initialModName = usePageMeta && pageMeta?.title ? pageMeta.title : preview.modName;
    const initialAuthor =
      usePageMeta && pageMeta?.author
        ? pageMeta.author
        : archiveNaming.bracketAuthor || preview.author;
    const initialVersion = usePageMeta
      ? overrideDetectedVersion ?? preview.detectedVersion ?? pageMeta?.version ?? ''
      : overrideDetectedVersion ??
        preview.detectedVersion ??
        (!isNewInstall ? pageMeta?.version ?? '' : '');
    const initialSourceUrl = pageMetaSkipped
      ? isUsableMirrorUrl(downloadOriginUrl)
        ? downloadOriginUrl
        : ''
      : defaultSourceUrl;

    // Check if an existing folder in Mods/ matches the creator/author (e.g. "Noir" for "Noir and Dark Sims 4")
    const matchedAuthorFolder = isNewInstall
      ? findMatchingExistingAuthorFolder(initialAuthor, existingFolders)
      : null;

    let initialPlacement: FolderPlacementMode = 'dedicated';
    let initialParentFolder = existingFolders[0] ?? '';
    const defaultChildName = sanitizeSubfolderLeaf(archiveNaming.cleanTitle) || preview.targetRelDir;
    let initialChildSubfolder = defaultChildName;
    let initialTargetDir = preview.targetRelDir;

    if (isNewInstall && matchedAuthorFolder) {
      initialParentFolder = matchedAuthorFolder;
      if (preview.items.length > 1) {
        // Multi-file CC set by an existing author -> neatly group inside Author/SetName/
        initialPlacement = 'existing_subfolder';
        initialTargetDir = toPosixRelPath(`${matchedAuthorFolder}/${defaultChildName}`);
      } else {
        // Single file by an existing author -> place safely into Author/ in shared manifest mode
        initialPlacement = 'existing_shared';
        initialTargetDir = matchedAuthorFolder;
      }
    }

    return {
      archiveNaming,
      pageMetaSkipped,
      initialModName,
      initialAuthor,
      initialVersion,
      initialSourceUrl,
      matchedAuthorFolder,
      initialPlacement,
      initialParentFolder,
      initialChildSubfolder,
      initialTargetDir,
    };
  }, [
    preview,
    isNewInstall,
    pageMeta,
    defaultSourceUrl,
    downloadOriginUrl,
    overrideDetectedVersion,
    existingFolders,
  ]);

  const [usingOpenPageMeta, setUsingOpenPageMeta] = useState(!initialContext.pageMetaSkipped);
  const [modName, setModName] = useState(initialContext.initialModName);
  const [author, setAuthor] = useState(initialContext.initialAuthor);
  const [version, setVersion] = useState(initialContext.initialVersion);
  const [sourceUrl, setSourceUrl] = useState(initialContext.initialSourceUrl);

  // Folder placement state
  const [placementMode, setPlacementMode] = useState<FolderPlacementMode>(
    initialContext.initialPlacement
  );
  const [dedicatedDir, setDedicatedDir] = useState(preview.targetRelDir);
  const [existingSelectedDir, setExistingSelectedDir] = useState(
    initialContext.matchedAuthorFolder ?? existingFolders[0] ?? ''
  );
  const [parentSelectedDir, setParentSelectedDir] = useState(initialContext.initialParentFolder);
  const [childSubfolder, setChildSubfolder] = useState(initialContext.initialChildSubfolder);
  const [customDir, setCustomDir] = useState(initialContext.initialTargetDir);
  const [updateTargetDir, setUpdateTargetDir] = useState(preview.targetRelDir);

  // User per-file overrides for disabled state and inclusion
  const [disabledOverrides, setDisabledOverrides] = useState<Record<string, boolean>>({});
  const [excludedIds, setExcludedIds] = useState<Set<string>>(() => new Set());
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const existingFolderSet = useMemo(
    () => new Set(existingFolders.map((f) => toPosixRelPath(f).toLowerCase())),
    [existingFolders]
  );

  // Compute the live targetRelDir and safe ownershipMode from the chosen placement mode
  const { targetRelDir, effectiveOwnershipMode, folderExistsNote } = useMemo(() => {
    if (!isNewInstall) {
      return {
        targetRelDir: toPosixRelPath(updateTargetDir),
        effectiveOwnershipMode: preview.ownershipMode,
        folderExistsNote: null as string | null,
      };
    }

    if (placementMode === 'existing_shared') {
      return {
        targetRelDir: toPosixRelPath(existingSelectedDir),
        effectiveOwnershipMode: 'manifest' as OwnershipMode,
        folderExistsNote:
          'Manifest-only mode: only tracks files from this download — existing mods in this folder stay untouched.',
      };
    }

    if (placementMode === 'existing_subfolder') {
      const parent = toPosixRelPath(parentSelectedDir);
      const child = toPosixRelPath(childSubfolder);
      const combined = toPosixRelPath([parent, child].filter(Boolean).join('/'));
      const alreadyExists = combined !== '' && existingFolderSet.has(combined.toLowerCase());
      return {
        targetRelDir: combined,
        effectiveOwnershipMode: (alreadyExists ? 'manifest' : 'folder') as OwnershipMode,
        folderExistsNote: alreadyExists
          ? 'That nested subfolder already exists — using safe manifest-only mode so existing files are preserved.'
          : null,
      };
    }

    if (placementMode === 'custom') {
      const clean = toPosixRelPath(customDir);
      const alreadyExists = clean === '' || existingFolderSet.has(clean.toLowerCase());
      return {
        targetRelDir: clean,
        effectiveOwnershipMode: (alreadyExists ? 'manifest' : 'folder') as OwnershipMode,
        folderExistsNote: alreadyExists
          ? 'Matches an existing folder — using safe manifest-only mode so existing files stay untouched.'
          : 'New custom subfolder — dedicated ownership.',
      };
    }

    // 'dedicated'
    const clean = toPosixRelPath(dedicatedDir);
    const alreadyExists = clean === '' || existingFolderSet.has(clean.toLowerCase());
    return {
      targetRelDir: clean,
      effectiveOwnershipMode: (alreadyExists ? 'manifest' : 'folder') as OwnershipMode,
      folderExistsNote: alreadyExists
        ? 'That folder already exists in Mods/ — using safe manifest-only mode so sibling files stay untouched.'
        : null,
    };
  }, [
    isNewInstall,
    updateTargetDir,
    preview.ownershipMode,
    placementMode,
    existingSelectedDir,
    parentSelectedDir,
    childSubfolder,
    customDir,
    dedicatedDir,
    existingFolderSet,
  ]);

  const handleToggleMetadataSource = () => {
    if (!pageMeta) return;
    if (usingOpenPageMeta) {
      // Switch to archive-derived metadata
      setUsingOpenPageMeta(false);
      setModName(initialContext.archiveNaming.cleanTitle);
      setAuthor(initialContext.archiveNaming.bracketAuthor || preview.author);
      setVersion(preview.detectedVersion ?? '');
      setSourceUrl(isUsableMirrorUrl(downloadOriginUrl) ? downloadOriginUrl : '');
    } else {
      // Switch to open browser page metadata
      setUsingOpenPageMeta(true);
      setModName(pageMeta.title || preview.modName);
      setAuthor(pageMeta.author || preview.author);
      setVersion(preview.detectedVersion ?? pageMeta.version ?? '');
      setSourceUrl(defaultSourceUrl);
    }
  };

  const handlePlacementModeChange = (nextMode: FolderPlacementMode) => {
    setPlacementMode(nextMode);
    if (nextMode === 'custom') {
      setCustomDir(targetRelDir);
    } else if (nextMode === 'existing_shared' && !existingSelectedDir && existingFolders.length > 0) {
      setExistingSelectedDir(existingFolders[0]);
    } else if (nextMode === 'existing_subfolder' && !parentSelectedDir && existingFolders.length > 0) {
      setParentSelectedDir(existingFolders[0]);
    }
  };

  const effectiveItems = useMemo(() => {
    const cleanTargetDir = toPosixRelPath(targetRelDir);
    const cleanPreviewDir = toPosixRelPath(preview.targetRelDir);
    const dirChanged = cleanTargetDir !== cleanPreviewDir;

    return preview.items.map((item) => {
      const isExcluded = excludedIds.has(item.id);
      const willBeDisabled =
        disabledOverrides[item.id] !== undefined ? disabledOverrides[item.id] : item.willBeDisabled;

      let activeRelPath = item.targetActiveRelPath;
      if (item.action !== 'remove' && dirChanged) {
        const suffix =
          cleanPreviewDir &&
          activeRelPath.toLowerCase().startsWith(`${cleanPreviewDir.toLowerCase()}/`)
            ? activeRelPath.slice(cleanPreviewDir.length + 1)
            : activeRelPath.split('/').pop() ?? activeRelPath;
        activeRelPath = toPosixRelPath(cleanTargetDir ? `${cleanTargetDir}/${suffix}` : suffix);
      }

      const finalRelPath =
        item.action === 'remove'
          ? item.finalRelPath
          : setOffSuffix(activeRelPath, willBeDisabled);
      const depth =
        item.action === 'remove' ? item.depth : computeSubfolderDepth(activeRelPath);
      const depthWarning =
        item.action === 'remove'
          ? false
          : dirChanged
            ? item.fileType === 'ts4script'
              ? depth > 1
              : depth > 5
            : item.depthWarning;

      return { ...item, willBeDisabled, finalRelPath, depth, depthWarning, isExcluded };
    });
  }, [preview.items, preview.targetRelDir, targetRelDir, disabledOverrides, excludedIds]);

  const liveDepthWarnings = useMemo(
    () => effectiveItems.filter((i) => !i.isExcluded && i.action !== 'remove' && i.depthWarning).length,
    [effectiveItems]
  );

  const counts = useMemo(() => {
    let keptDisabled = 0;
    let replaced = 0;
    let added = 0;
    let removed = 0;
    for (const item of effectiveItems) {
      if (item.isExcluded) continue;
      if (item.action === 'remove') removed += 1;
      else if (item.action === 'add') added += 1;
      else if (item.willBeDisabled) keptDisabled += 1;
      else replaced += 1;
    }
    return { keptDisabled, replaced, added, removed };
  }, [effectiveItems]);

  const isSuspiciousZeroOverlap =
    !isNewInstall &&
    counts.replaced === 0 &&
    counts.keptDisabled === 0 &&
    counts.removed > 0 &&
    counts.added > 0;

  const checkedRequirements = useMemo(() => {
    const reqs = pageMeta?.requirements ?? [];
    if (reqs.length === 0) return [];
    return reqs.map((req) => ({
      req,
      status: checkRequirementInstalled(req, installedTrackedMods, installedFiles),
    }));
  }, [pageMeta?.requirements, installedTrackedMods, installedFiles]);

  const toggleItemDisabled = (item: UpdateDiffItem) => {
    const current =
      disabledOverrides[item.id] !== undefined ? disabledOverrides[item.id] : item.willBeDisabled;
    setDisabledOverrides((prev) => ({ ...prev, [item.id]: !current }));
  };

  const toggleItemExcluded = (id: string) => {
    setExcludedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleConfirm = async () => {
    setApplying(true);
    setError(null);
    try {
      const site: SourceSite = sourceUrl ? detectSourceSite(sourceUrl) : 'generic';
      await onApply({
        previewId: preview.previewId,
        targetRelDir,
        modName,
        author,
        sourceUrl,
        sourceSite: site,
        sourceExternalId: pageMeta?.sourceExternalId ?? null,
        newVersion: version.trim() || null,
        ownershipMode: effectiveOwnershipMode,
        disabledOverrides,
        excludedIds: Array.from(excludedIds),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setApplying(false);
    }
  };

  const datalistId = `existing-folders-${preview.previewId}`;

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-6">
      <div className="w-full max-w-4xl max-h-[90vh] rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-base font-bold text-slate-100">
                {isNewInstall ? 'Install Mod from Archive' : `Update Preview: ${preview.modName}`}
              </h2>
              {preview.flattenedFrom && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-sky-500/15 text-sky-300 border border-sky-500/30 text-[11px]">
                  <FolderTree className="w-3 h-3" />
                  Flattened wrapper: {preview.flattenedFrom}/
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              Archive: <code className="text-slate-300">{preview.archiveFileName}</code>
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-950/50 p-3 text-xs text-rose-200">
              {error}
            </div>
          )}

          {/* Zero-Overlap Wrong-Target Safety Guard */}
          {isSuspiciousZeroOverlap && (
            <div className="rounded-xl border border-rose-500/50 bg-rose-950/40 px-4 py-3 text-xs text-rose-100 flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-start gap-2.5 min-w-0 flex-1">
                <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <div className="font-semibold text-rose-200">
                    Possible Wrong Target Mod — 0 Files Matched!
                  </div>
                  <p className="text-[11px] text-rose-200/85">
                    None of the files inside <code className="text-rose-100">{preview.archiveFileName}</code>{' '}
                    match <strong>{preview.modName}</strong>. Applying this update would{' '}
                    <strong>delete {counts.removed} existing file{counts.removed === 1 ? '' : 's'}</strong>{' '}
                    (such as a Core dependency!). If this is a separate addon/submod, install it as
                    a new mod instead — or click <strong>Keep</strong> on any file below.
                  </p>
                </div>
              </div>
              {onSwitchToNewInstall && (
                <button
                  type="button"
                  disabled={switchingToNew}
                  onClick={async () => {
                    setSwitchingToNew(true);
                    try {
                      await onSwitchToNewInstall();
                    } finally {
                      setSwitchingToNew(false);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-semibold text-xs cursor-pointer shrink-0"
                >
                  <PlusCircle className="w-3.5 h-3.5" />
                  {switchingToNew ? 'Switching...' : 'Install as Separate New Mod'}
                </button>
              )}
            </div>
          )}

          {/* Automatic Page Requirements Check */}
          {checkedRequirements.length > 0 && (
            <div className="rounded-xl border border-slate-800 bg-slate-950/75 px-3.5 py-2.5 space-y-2">
              <div className="text-[11px] font-semibold text-slate-300 flex items-center justify-between gap-2">
                <span>Detected Page Requirements</span>
                <span className="text-[10px] font-normal text-slate-500">
                  Checked against your installed Mods/ folder
                </span>
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                {checkedRequirements.map(({ req, status }) => (
                  <div
                    key={req.name}
                    title={
                      status.installed
                        ? `Found in your Mods folder (${status.matchedBy})`
                        : status.disabledOnly
                          ? `Found in Mods folder, but currently disabled (*OFF): ${status.matchedBy}`
                          : 'Not detected in your Mods folder — make sure this requirement is installed'
                    }
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] ${
                      status.installed
                        ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-200'
                        : status.disabledOnly
                          ? 'bg-violet-500/15 border-violet-500/35 text-violet-200'
                          : 'bg-amber-500/15 border-amber-500/40 text-amber-200'
                    }`}
                  >
                    {status.installed ? (
                      <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0" />
                    ) : (
                      <AlertTriangle className="w-3 h-3 text-amber-400 shrink-0" />
                    )}
                    <span className="font-medium">{req.name}</span>
                    <span className="text-[10px] opacity-80">
                      {status.installed
                        ? 'Installed'
                        : status.disabledOnly
                          ? 'Disabled (*OFF)'
                          : 'Not detected'}
                    </span>
                    {!status.installed && req.url && onOpenRequirementUrl && (
                      <button
                        type="button"
                        onClick={() => onOpenRequirementUrl(req.url!)}
                        title={`Open ${req.name} in In-App Browser`}
                        className="ml-0.5 text-amber-100 hover:text-white cursor-pointer"
                      >
                        <ExternalLink className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* External CC / dependency metadata notice */}
          {initialContext.pageMetaSkipped && pageMeta && (
            <div className="rounded-lg border border-sky-500/35 bg-sky-950/40 px-3.5 py-2.5 text-xs text-sky-200 flex items-center justify-between gap-3">
              <div className="flex items-start gap-2 min-w-0">
                <Info className="w-4 h-4 text-sky-400 shrink-0 mt-0.5" />
                <span>
                  {usingOpenPageMeta ? (
                    <>
                      Using metadata from the open browser page (
                      <strong>{pageMeta.title || pageMeta.url}</strong>).
                    </>
                  ) : (
                    <>
                      Looks like separate CC / a dependency download (archive doesn&apos;t match
                      open page <strong>&ldquo;{pageMeta.title || pageMeta.url}&rdquo;</strong>).
                      Prefilled from archive filename instead
                      {initialContext.matchedAuthorFolder && (
                        <>
                          {' '}
                          and matched existing folder{' '}
                          <code className="text-sky-100">{initialContext.matchedAuthorFolder}/</code>
                        </>
                      )}
                      .
                    </>
                  )}
                </span>
              </div>
              <button
                type="button"
                onClick={handleToggleMetadataSource}
                className="px-2.5 py-1 rounded-md bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/40 text-sky-100 text-[11px] font-medium shrink-0 cursor-pointer"
              >
                {usingOpenPageMeta ? 'Use Archive Info' : 'Use Open Page Info'}
              </button>
            </div>
          )}

          {(preview.warnings.length > 0 || liveDepthWarnings > 0) && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-950/40 p-3 space-y-1">
              {preview.warnings
                .filter((w) => !w.includes('max subfolder depth'))
                .map((w, i) => (
                  <div key={i} className="text-xs text-amber-200 flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                    <span>{w}</span>
                  </div>
                ))}
              {liveDepthWarnings > 0 && (
                <div className="text-xs text-amber-200 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <span>
                    {liveDepthWarnings} file(s) would exceed Sims 4&apos;s max subfolder depth (
                    <code>.ts4script</code> max 1 subfolder deep). Choose a shallower folder before
                    applying.
                  </span>
                </div>
              )}
            </div>
          )}

          {/* Metadata & Folder Placement Controls */}
          <div className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800 space-y-3">
            <datalist id={datalistId}>
              {existingFolders.map((f) => (
                <option key={f} value={f} />
              ))}
            </datalist>

            {isNewInstall ? (
              <>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">Folder Mode</label>
                    <select
                      value={placementMode}
                      onChange={(e) =>
                        handlePlacementModeChange(e.target.value as FolderPlacementMode)
                      }
                      className="w-full px-2.5 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-xs text-slate-100"
                    >
                      <option value="dedicated">New Dedicated Folder (owns whole folder)</option>
                      <option value="existing_shared" disabled={existingFolders.length === 0}>
                        Existing Folder (Shared — safe with other mods)
                      </option>
                      <option value="existing_subfolder" disabled={existingFolders.length === 0}>
                        Subfolder inside Existing Folder
                      </option>
                      <option value="custom">Custom Subfolder Path</option>
                    </select>
                  </div>

                  {placementMode === 'dedicated' && (
                    <div className="md:col-span-2">
                      <label className="block text-[11px] text-slate-400 mb-1">
                        Target Subfolder in Mods/
                      </label>
                      <input
                        type="text"
                        value={dedicatedDir}
                        onChange={(e) => setDedicatedDir(e.target.value)}
                        list={datalistId}
                        className="w-full px-2.5 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-xs text-slate-100"
                        placeholder="e.g. TURBODRIVER or Anarcis_Animations"
                      />
                    </div>
                  )}

                  {placementMode === 'existing_shared' && (
                    <div className="md:col-span-2">
                      <label className="block text-[11px] text-slate-400 mb-1">
                        Existing Folder in Mods/ (Manifest-only — safe with existing mods)
                      </label>
                      <select
                        value={existingSelectedDir}
                        onChange={(e) => setExistingSelectedDir(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-xs text-slate-100"
                      >
                        <option value="">Mods/ (root folder)</option>
                        {existingFolders.map((folder) => (
                          <option key={folder} value={folder}>
                            {folder}/
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {placementMode === 'existing_subfolder' && (
                    <>
                      <div>
                        <label className="block text-[11px] text-slate-400 mb-1">
                          Existing Parent Folder
                        </label>
                        <select
                          value={parentSelectedDir}
                          onChange={(e) => setParentSelectedDir(e.target.value)}
                          className="w-full px-2.5 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-xs text-slate-100"
                        >
                          {existingFolders.map((folder) => (
                            <option key={folder} value={folder}>
                              {folder}/
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] text-slate-400 mb-1">
                          Subfolder Name inside {parentSelectedDir || 'Mods'}/
                        </label>
                        <input
                          type="text"
                          value={childSubfolder}
                          onChange={(e) => setChildSubfolder(e.target.value)}
                          className="w-full px-2.5 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-xs text-slate-100"
                          placeholder="e.g. Simpossible_Animations or Maid Outfit"
                        />
                      </div>
                    </>
                  )}

                  {placementMode === 'custom' && (
                    <div className="md:col-span-2">
                      <label className="block text-[11px] text-slate-400 mb-1">
                        Custom Subfolder Path in Mods/ (e.g. WickedWhims/Animations/Onizu)
                      </label>
                      <input
                        type="text"
                        value={customDir}
                        onChange={(e) => setCustomDir(e.target.value)}
                        list={datalistId}
                        className="w-full px-2.5 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-xs text-slate-100"
                        placeholder="Leave blank for Mods/ root, or type any nested path..."
                      />
                    </div>
                  )}
                </div>

                {folderExistsNote && (
                  <div className="text-[11px] text-emerald-300/90 flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <span>{folderExistsNote}</span>
                  </div>
                )}

                <div className="grid grid-cols-1 md:grid-cols-4 gap-3 pt-1 border-t border-slate-800/80">
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">Mod Name</label>
                    <input
                      type="text"
                      value={modName}
                      onChange={(e) => setModName(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-xs text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">Author</label>
                    <input
                      type="text"
                      value={author}
                      onChange={(e) => setAuthor(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-xs text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">Version Label</label>
                    <input
                      type="text"
                      value={version}
                      onChange={(e) => setVersion(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-xs text-slate-100"
                      placeholder="e.g. v185k"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">
                      Source URL (Optional)
                    </label>
                    <input
                      type="text"
                      value={sourceUrl}
                      onChange={(e) => setSourceUrl(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-xs text-slate-100"
                      placeholder="https://..."
                    />
                  </div>
                </div>
              </>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">
                    Target Subfolder in Mods/
                  </label>
                  <input
                    type="text"
                    value={updateTargetDir}
                    onChange={(e) => setUpdateTargetDir(e.target.value)}
                    list={datalistId}
                    className="w-full px-2.5 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-xs text-slate-100"
                    placeholder="e.g. TURBODRIVER or LittleMsSam"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Version Label</label>
                  <input
                    type="text"
                    value={version}
                    onChange={(e) => setVersion(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-xs text-slate-100"
                    placeholder="e.g. v185k"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Ownership Mode</label>
                  <div className="px-2.5 py-1.5 rounded-md bg-slate-900 border border-slate-800 text-xs text-slate-300">
                    {effectiveOwnershipMode === 'manifest'
                      ? 'Shared Folder Manifest (safe with sibling mods)'
                      : 'Dedicated Folder'}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Summary Badges */}
          <div className="flex items-center gap-2 flex-wrap">
            {counts.keptDisabled > 0 && (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-violet-500/20 border border-violet-500/40 text-violet-200 text-xs font-semibold">
                <PowerOff className="w-3.5 h-3.5" />
                {counts.keptDisabled} Kept Disabled (*OFF)
              </span>
            )}
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-medium">
              <RefreshCw className="w-3.5 h-3.5" />
              {counts.replaced} Replaced
            </span>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-sky-500/15 border border-sky-500/30 text-sky-300 text-xs font-medium">
              <PlusCircle className="w-3.5 h-3.5" />
              {counts.added} New
            </span>
            {counts.removed > 0 && (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs font-medium">
                <Trash2 className="w-3.5 h-3.5" />
                {counts.removed} Old Removed
              </span>
            )}
          </div>

          {/* File-by-File Diff Table */}
          <div className="rounded-xl border border-slate-800 overflow-hidden">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-950/90 border-b border-slate-800 text-[11px] uppercase tracking-wider text-slate-500">
                  <th className="py-2 px-3">Action</th>
                  <th className="py-2 px-3">Resulting Path in Mods/</th>
                  <th className="py-2 px-3">Match Details</th>
                  <th className="py-2 px-3 text-right">After Update</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {effectiveItems.map((item) => {
                  const isRemove = item.action === 'remove';
                  return (
                    <tr
                      key={item.id}
                      className={`${
                        item.isExcluded
                          ? 'opacity-40 bg-slate-950/60'
                          : item.willBeDisabled && !isRemove
                            ? 'bg-violet-950/20'
                            : 'bg-slate-900/40'
                      }`}
                    >
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        {isRemove ? (
                          item.isExcluded ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 font-semibold text-[11px]">
                              Kept on Disk
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-500/15 text-rose-300 font-semibold text-[11px]">
                              Remove Old
                            </span>
                          )
                        ) : item.action === 'add' ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-sky-500/15 text-sky-300 font-semibold text-[11px]">
                            <Sparkles className="w-3 h-3" /> New File
                          </span>
                        ) : item.willBeDisabled ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-violet-500/20 text-violet-200 font-semibold text-[11px]">
                            <PowerOff className="w-3 h-3" /> Kept OFF
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 font-semibold text-[11px]">
                            Update
                          </span>
                        )}
                      </td>

                      <td className="py-2.5 px-3 font-mono text-[11px]">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span
                            className={
                              isRemove
                                ? item.isExcluded
                                  ? 'text-emerald-200'
                                  : 'line-through text-rose-300/80'
                                : item.willBeDisabled
                                  ? 'text-violet-200'
                                  : 'text-slate-100'
                            }
                          >
                            {item.finalRelPath}
                          </span>
                          {item.depthWarning && !isRemove && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10px] font-sans font-semibold">
                              Depth {item.depth} warning
                            </span>
                          )}
                        </div>
                        {item.matchedFromRelPath &&
                          item.matchedFromRelPath !== item.finalRelPath &&
                          !isRemove && (
                            <div className="text-[10px] text-slate-500 mt-0.5">
                              replaces: {item.matchedFromRelPath}
                            </div>
                          )}
                      </td>

                      <td className="py-2.5 px-3 text-[11px] text-slate-400">
                        {item.matchReason
                          ? MATCH_REASON_LABELS[item.matchReason] ?? item.matchReason
                          : isRemove
                            ? item.isExcluded
                              ? 'Protected — will stay untouched on disk'
                              : 'No longer in new archive'
                            : 'Newly introduced in this version'}
                      </td>

                      <td className="py-2.5 px-3 text-right whitespace-nowrap">
                        {isRemove ? (
                          <button
                            type="button"
                            onClick={() => toggleItemExcluded(item.id)}
                            title={
                              item.isExcluded
                                ? 'Click to allow deleting this old file on update'
                                : 'Protect this existing file so the update does not delete it'
                            }
                            className={`px-2.5 py-1 rounded text-[11px] font-medium cursor-pointer border ${
                              item.isExcluded
                                ? 'bg-emerald-500/20 hover:bg-emerald-500/30 border-emerald-500/40 text-emerald-200'
                                : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200'
                            }`}
                          >
                            {item.isExcluded ? 'Keeping (Undo)' : 'Keep File'}
                          </button>
                        ) : (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={item.isExcluded}
                              onClick={() => toggleItemDisabled(item)}
                              className={`inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-semibold cursor-pointer ${
                                item.willBeDisabled
                                  ? 'bg-violet-500/25 text-violet-200 border border-violet-500/40'
                                  : 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                              }`}
                            >
                              {item.willBeDisabled ? (
                                <>
                                  <PowerOff className="w-3 h-3" /> OFF
                                </>
                              ) : (
                                <>
                                  <Power className="w-3 h-3" /> ON
                                </>
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => toggleItemExcluded(item.id)}
                              className="px-2 py-1 rounded text-[10px] bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-slate-200 cursor-pointer"
                            >
                              {item.isExcluded ? 'Include' : 'Skip'}
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-800 bg-slate-950/60 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>Automatic rollback backup created before touching any file.</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onCancel}
              disabled={applying}
              className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleConfirm}
              disabled={applying || effectiveItems.every((i) => i.isExcluded)}
              className="px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 text-xs font-bold cursor-pointer"
            >
              {applying
                ? 'Applying...'
                : isNewInstall
                  ? 'Install Mod'
                  : 'Apply Update & Keep Disabled States'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
