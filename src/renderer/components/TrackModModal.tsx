import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  Link2,
  Search,
  Globe,
  RefreshCw,
  Unlink,
  Zap,
  ShieldAlert,
  CheckCircle2,
  AlertCircle,
  Plus,
  FolderOpen,
  FileStack,
  ChevronDown,
  ChevronRight,
  AlertTriangle,
} from 'lucide-react';
import type {
  BrowserPageMetadata,
  CurseForgeSearchItem,
  DirectDownloadStatus,
  ModFileRecord,
  OwnershipMode,
  RemoteFileCandidate,
  SourceSite,
  TrackedModRecord,
  TrackModInput,
  UrlProbeResult,
} from '../../shared/types';
import {
  canonicalSourceUrlKey,
  computeCommonFolderRelPath,
  deriveDownloadPatternStem,
  detectSourceSite,
  findMatchingExistingAuthorFolder,
  normalizeFileMatchText,
  normalizeModSourceUrl,
  sanitizeFolderSegment,
  scoreFileNameForTrackedMod,
  toPosixRelPath,
} from '../../shared/normalize';

export interface SaveTrackedModOptions {
  checkImmediately?: boolean;
  /** File IDs to newly attach to an existing tracked mod when editing or attaching */
  attachFileIds?: number[];
  /** File IDs to unlink when editing an existing tracked mod */
  unlinkFileIds?: number[];
  /** True when source URL/site/externalId changed so stale remote state should reset */
  sourceChanged?: boolean;
  /** Optional Phase 8 inline root-file move into Mods/<targetFolder>/ right after saving */
  moveRootFilesToFolder?: { fileIds: number[]; targetFolder: string } | null;
}

interface TrackModModalProps {
  editing?: TrackedModRecord | null;
  prefillFolder?: string;
  prefillFiles?: ModFileRecord[];
  prefillFromBrowser?: BrowserPageMetadata | null;
  allFiles: ModFileRecord[];
  existingFolders: string[];
  trackedMods: TrackedModRecord[];
  hasCurseForgeApiKey: boolean;
  onSave: (
    input: TrackModInput,
    editingId?: number,
    options?: SaveTrackedModOptions
  ) => Promise<void>;
  onAttachToExisting: (trackedModId: number, fileIds: number[]) => Promise<void>;
  onDeleteMatch?: (trackedModId: number) => Promise<void>;
  onOpenInBrowserUrl?: (url: string) => void;
  onClose: () => void;
}

export const TrackModModal: React.FC<TrackModModalProps> = ({
  editing,
  prefillFolder,
  prefillFiles,
  prefillFromBrowser,
  allFiles,
  existingFolders,
  trackedMods,
  hasCurseForgeApiKey,
  onSave,
  onAttachToExisting,
  onDeleteMatch,
  onOpenInBrowserUrl,
  onClose,
}) => {
  const isEditing = Boolean(editing);
  const canAttachToExisting =
    !isEditing && Boolean(prefillFiles && prefillFiles.length > 0) && trackedMods.length > 0;
  const canUpdateExistingFromBrowser =
    !isEditing && Boolean(prefillFromBrowser) && trackedMods.length > 0;

  // Mode: create a new match, attach selected files to an existing match, or re-point an existing match from browser
  const [modalMode, setModalMode] = useState<'create' | 'attach_files' | 'update_existing'>(
    'create'
  );
  const [targetExistingModId, setTargetExistingModId] = useState<number>(
    () => trackedMods[0]?.id ?? 0
  );

  const initialDir =
    editing?.installRelDir ??
    prefillFolder ??
    (prefillFiles && prefillFiles.length > 0
      ? computeCommonFolderRelPath(prefillFiles.map((f) => f.folderRelPath))
      : '');

  const [selectedFileIds, setSelectedFileIds] = useState<Set<number>>(() => {
    if (editing) {
      return new Set(allFiles.filter((f) => f.trackedModId === editing.id).map((f) => f.id));
    }
    if (prefillFiles && prefillFiles.length > 0) {
      return new Set(prefillFiles.map((f) => f.id));
    }
    return new Set();
  });
  const [unlinkedIds, setUnlinkedIds] = useState<Set<number>>(() => new Set());
  const [showAddFilesPicker, setShowAddFilesPicker] = useState(false);
  const [filePickerSearch, setFilePickerSearch] = useState('');

  const defaultOwnership: OwnershipMode =
    editing?.ownershipMode ??
    (prefillFiles && prefillFiles.length > 0 ? 'manifest' : 'folder');

  const cleanBrowserUrl = prefillFromBrowser?.url
    ? normalizeModSourceUrl(prefillFromBrowser.url)
    : '';

  const [name, setName] = useState(
    editing?.name ??
      prefillFromBrowser?.title ??
      (prefillFolder ? prefillFolder.split('/').pop() ?? '' : '') ??
      (prefillFiles?.[0]
        ? prefillFiles[0].fileName.replace(/\.(package|ts4script)(OFF)?$/i, '')
        : '')
  );
  const [nameDirty, setNameDirty] = useState(Boolean(editing));
  const [author, setAuthor] = useState(
    editing?.author ??
      prefillFromBrowser?.author ??
      (initialDir.split('/')[0] || '')
  );
  const [authorDirty, setAuthorDirty] = useState(Boolean(editing));
  const [installRelDir, setInstallRelDir] = useState(initialDir);
  const [installDirDirty, setInstallDirDirty] = useState(Boolean(editing));
  const [ownershipMode, setOwnershipMode] = useState<OwnershipMode>(defaultOwnership);
  const [sourceUrl, setSourceUrl] = useState(editing?.sourceUrl ?? cleanBrowserUrl);
  const [sourceSite, setSourceSite] = useState<SourceSite>(
    editing?.sourceSite ??
      prefillFromBrowser?.site ??
      (editing?.sourceUrl ? detectSourceSite(editing.sourceUrl) : 'wickedcc')
  );
  const [sourceExternalId, setSourceExternalId] = useState<string | null>(
    editing?.sourceExternalId ?? null
  );
  const [sourceFilePattern, setSourceFilePattern] = useState(
    editing?.sourceFilePattern ?? ''
  );
  const [directDownloadStatus, setDirectDownloadStatus] = useState<DirectDownloadStatus>(
    editing?.directDownloadStatus ?? 'unknown'
  );
  const [remoteVersion, setRemoteVersion] = useState<string | null>(
    editing?.remoteVersion ?? prefillFromBrowser?.version ?? null
  );
  const [remoteUpdatedAt, setRemoteUpdatedAt] = useState<string | null>(
    editing?.remoteUpdatedAt ?? prefillFromBrowser?.updatedAt ?? null
  );
  const [installedVersion, setInstalledVersion] = useState(editing?.installedVersion ?? '');
  const [notes, setNotes] = useState(editing?.notes ?? '');
  const [dependenciesText, setDependenciesText] = useState(
    (editing?.dependencies ?? []).map((d) => d.name).join(', ')
  );
  const [moveLooseRootChecked, setMoveLooseRootChecked] = useState(false);
  const [moveLooseRootFolder, setMoveLooseRootFolder] = useState('');
  const [moveLooseRootDirty, setMoveLooseRootDirty] = useState(false);
  const [checkOnSave, setCheckOnSave] = useState(true);

  // CurseForge Search state
  const [cfQuery, setCfQuery] = useState(
    editing?.name ||
      (prefillFolder ? prefillFolder.split('/').pop() ?? '' : '') ||
      (prefillFiles?.[0]
        ? prefillFiles[0].fileName
            .replace(/\.(package|ts4script)(OFF)?$/i, '')
            .replace(/[_-]+/g, ' ')
        : '')
  );
  const [cfSearching, setCfSearching] = useState(false);
  const [cfResults, setCfResults] = useState<CurseForgeSearchItem[] | null>(null);
  const [cfSearchedQuery, setCfSearchedQuery] = useState('');
  const [cfError, setCfError] = useState<string | null>(null);
  const [showMatchedInPicker, setShowMatchedInPicker] = useState(false);

  // URL Probe state
  const [probingUrl, setProbingUrl] = useState(false);
  const [probeResult, setProbeResult] = useState<UrlProbeResult | null>(null);
  const [showAssignedDownloads, setShowAssignedDownloads] = useState(false);

  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);

  // Auto-hydrate from session URL cache whenever a previously-scraped URL is loaded or pasted
  useEffect(() => {
    const trimmed = sourceUrl.trim();
    if (!trimmed || !/^https?:\/\/[^/\s]+\/.+/i.test(trimmed)) return;
    if (
      probeResult &&
      canonicalSourceUrlKey(probeResult.canonicalUrl) === canonicalSourceUrlKey(trimmed)
    ) {
      return;
    }
    let cancelled = false;
    void window.api
      .getCachedModUrl(trimmed)
      .then((cached) => {
        if (!cancelled && cached) {
          setProbeResult(cached);
          setSourceSite(cached.sourceSite);
          if (cached.title && (!name.trim() || !nameDirty)) {
            setName(cached.title);
          }
          if (cached.author && (!author.trim() || !authorDirty)) {
            setAuthor(cached.author);
          }
          if (cached.sourceExternalId && !sourceExternalId) {
            setSourceExternalId(cached.sourceExternalId);
          }
          if (cached.directDownloadStatus !== 'unknown' && directDownloadStatus === 'unknown') {
            setDirectDownloadStatus(cached.directDownloadStatus);
          }
          if (cached.version && !remoteVersion) {
            setRemoteVersion(cached.version);
          }
          if (cached.updatedAt && !remoteUpdatedAt) {
            setRemoteUpdatedAt(cached.updatedAt);
          }
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [sourceUrl]);

  // Split detected multi-file downloads into unassigned vs already-assigned sibling mods on this URL
  const { unassignedRemoteFiles, assignedRemoteFiles } = useMemo(() => {
    const rawFiles: RemoteFileCandidate[] =
      probeResult?.remoteFiles && probeResult.remoteFiles.length > 0
        ? probeResult.remoteFiles
        : prefillFromBrowser?.remoteFiles ?? [];

    if (rawFiles.length === 0) {
      return {
        unassignedRemoteFiles: [] as RemoteFileCandidate[],
        assignedRemoteFiles: [] as Array<{ file: RemoteFileCandidate; assignedTo: string[] }>,
      };
    }

    const urlKey = canonicalSourceUrlKey(sourceUrl);
    const sameUrlMods = urlKey
      ? trackedMods.filter(
          (m) => m.sourceUrl && canonicalSourceUrlKey(m.sourceUrl) === urlKey
        )
      : [];
    const siblingMods = sameUrlMods.filter((m) => m.id !== editing?.id);

    if (siblingMods.length === 0) {
      return {
        unassignedRemoteFiles: rawFiles,
        assignedRemoteFiles: [] as Array<{ file: RemoteFileCandidate; assignedTo: string[] }>,
      };
    }

    const filesByModId = new Map<number, string[]>();
    for (const f of allFiles) {
      if (f.trackedModId == null) continue;
      const list = filesByModId.get(f.trackedModId) ?? [];
      list.push(f.fileName);
      filesByModId.set(f.trackedModId, list);
    }

    const unassigned: RemoteFileCandidate[] = [];
    const assigned: Array<{ file: RemoteFileCandidate; assignedTo: string[] }> = [];

    // Resolve each detected file using winner-takes-all scoring across ALL tracked mods sharing
    // this URL (including the mod currently being edited!) so a shorter/broader sibling pattern
    // can never steal this mod's own file into "already-assigned".
    for (const rf of rawFiles) {
      const normRemote = normalizeFileMatchText(rf.fileName);
      const scoredOwners: Array<{ id: number; name: string; score: number }> = [];

      for (const mod of sameUrlMods) {
        const effectivePattern =
          editing && mod.id === editing.id
            ? sourceFilePattern.trim() || mod.sourceFilePattern
            : mod.sourceFilePattern;
        if (effectivePattern?.trim()) {
          const s = scoreFileNameForTrackedMod(rf.fileName, {
            name: mod.name,
            sourceFilePattern: effectivePattern,
          });
          if (s > 0) {
            scoredOwners.push({ id: mod.id, name: mod.name, score: s });
          }
        } else {
          const owned = filesByModId.get(mod.id) ?? [];
          let bestStemScore = 0;
          for (const ofn of owned) {
            const normOwned = normalizeFileMatchText(ofn);
            if (normOwned.length >= 4) {
              if (normRemote === normOwned) {
                bestStemScore = Math.max(bestStemScore, 900 + normOwned.length);
              } else if (normRemote.includes(normOwned) || normOwned.includes(normRemote)) {
                bestStemScore = Math.max(
                  bestStemScore,
                  250 + Math.min(normOwned.length, normRemote.length)
                );
              }
            }
          }
          if (bestStemScore > 0) {
            scoredOwners.push({ id: mod.id, name: mod.name, score: bestStemScore });
          }
        }
      }

      if (scoredOwners.length === 0) {
        unassigned.push(rf);
        continue;
      }

      scoredOwners.sort((a, b) => b.score - a.score);
      const topScore = scoredOwners[0].score;
      const topWinners = scoredOwners.filter((x) => x.score === topScore);

      // If the currently-edited mod itself wins (or ties for top), keep this file visible at top!
      if (editing && topWinners.some((w) => w.id === editing.id)) {
        unassigned.push(rf);
      } else {
        assigned.push({
          file: rf,
          assignedTo: topWinners.map((w) => w.name),
        });
      }
    }

    return { unassignedRemoteFiles: unassigned, assignedRemoteFiles: assigned };
  }, [probeResult, prefillFromBrowser, sourceUrl, trackedMods, editing, sourceFilePattern, allFiles]);

  const selectedFilesList = useMemo(
    () => allFiles.filter((f) => selectedFileIds.has(f.id)),
    [allFiles, selectedFileIds]
  );

  // Detect when selected files span multiple subfolders outside the current installRelDir
  const { sharedFilesFolder, outOfFolderCount } = useMemo(() => {
    if (selectedFilesList.length === 0) {
      return { sharedFilesFolder: '', outOfFolderCount: 0 };
    }
    const shared = computeCommonFolderRelPath(selectedFilesList.map((f) => f.folderRelPath));
    const cleanInstall = toPosixRelPath(installRelDir).toLowerCase();
    if (!cleanInstall) {
      return { sharedFilesFolder: shared, outOfFolderCount: 0 };
    }
    let outside = 0;
    for (const f of selectedFilesList) {
      const folder = toPosixRelPath(f.folderRelPath).toLowerCase();
      if (folder !== cleanInstall && !folder.startsWith(`${cleanInstall}/`)) {
        outside += 1;
      }
    }
    return { sharedFilesFolder: shared, outOfFolderCount: outside };
  }, [selectedFilesList, installRelDir]);

  // Sibling untracked files in the same folder (handy 1-click "Include all N files in folder")
  const siblingFolderFiles = useMemo(() => {
    const cleanDir = installRelDir.trim().toLowerCase();
    if (!cleanDir) return [];
    return allFiles.filter(
      (f) =>
        !selectedFileIds.has(f.id) &&
        f.trackedModId === null &&
        (f.folderRelPath.toLowerCase() === cleanDir ||
          f.folderRelPath.toLowerCase().startsWith(`${cleanDir}/`))
    );
  }, [allFiles, installRelDir, selectedFileIds]);

  const trackedModNameById = useMemo(() => {
    const map = new Map<number, string>();
    for (const m of trackedMods) map.set(m.id, m.name);
    return map;
  }, [trackedMods]);

  const { pickerCandidates, pickerTotalUntracked, pickerTotalMatched, pickerAllUntracked } =
    useMemo(() => {
      if (!showAddFilesPicker) {
        return {
          pickerCandidates: [] as ModFileRecord[],
          pickerTotalUntracked: 0,
          pickerTotalMatched: 0,
          pickerAllUntracked: [] as ModFileRecord[],
        };
      }
      const q = filePickerSearch.trim().toLowerCase();
      const cleanDir = installRelDir.trim().toLowerCase();
      const scoped = allFiles
        .filter((f) => !selectedFileIds.has(f.id))
        .filter((f) => {
          if (!q) {
            return cleanDir
              ? f.folderRelPath.toLowerCase() === cleanDir ||
                  f.folderRelPath.toLowerCase().startsWith(`${cleanDir}/`)
              : true;
          }
          return (
            f.relPath.toLowerCase().includes(q) ||
            f.fileName.toLowerCase().includes(q)
          );
        });

      const untracked: ModFileRecord[] = [];
      const matched: ModFileRecord[] = [];
      for (const f of scoped) {
        if (f.trackedModId === null) untracked.push(f);
        else matched.push(f);
      }

      const pool = showMatchedInPicker ? [...untracked, ...matched] : untracked;
      return {
        pickerCandidates: pool.slice(0, 80),
        pickerTotalUntracked: untracked.length,
        pickerTotalMatched: matched.length,
        pickerAllUntracked: untracked,
      };
    }, [
      allFiles,
      showAddFilesPicker,
      filePickerSearch,
      installRelDir,
      selectedFileIds,
      showMatchedInPicker,
    ]);

  const handleUrlChange = (val: string) => {
    setSourceUrl(val);
    setProbeResult(null);
    if (val.trim()) {
      const detected = detectSourceSite(val);
      setSourceSite(detected);
      // Clear stale CurseForge external ID if URL changed away from the previously matched URL
      if (
        !editing ||
        canonicalSourceUrlKey(val) !== canonicalSourceUrlKey(editing.sourceUrl)
      ) {
        setSourceExternalId(null);
        setDirectDownloadStatus('unknown');
      }
    } else {
      setSourceExternalId(null);
      setDirectDownloadStatus('unknown');
    }
  };

  const handleSearchCurseForge = async () => {
    const query = cfQuery.trim();
    if (!query) return;
    setCfSearching(true);
    setCfError(null);
    setCfSearchedQuery(query);
    try {
      const items = await window.api.searchCurseForgeMods(query);
      setCfResults(items);
    } catch (err) {
      setCfError(err instanceof Error ? err.message : String(err));
      setCfResults(null);
    } finally {
      setCfSearching(false);
    }
  };

  const handleSelectCurseForgeMatch = (item: CurseForgeSearchItem) => {
    setName(item.name);
    if (item.author) setAuthor(item.author);
    setSourceSite('curseforge');
    setSourceUrl(item.websiteUrl);
    setSourceExternalId(String(item.cfModId));
    setDirectDownloadStatus(item.directDownloadStatus);
    setRemoteVersion(item.latestVersion);
    setRemoteUpdatedAt(item.latestUpdatedAt);
    setProbeResult({
      ok: true,
      canonicalUrl: item.websiteUrl,
      sourceSite: 'curseforge',
      sourceExternalId: String(item.cfModId),
      title: item.name,
      author: item.author,
      version: item.latestVersion,
      updatedAt: item.latestUpdatedAt,
      directDownloadStatus: item.directDownloadStatus,
      requiresBrowser: false,
      message: `Selected CurseForge match: "${item.name}" (#${item.cfModId})${
        item.latestVersion ? ` — latest ${item.latestVersion}` : ''
      }.`,
    });
    setCfResults(null);
  };

  const handleProbeUrl = async (forceRefresh = false) => {
    if (!sourceUrl.trim()) return;
    setProbingUrl(true);
    if (forceRefresh) setProbeResult(null);
    try {
      const res = await window.api.probeModUrl(sourceUrl.trim(), forceRefresh);
      setProbeResult(res);
      setSourceUrl(res.canonicalUrl);
      setSourceSite(res.sourceSite);
      if (res.sourceExternalId) {
        setSourceExternalId(res.sourceExternalId);
      } else if (res.sourceSite !== 'curseforge') {
        setSourceExternalId(null);
      }
      if (res.directDownloadStatus !== 'unknown') {
        setDirectDownloadStatus(res.directDownloadStatus);
      }
      if (res.title && (!name.trim() || !nameDirty)) {
        setName(res.title);
      }
      if (res.author && (!author.trim() || !authorDirty)) {
        setAuthor(res.author);
      }
      if (res.version) {
        setRemoteVersion(res.version);
      }
      if (res.updatedAt) {
        setRemoteUpdatedAt(res.updatedAt);
      }
    } catch (err) {
      setProbeResult({
        ok: false,
        canonicalUrl: sourceUrl.trim(),
        sourceSite,
        sourceExternalId: null,
        title: null,
        author: null,
        version: null,
        updatedAt: null,
        directDownloadStatus: 'unknown',
        requiresBrowser: true,
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setProbingUrl(false);
    }
  };

  const handleRemoveFileFromSelection = (fileId: number) => {
    setSelectedFileIds((prev) => {
      const next = new Set(prev);
      next.delete(fileId);
      return next;
    });
    if (editing) {
      setUnlinkedIds((prev) => new Set(prev).add(fileId));
      // If unlinking a file from a folder-owned mod, switch preview to manifest mode
      if (ownershipMode === 'folder') {
        setOwnershipMode('manifest');
      }
    }
  };

  const handleAddFileToSelection = (file: ModFileRecord) => {
    const nextFolders = [...selectedFilesList.map((f) => f.folderRelPath), file.folderRelPath];
    setSelectedFileIds((prev) => new Set(prev).add(file.id));
    setUnlinkedIds((prev) => {
      const next = new Set(prev);
      next.delete(file.id);
      return next;
    });
    if (!installDirDirty) {
      setInstallRelDir(computeCommonFolderRelPath(nextFolders));
    } else if (!installRelDir.trim() && file.folderRelPath) {
      setInstallRelDir(file.folderRelPath);
    }
  };

  const handleIncludeSiblingFolderFiles = () => {
    setSelectedFileIds((prev) => {
      const next = new Set(prev);
      for (const f of siblingFolderFiles) next.add(f.id);
      return next;
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      if (modalMode === 'attach_files' && targetExistingModId > 0) {
        const ids = Array.from(selectedFileIds);
        if (ids.length === 0) return;
        await onAttachToExisting(targetExistingModId, ids);
        onClose();
        return;
      }

      if (modalMode === 'update_existing' && targetExistingModId > 0) {
        const existingMod = trackedMods.find((m) => m.id === targetExistingModId);
        if (!existingMod) return;
        const cleanUrl = sourceUrl.trim() ? normalizeModSourceUrl(sourceUrl.trim()) : '';
        await onSave(
          {
            name: name.trim() || existingMod.name,
            author: author.trim() || existingMod.author,
            installRelDir: existingMod.installRelDir,
            ownershipMode: existingMod.ownershipMode,
            sourceSite,
            sourceUrl: cleanUrl,
            sourceExternalId,
            installedVersion: existingMod.installedVersion,
            remoteVersion,
            remoteUpdatedAt,
            directDownloadStatus,
            notes: existingMod.notes,
          },
          existingMod.id,
          {
            checkImmediately: Boolean(cleanUrl) && checkOnSave,
            sourceChanged: true,
          }
        );
        onClose();
        return;
      }

      if (!name.trim()) return;
      const cleanUrl = sourceUrl.trim() ? normalizeModSourceUrl(sourceUrl.trim()) : '';

      const sourceChanged = Boolean(
        editing &&
          (canonicalSourceUrlKey(cleanUrl) !== canonicalSourceUrlKey(editing.sourceUrl) ||
            sourceSite !== editing.sourceSite ||
            sourceExternalId !== editing.sourceExternalId ||
            (sourceFilePattern.trim() || null) !== (editing.sourceFilePattern ?? null))
      );

      const originalFileIds = editing
        ? new Set(allFiles.filter((f) => f.trackedModId === editing.id).map((f) => f.id))
        : new Set<number>();
      const newlyAttached = Array.from(selectedFileIds).filter((id) => !originalFileIds.has(id));
      const removedIds = Array.from(unlinkedIds).filter((id) => originalFileIds.has(id));

      const existingDepUrlByName = new Map(
        (editing?.dependencies ?? []).map((d) => [d.name.trim().toLowerCase(), d.url ?? null])
      );
      const parsedDependencies = dependenciesText
        .split(/[,;\n]+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((depName) => ({
          name: depName,
          url: existingDepUrlByName.get(depName.toLowerCase()) ?? null,
        }));

      const looseRootFileIds = selectedFilesList
        .filter((f) => f.folderRelPath === '')
        .map((f) => f.id);
      const cleanMoveTarget = sanitizeFolderSegment(moveLooseRootFolder);

      await onSave(
        {
          name: name.trim(),
          author: author.trim(),
          installRelDir: installRelDir.trim(),
          ownershipMode,
          sourceSite,
          sourceUrl: cleanUrl,
          sourceExternalId,
          sourceFilePattern: sourceFilePattern.trim() || null,
          installedVersion: installedVersion.trim() || null,
          remoteVersion,
          remoteUpdatedAt,
          directDownloadStatus,
          notes: notes.trim(),
          dependencies: parsedDependencies,
          fileIds: Array.from(selectedFileIds),
        },
        editing?.id,
        {
          checkImmediately: Boolean(cleanUrl) && checkOnSave,
          attachFileIds: newlyAttached,
          unlinkFileIds: removedIds,
          sourceChanged,
          moveRootFilesToFolder:
            moveLooseRootChecked && looseRootFileIds.length > 0 && cleanMoveTarget
              ? { fileIds: looseRootFileIds, targetFolder: cleanMoveTarget }
              : null,
        }
      );
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteMatchClick = async () => {
    if (!editing || !onDeleteMatch) return;
    setRemoving(true);
    try {
      await onDeleteMatch(editing.id);
      onClose();
    } finally {
      setRemoving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-5">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-2xl max-h-[92vh] rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between shrink-0">
          <div>
            <h2 className="text-sm font-bold text-slate-100 flex items-center gap-2">
              <Link2 className="w-4 h-4 text-emerald-400" />
              {editing
                ? `Fix / Edit Match: ${editing.name}`
                : prefillFromBrowser
                  ? 'Link Browser Page to Local Mod'
                  : 'Assign Update Match to Mod'}
            </h2>
            <p className="text-[11px] text-slate-400 mt-0.5">
              {editing
                ? 'Re-match to a different CurseForge project or site URL, unlink wrong files, or remove the match.'
                : 'Link local files to CurseForge, wicked.cc, LoversLab, Patreon, GitHub, or any creator page for update tracking.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-slate-800 text-slate-400 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
          {/* Mode Switcher when linking files or linking from open browser page */}
          {(canAttachToExisting || canUpdateExistingFromBrowser) && (
            <div className="flex items-center gap-1.5 p-1 rounded-lg bg-slate-950 border border-slate-800">
              <button
                type="button"
                onClick={() => setModalMode('create')}
                className={`flex-1 py-1.5 px-3 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                  modalMode === 'create'
                    ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/40'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Create New Match
              </button>
              {canAttachToExisting && (
                <button
                  type="button"
                  onClick={() => setModalMode('attach_files')}
                  className={`flex-1 py-1.5 px-3 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                    modalMode === 'attach_files'
                      ? 'bg-sky-500/20 text-sky-200 border border-sky-500/40'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Attach Files to Existing Tracked Mod
                </button>
              )}
              {canUpdateExistingFromBrowser && (
                <button
                  type="button"
                  onClick={() => setModalMode('update_existing')}
                  className={`flex-1 py-1.5 px-3 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                    modalMode === 'update_existing'
                      ? 'bg-amber-500/20 text-amber-200 border border-amber-500/40'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Fix Source on Existing Tracked Mod
                </button>
              )}
            </div>
          )}

          {/* Mode: Attach Files to Existing Tracked Mod */}
          {modalMode === 'attach_files' ? (
            <div className="space-y-3 p-4 rounded-xl bg-slate-950/70 border border-slate-800">
              <div className="text-slate-200 font-semibold">
                Choose which tracked mod should own these {selectedFilesList.length} file(s):
              </div>
              <select
                value={targetExistingModId}
                onChange={(e) => setTargetExistingModId(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-slate-100 text-xs"
              >
                {trackedMods.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} {m.author ? `by ${m.author}` : ''} ({m.sourceSite} • Mods/
                    {m.installRelDir || '(root)'})
                  </option>
                ))}
              </select>
              <div className="rounded-lg bg-slate-900/70 border border-slate-800 p-2.5 max-h-40 overflow-y-auto space-y-1">
                {selectedFilesList.map((f) => (
                  <div
                    key={f.id}
                    className="flex items-center justify-between gap-2 text-[11px] text-slate-300"
                  >
                    <span className="truncate font-mono">{f.relPath}</span>
                    <button
                      type="button"
                      onClick={() => handleRemoveFileFromSelection(f.id)}
                      className="text-slate-500 hover:text-rose-300 cursor-pointer shrink-0"
                      title="Remove from list"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
              <p className="text-[11px] text-slate-500">
                If any selected file was previously matched to another mod, it will be reassigned
                cleanly without touching files on disk.
              </p>
            </div>
          ) : modalMode === 'update_existing' ? (
            /* Mode: Re-point an existing tracked mod to the currently open browser page */
            <div className="space-y-3 p-4 rounded-xl bg-slate-950/70 border border-slate-800">
              <div className="text-slate-200 font-semibold">
                Re-link an existing tracked mod to this browser page:
              </div>
              <select
                value={targetExistingModId}
                onChange={(e) => setTargetExistingModId(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-slate-100 text-xs"
              >
                {trackedMods.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ({m.sourceSite} • Mods/{m.installRelDir || '(root)'})
                  </option>
                ))}
              </select>
              <div className="rounded-lg bg-emerald-950/30 border border-emerald-500/30 p-3 space-y-1 text-[11px]">
                <div className="text-emerald-300 font-semibold">New Source Page Detected:</div>
                <div className="text-slate-200 truncate">{sourceUrl}</div>
                <div className="text-slate-400">
                  Platform: <strong className="text-slate-200">{sourceSite}</strong>
                  {remoteVersion && (
                    <>
                      {' '}
                      • Detected Latest:{' '}
                      <strong className="text-emerald-300">{remoteVersion}</strong>
                    </>
                  )}
                </div>
              </div>
            </div>
          ) : (
            /* Mode: Create New Match OR Edit/Fix Existing Match */
            <>
              {/* Quick CurseForge Search Panel (Fix Wrong Match or Match CurseForge by Name) */}
              <div className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-slate-200 font-semibold flex items-center gap-1.5">
                    <Search className="w-3.5 h-3.5 text-amber-400" />
                    Search CurseForge Sims 4 Catalog
                  </div>
                  {sourceExternalId && sourceSite === 'curseforge' && (
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-300">
                      CF ID #{sourceExternalId}
                    </span>
                  )}
                </div>

                {hasCurseForgeApiKey ? (
                  <>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={cfQuery}
                        onChange={(e) => {
                          setCfQuery(e.target.value);
                          if (cfError) setCfError(null);
                          if (cfResults && cfResults.length === 0) setCfResults(null);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void handleSearchCurseForge();
                          }
                        }}
                        placeholder="Search by mod name, CurseForge URL, or project ID..."
                        className="flex-1 px-2.5 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-slate-100"
                      />
                      <button
                        type="button"
                        disabled={cfSearching || !cfQuery.trim()}
                        onClick={() => void handleSearchCurseForge()}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-amber-500/15 hover:bg-amber-500/25 disabled:opacity-40 border border-amber-500/35 text-amber-200 font-medium cursor-pointer shrink-0"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${cfSearching ? 'animate-spin' : ''}`} />
                        {cfSearching ? 'Searching...' : 'Search CF'}
                      </button>
                    </div>

                    {cfError && (
                      <div className="text-[11px] text-rose-300 flex items-center gap-1.5">
                        <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                        <span>{cfError}</span>
                      </div>
                    )}

                    {cfResults && (
                      <div className="rounded-lg border border-slate-800 bg-slate-900/90 max-h-52 overflow-y-auto divide-y divide-slate-800/80">
                        {cfResults.length === 0 ? (
                          <div className="p-3 text-center text-slate-500 text-[11px]">
                            No CurseForge Sims 4 mods found for &ldquo;{cfSearchedQuery}&rdquo;. Try
                            a shorter name, or paste a URL from another site below.
                          </div>
                        ) : (
                          cfResults.map((item) => (
                            <div
                              key={item.cfModId}
                              className="p-2.5 flex items-center gap-2.5 hover:bg-slate-800/60"
                            >
                              {item.logoUrl && (
                                <img
                                  src={item.logoUrl}
                                  alt={item.name}
                                  className="w-8 h-8 rounded object-cover bg-slate-950 border border-slate-800 shrink-0"
                                />
                              )}
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="font-semibold text-slate-100 truncate">
                                    {item.name}
                                  </span>
                                  <span className="text-[11px] text-slate-400">
                                    by {item.author}
                                  </span>
                                  {item.directDownloadStatus === 'allowed' ? (
                                    <span className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.2 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                                      <Zap className="w-2.5 h-2.5" /> Direct API
                                    </span>
                                  ) : item.directDownloadStatus === 'opt_out' ? (
                                    <span className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.2 rounded bg-slate-800 text-amber-300 border border-amber-500/30">
                                      <ShieldAlert className="w-2.5 h-2.5" /> Browser Only
                                    </span>
                                  ) : null}
                                </div>
                                <div className="text-[10px] text-slate-500 truncate">
                                  {item.latestVersion ? `Latest: ${item.latestVersion} • ` : ''}
                                  {item.summary}
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => handleSelectCurseForgeMatch(item)}
                                className="px-2.5 py-1 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-[11px] cursor-pointer shrink-0"
                              >
                                Select Match
                              </button>
                            </div>
                          ))
                        )}
                      </div>
                    )}
                  </>
                ) : (
                  <p className="text-[11px] text-slate-500">
                    Add your optional CurseForge API key in Settings to search CurseForge directly
                    here, or paste any mod page URL below (wicked.cc, LoversLab, Patreon, GitHub,
                    etc.).
                  </p>
                )}
              </div>

              {/* Any-Site Source URL + Fetch Details */}
              <div className="space-y-2 p-3.5 rounded-xl bg-slate-950/70 border border-slate-800">
                <label className="block text-slate-200 font-semibold">
                  Source Page URL (wicked.cc, LoversLab, CurseForge, Patreon, Mod The Sims, TSR, Sim File Share, MediaFire, etc.)
                </label>
                <div className="flex gap-2">
                  <input
                    value={sourceUrl}
                    onChange={(e) => handleUrlChange(e.target.value)}
                    placeholder="https://www.loverslab.com/files/file/... or https://wicked.cc/..."
                    className="flex-1 px-2.5 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-slate-100"
                  />
                  <button
                    type="button"
                    disabled={!sourceUrl.trim() || probingUrl}
                    onClick={() => void handleProbeUrl(Boolean(probeResult?.fromCache))}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-sky-500/15 hover:bg-sky-500/25 disabled:opacity-40 border border-sky-500/35 text-sky-200 font-medium cursor-pointer shrink-0"
                    title={
                      probeResult?.fromCache
                        ? 'Re-scrape this URL from the web instead of using cached session metadata'
                        : 'Auto-detect mod title, author, and latest version from this URL'
                    }
                  >
                    {probeResult?.fromCache ? (
                      <RefreshCw className={`w-3.5 h-3.5 ${probingUrl ? 'animate-spin' : ''}`} />
                    ) : (
                      <Globe className={`w-3.5 h-3.5 ${probingUrl ? 'animate-spin' : ''}`} />
                    )}
                    {probingUrl
                      ? 'Fetching...'
                      : probeResult?.fromCache
                        ? 'Re-fetch'
                        : 'Fetch Info'}
                  </button>
                </div>

                {probeResult && (
                  <div
                    className={`rounded-lg border px-3 py-2 text-[11px] flex items-start justify-between gap-2 ${
                      probeResult.ok
                        ? 'border-emerald-500/35 bg-emerald-950/30 text-emerald-200'
                        : 'border-amber-500/35 bg-amber-950/30 text-amber-200'
                    }`}
                  >
                    <div className="flex items-start gap-1.5">
                      {probeResult.ok ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                      ) : (
                        <AlertCircle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                      )}
                      <span>{probeResult.message}</span>
                    </div>
                    {probeResult.requiresBrowser && onOpenInBrowserUrl && (
                      <button
                        type="button"
                        onClick={() => {
                          onOpenInBrowserUrl(probeResult.canonicalUrl);
                          onClose();
                        }}
                        className="px-2 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-100 font-medium cursor-pointer shrink-0"
                      >
                        Open in Browser
                      </button>
                    )}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3 pt-1">
                  <div>
                    <label className="block text-slate-400 mb-1">Mod Name *</label>
                    <input
                      required
                      value={name}
                      onChange={(e) => {
                        setName(e.target.value);
                        setNameDirty(true);
                      }}
                      placeholder="e.g. WickedWhims or Better Butler"
                      className="w-full px-2.5 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">Author</label>
                    <input
                      value={author}
                      onChange={(e) => {
                        setAuthor(e.target.value);
                        setAuthorDirty(true);
                      }}
                      placeholder="e.g. TURBODRIVER"
                      className="w-full px-2.5 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-slate-100"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-slate-400 mb-1">Source Platform</label>
                    <select
                      value={sourceSite}
                      onChange={(e) => {
                        const next = e.target.value as SourceSite;
                        setSourceSite(next);
                        if (next !== 'curseforge') {
                          setSourceExternalId(null);
                          setDirectDownloadStatus('unknown');
                        }
                      }}
                      className="w-full px-2.5 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-slate-100"
                    >
                      <option value="wickedcc">wicked.cc</option>
                      <option value="loverslab">LoversLab</option>
                      <option value="curseforge">CurseForge</option>
                      <option value="patreon">Patreon</option>
                      <option value="modthesims">Mod The Sims</option>
                      <option value="tsr">The Sims Resource</option>
                      <option value="simfileshare">Sim File Share</option>
                      <option value="mediafire">MediaFire</option>
                      <option value="generic">GitHub / Itch.io / Other URL</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">
                      Current Installed Version
                      {remoteVersion && (
                        <span className="ml-1.5 text-[10px] text-emerald-400 font-mono">
                          (latest: {remoteVersion})
                        </span>
                      )}
                    </label>
                    <input
                      value={installedVersion}
                      onChange={(e) => setInstalledVersion(e.target.value)}
                      placeholder="e.g. v184b or 2.4 (leave blank if unsure)"
                      className="w-full px-2.5 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-slate-100"
                    />
                  </div>
                </div>

                {/* Optional Per-File Download Matcher for Multi-File Pages (LoversLab, Patreon, GitHub) */}
                {sourceSite !== 'curseforge' && (
                  <div className="space-y-1.5 pt-0.5">
                    <label className="block text-slate-400">
                      Target Download Filename Pattern{' '}
                      <span className="text-[10px] text-slate-500 font-normal">
                        (optional — for pages with multiple zips like Core + Career)
                      </span>
                    </label>
                    <input
                      value={sourceFilePattern}
                      onChange={(e) => setSourceFilePattern(e.target.value)}
                      placeholder="e.g. AWE-Core or AWE-ActorAndProducerCareers"
                      className="w-full px-2.5 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-slate-100 font-mono text-[11px]"
                    />
                    {(unassignedRemoteFiles.length > 0 || assignedRemoteFiles.length > 0) && (
                      <div className="space-y-1.5 pt-1">
                        {unassignedRemoteFiles.length > 0 ? (
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-[10px] text-slate-500">
                              {assignedRemoteFiles.length > 0
                                ? `Unassigned files (${unassignedRemoteFiles.length}):`
                                : 'Detected files:'}
                            </span>
                            {unassignedRemoteFiles.map((rf) => {
                              const stem = deriveDownloadPatternStem(rf.fileName);
                              const isSelected =
                                sourceFilePattern.trim().toLowerCase() ===
                                (stem || rf.fileName).toLowerCase();
                              return (
                                <button
                                  key={rf.fileName}
                                  type="button"
                                  onClick={() => {
                                    setSourceFilePattern(stem || rf.fileName);
                                    if (rf.version) setRemoteVersion(rf.version);
                                    if (rf.updatedAt) setRemoteUpdatedAt(rf.updatedAt);
                                  }}
                                  className={`px-2 py-0.5 rounded-full border text-[10px] font-mono cursor-pointer transition-colors ${
                                    isSelected
                                      ? 'bg-sky-500/25 border-sky-400/60 text-sky-100'
                                      : 'bg-slate-800 hover:bg-sky-500/20 border-slate-700 hover:border-sky-500/40 text-slate-300 hover:text-sky-200'
                                  }`}
                                  title={`Track specifically "${rf.fileName}"${rf.version ? ` (${rf.version})` : ''}${rf.updatedAt ? ` · uploaded ${rf.updatedAt.slice(0, 10)}` : ''}`}
                                >
                                  {rf.fileName}
                                  {rf.updatedAt && (
                                    <span className="ml-1 text-[9px] text-slate-500">
                                      ({rf.updatedAt.slice(0, 10)})
                                    </span>
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        ) : (
                          <div className="text-[10px] text-emerald-400/90">
                            All {assignedRemoteFiles.length} detected download(s) on this page are
                            already assigned to tracked mods.
                          </div>
                        )}

                        {assignedRemoteFiles.length > 0 && (
                          <div className="space-y-1">
                            <button
                              type="button"
                              onClick={() => setShowAssignedDownloads((v) => !v)}
                              className="inline-flex items-center gap-1 text-[10px] text-slate-400 hover:text-slate-200 cursor-pointer"
                            >
                              {showAssignedDownloads ? (
                                <ChevronDown className="w-3 h-3" />
                              ) : (
                                <ChevronRight className="w-3 h-3" />
                              )}
                              {showAssignedDownloads ? 'Hide' : 'Show'}{' '}
                              {assignedRemoteFiles.length} already-assigned download(s)
                            </button>

                            {showAssignedDownloads && (
                              <div className="flex items-center gap-1.5 flex-wrap pl-3 pt-0.5">
                                {assignedRemoteFiles.map(({ file: rf, assignedTo }) => {
                                  const stem = deriveDownloadPatternStem(rf.fileName);
                                  return (
                                    <button
                                      key={rf.fileName}
                                      type="button"
                                      onClick={() => {
                                        setSourceFilePattern(stem || rf.fileName);
                                        if (rf.version) setRemoteVersion(rf.version);
                                        if (rf.updatedAt) setRemoteUpdatedAt(rf.updatedAt);
                                      }}
                                      className="px-2 py-0.5 rounded-full bg-slate-900/80 hover:bg-slate-800 border border-slate-800 hover:border-sky-500/40 text-[10px] font-mono text-slate-500 hover:text-slate-200 cursor-pointer"
                                      title={`Already assigned to: ${assignedTo.join(', ')}. Click to still select "${rf.fileName}".`}
                                    >
                                      {rf.fileName}{' '}
                                      <span className="font-sans text-[9px] text-slate-600">
                                        → {assignedTo[0]}
                                      </span>
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Local Folder & Linked Files Panel */}
              <div className="space-y-2.5 p-3.5 rounded-xl bg-slate-950/70 border border-slate-800">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-slate-200 font-semibold flex items-center gap-1.5">
                    <FolderOpen className="w-3.5 h-3.5 text-emerald-400" />
                    Local Folder &amp; Matched Files ({selectedFilesList.length})
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowAddFilesPicker((v) => !v)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    {showAddFilesPicker ? 'Hide File Picker' : 'Add Files'}
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-slate-400 mb-1">
                      Install Subfolder inside Mods/
                    </label>
                    <input
                      list="plumbob-existing-folders"
                      value={installRelDir}
                      onChange={(e) => {
                        setInstallRelDir(e.target.value);
                        setInstallDirDirty(true);
                      }}
                      placeholder="e.g. LittleMsSam or Noir/Hair"
                      className="w-full px-2.5 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-slate-100"
                    />
                    <datalist id="plumbob-existing-folders">
                      {existingFolders.map((dir) => (
                        <option key={dir} value={dir} />
                      ))}
                    </datalist>
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">Ownership Mode</label>
                    <select
                      value={ownershipMode}
                      onChange={(e) => setOwnershipMode(e.target.value as OwnershipMode)}
                      className="w-full px-2.5 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-slate-100"
                    >
                      <option value="folder">Dedicated Folder (owns whole folder)</option>
                      <option value="manifest">Shared Folder Manifest (specific files)</option>
                    </select>
                  </div>
                </div>

                {/* Shared-parent warning when matched files span subfolders outside installRelDir */}
                {outOfFolderCount > 0 && (
                  <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-amber-500/10 border border-amber-500/35 text-[11px] text-amber-200 flex-wrap">
                    <span className="inline-flex items-center gap-1.5 min-w-0">
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                      <span>
                        {outOfFolderCount} matched file{outOfFolderCount === 1 ? '' : 's'} sit
                        outside <code>Mods/{installRelDir}</code> — use the shared parent folder so
                        updates preserve nested paths.
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setInstallRelDir(sharedFilesFolder);
                        setInstallDirDirty(false);
                      }}
                      className="px-2 py-0.5 rounded bg-amber-500/25 hover:bg-amber-500/35 text-amber-100 font-semibold cursor-pointer shrink-0"
                    >
                      Use shared parent: {sharedFilesFolder || 'Mods/ (root)'}
                    </button>
                  </div>
                )}

                {/* Handy 1-click sibling file inclusion when starting from a single file */}
                {siblingFolderFiles.length > 0 && (
                  <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-sky-500/10 border border-sky-500/30 text-[11px] text-sky-200">
                    <span className="inline-flex items-center gap-1.5">
                      <FileStack className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                      Found {siblingFolderFiles.length} more untracked file(s) in{' '}
                      <code>Mods/{installRelDir}</code>.
                    </span>
                    <button
                      type="button"
                      onClick={handleIncludeSiblingFolderFiles}
                      className="px-2 py-0.5 rounded bg-sky-500/25 hover:bg-sky-500/35 text-sky-100 font-semibold cursor-pointer shrink-0"
                    >
                      + Include All
                    </button>
                  </div>
                )}

                {/* Currently Matched / Selected Files with individual Unlink buttons */}
                {selectedFilesList.length > 0 && (
                  <div className="rounded-lg bg-slate-900/80 border border-slate-800 max-h-36 overflow-y-auto divide-y divide-slate-800/70">
                    {selectedFilesList.map((f) => (
                      <div
                        key={f.id}
                        className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px]"
                      >
                        <span
                          className={`truncate font-mono ${
                            f.isDisabled ? 'text-violet-300 line-through' : 'text-slate-300'
                          }`}
                          title={f.relPath}
                        >
                          {f.relPath}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleRemoveFileFromSelection(f.id)}
                          title="Unlink this file from this mod (file stays on disk)"
                          className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] text-slate-400 hover:text-rose-300 hover:bg-rose-950/60 cursor-pointer shrink-0"
                        >
                          <Unlink className="w-3 h-3" /> Unlink
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {/* Add Files Picker */}
                {showAddFilesPicker && (
                  <div className="rounded-lg border border-slate-700 bg-slate-900 p-2.5 space-y-2">
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={filePickerSearch}
                        onChange={(e) => setFilePickerSearch(e.target.value)}
                        placeholder="Search your untracked Mods/ files (e.g. CRL_)..."
                        className="flex-1 px-2.5 py-1 rounded bg-slate-950 border border-slate-800 text-[11px] text-slate-100"
                      />
                      {filePickerSearch.trim() && pickerAllUntracked.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            const nextFolders = [
                              ...selectedFilesList.map((f) => f.folderRelPath),
                              ...pickerAllUntracked.map((f) => f.folderRelPath),
                            ];
                            setSelectedFileIds((prev) => {
                              const next = new Set(prev);
                              for (const f of pickerAllUntracked) next.add(f.id);
                              return next;
                            });
                            if (!installDirDirty) {
                              setInstallRelDir(computeCommonFolderRelPath(nextFolders));
                            } else if (!installRelDir.trim() && pickerAllUntracked[0]?.folderRelPath) {
                              setInstallRelDir(computeCommonFolderRelPath(pickerAllUntracked.map((f) => f.folderRelPath)));
                            }
                          }}
                          className="px-2.5 py-1 rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/35 text-emerald-200 text-[10px] font-semibold cursor-pointer shrink-0"
                        >
                          + Add all {pickerAllUntracked.length} matching
                        </button>
                      )}
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[10px] text-slate-400">
                      <span>
                        Showing {pickerCandidates.length} of{' '}
                        {showMatchedInPicker
                          ? pickerTotalUntracked + pickerTotalMatched
                          : pickerTotalUntracked}{' '}
                        {showMatchedInPicker ? 'file(s)' : 'untracked file(s)'}
                      </span>
                      {pickerTotalMatched > 0 && (
                        <label className="inline-flex items-center gap-1.5 cursor-pointer hover:text-slate-200 select-none">
                          <input
                            type="checkbox"
                            checked={showMatchedInPicker}
                            onChange={(e) => setShowMatchedInPicker(e.target.checked)}
                            className="rounded border-slate-600 accent-emerald-500"
                          />
                          <span>Show already-matched ({pickerTotalMatched})</span>
                        </label>
                      )}
                    </div>
                    <div className="max-h-40 overflow-y-auto divide-y divide-slate-800/70">
                      {pickerCandidates.length === 0 ? (
                        <div className="py-2 text-center text-[11px] text-slate-500">
                          {pickerTotalMatched > 0 && !showMatchedInPicker
                            ? `No untracked files match — ${pickerTotalMatched} file(s) already matched to other mods (toggle above to view).`
                            : 'No matching files found.'}
                        </div>
                      ) : (
                        pickerCandidates.map((f) => {
                          const ownerName =
                            f.trackedModId !== null
                              ? trackedModNameById.get(f.trackedModId) ?? `Mod #${f.trackedModId}`
                              : null;
                          return (
                            <div
                              key={f.id}
                              className="py-1 px-1 flex items-center justify-between gap-2 text-[11px]"
                            >
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span
                                  className={`truncate font-mono ${
                                    ownerName ? 'text-slate-400' : 'text-slate-300'
                                  }`}
                                  title={f.relPath}
                                >
                                  {f.relPath}
                                </span>
                                {ownerName && (
                                  <span className="px-1.5 py-0.2 rounded bg-slate-800 border border-slate-700 text-[9px] text-amber-300/90 shrink-0">
                                    Matched: {ownerName}
                                  </span>
                                )}
                              </div>
                              <button
                                type="button"
                                onClick={() => handleAddFileToSelection(f)}
                                title={
                                  ownerName
                                    ? `Reassign this file from "${ownerName}" to this match`
                                    : 'Attach this file to this match'
                                }
                                className={`px-2 py-0.5 rounded text-[10px] font-semibold cursor-pointer shrink-0 ${
                                  ownerName
                                    ? 'bg-amber-500/20 hover:bg-amber-500/30 text-amber-200'
                                    : 'bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200'
                                }`}
                              >
                                {ownerName ? '+ Reassign' : '+ Add'}
                              </button>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}

                {/* Optional Phase 8 inline root-file organizer into Mods/<Author>/ */}
                {selectedFilesList.some((f) => f.folderRelPath === '') && author.trim() && (
                  <div className="rounded-lg border border-violet-500/30 bg-violet-500/10 p-2.5 space-y-2">
                    <label className="flex items-center gap-2 text-[11px] text-violet-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={moveLooseRootChecked}
                        onChange={(e) => {
                          setMoveLooseRootChecked(e.target.checked);
                          if (e.target.checked && !moveLooseRootDirty) {
                            const topFolders = Array.from(
                              new Set(
                                existingFolders
                                  .map((f) => f.split('/').filter(Boolean)[0])
                                  .filter(Boolean)
                              )
                            );
                            const matched = findMatchingExistingAuthorFolder(author, topFolders);
                            setMoveLooseRootFolder(matched || sanitizeFolderSegment(author));
                          }
                        }}
                        className="accent-violet-500"
                      />
                      <span>
                        Also move{' '}
                        <strong>
                          {selectedFilesList.filter((f) => f.folderRelPath === '').length}
                        </strong>{' '}
                        loose root file(s) into author folder:
                      </span>
                    </label>
                    {moveLooseRootChecked && (
                      <div className="flex items-center gap-1.5 pl-5">
                        <span className="text-[11px] text-slate-400 font-mono">Mods/</span>
                        <input
                          type="text"
                          value={moveLooseRootFolder}
                          onChange={(e) => {
                            setMoveLooseRootFolder(e.target.value);
                            setMoveLooseRootDirty(true);
                          }}
                          placeholder="AuthorFolder"
                          className="flex-1 px-2 py-1 rounded bg-slate-900 border border-slate-700 text-[11px] text-slate-100 font-mono"
                        />
                        <span className="text-[11px] text-slate-400 font-mono">/</span>
                      </div>
                    )}
                  </div>
                )}

                <div>
                  <label className="block text-slate-400 mb-1">
                    Required Mods / Dependencies{' '}
                    <span className="text-slate-500">(comma-separated — checked in Health &amp; Tools)</span>
                  </label>
                  <input
                    type="text"
                    value={dependenciesText}
                    onChange={(e) => setDependenciesText(e.target.value)}
                    placeholder="e.g. XML Injector, Lot51 Core Library"
                    className="w-full px-2.5 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-slate-100"
                  />
                </div>

                <div>
                  <label className="block text-slate-400 mb-1">Notes</label>
                  <textarea
                    rows={2}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Optional notes (e.g. keep optional addons disabled)"
                    className="w-full px-2.5 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-slate-100 resize-none"
                  />
                </div>
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-slate-800 bg-slate-950/60 flex items-center justify-between gap-3 shrink-0 flex-wrap">
          <div className="flex items-center gap-3">
            {editing && onDeleteMatch && (
              <button
                type="button"
                disabled={removing || saving}
                onClick={() => void handleDeleteMatchClick()}
                title="Remove this match & stop tracking (files in Mods/ are never deleted)"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-rose-200 text-xs font-medium cursor-pointer"
              >
                <Unlink className="w-3.5 h-3.5" />
                {removing ? 'Removing...' : 'Remove Match'}
              </button>
            )}
            {modalMode !== 'attach_files' && sourceUrl.trim() && (
              <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-400 cursor-pointer">
                <input
                  type="checkbox"
                  checked={checkOnSave}
                  onChange={(e) => setCheckOnSave(e.target.checked)}
                  className="accent-emerald-500"
                />
                Check for updates immediately
              </label>
            )}
          </div>

          <div className="flex items-center gap-2 ml-auto">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={
                saving ||
                removing ||
                (modalMode === 'create' && !name.trim()) ||
                (modalMode === 'attach_files' && selectedFileIds.size === 0)
              }
              className="px-4 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-semibold text-xs cursor-pointer"
            >
              {saving
                ? 'Saving...'
                : modalMode === 'attach_files'
                  ? `Attach ${selectedFileIds.size} File(s)`
                  : modalMode === 'update_existing'
                    ? 'Update Match Source'
                    : editing
                      ? 'Save Match Changes'
                      : 'Assign Match'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
