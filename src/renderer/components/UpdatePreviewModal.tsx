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
  FileText,
  ChevronDown,
  ChevronRight,
  Search,
  FolderOpen,
} from 'lucide-react';
import type {
  ApplyUpdateInput,
  BrowserPageMetadata,
  CompanionFileAction,
  DiscoveredPackRecord,
  ModFileRecord,
  OwnershipMode,
  SourceSite,
  TrackedModRecord,
  UpdatePreview,
} from '../../shared/types';
import {
  checkRequirementInstalled,
  computeSubfolderDepth,
  detectSourceSite,
  doesPageMetaMatchArchive,
  extractMeaningfulTokens,
  findMatchingExistingAuthorFolder,
  normalizeModSourceUrl,
  parseArchiveNaming,
  parseDateVersionToIso,
  parseModFileName,
  setOffSuffix,
  stripOffSuffix,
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
  ownedPackCodes?: string[];
  discoveredPacks?: DiscoveredPackRecord[];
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

const PLACEHOLDER_PAGE_TITLE_RE =
  /^(?:downloading(?:\.\.\.|…)?|your download will begin.*|thanks?\s*(?:you\s+)?for\s+downloading.*|javascript\s+is\s+disabled.*|loading(?:\.\.\.|…)?|please wait(?:\.\.\.|…)?|download|files?|the\s+sims\s+resource|tsr|sim\s*file\s*share|file\s*h(?:ost|ous)ing\s+for\s+simmers.*|mediafire)$/i;

function isPlaceholderPageTitle(title: string | null | undefined): boolean {
  const s = (title || '').trim();
  if (!s) return true;
  return PLACEHOLDER_PAGE_TITLE_RE.test(s);
}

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

function shortVariantLabel(allNames: string[], fileName: string): string {
  const stripExt = (n: string) => n.replace(/\.(package|ts4script)(OFF)?$/i, '');
  const stems = allNames.map(stripExt);
  const stem = stripExt(fileName);
  if (stems.length < 2) return stem;

  let prefixLen = stems[0].length;
  for (let i = 1; i < stems.length; i++) {
    let j = 0;
    const max = Math.min(prefixLen, stems[i].length);
    while (j < max && stems[0][j].toLowerCase() === stems[i][j].toLowerCase()) j++;
    prefixLen = j;
  }
  // Snap prefix back to a clean delimiter boundary when possible
  const rawPrefix = stem.slice(0, prefixLen);
  const sepIdx = Math.max(
    rawPrefix.lastIndexOf('_'),
    rawPrefix.lastIndexOf('-'),
    rawPrefix.lastIndexOf(' '),
    rawPrefix.lastIndexOf('.')
  );
  const cleanPrefixLen = sepIdx >= 2 ? sepIdx + 1 : prefixLen;

  let suffixLen = stems[0].length - cleanPrefixLen;
  for (let i = 1; i < stems.length; i++) {
    let j = 0;
    const max = Math.min(suffixLen, stems[i].length - cleanPrefixLen);
    while (
      j < max &&
      stems[0][stems[0].length - 1 - j].toLowerCase() ===
        stems[i][stems[i].length - 1 - j].toLowerCase()
    ) {
      j++;
    }
    suffixLen = j;
  }
  const rawSuffix = suffixLen > 0 ? stem.slice(stem.length - suffixLen) : '';
  const suffixSepIdx = rawSuffix.search(/[_\-\s.]/);
  const cleanSuffixLen = suffixSepIdx >= 0 ? rawSuffix.length - suffixSepIdx : suffixLen;

  const mid = stem
    .slice(cleanPrefixLen, cleanSuffixLen > 0 ? stem.length - cleanSuffixLen : stem.length)
    .replace(/^[\s._-]+|[\s._-]+$/g, '');
  return mid.length >= 2 ? mid : stem;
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
  ownedPackCodes = [],
  discoveredPacks = [],
  onSwitchToNewInstall,
  onOpenRequirementUrl,
  onApply,
  onCancel,
}) => {
  const isNewInstall = preview.trackedModId === null;
  const [switchingToNew, setSwitchingToNew] = useState(false);

  // Analyze archive filename, open browser page metadata, and existing files on disk
  const initialContext = useMemo(() => {
    const archiveNaming = parseArchiveNaming(preview.archiveFileName);
    const rawPageTitle =
      pageMeta?.title && !isPlaceholderPageTitle(pageMeta.title) ? pageMeta.title.trim() : null;
    const usablePageTitle =
      rawPageTitle && pageMeta?.site === 'curseforge'
        ? rawPageTitle.replace(/^download\s+/i, '').trim() || rawPageTitle
        : rawPageTitle;
    const cleanDefaultSourceUrl = defaultSourceUrl ? normalizeModSourceUrl(defaultSourceUrl) : '';

    const metaCheck =
      isNewInstall && pageMeta
        ? doesPageMetaMatchArchive({
            archiveFileName: preview.archiveFileName,
            pageTitle: usablePageTitle,
            pageAuthor: pageMeta.author,
            pageUrl: cleanDefaultSourceUrl || pageMeta.url,
            downloadUrl: downloadOriginUrl,
          })
        : { matches: true, reason: 'not_applicable' };

    const pageMetaSkipped = isNewInstall && Boolean(pageMeta) && !metaCheck.matches;
    const usePageMeta = isNewInstall && Boolean(pageMeta) && metaCheck.matches;

    const initialModName = usePageMeta && usablePageTitle ? usablePageTitle : preview.modName;
    let initialAuthor =
      usePageMeta && pageMeta?.author
        ? pageMeta.author
        : archiveNaming.bracketAuthor || preview.author;

    let initialVersion = usePageMeta
      ? overrideDetectedVersion ?? preview.detectedVersion ?? pageMeta?.version ?? ''
      : overrideDetectedVersion ??
        preview.detectedVersion ??
        (!isNewInstall ? pageMeta?.version ?? '' : '');

    // When updating a tracked mod whose remote version is a newer date than the archive's
    // date stamp (e.g., Patreon post updated Jul 21 without renaming an older Mar 21 zip),
    // prefer the newer remote date so the mod cleanly marks Up to Date after applying.
    if (!isNewInstall && preview.trackedModId !== null) {
      const currentTracked = installedTrackedMods.find((m) => m.id === preview.trackedModId);
      const remoteVer = currentTracked?.remoteVersion?.trim() || '';
      if (remoteVer) {
        if (!initialVersion) {
          initialVersion = remoteVer;
        } else {
          const baseDateIso = parseDateVersionToIso(initialVersion);
          const remoteDateIso = parseDateVersionToIso(remoteVer);
          if (baseDateIso && remoteDateIso && remoteDateIso > baseDateIso) {
            initialVersion = remoteVer;
          }
        }
      }
    }

    const initialSourceUrl = pageMetaSkipped
      ? isUsableMirrorUrl(downloadOriginUrl)
        ? normalizeModSourceUrl(downloadOriginUrl)
        : ''
      : cleanDefaultSourceUrl;

    // For new installs, check if incoming archive files ALREADY exist on disk in an existing
    // Mods/ subfolder (e.g., 22 SYB_Lift_*.package files already inside Mods/Syboulette/)
    let matchedFileFolder: string | null = null;
    let matchedFileCount = 0;
    if (isNewInstall && installedFiles.length > 0) {
      const cleanPreviewDir = toPosixRelPath(preview.targetRelDir);
      const incomingEntries = preview.items
        .filter((i) => i.action !== 'remove')
        .map((i) => {
          const rel = toPosixRelPath(i.targetActiveRelPath);
          const suffix =
            cleanPreviewDir && rel.toLowerCase().startsWith(`${cleanPreviewDir.toLowerCase()}/`)
              ? rel.slice(cleanPreviewDir.length + 1)
              : rel.split('/').pop() ?? rel;
          const fileName = suffix.split('/').pop() ?? suffix;
          const nestedDir = suffix.includes('/') ? suffix.slice(0, suffix.lastIndexOf('/')) : '';
          const parsed = parseModFileName(fileName);
          return {
            id: i.id,
            activeNameLower: stripOffSuffix(fileName).toLowerCase(),
            canonicalLower: parsed?.canonicalName.toLowerCase() ?? null,
            nestedDirLower: nestedDir.toLowerCase(),
          };
        });

      if (incomingEntries.length > 0) {
        const byActiveName = new Map<string, typeof incomingEntries>();
        const byCanonical = new Map<string, typeof incomingEntries>();
        for (const entry of incomingEntries) {
          const aList = byActiveName.get(entry.activeNameLower) ?? [];
          aList.push(entry);
          byActiveName.set(entry.activeNameLower, aList);
          if (entry.canonicalLower) {
            const cList = byCanonical.get(entry.canonicalLower) ?? [];
            cList.push(entry);
            byCanonical.set(entry.canonicalLower, cList);
          }
        }

        const folderMatchIds = new Map<string, { display: string; ids: Set<string>; exactCount: number }>();
        for (const f of installedFiles) {
          const fActiveLower = stripOffSuffix(f.fileName).toLowerCase();
          const fCanonLower = f.canonicalName.toLowerCase();
          const exactHits = byActiveName.get(fActiveLower) ?? [];
          const hits = exactHits.length > 0 ? exactHits : (byCanonical.get(fCanonLower) ?? []);
          if (hits.length === 0) continue;

          const fFolder = toPosixRelPath(f.folderRelPath);
          for (const hit of hits) {
            let candidateDir = fFolder;
            if (hit.nestedDirLower) {
              const fLower = fFolder.toLowerCase();
              if (fLower === hit.nestedDirLower) {
                candidateDir = '';
              } else if (fLower.endsWith(`/${hit.nestedDirLower}`)) {
                candidateDir = fFolder.slice(0, fFolder.length - hit.nestedDirLower.length - 1);
              }
            }
            const key = candidateDir.toLowerCase();
            let bucket = folderMatchIds.get(key);
            if (!bucket) {
              bucket = { display: candidateDir, ids: new Set<string>(), exactCount: 0 };
              folderMatchIds.set(key, bucket);
            }
            if (!bucket.ids.has(hit.id)) {
              bucket.ids.add(hit.id);
              if (exactHits.length > 0) bucket.exactCount += 1;
            }
          }
        }

        let best: { display: string; count: number; exactCount: number } | null = null;
        for (const bucket of folderMatchIds.values()) {
          const count = bucket.ids.size;
          if (
            !best ||
            count > best.count ||
            (count === best.count && bucket.exactCount > best.exactCount) ||
            (count === best.count &&
              bucket.exactCount === best.exactCount &&
              bucket.display !== '' &&
              best.display === '')
          ) {
            best = { display: bucket.display, count, exactCount: bucket.exactCount };
          }
        }

        if (best && best.count > 0) {
          matchedFileFolder = best.display;
          matchedFileCount = best.count;
        }
      }
    }

    // Check if an existing folder in Mods/ matches the creator/author (e.g. "Noir" for "Noir and Dark Sims 4")
    const matchedAuthorFolder = isNewInstall
      ? findMatchingExistingAuthorFolder(initialAuthor, existingFolders)
      : null;

    let initialPlacement: FolderPlacementMode = 'dedicated';
    let initialParentFolder = existingFolders[0] ?? '';
    let initialExistingSelectedDir = matchedAuthorFolder ?? existingFolders[0] ?? '';
    const defaultChildName = sanitizeSubfolderLeaf(archiveNaming.cleanTitle) || preview.targetRelDir;
    let initialChildSubfolder = defaultChildName;
    let initialTargetDir = preview.targetRelDir;

    if (isNewInstall && matchedFileFolder !== null) {
      initialPlacement = 'existing_shared';
      initialExistingSelectedDir = matchedFileFolder;
      initialTargetDir = matchedFileFolder;
      if (matchedFileFolder) {
        initialParentFolder = matchedFileFolder;
        if (!initialAuthor) {
          initialAuthor = matchedFileFolder.split('/')[0];
        }
      }
    } else if (isNewInstall && matchedAuthorFolder) {
      initialParentFolder = matchedAuthorFolder;
      initialExistingSelectedDir = matchedAuthorFolder;
      const containsScriptFile = preview.items.some((i) => i.fileType === 'ts4script');
      if (preview.items.length > 1 && !containsScriptFile) {
        // Multi-file CC set (no scripts) by an existing author -> neatly group inside Author/SetName/
        initialPlacement = 'existing_subfolder';
        initialTargetDir = toPosixRelPath(`${matchedAuthorFolder}/${defaultChildName}`);
      } else {
        // Single file OR script-bearing mod by an existing author -> keep safely at depth 1 inside Author/
        initialPlacement = 'existing_shared';
        initialTargetDir = matchedAuthorFolder;
      }
    }

    return {
      archiveNaming,
      usablePageTitle,
      cleanDefaultSourceUrl,
      pageMetaSkipped,
      initialModName,
      initialAuthor,
      initialVersion,
      initialSourceUrl,
      matchedFileFolder,
      matchedFileCount,
      matchedAuthorFolder,
      initialPlacement,
      initialExistingSelectedDir,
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
    installedTrackedMods,
    installedFiles,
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
    initialContext.initialExistingSelectedDir
  );
  const [parentSelectedDir, setParentSelectedDir] = useState(initialContext.initialParentFolder);
  const [childSubfolder, setChildSubfolder] = useState(initialContext.initialChildSubfolder);
  const [customDir, setCustomDir] = useState(initialContext.initialTargetDir);
  const [updateTargetDir, setUpdateTargetDir] = useState(preview.targetRelDir);

  // User per-file overrides for disabled state, inclusion, readme expansion, and extra folder cleanup
  const [disabledOverrides, setDisabledOverrides] = useState<Record<string, boolean>>({});
  const [excludedIds, setExcludedIds] = useState<Set<string>>(() => new Set());
  const [expandedReadmePaths, setExpandedReadmePaths] = useState<Set<string>>(
    () => new Set((preview.readmeFiles ?? []).filter((f) => f.isUrgent).map((f) => f.relPath))
  );
  const [showFolderFiles, setShowFolderFiles] = useState(false);
  const [folderFilesSearch, setFolderFilesSearch] = useState('');
  const [extraRemoveSet, setExtraRemoveSet] = useState<Set<string>>(() => new Set());
  const [companionActions, setCompanionActions] = useState<Record<string, CompanionFileAction>>(
    () => ({})
  );
  const [companionsExpanded, setCompanionsExpanded] = useState(true);
  const [flattenDeepScripts, setFlattenDeepScripts] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const existingFolderSet = useMemo(
    () => new Set(existingFolders.map((f) => toPosixRelPath(f).toLowerCase())),
    [existingFolders]
  );

  const installedByActiveRelPath = useMemo(() => {
    const map = new Map<string, ModFileRecord>();
    for (const f of installedFiles) {
      map.set(stripOffSuffix(toPosixRelPath(f.relPath)).toLowerCase(), f);
    }
    return map;
  }, [installedFiles]);

  const trackedModNameById = useMemo(() => {
    const map = new Map<number, string>();
    for (const m of installedTrackedMods) {
      map.set(m.id, m.name);
    }
    return map;
  }, [installedTrackedMods]);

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
      setSourceUrl(isUsableMirrorUrl(downloadOriginUrl) ? normalizeModSourceUrl(downloadOriginUrl) : '');
    } else {
      // Switch to open browser page metadata
      setUsingOpenPageMeta(true);
      setModName(initialContext.usablePageTitle || preview.modName);
      setAuthor(pageMeta.author || preview.author);
      setVersion(preview.detectedVersion ?? pageMeta.version ?? '');
      setSourceUrl(initialContext.cleanDefaultSourceUrl);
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

  const flattenScriptBaseDir = useMemo(
    () =>
      toPosixRelPath(targetRelDir)
        .split('/')
        .filter(Boolean)
        .slice(0, 1)
        .join('/'),
    [targetRelDir]
  );

  const effectiveItems = useMemo(() => {
    const cleanTargetDir = toPosixRelPath(targetRelDir);
    const cleanPreviewDir = toPosixRelPath(preview.targetRelDir);
    const dirChanged = cleanTargetDir !== cleanPreviewDir;

    // First pass: resolve base active paths after any target-folder change
    const baseActiveByItemId = new Map<string, string>();
    for (const item of preview.items) {
      let activeRelPath = item.targetActiveRelPath;
      if (item.action !== 'remove' && dirChanged) {
        const suffix =
          cleanPreviewDir &&
          activeRelPath.toLowerCase().startsWith(`${cleanPreviewDir.toLowerCase()}/`)
            ? activeRelPath.slice(cleanPreviewDir.length + 1)
            : activeRelPath.split('/').pop() ?? activeRelPath;
        activeRelPath = toPosixRelPath(cleanTargetDir ? `${cleanTargetDir}/${suffix}` : suffix);
      }
      baseActiveByItemId.set(item.id, activeRelPath);
    }

    // Optional 1-click Flatten Deep Scripts (relocates depth>1 .ts4script + paired .package in same subfolder)
    if (flattenDeepScripts) {
      const deepScriptSubdirs = new Set<string>();
      for (const item of preview.items) {
        if (item.action === 'remove' || excludedIds.has(item.id)) continue;
        const activeRel = baseActiveByItemId.get(item.id) ?? item.targetActiveRelPath;
        if (item.fileType === 'ts4script' && computeSubfolderDepth(activeRel) > 1) {
          const idx = activeRel.lastIndexOf('/');
          if (idx > 0) deepScriptSubdirs.add(activeRel.slice(0, idx).toLowerCase());
        }
      }
      if (deepScriptSubdirs.size > 0) {
        const occupied = new Set(
          Array.from(baseActiveByItemId.values()).map((p) => p.toLowerCase())
        );
        for (const item of preview.items) {
          if (item.action === 'remove' || excludedIds.has(item.id)) continue;
          const activeRel = baseActiveByItemId.get(item.id) ?? item.targetActiveRelPath;
          const idx = activeRel.lastIndexOf('/');
          if (idx <= 0) continue;
          const sub = activeRel.slice(0, idx).toLowerCase();
          if (!deepScriptSubdirs.has(sub)) continue;
          const fileBase = activeRel.slice(idx + 1);
          const flatRel = toPosixRelPath(
            flattenScriptBaseDir ? `${flattenScriptBaseDir}/${fileBase}` : fileBase
          );
          if (
            flatRel.toLowerCase() !== activeRel.toLowerCase() &&
            !occupied.has(flatRel.toLowerCase())
          ) {
            occupied.delete(activeRel.toLowerCase());
            occupied.add(flatRel.toLowerCase());
            baseActiveByItemId.set(item.id, flatRel);
          }
        }
      }
    }

    return preview.items.map((item) => {
      const isExcluded = excludedIds.has(item.id);
      const activeRelPath = baseActiveByItemId.get(item.id) ?? item.targetActiveRelPath;
      const pathChanged = activeRelPath.toLowerCase() !== item.targetActiveRelPath.toLowerCase();

      // Live detection of existing untracked (or sibling) files on disk at the target path
      const existingOnDisk =
        item.action === 'add'
          ? installedByActiveRelPath.get(stripOffSuffix(activeRelPath).toLowerCase())
          : undefined;

      const effectiveAction = existingOnDisk
        ? existingOnDisk.isDisabled
          ? 'keep_disabled'
          : 'replace'
        : item.action;

      const defaultWillBeDisabled = existingOnDisk
        ? existingOnDisk.isDisabled
        : item.willBeDisabled;

      const willBeDisabled =
        disabledOverrides[item.id] !== undefined
          ? disabledOverrides[item.id]
          : defaultWillBeDisabled;

      const matchedFromRelPath = existingOnDisk ? existingOnDisk.relPath : item.matchedFromRelPath;

      let liveMatchDetail: string | null = null;
      if (existingOnDisk) {
        const ownerName =
          existingOnDisk.trackedModId !== null &&
          existingOnDisk.trackedModId !== preview.trackedModId
            ? trackedModNameById.get(existingOnDisk.trackedModId)
            : null;
        if (ownerName) {
          liveMatchDetail = `Replaces existing file (tracked by ${ownerName})`;
        } else if (existingOnDisk.isDisabled) {
          liveMatchDetail = 'Matched existing disabled (*OFF) file on disk';
        } else {
          liveMatchDetail = 'Matched existing file on disk';
        }
      }

      const finalRelPath =
        effectiveAction === 'remove'
          ? item.finalRelPath
          : setOffSuffix(activeRelPath, willBeDisabled);
      const depth =
        effectiveAction === 'remove' ? item.depth : computeSubfolderDepth(activeRelPath);
      const depthWarning =
        effectiveAction === 'remove'
          ? false
          : dirChanged || pathChanged
            ? item.fileType === 'ts4script'
              ? depth > 1
              : depth > 5
            : item.depthWarning;

      return {
        ...item,
        action: effectiveAction,
        matchedFromRelPath,
        liveMatchDetail,
        willBeDisabled,
        finalRelPath,
        depth,
        depthWarning,
        isExcluded,
      };
    });
  }, [
    preview.items,
    preview.targetRelDir,
    preview.trackedModId,
    targetRelDir,
    flattenDeepScripts,
    flattenScriptBaseDir,
    disabledOverrides,
    excludedIds,
    installedByActiveRelPath,
    trackedModNameById,
  ]);

  // Evaluate mutually exclusive in-archive variant conflicts live against user's ON/OFF/Skip state
  const conflictGroupStates = useMemo(() => {
    const groups = preview.inArchiveConflicts ?? [];
    if (groups.length === 0) return [];
    const byId = new Map(effectiveItems.map((i) => [i.id, i]));
    const getItemName = (i: (typeof effectiveItems)[number]) =>
      i.targetActiveRelPath.split('/').pop() ?? i.targetActiveRelPath;
    return groups
      .map((group) => {
        const items = group.itemIds
          .map((id) => byId.get(id))
          .filter((x): x is (typeof effectiveItems)[number] => Boolean(x));
        const enabledItems = items.filter((i) => !i.isExcluded && !i.willBeDisabled);
        const itemNames = items.map(getItemName);
        return {
          group,
          groupKey: group.itemIds.join('|'),
          items,
          enabledItems,
          hasConflict: enabledItems.length >= 2,
          itemNames: new Map(items.map((i) => [i.id, getItemName(i)])),
          shortLabels: new Map(
            items.map((i) => [i.id, shortVariantLabel(itemNames, getItemName(i))])
          ),
        };
      })
      .filter((g) => g.items.length >= 2);
  }, [preview.inArchiveConflicts, effectiveItems]);

  const conflictingItemIds = useMemo(() => {
    const ids = new Set<string>();
    for (const g of conflictGroupStates) {
      if (g.hasConflict) {
        for (const item of g.enabledItems) ids.add(item.id);
      }
    }
    return ids;
  }, [conflictGroupStates]);

  // Build destination folder file inspector (files sitting in targetRelDir not already in the diff table)
  const otherFolderFiles = useMemo(() => {
    const cleanTargetDir = toPosixRelPath(targetRelDir);
    const cleanTargetLower = cleanTargetDir.toLowerCase();

    const handledRelPaths = new Set<string>();
    for (const item of effectiveItems) {
      const fPosix = toPosixRelPath(item.finalRelPath).toLowerCase();
      handledRelPaths.add(fPosix);
      handledRelPaths.add(stripOffSuffix(fPosix));
      if (item.matchedFromRelPath) {
        const mPosix = toPosixRelPath(item.matchedFromRelPath).toLowerCase();
        handledRelPaths.add(mPosix);
        handledRelPaths.add(stripOffSuffix(mPosix));
      }
    }

    // Specific tokens describing THIS mod (excluding folder name tokens so shared author folders
    // like "Syboulette" or "SpinningPlumbobs" don't flag unrelated sibling sets as related)
    const folderTokens = new Set(extractMeaningfulTokens(cleanTargetDir));
    const rawContextTokens = new Set<string>([
      ...extractMeaningfulTokens(modName),
      ...extractMeaningfulTokens(preview.archiveFileName),
    ]);
    for (const item of preview.items) {
      if (item.action === 'remove') continue;
      const itemFileName = item.targetActiveRelPath.split('/').pop() ?? item.targetActiveRelPath;
      for (const t of extractMeaningfulTokens(itemFileName)) rawContextTokens.add(t);
    }
    const specificTokens = Array.from(rawContextTokens).filter((t) => !folderTokens.has(t));
    const effectiveContextTokens = specificTokens.length > 0 ? specificTokens : Array.from(rawContextTokens);

    const possiblyRelated: Array<{ file: ModFileRecord; displayRel: string }> = [];
    const otherUntracked: Array<{ file: ModFileRecord; displayRel: string }> = [];
    const otherTracked: Array<{ file: ModFileRecord; displayRel: string; ownerName: string }> = [];

    for (const f of installedFiles) {
      const fFolder = toPosixRelPath(f.folderRelPath);
      const fFolderLower = fFolder.toLowerCase();
      const inTarget =
        cleanTargetLower === ''
          ? fFolderLower === ''
          : fFolderLower === cleanTargetLower || fFolderLower.startsWith(`${cleanTargetLower}/`);
      if (!inTarget) continue;

      const fRelLower = toPosixRelPath(f.relPath).toLowerCase();
      if (handledRelPaths.has(fRelLower) || handledRelPaths.has(stripOffSuffix(fRelLower))) {
        continue;
      }

      const displayRel =
        cleanTargetDir && fRelLower.startsWith(`${cleanTargetLower}/`)
          ? toPosixRelPath(f.relPath).slice(cleanTargetDir.length + 1)
          : toPosixRelPath(f.relPath);

      if (f.trackedModId !== null && f.trackedModId !== preview.trackedModId) {
        otherTracked.push({
          file: f,
          displayRel,
          ownerName: trackedModNameById.get(f.trackedModId) ?? `Mod #${f.trackedModId}`,
        });
        continue;
      }

      const fileTokens = extractMeaningfulTokens(f.fileName).filter((t) => !folderTokens.has(t));
      const isRelated =
        effectiveContextTokens.length > 0 &&
        fileTokens.some((ft) =>
          effectiveContextTokens.some(
            (ct) =>
              ft === ct ||
              (ft.length >= 4 && ct.startsWith(ft)) ||
              (ct.length >= 4 && ft.startsWith(ct))
          )
        );

      if (isRelated) {
        possiblyRelated.push({ file: f, displayRel });
      } else {
        otherUntracked.push({ file: f, displayRel });
      }
    }

    const byRel = (a: { displayRel: string }, b: { displayRel: string }) =>
      a.displayRel.localeCompare(b.displayRel);
    possiblyRelated.sort(byRel);
    otherUntracked.sort(byRel);
    otherTracked.sort(byRel);

    const allRelSet = new Set<string>([
      ...possiblyRelated.map((x) => x.file.relPath),
      ...otherUntracked.map((x) => x.file.relPath),
      ...otherTracked.map((x) => x.file.relPath),
    ]);

    return {
      possiblyRelated,
      otherUntracked,
      otherTracked,
      totalCount: possiblyRelated.length + otherUntracked.length + otherTracked.length,
      allRelSet,
    };
  }, [
    targetRelDir,
    effectiveItems,
    installedFiles,
    modName,
    preview.archiveFileName,
    preview.items,
    preview.trackedModId,
    trackedModNameById,
  ]);

  const validExtraRemovals = useMemo(
    () => Array.from(extraRemoveSet).filter((rel) => otherFolderFiles.allRelSet.has(rel)),
    [extraRemoveSet, otherFolderFiles.allRelSet]
  );

  const liveDepthWarnings = useMemo(
    () => effectiveItems.filter((i) => !i.isExcluded && i.action !== 'remove' && i.depthWarning).length,
    [effectiveItems]
  );

  const hasDeepScriptWarning = useMemo(
    () =>
      effectiveItems.some(
        (i) => !i.isExcluded && i.action !== 'remove' && i.fileType === 'ts4script' && i.depth > 1
      ),
    [effectiveItems]
  );

  const nonDepthWarnings = useMemo(
    () => preview.warnings.filter((w) => !w.includes('max subfolder depth')),
    [preview.warnings]
  );

  const counts = useMemo(() => {
    let keptDisabled = 0;
    let replaced = 0;
    let added = 0;
    let removed = validExtraRemovals.length;
    for (const item of effectiveItems) {
      if (item.isExcluded) continue;
      if (item.action === 'remove') removed += 1;
      else if (item.action === 'add') added += 1;
      else if (item.willBeDisabled) keptDisabled += 1;
      else replaced += 1;
    }
    return { keptDisabled, replaced, added, removed };
  }, [effectiveItems, validExtraRemovals.length]);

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
      status: checkRequirementInstalled(
        req,
        installedTrackedMods,
        installedFiles,
        ownedPackCodes,
        discoveredPacks
      ),
    }));
  }, [pageMeta?.requirements, installedTrackedMods, installedFiles, ownedPackCodes, discoveredPacks]);

  const toggleItemDisabled = (item: { id: string; willBeDisabled: boolean }) => {
    setDisabledOverrides((prev) => ({ ...prev, [item.id]: !item.willBeDisabled }));
  };

  const keepOnlyVariantOn = (groupItemIds: string[], keepId: string) => {
    setDisabledOverrides((prev) => {
      const next = { ...prev };
      for (const id of groupItemIds) {
        next[id] = id !== keepId;
      }
      return next;
    });
    setExcludedIds((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const id of groupItemIds) {
        if (next.has(id)) {
          next.delete(id);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  };

  const toggleItemExcluded = (id: string) => {
    setExcludedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleReadmeExpanded = (relPath: string) => {
    setExpandedReadmePaths((prev) => {
      const next = new Set(prev);
      if (next.has(relPath)) next.delete(relPath);
      else next.add(relPath);
      return next;
    });
  };

  const toggleExtraRemove = (relPath: string) => {
    setExtraRemoveSet((prev) => {
      const next = new Set(prev);
      if (next.has(relPath)) next.delete(relPath);
      else next.add(relPath);
      return next;
    });
  };

  const handleConfirm = async () => {
    setApplying(true);
    setError(null);
    try {
      const cleanUrl = sourceUrl ? normalizeModSourceUrl(sourceUrl) : '';
      const site: SourceSite = cleanUrl ? detectSourceSite(cleanUrl) : 'generic';
      await onApply({
        previewId: preview.previewId,
        targetRelDir,
        modName,
        author,
        sourceUrl: cleanUrl,
        sourceSite: site,
        sourceExternalId: pageMeta?.sourceExternalId ?? null,
        dependencies: pageMeta?.requirements?.length ? pageMeta.requirements : undefined,
        newVersion: version.trim() || null,
        ownershipMode: effectiveOwnershipMode,
        disabledOverrides,
        excludedIds: Array.from(excludedIds),
        extraRemoveRelPaths: validExtraRemovals,
        flattenDeepScripts,
        companionActions:
          Object.keys(companionActions).length > 0 ? companionActions : undefined,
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
                  Checked against your Mods/ folder &amp; owned Sims 4 packs
                </span>
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                {checkedRequirements.map(({ req, status }) => {
                  const statusLabel =
                    status.kind === 'base_game'
                      ? 'Base Game'
                      : status.kind === 'pack'
                        ? status.installed
                          ? `Owned (${status.packCode})`
                          : `Pack not owned (${status.packCode})`
                        : status.installed
                          ? 'Installed'
                          : status.disabledOnly
                            ? 'Disabled (*OFF)'
                            : 'Not detected';
                  const statusTitle =
                    status.kind === 'base_game'
                      ? 'Included with The Sims 4 Base Game'
                      : status.kind === 'pack'
                        ? status.installed
                          ? `Marked as owned in Settings (${status.matchedBy})`
                          : `${status.matchedBy ?? req.name} is not marked as owned — auto-detect or check your Sims 4 packs in Settings`
                        : status.installed
                          ? `Found in your Mods folder (${status.matchedBy})`
                          : status.disabledOnly
                            ? `Found in Mods folder, but currently disabled (*OFF): ${status.matchedBy}`
                            : 'Not detected in your Mods folder — make sure this requirement is installed';
                  return (
                  <div
                    key={req.name}
                    title={statusTitle}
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
                    <span className="text-[10px] opacity-80">{statusLabel}</span>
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
                  );
                })}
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

          {(nonDepthWarnings.length > 0 || liveDepthWarnings > 0) && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-950/40 p-3 space-y-1.5">
              {nonDepthWarnings.map((w, i) => (
                <div key={i} className="text-xs text-amber-200 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <span>{w}</span>
                </div>
              ))}
              {liveDepthWarnings > 0 && (
                <div className="text-xs text-amber-200 flex items-center justify-between gap-3 flex-wrap">
                  <div className="flex items-start gap-2 min-w-0 flex-1">
                    <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                    <span>
                      {liveDepthWarnings} file(s) would exceed Sims 4&apos;s max subfolder depth (
                      <code>.ts4script</code> max 1 subfolder deep). Choose a shallower folder or
                      flatten deep scripts before applying.
                    </span>
                  </div>
                  {hasDeepScriptWarning && !flattenDeepScripts && (
                    <button
                      type="button"
                      onClick={() => setFlattenDeepScripts(true)}
                      className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-[11px] cursor-pointer shrink-0"
                      title={`Move deep .ts4script files (and paired .package files in the same subfolder) up into Mods/${flattenScriptBaseDir || '(root)'}`}
                    >
                      <FolderTree className="w-3.5 h-3.5" />
                      1-Click Fix: Flatten to Mods/{flattenScriptBaseDir || '(root)'}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {flattenDeepScripts && (
            <div className="rounded-lg border border-emerald-500/35 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-200 flex items-center justify-between gap-2 flex-wrap">
              <span className="flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                Deep <code>.ts4script</code> files (and paired packages) will be flattened to{' '}
                <code>Mods/{flattenScriptBaseDir || '(root)'}/</code> (depth 1).
              </span>
              <button
                type="button"
                onClick={() => setFlattenDeepScripts(false)}
                className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-[11px] cursor-pointer"
              >
                Undo Flatten
              </button>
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
                        {existingSelectedDir &&
                          !existingFolders.includes(existingSelectedDir) && (
                            <option value={existingSelectedDir}>{existingSelectedDir}/</option>
                          )}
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

                {isNewInstall && initialContext.matchedFileFolder !== null && (
                  <div className="text-[11px] text-sky-300/95 flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                    <span>
                      Matched {initialContext.matchedFileCount} existing file
                      {initialContext.matchedFileCount === 1 ? '' : 's'} already in{' '}
                      <code className="text-sky-200">
                        {initialContext.matchedFileFolder || 'Mods/ (root)'}
                        {initialContext.matchedFileFolder ? '/' : ''}
                      </code>{' '}
                      — defaulted to Shared Folder mode so existing files are replaced safely with a
                      rollback backup.
                    </span>
                  </div>
                )}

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

          {/* Compatibility & Sim Rig Conflict Warning against Active Vault Mods */}
          {(preview.compatibilityWarnings ?? []).length > 0 && (
            <div className="space-y-2">
              {(preview.compatibilityWarnings ?? []).map((w) => (
                <div
                  key={w.ruleId}
                  className="rounded-xl border border-rose-500/45 bg-rose-950/35 px-3.5 py-2.5 text-xs space-y-1"
                >
                  <div className="flex items-center gap-2 font-semibold text-rose-200 flex-wrap">
                    <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0" />
                    <span>{w.title}</span>
                    <span className="text-[10px] px-1.5 py-0.2 rounded bg-rose-500/20 border border-rose-500/40 text-rose-200 font-normal">
                      Conflicts with {w.activeTriggerLabel}
                    </span>
                  </div>
                  <p className="text-[11px] text-rose-100/85 leading-relaxed">{w.explanation}</p>
                  <div className="text-[11px] text-rose-300 font-mono">
                    Flagged file(s) in archive: {w.matchedArchiveFiles.join(', ')}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Creator ReadMe / Instruction Files Included in Archive */}
          {(preview.readmeFiles ?? []).length > 0 && (
            <div className="rounded-xl border border-slate-800 bg-slate-950/75 overflow-hidden">
              <div className="px-3.5 py-2 border-b border-slate-800/80 flex items-center justify-between gap-2 text-[11px]">
                <div className="flex items-center gap-1.5 font-semibold text-slate-200">
                  <FileText className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                  <span>
                    Creator ReadMe &amp; Instructions ({(preview.readmeFiles ?? []).length})
                  </span>
                </div>
                <span className="text-[10px] text-slate-500">
                  Shown for reference — not copied into Mods/
                </span>
              </div>
              <div className="divide-y divide-slate-800/70">
                {(preview.readmeFiles ?? []).map((rf) => {
                  const isExpanded = expandedReadmePaths.has(rf.relPath);
                  const canExpand = rf.content !== null;
                  return (
                    <div
                      key={rf.relPath}
                      className={rf.isUrgent ? 'bg-amber-950/20' : 'bg-transparent'}
                    >
                      <div className="px-3.5 py-2 flex items-center justify-between gap-2 text-xs">
                        <button
                          type="button"
                          onClick={() => {
                            if (canExpand) toggleReadmeExpanded(rf.relPath);
                            else void window.api.openStagedFile(rf.stagedAbsPath);
                          }}
                          className="flex items-center gap-2 min-w-0 text-left flex-1 cursor-pointer hover:text-white"
                        >
                          {canExpand ? (
                            isExpanded ? (
                              <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            )
                          ) : (
                            <FileText className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          )}
                          <span className="font-mono text-[11px] text-slate-200 truncate">
                            {rf.relPath}
                          </span>
                          {rf.isUrgent && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-500/40 text-amber-200 text-[10px] font-semibold shrink-0">
                              <AlertTriangle className="w-2.5 h-2.5" />
                              Please Read
                            </span>
                          )}
                          {!canExpand && (
                            <span className="text-[10px] text-slate-500 shrink-0">
                              ({(rf.fileName.split('.').pop() || 'doc').toUpperCase()} document)
                            </span>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => void window.api.openStagedFile(rf.stagedAbsPath)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[10px] text-slate-300 hover:text-white shrink-0 cursor-pointer"
                        >
                          <ExternalLink className="w-2.5 h-2.5" />
                          Open File
                        </button>
                      </div>
                      {canExpand && isExpanded && (
                        <div className="px-4 pb-3 pt-0.5">
                          <div className="rounded-lg border border-slate-800 bg-slate-900/80 p-3 max-h-44 overflow-y-auto whitespace-pre-wrap break-words text-[11px] leading-relaxed text-slate-200 font-sans">
                            {rf.content || '(Empty text file)'}
                          </div>
                          {rf.truncated && (
                            <div className="mt-1 text-[10px] text-slate-400 flex items-center justify-between">
                              <span>Preview truncated at 16 KB.</span>
                              <button
                                type="button"
                                onClick={() => void window.api.openStagedFile(rf.stagedAbsPath)}
                                className="text-sky-400 hover:text-sky-300 cursor-pointer"
                              >
                                Open full file externally
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Optional Bundled Companion Files (.cfg / MCCC / Tray) — Safe Opt-In */}
          {(preview.companionFiles ?? []).length > 0 && (
            <div className="rounded-xl border border-amber-500/30 bg-slate-950/75 overflow-hidden">
              <div className="px-3.5 py-2 border-b border-slate-800/80 flex items-center justify-between gap-2 text-[11px]">
                <button
                  type="button"
                  onClick={() => setCompanionsExpanded((v) => !v)}
                  className="flex items-center gap-1.5 font-semibold text-amber-200 cursor-pointer"
                >
                  {companionsExpanded ? (
                    <ChevronDown className="w-3.5 h-3.5 text-amber-400" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5 text-amber-400" />
                  )}
                  <span>
                    Optional Bundled Config / Companion Files ({(preview.companionFiles ?? []).length})
                  </span>
                </button>
                <span className="text-[10px] text-slate-400">
                  Skipped by default — opt in only if needed (backed up before writing)
                </span>
              </div>
              {companionsExpanded && (
                <div className="divide-y divide-slate-800/70">
                  {(preview.companionFiles ?? []).map((cf) => {
                    const action = companionActions[cf.id] ?? 'skip';
                    const setAct = (next: CompanionFileAction) =>
                      setCompanionActions((prev) => ({ ...prev, [cf.id]: next }));
                    return (
                      <div
                        key={cf.id}
                        className="px-3.5 py-2.5 flex items-start justify-between gap-3 flex-wrap text-xs"
                      >
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span
                              className={`text-[10px] px-1.5 py-0.2 rounded font-semibold uppercase ${
                                cf.kind === 'mccc_config'
                                  ? 'bg-violet-500/20 text-violet-200 border border-violet-500/35'
                                  : cf.kind === 'tray_file'
                                    ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/35'
                                    : 'bg-sky-500/20 text-sky-200 border border-sky-500/35'
                              }`}
                            >
                              {cf.kind === 'mccc_config'
                                ? 'MCCC Config'
                                : cf.kind === 'tray_file'
                                  ? 'Tray File'
                                  : 'Config'}
                            </span>
                            <span className="font-mono text-[11px] text-slate-100 truncate">
                              {cf.archiveRelPath}
                            </span>
                            <span className="text-[10px] text-slate-500">
                              → <code>{cf.suggestedTargetLabel}</code>
                            </span>
                          </div>
                          {cf.note && (
                            <div
                              className={`text-[11px] ${
                                cf.targetExistsOnDisk ? 'text-amber-300/90' : 'text-slate-400'
                              }`}
                            >
                              {cf.note}
                            </div>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                          <button
                            type="button"
                            onClick={() => void window.api.openStagedFile(cf.stagedAbsPath)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[10px] text-slate-300 cursor-pointer"
                          >
                            <ExternalLink className="w-2.5 h-2.5" />
                            Inspect
                          </button>
                          <button
                            type="button"
                            onClick={() => setAct('skip')}
                            className={`px-2 py-1 rounded text-[10px] font-medium border cursor-pointer ${
                              action === 'skip'
                                ? 'bg-slate-700 border-slate-500 text-white'
                                : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            Skip
                          </button>
                          {cf.targetExistsOnDisk ? (
                            <>
                              {cf.canSafeJsonMerge && (
                                <button
                                  type="button"
                                  onClick={() => setAct('merge_json')}
                                  className={`px-2 py-1 rounded text-[10px] font-medium border cursor-pointer ${
                                    action === 'merge_json'
                                      ? 'bg-emerald-500/25 border-emerald-400/60 text-emerald-100'
                                      : 'bg-slate-900 border-slate-800 text-emerald-300 hover:bg-emerald-500/15'
                                  }`}
                                >
                                  Safe JSON Merge
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setAct('backup_and_replace')}
                                className={`px-2 py-1 rounded text-[10px] font-medium border cursor-pointer ${
                                  action === 'backup_and_replace'
                                    ? 'bg-amber-500/25 border-amber-400/60 text-amber-100'
                                    : 'bg-slate-900 border-slate-800 text-amber-300 hover:bg-amber-500/15'
                                }`}
                              >
                                Backup &amp; Replace
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setAct('install')}
                              className={`px-2 py-1 rounded text-[10px] font-medium border cursor-pointer ${
                                action === 'install'
                                  ? 'bg-emerald-500/25 border-emerald-400/60 text-emerald-100'
                                  : 'bg-slate-900 border-slate-800 text-emerald-300 hover:bg-emerald-500/15'
                              }`}
                            >
                              {cf.targetScope === 'tray' ? 'Install to Tray/' : 'Copy Config'}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Mutually Exclusive In-Archive Variant Conflict Warning & 1-Click Helper */}
          {conflictGroupStates.length > 0 && (
            <div className="space-y-2">
              {conflictGroupStates.map(
                ({ group, groupKey, items, enabledItems, hasConflict, itemNames, shortLabels }) => (
                  <div
                    key={groupKey}
                    className={`rounded-xl border px-3.5 py-3 text-xs space-y-2 ${
                      hasConflict
                        ? 'border-amber-500/50 bg-amber-950/35 text-amber-100'
                        : 'border-emerald-500/35 bg-emerald-950/20 text-emerald-100'
                    }`}
                  >
                    <div className="flex items-start gap-2">
                      {hasConflict ? (
                        <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                      ) : (
                        <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                      )}
                      <div className="space-y-0.5 min-w-0 flex-1">
                        <div className="font-semibold">
                          {hasConflict
                            ? `Conflicting Mod Variants Detected (${enabledItems.length} Enabled) — Only 1 Should Be ON`
                            : enabledItems.length === 1
                              ? `Variant Selected: ${shortLabels.get(enabledItems[0].id) ?? itemNames.get(enabledItems[0].id)} (Others Kept OFF)`
                              : 'Conflicting Mod Variants — All Currently Disabled/Skipped'}
                        </div>
                        <p className="text-[11px] opacity-85">
                          {hasConflict ? (
                            <>
                              These packages inside the archive modify{' '}
                              <strong>{group.sharedResourceCount}</strong> of the same Sims 4
                              resources and are likely mutually exclusive flavors. Pick 1 to keep{' '}
                              <strong>ON</strong> — the others will be installed as{' '}
                              <code>.packageOFF</code> so Plumbob Vault remembers your choice on
                              future updates.
                            </>
                          ) : (
                            <>
                              Keeping unused flavors installed as <code>.packageOFF</code> lets
                              Plumbob Vault preserve your preferred flavor automatically on future
                              updates. Click any option below to switch.
                            </>
                          )}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 flex-wrap pl-6">
                      {items.map((variant) => {
                        const vName = itemNames.get(variant.id) ?? variant.targetActiveRelPath;
                        const label = shortLabels.get(variant.id) ?? vName;
                        const isOnlyActive =
                          !hasConflict &&
                          enabledItems.length === 1 &&
                          enabledItems[0].id === variant.id;
                        return (
                          <button
                            key={variant.id}
                            type="button"
                            onClick={() => keepOnlyVariantOn(group.itemIds, variant.id)}
                            title={`Set ${vName} to ON and set its conflicting sibling(s) to OFF (.packageOFF)`}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold border cursor-pointer ${
                              isOnlyActive
                                ? 'bg-emerald-500/25 border-emerald-400/50 text-emerald-100'
                                : hasConflict
                                  ? 'bg-amber-500/20 hover:bg-amber-500/35 border-amber-400/45 text-amber-100'
                                  : 'bg-slate-800/80 hover:bg-slate-700 border-slate-700 text-slate-200'
                            }`}
                          >
                            <Power className="w-3 h-3" />
                            {isOnlyActive ? `Keeping ${label} ON` : `Keep only ${label} ON`}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )
              )}
            </div>
          )}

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
                {counts.removed} Removed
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
                  const isConflicting = conflictingItemIds.has(item.id);
                  return (
                    <tr
                      key={item.id}
                      className={`${
                        item.isExcluded
                          ? 'opacity-40 bg-slate-950/60'
                          : isConflicting
                            ? 'bg-amber-950/20'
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
                            Replace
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
                          {isConflicting && !isRemove && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-200 border border-amber-500/40 text-[10px] font-sans font-semibold">
                              Flavor Conflict
                            </span>
                          )}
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
                        {item.liveMatchDetail
                          ? item.liveMatchDetail
                          : item.matchReason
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

          {/* Collapsible Destination Folder Inspector & Optional Leftover Cleanup */}
          {otherFolderFiles.totalCount > 0 && (
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 overflow-hidden">
              <button
                type="button"
                onClick={() => setShowFolderFiles((prev) => !prev)}
                className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs hover:bg-slate-900/70 cursor-pointer text-left"
              >
                <div className="flex items-center gap-2 min-w-0 flex-wrap">
                  {showFolderFiles ? (
                    <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  )}
                  <FolderOpen className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span className="font-semibold text-slate-200">
                    Other Existing Files in Mods/
                    {targetRelDir ? `${targetRelDir}/` : '(root)'} ({otherFolderFiles.totalCount})
                  </span>
                  {otherFolderFiles.possiblyRelated.length > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/35 text-amber-200 text-[10px] font-semibold">
                      {otherFolderFiles.possiblyRelated.length} possibly related
                    </span>
                  )}
                  {validExtraRemovals.length > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-rose-500/20 border border-rose-500/40 text-rose-200 text-[10px] font-semibold">
                      {validExtraRemovals.length} marked for removal
                    </span>
                  )}
                </div>
                <span className="text-[10px] text-slate-500 shrink-0">
                  {showFolderFiles ? 'Hide' : 'Inspect / Remove Old Leftovers'}
                </span>
              </button>

              {showFolderFiles && (
                <div className="border-t border-slate-800 p-3 space-y-2.5">
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <p className="text-[11px] text-slate-400">
                      Other files currently in this destination folder (untouched unless you mark
                      them for removal). Any removed file is backed up for 1-Click Rollback.
                    </p>
                    {otherFolderFiles.totalCount > 8 && (
                      <div className="relative min-w-[200px]">
                        <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={folderFilesSearch}
                          onChange={(e) => setFolderFilesSearch(e.target.value)}
                          placeholder="Filter folder files..."
                          className="w-full pl-8 pr-2.5 py-1 rounded-md bg-slate-900 border border-slate-700 text-[11px] text-slate-200 placeholder:text-slate-500"
                        />
                      </div>
                    )}
                  </div>

                  {(() => {
                    const q = folderFilesSearch.trim().toLowerCase();
                    const matchesSearch = (rel: string, owner?: string) =>
                      !q ||
                      rel.toLowerCase().includes(q) ||
                      (owner ? owner.toLowerCase().includes(q) : false);

                    const relFiltered = otherFolderFiles.possiblyRelated.filter((x) =>
                      matchesSearch(x.displayRel)
                    );
                    const untrackedFiltered = otherFolderFiles.otherUntracked.filter((x) =>
                      matchesSearch(x.displayRel)
                    );
                    const trackedFiltered = otherFolderFiles.otherTracked.filter((x) =>
                      matchesSearch(x.displayRel, x.ownerName)
                    );

                    const shownTotal =
                      relFiltered.length + untrackedFiltered.length + trackedFiltered.length;

                    if (shownTotal === 0) {
                      return (
                        <div className="text-[11px] text-slate-500 py-2 text-center">
                          No files match &ldquo;{folderFilesSearch}&rdquo;.
                        </div>
                      );
                    }

                    const renderRow = (
                      file: ModFileRecord,
                      displayRel: string,
                      badge: 'related' | 'untracked' | 'tracked',
                      ownerName?: string
                    ) => {
                      const marked = extraRemoveSet.has(file.relPath);
                      return (
                        <div
                          key={file.relPath}
                          className={`px-3 py-1.5 flex items-center justify-between gap-3 text-[11px] ${
                            marked
                              ? 'bg-rose-950/30'
                              : badge === 'related'
                                ? 'bg-amber-950/15'
                                : 'bg-slate-900/35'
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0 flex-wrap">
                            <span
                              className={`font-mono truncate ${
                                marked
                                  ? 'line-through text-rose-300'
                                  : file.isDisabled
                                    ? 'text-violet-300'
                                    : 'text-slate-200'
                              }`}
                              title={file.relPath}
                            >
                              {displayRel}
                            </span>
                            {file.isDisabled && (
                              <span className="px-1.5 py-0.5 rounded bg-violet-500/20 text-violet-200 text-[10px]">
                                OFF
                              </span>
                            )}
                            {badge === 'related' && (
                              <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-200 text-[10px] font-medium">
                                Possibly Related
                              </span>
                            )}
                            {badge === 'tracked' && ownerName && (
                              <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 border border-slate-700 text-[10px]">
                                Tracked by: {ownerName}
                              </span>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() => toggleExtraRemove(file.relPath)}
                            className={`px-2 py-0.5 rounded text-[10px] font-medium shrink-0 border cursor-pointer ${
                              marked
                                ? 'bg-rose-500/25 hover:bg-rose-500/35 border-rose-400/50 text-rose-100'
                                : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-300 hover:text-rose-200'
                            }`}
                          >
                            {marked ? 'Undo Remove' : 'Mark for Removal'}
                          </button>
                        </div>
                      );
                    };

                    return (
                      <div className="rounded-lg border border-slate-800 max-h-60 overflow-y-auto divide-y divide-slate-800/70">
                        {relFiltered.map((x) => renderRow(x.file, x.displayRel, 'related'))}
                        {untrackedFiltered.map((x) => renderRow(x.file, x.displayRel, 'untracked'))}
                        {trackedFiltered.map((x) =>
                          renderRow(x.file, x.displayRel, 'tracked', x.ownerName)
                        )}
                      </div>
                    );
                  })()}
                </div>
              )}
            </div>
          )}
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
              disabled={
                applying ||
                (effectiveItems.every((i) => i.isExcluded) && validExtraRemovals.length === 0)
              }
              className="px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 text-xs font-bold cursor-pointer"
            >
              {applying
                ? 'Applying...'
                : isNewInstall
                  ? counts.replaced > 0 || counts.keptDisabled > 0
                    ? 'Install & Replace Matched Files'
                    : 'Install Mod'
                  : 'Apply Update & Keep Disabled States'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
