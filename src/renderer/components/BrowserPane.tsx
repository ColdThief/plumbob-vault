import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  RotateCw,
  X,
  ScanSearch,
  Link2,
  Download,
  Lock,
  Trash2,
  ExternalLink,
  CheckCircle2,
  ShieldCheck,
  ShieldOff,
  ShieldAlert,
  ListChecks,
  ChevronLeft,
  ChevronRight,
  Copy,
  Check,
  BellOff,
  GitCompare,
  EyeOff,
  FolderOpen,
  Plus,
  RefreshCw,
  KeyRound,
  Square,
  FastForward,
} from 'lucide-react';
import type {
  AdBlockerStatus,
  BrowserCatalogItem,
  CreatorCatalogCacheRecord,
  CreatorCollectionCompareResult,
  CreatorCompareEntry,
  DownloadEvent,
  ModFileRecord,
  PatreonCollectionLink,
  TrackedModRecord,
} from '../../shared/types';
import { canonicalSourceUrlKey } from '../../shared/normalize';
import type { ElectronWebviewElement } from '../env';

export interface BrowserNavRequest {
  url: string;
  nonce: number;
  restoreCompareAuthor?: string | null;
}

export interface BrowserPaneHandle {
  goBackInBrowser: (minIndex?: number) => Promise<boolean>;
  goForwardInBrowser: () => Promise<boolean>;
  getHistoryIndex: () => Promise<number>;
}

interface BrowserPaneProps {
  visible: boolean;
  navRequest: BrowserNavRequest;
  trackedMods: TrackedModRecord[];
  allFiles?: ModFileRecord[];
  activeModId: number | null;
  downloads: DownloadEvent[];
  adBlockerStatus: AdBlockerStatus | null;
  queueMods: TrackedModRecord[];
  queueIndex: number;
  autoInspectQueue: boolean;
  onQueueNavigate: (index: number) => void;
  onExitQueue: () => void;
  onIgnoreQueueModPaywalled?: (mod: TrackedModRecord) => Promise<void>;
  onToggleAutoInspectQueue: (enabled: boolean) => void;
  onSelectActiveMod: (id: number | null) => void;
  onInspectResult: (trackedModId: number, webContentsId: number) => Promise<void>;
  onAutoSyncLoadedPage: (webContentsId: number, loadedUrl: string) => Promise<void>;
  onEntryNavigationSettled?: (historyIndex: number) => void;
  onLinkPageToMod: (webContentsId: number) => Promise<void>;
  onOpenCompletedDownload: (dl: DownloadEvent) => void;
  onClearSession: () => void;
  onToggleAdBlocker: (enabled: boolean) => Promise<void>;
  onAllowPopupOnce: (url: string) => Promise<void>;
  onDismissBlockedPopup: () => Promise<void>;
  onLinkUntrackedCompareItem?: (entry: CreatorCompareEntry, authorName: string) => void;
  onCompareCacheChanged?: () => void;
}

const BOOKMARKS = [
  { label: 'wicked.cc', url: 'https://wicked.cc/', cls: 'text-pink-300 border-pink-500/30 bg-pink-500/10' },
  {
    label: 'LoversLab Sims 4',
    url: 'https://www.loverslab.com/files/category/161-the-sims-4/',
    cls: 'text-rose-300 border-rose-500/30 bg-rose-500/10',
  },
  {
    label: 'CurseForge Sims 4',
    url: 'https://www.curseforge.com/sims4',
    cls: 'text-amber-300 border-amber-500/30 bg-amber-500/10',
  },
  {
    label: 'Patreon',
    url: 'https://www.patreon.com/',
    cls: 'text-orange-300 border-orange-500/30 bg-orange-500/10',
  },
];

export const BrowserPane = forwardRef<BrowserPaneHandle, BrowserPaneProps>(
  (
    {
      visible,
      navRequest,
      trackedMods,
      allFiles = [],
      activeModId,
      downloads,
      adBlockerStatus,
      queueMods,
      queueIndex,
      autoInspectQueue,
      onQueueNavigate,
      onExitQueue,
      onIgnoreQueueModPaywalled,
      onToggleAutoInspectQueue,
      onSelectActiveMod,
      onInspectResult,
      onAutoSyncLoadedPage,
      onEntryNavigationSettled,
      onLinkPageToMod,
      onOpenCompletedDownload,
      onClearSession,
      onToggleAdBlocker,
      onAllowPopupOnce,
      onDismissBlockedPopup,
      onLinkUntrackedCompareItem,
      onCompareCacheChanged,
    },
    ref
  ) => {
    const webviewRef = useRef<ElectronWebviewElement | null>(null);
    // Keep <webview src> fixed on initial mount so React re-renders never overwrite navigation state
    const initialMountSrcRef = useRef(navRequest.url || 'https://wicked.cc/');
    const lastHandledNonceRef = useRef(navRequest.nonce);

    const [addressInput, setAddressInput] = useState(navRequest.url);
    const [isLoading, setIsLoading] = useState(false);
    const [canGoBack, setCanGoBack] = useState(false);
    const [canGoForward, setCanGoForward] = useState(false);
    const [inspecting, setInspecting] = useState(false);
    const [comparingCatalog, setComparingCatalog] = useState(false);
    const [compareResult, setCompareResult] = useState<CreatorCollectionCompareResult | null>(null);
    const [compareAccumItems, setCompareAccumItems] = useState<BrowserCatalogItem[]>([]);
    const [comparePagesScanned, setComparePagesScanned] = useState(0);
    const [compareNextPageUrl, setCompareNextPageUrl] = useState<string | null>(null);
    const [compareHasNextButton, setCompareHasNextButton] = useState(false);
    const [comparePatreonPostsUrl, setComparePatreonPostsUrl] = useState<string | null>(null);
    const [comparePatreonCollections, setComparePatreonCollections] = useState<
      PatreonCollectionLink[]
    >([]);
    const [hideLockedCompare, setHideLockedCompare] = useState(false);
    const [compareFilter, setCompareFilter] = useState<
      'missing' | 'installed_untracked' | 'installed_tracked' | 'ignored'
    >('missing');
    const [hoverTargetUrl, setHoverTargetUrl] = useState('');
    const [passkeyTipDismissed, setPasskeyTipDismissed] = useState(false);
    const [confirmResetPages, setConfirmResetPages] = useState(false);
    const [autoMergingStatus, setAutoMergingStatus] = useState<string | null>(null);
    const [autoScanningAll, setAutoScanningAll] = useState(false);
    const autoScanAllRef = useRef(false);
    const isLoadingRef = useRef(false);
    const spaNextTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const autoMergeTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const tryCompletePendingAutoMergeRef = useRef<(explicitUrl?: string) => void>(() => {});
    const runCompareCatalogPageRef = useRef<
      (mergeWithExisting?: boolean, continueAutoScan?: boolean) => Promise<void>
    >(async () => {});
    const pendingAutoMergeRef = useRef<{
      previousUrl: string;
      targetUrl: string;
      startedAt: number;
      continueAll: boolean;
    } | null>(null);
    const compareAccumItemsRef = useRef<BrowserCatalogItem[]>([]);
    const comparePagesScannedRef = useRef<number>(0);
    const compareAuthorRef = useRef<string | null>(null);
    const compareOriginUrlRef = useRef<string>('');
    const comparePatreonColsRef = useRef<PatreonCollectionLink[]>([]);
    const [copiedTarget, setCopiedTarget] = useState(false);
    const [ready, setReady] = useState(false);
    const lastAutoInspectedNonceRef = useRef<number>(-1);
    const lastAutoSyncedRef = useRef<{ urlKey: string; at: number }>({ urlKey: '', at: 0 });
    const entryNavCallbackRef = useRef(onEntryNavigationSettled);
    entryNavCallbackRef.current = onEntryNavigationSettled;

    const smartGo = (dir: 'back' | 'forward') => {
      const wv = webviewRef.current;
      if (!wv) return;
      try {
        if (dir === 'back' && !wv.canGoBack()) return;
        if (dir === 'forward' && !wv.canGoForward()) return;
        const wcId = wv.getWebContentsId();
        if (dir === 'back') {
          void window.api.browserGoBack(wcId, 0).catch(() => wv.goBack());
        } else {
          void window.api.browserGoForward(wcId).catch(() => wv.goForward());
        }
      } catch {
        // ignore if webview not yet ready
      }
    };

    useImperativeHandle(
      ref,
      () => ({
        goBackInBrowser: async (minIndex = 0) => {
          const wv = webviewRef.current;
          if (!wv || !ready) return false;
          try {
            if (!wv.canGoBack()) return false;
            const wcId = wv.getWebContentsId();
            return await window.api.browserGoBack(wcId, minIndex);
          } catch {
            return false;
          }
        },
        goForwardInBrowser: async () => {
          const wv = webviewRef.current;
          if (!wv || !ready) return false;
          try {
            if (!wv.canGoForward()) return false;
            const wcId = wv.getWebContentsId();
            return await window.api.browserGoForward(wcId);
          } catch {
            return false;
          }
        },
        getHistoryIndex: async () => {
          const wv = webviewRef.current;
          if (!wv || !ready) return 0;
          try {
            return await window.api.browserGetHistoryIndex(wv.getWebContentsId());
          } catch {
            return 0;
          }
        },
      }),
      [ready]
    );

    const currentQueueMod =
      queueMods.length > 0 && queueIndex >= 0 && queueIndex < queueMods.length
        ? queueMods[queueIndex]
        : null;

    // Auto-read version once a queued mod's page finishes loading (when Auto-Read is toggled ON)
    useEffect(() => {
      if (!autoInspectQueue || !currentQueueMod || !ready || isLoading || inspecting) return;
      if (lastAutoInspectedNonceRef.current === navRequest.nonce) return;
      if (!webviewRef.current) return;

      lastAutoInspectedNonceRef.current = navRequest.nonce;
      const timer = setTimeout(() => {
        const wv = webviewRef.current;
        if (!wv) return;
        setInspecting(true);
        void (async () => {
          try {
            const wcId = wv.getWebContentsId();
            await onInspectResult(currentQueueMod.id, wcId);
          } catch {
            // ignore transient webview state
          } finally {
            setInspecting(false);
          }
        })();
      }, 900);
      return () => clearTimeout(timer);
    }, [autoInspectQueue, currentQueueMod, ready, isLoading, inspecting, navRequest.nonce, onInspectResult]);

    // Auto-sync any tracked mod(s) whose source URL finishes loading cleanly in the visible browser
    // (works for "Open in Browser" and normal browsing — no manual "Read Version from Page" click needed!)
    useEffect(() => {
      if (!visible || !ready || isLoading || inspecting) return;
      if (autoInspectQueue && currentQueueMod) return;
      const wv = webviewRef.current;
      if (!wv) return;

      let loadedUrl = '';
      try {
        loadedUrl = wv.getURL();
      } catch {
        return;
      }
      const urlKey = canonicalSourceUrlKey(loadedUrl);
      if (!urlKey) return;

      const hasTrackedMatch = trackedMods.some(
        (m) => m.sourceUrl && canonicalSourceUrlKey(m.sourceUrl) === urlKey
      );
      if (!hasTrackedMatch) return;

      const now = Date.now();
      if (
        lastAutoSyncedRef.current.urlKey === urlKey &&
        now - lastAutoSyncedRef.current.at < 10_000
      ) {
        return;
      }

      const timer = setTimeout(() => {
        const liveWv = webviewRef.current;
        if (!liveWv) return;
        let freshUrl = '';
        try {
          freshUrl = liveWv.getURL();
        } catch {
          return;
        }
        if (canonicalSourceUrlKey(freshUrl) !== urlKey) return;
        lastAutoSyncedRef.current = { urlKey, at: Date.now() };
        try {
          const wcId = liveWv.getWebContentsId();
          void onAutoSyncLoadedPage(wcId, freshUrl);
        } catch {
          // ignore transient webview state
        }
      }, 900);
      return () => clearTimeout(timer);
    }, [
      visible,
      ready,
      isLoading,
      inspecting,
      autoInspectQueue,
      currentQueueMod,
      addressInput,
      trackedMods,
      onAutoSyncLoadedPage,
    ]);

  const syncNavButtons = (wv: ElectronWebviewElement) => {
    try {
      setCanGoBack(wv.canGoBack());
      setCanGoForward(wv.canGoForward());
    } catch {
      // ignore if webview not yet attached
    }
  };

  const restoreCachedCompare = async (cache: CreatorCatalogCacheRecord | null) => {
    if (!cache || cache.items.length === 0) {
      setCompareResult(null);
      setCompareAccumItems([]);
      compareAccumItemsRef.current = [];
      setComparePagesScanned(0);
      comparePagesScannedRef.current = 0;
      compareAuthorRef.current = null;
      compareOriginUrlRef.current = '';
      setCompareNextPageUrl(null);
      setCompareHasNextButton(false);
      setComparePatreonPostsUrl(null);
      setComparePatreonCollections([]);
      comparePatreonColsRef.current = [];
      return;
    }
    compareAccumItemsRef.current = cache.items;
    comparePagesScannedRef.current = cache.pagesScanned;
    compareAuthorRef.current = cache.authorName;
    compareOriginUrlRef.current = cache.originUrl;
    comparePatreonColsRef.current = cache.patreonCollections ?? [];
    setCompareAccumItems(cache.items);
    setComparePagesScanned(cache.pagesScanned);
    setCompareNextPageUrl(cache.nextPageUrl ?? null);
    setCompareHasNextButton(false);
    setComparePatreonPostsUrl(cache.patreonPostsUrl ?? null);
    setComparePatreonCollections(cache.patreonCollections ?? []);
    try {
      const compared = await window.api.compareCreatorCatalog({
        authorName: cache.authorName,
        pageUrl: cache.originUrl,
        items: cache.items,
      });
      setCompareResult(compared);
      setCompareFilter(
        compared.missingCount > 0
          ? 'missing'
          : compared.installedUntrackedCount > 0
            ? 'installed_untracked'
            : 'installed_tracked'
      );
    } catch {
      // ignore transient error
    }
  };

  // Navigate only when parent explicitly dispatches a new navRequest nonce
  useEffect(() => {
    if (!navRequest.url || navRequest.nonce === lastHandledNonceRef.current) return;
    if (!ready || !webviewRef.current) return;
    lastHandledNonceRef.current = navRequest.nonce;
    pendingAutoMergeRef.current = null;
    if (spaNextTimerRef.current) {
      clearTimeout(spaNextTimerRef.current);
      spaNextTimerRef.current = null;
    }
    if (autoMergeTimeoutRef.current) {
      clearTimeout(autoMergeTimeoutRef.current);
      autoMergeTimeoutRef.current = null;
    }
    autoScanAllRef.current = false;
    setAutoScanningAll(false);
    setAutoMergingStatus(null);
    setCompareHasNextButton(false);
    setConfirmResetPages(false);
    setAddressInput(navRequest.url);
    void webviewRef.current.loadURL(navRequest.url).catch(() => {});

    // Safely switch Compare drawer to the target creator's persisted SQLite cache (if any)
    // without ever deleting the previous creator's saved multi-page comparison!
    void (async () => {
      try {
        let cached: CreatorCatalogCacheRecord | null = null;
        if (navRequest.restoreCompareAuthor) {
          cached = await window.api.getCreatorCatalogCache(navRequest.restoreCompareAuthor);
        }
        if (!cached) {
          let targetHost = '';
          try {
            targetHost = new URL(navRequest.url).hostname.toLowerCase().replace(/^www\./, '');
          } catch {
            targetHost = '';
          }
          const isSharedPlatformHost =
            /^(?:www\.)?(?:patreon\.com|loverslab\.com|wicked\.cc|curseforge\.com|thesimsresource\.com|modthesims\.info|simfileshare\.net|mediafire\.com)$/i.test(
              targetHost
            );
          const allCaches = await window.api.listCreatorCatalogCaches();
          const targetKey = canonicalSourceUrlKey(navRequest.url);
          cached =
            allCaches.find((c) => canonicalSourceUrlKey(c.originUrl) === targetKey) ??
            (!isSharedPlatformHost && targetHost
              ? allCaches.find((c) => c.originHost === targetHost)
              : null) ??
            null;
        }
        await restoreCachedCompare(cached);
      } catch {
        await restoreCachedCompare(null);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navRequest, ready]);

  // Auto-dismiss quiet "known ad blocked" notices after 5s (keep unknown popups visible until acted on)
  const lastBlockedPopup = adBlockerStatus?.lastBlockedPopup ?? null;
  useEffect(() => {
    if (!lastBlockedPopup || !lastBlockedPopup.isKnownAd) return;
    const timer = setTimeout(() => {
      void onDismissBlockedPopup();
    }, 5000);
    return () => clearTimeout(timer);
  }, [lastBlockedPopup, onDismissBlockedPopup]);

  useEffect(() => {
    const wv = webviewRef.current;
    if (!wv) return;

    const onDomReady = () => {
      setReady(true);
      syncNavButtons(wv);
      tryCompletePendingAutoMergeRef.current();
    };
    const onStartLoading = () => {
      isLoadingRef.current = true;
      setIsLoading(true);
    };
    const onStopLoading = () => {
      isLoadingRef.current = false;
      setIsLoading(false);
      try {
        const u = wv.getURL();
        if (u) setAddressInput(u);
      } catch {
        // ignore
      }
      syncNavButtons(wv);
      tryCompletePendingAutoMergeRef.current();
    };
    const onNavigate = (e: Event) => {
      const evt = e as Event & { url?: string };
      if (evt.url) {
        setAddressInput(evt.url);
      }
      syncNavButtons(wv);
      if (entryNavCallbackRef.current) {
        try {
          const wcId = wv.getWebContentsId();
          void window.api
            .browserGetHistoryIndex(wcId)
            .then((idx) => entryNavCallbackRef.current?.(idx))
            .catch(() => {});
        } catch {
          // ignore if webview not yet ready
        }
      }
    };
    const onNavigateInPage = (e: Event) => {
      onNavigate(e);
      const evt = e as Event & { url?: string };
      tryCompletePendingAutoMergeRef.current(evt.url);
    };

    const onUpdateTargetUrl = (e: Event) => {
      const evt = e as Event & { url?: string };
      setHoverTargetUrl((evt.url || '').trim());
    };

    wv.addEventListener('dom-ready', onDomReady);
    wv.addEventListener('did-start-loading', onStartLoading);
    wv.addEventListener('did-stop-loading', onStopLoading);
    wv.addEventListener('did-navigate', onNavigate);
    wv.addEventListener('did-navigate-in-page', onNavigateInPage);
    wv.addEventListener('update-target-url', onUpdateTargetUrl);

    return () => {
      if (spaNextTimerRef.current) {
        clearTimeout(spaNextTimerRef.current);
        spaNextTimerRef.current = null;
      }
      if (autoMergeTimeoutRef.current) {
        clearTimeout(autoMergeTimeoutRef.current);
        autoMergeTimeoutRef.current = null;
      }
      wv.removeEventListener('dom-ready', onDomReady);
      wv.removeEventListener('did-start-loading', onStartLoading);
      wv.removeEventListener('did-stop-loading', onStopLoading);
      wv.removeEventListener('did-navigate', onNavigate);
      wv.removeEventListener('did-navigate-in-page', onNavigateInPage);
      wv.removeEventListener('update-target-url', onUpdateTargetUrl);
    };
  }, []);

  const navigateTo = (raw: string) => {
    let target = raw.trim();
    if (!target) return;
    if (!/^https?:\/\//i.test(target)) {
      target = `https://${target}`;
    }
    setAddressInput(target);
    if (webviewRef.current) {
      void webviewRef.current.loadURL(target).catch(() => {});
    }
  };

  const handleReadVersion = async () => {
    if (!webviewRef.current || activeModId == null) return;
    setInspecting(true);
    try {
      const wcId = webviewRef.current.getWebContentsId();
      await onInspectResult(activeModId, wcId);
    } finally {
      setInspecting(false);
    }
  };

  const handleLinkPageToMod = async () => {
    if (!webviewRef.current || !ready) return;
    setInspecting(true);
    try {
      const wcId = webviewRef.current.getWebContentsId();
      await onLinkPageToMod(wcId);
    } finally {
      setInspecting(false);
    }
  };

  const runCompareCatalogPage = async (mergeWithExisting = false, continueAutoScan = false) => {
    if (!webviewRef.current || !ready) return;
    setComparingCatalog(true);
    setConfirmResetPages(false);
    try {
      const wcId = webviewRef.current.getWebContentsId();
      const extracted = await window.api.inspectBrowserCatalog(wcId);
      const authorGuess =
        (mergeWithExisting && (compareAuthorRef.current || compareResult?.authorName)) ||
        extracted.author ||
        (extracted.pageTitle &&
        !/^(?:downloads?|mods?|files?|posts?|catalog|collections?|shop|blog|home)$/i.test(
          extracted.pageTitle.trim()
        )
          ? extracted.pageTitle.split(/[-|–:]/)[0]?.trim()
          : '') ||
        'Creator';

      const prevItems = mergeWithExisting ? compareAccumItemsRef.current : [];
      const dedupMap = new Map<string, BrowserCatalogItem>();
      for (const item of [...prevItems, ...extracted.items]) {
        const key = item.url.split('#')[0].split('?')[0].toLowerCase();
        if (!dedupMap.has(key)) {
          dedupMap.set(key, item);
        }
      }
      const combinedItems = [...dedupMap.values()];
      const addedCount = combinedItems.length - prevItems.length;
      const nextPagesScanned = mergeWithExisting ? comparePagesScannedRef.current + 1 : 1;
      const originUrl =
        mergeWithExisting && compareOriginUrlRef.current
          ? compareOriginUrlRef.current
          : extracted.pageUrl;
      const nextPatreonCols =
        extracted.patreonCollections && extracted.patreonCollections.length > 0
          ? extracted.patreonCollections
          : mergeWithExisting
            ? comparePatreonColsRef.current
            : [];

      compareAccumItemsRef.current = combinedItems;
      comparePagesScannedRef.current = nextPagesScanned;
      compareAuthorRef.current = authorGuess;
      compareOriginUrlRef.current = originUrl;
      comparePatreonColsRef.current = nextPatreonCols;

      setCompareAccumItems(combinedItems);
      setComparePagesScanned(nextPagesScanned);
      setCompareNextPageUrl(extracted.nextPageUrl ?? null);
      setCompareHasNextButton(Boolean(extracted.hasNextPageButton));
      setComparePatreonPostsUrl(extracted.patreonPostsUrl ?? null);
      setComparePatreonCollections(nextPatreonCols);

      const compared = await window.api.compareCreatorCatalog({
        authorName: authorGuess,
        pageUrl: originUrl,
        items: combinedItems,
      });
      setCompareResult(compared);
      if (!mergeWithExisting) {
        setCompareFilter(
          compared.missingCount > 0
            ? 'missing'
            : compared.installedUntrackedCount > 0
              ? 'installed_untracked'
              : 'installed_tracked'
        );
      }

      // Persist immediately in SQLite so multi-page scans are NEVER lost!
      if (combinedItems.length > 0 || nextPatreonCols.length > 0) {
        await window.api
          .saveCreatorCatalogCache({
            authorName: authorGuess,
            originUrl,
            items: combinedItems,
            pagesScanned: nextPagesScanned,
            nextPageUrl: extracted.nextPageUrl ?? null,
            patreonPostsUrl: extracted.patreonPostsUrl ?? null,
            patreonCollections: nextPatreonCols,
          })
          .catch(() => {});
        onCompareCacheChanged?.();
      }

      // Polite "Scan All Pages" continuation (~1.7s respectful delay between pages, max 50 pages)
      const nextUrl = extracted.nextPageUrl ?? null;
      const hasNextBtn = Boolean(extracted.hasNextPageButton);
      if (
        continueAutoScan &&
        autoScanAllRef.current &&
        nextUrl &&
        nextUrl !== extracted.pageUrl &&
        nextPagesScanned < 50
      ) {
        setAutoMergingStatus(`Page ${nextPagesScanned} saved — opening page ${nextPagesScanned + 1}...`);
        const curPageUrl = extracted.pageUrl;
        spaNextTimerRef.current = setTimeout(() => {
          spaNextTimerRef.current = null;
          if (!autoScanAllRef.current) return;
          triggerNavigateAndAutoMerge(nextUrl, true, curPageUrl);
        }, 1700);
      } else if (
        continueAutoScan &&
        autoScanAllRef.current &&
        !nextUrl &&
        hasNextBtn &&
        nextPagesScanned < 50 &&
        (!mergeWithExisting || addedCount > 0)
      ) {
        setAutoMergingStatus(`Page ${nextPagesScanned} saved — opening page ${nextPagesScanned + 1}...`);
        spaNextTimerRef.current = setTimeout(() => {
          spaNextTimerRef.current = null;
          if (!autoScanAllRef.current) return;
          void triggerClickNextButtonAndMerge(true);
        }, 1700);
      } else {
        pendingAutoMergeRef.current = null;
        autoScanAllRef.current = false;
        setAutoScanningAll(false);
        setAutoMergingStatus(null);
      }
    } finally {
      setComparingCatalog(false);
    }
  };

  const triggerClickNextButtonAndMerge = async (continueAll: boolean) => {
    const wv = webviewRef.current;
    if (!wv || !ready) return;
    setAutoMergingStatus(
      continueAll
        ? `Auto-scanning page ${comparePagesScannedRef.current + 1}...`
        : 'Opening next page to merge...'
    );
    try {
      const wcId = wv.getWebContentsId();
      const clicked = await window.api.browserClickNextPage(wcId);
      if (!clicked) {
        setCompareHasNextButton(false);
        autoScanAllRef.current = false;
        setAutoScanningAll(false);
        setAutoMergingStatus(null);
        return;
      }
      const startedAt = Date.now();
      const waitAndExtract = () => {
        // Cap loading wait at 3.5s so background ad iframes never stall SPA extraction
        if (isLoadingRef.current && Date.now() - startedAt < 3500) {
          spaNextTimerRef.current = setTimeout(waitAndExtract, 450);
          return;
        }
        spaNextTimerRef.current = null;
        setAutoMergingStatus(null);
        void runCompareCatalogPageRef.current(true, continueAll);
      };
      if (spaNextTimerRef.current) clearTimeout(spaNextTimerRef.current);
      // Let SPA pagination (e.g. CurseForge / Vue / React) fetch & swap the visible item grid
      spaNextTimerRef.current = setTimeout(waitAndExtract, 1600);
    } catch {
      autoScanAllRef.current = false;
      setAutoScanningAll(false);
      setAutoMergingStatus(null);
    }
  };

  const triggerNavigateAndAutoMerge = (
    targetUrl: string,
    continueAll: boolean,
    explicitPrevUrl?: string
  ) => {
    let previousUrl = explicitPrevUrl || addressInput;
    try {
      const live = webviewRef.current?.getURL();
      if (live) previousUrl = live;
    } catch {
      // ignore
    }
    if (spaNextTimerRef.current) {
      clearTimeout(spaNextTimerRef.current);
      spaNextTimerRef.current = null;
    }
    if (autoMergeTimeoutRef.current) {
      clearTimeout(autoMergeTimeoutRef.current);
      autoMergeTimeoutRef.current = null;
    }
    pendingAutoMergeRef.current = {
      previousUrl: previousUrl.split('#')[0],
      targetUrl: targetUrl.split('#')[0],
      startedAt: Date.now(),
      continueAll,
    };
    setAutoMergingStatus(
      continueAll
        ? `Auto-scanning page ${comparePagesScannedRef.current + 1}...`
        : 'Loading next page to merge...'
    );
    // Safety guard (20s): never leave the Compare bar stuck if a page fails or times out
    autoMergeTimeoutRef.current = setTimeout(() => {
      autoMergeTimeoutRef.current = null;
      if (!pendingAutoMergeRef.current) return;
      pendingAutoMergeRef.current = null;
      autoScanAllRef.current = false;
      setAutoScanningAll(false);
      setAutoMergingStatus(null);
    }, 20_000);
    navigateTo(targetUrl);
  };

  // Race-free, ad-resilient Auto-Merge: fires on webview `dom-ready` / `did-navigate-in-page`
  // / `did-stop-loading` once the URL actually changes, using a ref-managed timer so rotating
  // third-party ad iframes firing `did-start-loading` can NEVER cancel or stall the merge.
  const tryCompletePendingAutoMerge = (explicitUrl?: string) => {
    const pending = pendingAutoMergeRef.current;
    if (!pending) return;
    let currentUrl = (explicitUrl || '').split('#')[0];
    if (!currentUrl) {
      try {
        currentUrl = (webviewRef.current?.getURL() || '').split('#')[0];
      } catch {
        return;
      }
    }
    if (!currentUrl || currentUrl === pending.previousUrl) {
      return;
    }
    const shouldContinueAll = pending.continueAll;
    pendingAutoMergeRef.current = null;
    if (autoMergeTimeoutRef.current) {
      clearTimeout(autoMergeTimeoutRef.current);
      autoMergeTimeoutRef.current = null;
    }
    if (spaNextTimerRef.current) {
      clearTimeout(spaNextTimerRef.current);
    }
    spaNextTimerRef.current = setTimeout(() => {
      spaNextTimerRef.current = null;
      setAutoMergingStatus(null);
      void runCompareCatalogPageRef.current(true, shouldContinueAll);
    }, 850);
  };
  runCompareCatalogPageRef.current = runCompareCatalogPage;
  tryCompletePendingAutoMergeRef.current = tryCompletePendingAutoMerge;

  const handleToggleIgnoreCompareEntry = async (
    entry: CreatorCompareEntry,
    ignored: boolean
  ) => {
    if (!compareResult) return;
    await window.api.toggleCreatorIgnoredItem(compareResult.authorName, entry.itemKey, ignored);
    const rechecked = await window.api.compareCreatorCatalog({
      authorName: compareResult.authorName,
      pageUrl: compareResult.pageUrl,
      items: compareResult.entries.map((e) => ({
        title: e.title,
        url: e.url,
        dateText: e.dateText,
        qualityVariant: e.qualityVariant,
        isLocked: e.isLocked,
      })),
    });
    setCompareResult(rechecked);
  };

  const handleOpenBlockedPopup = async (url: string) => {
    await onAllowPopupOnce(url);
    navigateTo(url);
  };

  const shieldEnabled = adBlockerStatus?.enabled ?? true;
  const shieldMode = adBlockerStatus?.mode ?? (shieldEnabled ? 'popups_only' : 'off');
  const blockedCount = adBlockerStatus?.blockedRequests ?? 0;
  const creatorAllowCount = adBlockerStatus?.creatorAllowlistCount ?? 0;
  const shieldLabel =
    shieldMode === 'full'
      ? 'Full Shield'
      : shieldMode === 'popups_only'
        ? 'Popup Shield'
        : 'Shield Off';
  const shieldTooltip =
    shieldMode === 'full'
      ? `Full Ad & Tracker Shield ON (${blockedCount} blocked, ${adBlockerStatus?.blockedPopups ?? 0} popups stopped; ${creatorAllowCount} creator sites allowlisted for standard ads). Click to pause or change mode in Settings.`
      : shieldMode === 'popups_only'
        ? `Popup & Redirect Shield ON — blocks popunders & hijacks while supporting creator display ads (${blockedCount} blocked, ${adBlockerStatus?.blockedPopups ?? 0} popups stopped). Change mode in Settings.`
        : 'Ad & Popup Shield is OFF. Click to re-enable popup and redirect protection.';

  const recentDownloads = downloads.slice(0, 3);

  return (
    <div className={`flex-1 flex flex-col h-screen overflow-hidden ${visible ? '' : 'hidden'}`}>
      {/* Top Browser Controls */}
      <header className="px-4 py-2.5 border-b border-slate-800 bg-slate-900/90 space-y-2 shrink-0">
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={!canGoBack}
              onClick={() => smartGo('back')}
              className="p-1.5 rounded-md bg-slate-800 hover:bg-slate-700 disabled:opacity-35 disabled:cursor-not-allowed text-slate-300 cursor-pointer"
              title="Back (skips auto-download redirects)"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={!canGoForward}
              onClick={() => smartGo('forward')}
              className="p-1.5 rounded-md bg-slate-800 hover:bg-slate-700 disabled:opacity-35 disabled:cursor-not-allowed text-slate-300 cursor-pointer"
              title="Forward"
            >
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() =>
                isLoading ? webviewRef.current?.stop() : webviewRef.current?.reload()
              }
              className="p-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
              title={isLoading ? 'Stop loading' : 'Reload'}
            >
              {isLoading ? (
                <X className="w-3.5 h-3.5 text-amber-300" />
              ) : (
                <RotateCw className="w-3.5 h-3.5" />
              )}
            </button>
          </div>

          <form
            className="flex-1 flex items-center gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              navigateTo(addressInput);
            }}
          >
            <div className="relative flex-1">
              <Lock className="w-3 h-3 text-emerald-400/80 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={addressInput}
                onChange={(e) => setAddressInput(e.target.value)}
                className="w-full pl-7 pr-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 focus:border-emerald-500/50 focus:outline-none text-xs text-slate-100 font-mono"
                placeholder="https://wicked.cc/ or https://www.loverslab.com/..."
              />
            </div>
            <button
              type="submit"
              className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 font-medium cursor-pointer"
            >
              Go
            </button>
            <button
              type="button"
              onClick={() => {
                if (addressInput.trim()) void window.api.openExternalUrl(addressInput.trim());
              }}
              title="Open current page in your default system browser (Chrome / Edge / Firefox)"
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 hover:text-sky-200 cursor-pointer"
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </button>
          </form>

          {/* Ad & Popup Shield Toggle */}
          <button
            type="button"
            onClick={() => void onToggleAdBlocker(!shieldEnabled)}
            title={shieldTooltip}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition-colors ${
              shieldEnabled
                ? 'bg-emerald-500/15 hover:bg-emerald-500/25 border-emerald-500/40 text-emerald-200'
                : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-400'
            }`}
          >
            {shieldEnabled ? (
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            ) : (
              <ShieldOff className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            )}
            <span>{shieldLabel}</span>
            {shieldEnabled && blockedCount > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-emerald-500/25 text-emerald-100 text-[10px] font-semibold tabular-nums">
                {blockedCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={onClearSession}
            title="Clear saved sign-in cookies for the in-app browser"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-rose-950 border border-slate-700 hover:border-rose-500/40 text-xs text-slate-300 hover:text-rose-200 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Clear Session
          </button>
        </div>

        {/* Bookmarks + Download Interception Target Bar */}
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-1.5 flex-wrap">
            {BOOKMARKS.map((bm) => (
              <button
                key={bm.url}
                type="button"
                onClick={() => navigateTo(bm.url)}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px] font-medium cursor-pointer hover:brightness-110 ${bm.cls}`}
              >
                <ExternalLink className="w-2.5 h-2.5" />
                {bm.label}
              </button>
            ))}
            <span className="text-[11px] text-slate-500 ml-1">
              Persistent login &amp; age-gate session active
            </span>
          </div>

          <div className="flex items-center gap-2">
            <label className="text-[11px] text-slate-400">Intercept downloads into:</label>
            <select
              value={activeModId ?? ''}
              onChange={(e) => onSelectActiveMod(e.target.value ? Number(e.target.value) : null)}
              className="px-2 py-1 rounded-md bg-slate-950 border border-slate-700 text-xs text-slate-100 focus:outline-none max-w-[220px]"
            >
              <option value="">+ Install as New Mod</option>
              {trackedMods.map((m) => (
                <option key={m.id} value={m.id}>
                  Update: {m.name} ({m.installedVersion ?? 'unset'})
                </option>
              ))}
            </select>

            <button
              type="button"
              disabled={activeModId == null || inspecting}
              onClick={handleReadVersion}
              title="Read latest version & update date from the currently open authenticated page"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-emerald-500/20 hover:bg-emerald-500/30 disabled:opacity-40 border border-emerald-500/40 text-emerald-200 text-xs font-medium cursor-pointer"
            >
              <ScanSearch className="w-3.5 h-3.5" />
              {inspecting ? 'Reading...' : 'Read Version from Page'}
            </button>

            <button
              type="button"
              disabled={!ready || inspecting}
              onClick={handleLinkPageToMod}
              title="Assign this open page (wicked.cc, LoversLab, Patreon, CurseForge, etc.) to a local mod or fix an existing match"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-sky-500/20 hover:bg-sky-500/30 disabled:opacity-40 border border-sky-500/40 text-sky-200 text-xs font-medium cursor-pointer"
            >
              <Link2 className="w-3.5 h-3.5" />
              Link Page to Local Mod
            </button>

            <button
              type="button"
              disabled={!ready || comparingCatalog}
              onClick={() => void runCompareCatalogPage(false)}
              title="Compare all mod posts/files listed on this creator collection page against your local vault"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-violet-500/20 hover:bg-violet-500/30 disabled:opacity-40 border border-violet-500/40 text-violet-200 text-xs font-medium cursor-pointer"
            >
              <GitCompare className="w-3.5 h-3.5" />
              {comparingCatalog ? 'Comparing...' : 'Compare Page'}
            </button>
          </div>
        </div>

        {/* Authenticated Browser Update Queue Bar */}
        {currentQueueMod && (
          <div className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg bg-sky-950/50 border border-sky-500/40 text-xs flex-wrap">
            <div className="flex items-center gap-2 min-w-0 flex-wrap">
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-sky-500/25 border border-sky-400/40 text-sky-100 text-[11px] font-semibold tabular-nums shrink-0">
                <ListChecks className="w-3 h-3" />
                Queue {queueIndex + 1} / {queueMods.length}
              </span>
              <span className="font-semibold text-slate-100 truncate max-w-[240px]">
                {currentQueueMod.name}
              </span>
              <span className="text-[11px] text-slate-400 font-mono">
                {currentQueueMod.installedVersion ?? 'unset'} →{' '}
                <span className="text-emerald-300">
                  {currentQueueMod.remoteVersion ?? 'checking...'}
                </span>
              </span>
              {currentQueueMod.updateStatus === 'update_available' && (
                <span className="px-1.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 text-[10px] font-medium">
                  Update Available
                </span>
              )}
              {currentQueueMod.updateStatus === 'up_to_date' && (
                <span className="px-1.5 py-0.5 rounded-full bg-slate-800 text-slate-300 text-[10px]">
                  Up to Date
                </span>
              )}
              {(() => {
                const targetLabel = (() => {
                  if (currentQueueMod.sourceFilePattern?.trim()) {
                    return currentQueueMod.sourceFilePattern.trim();
                  }
                  const modKey = currentQueueMod.sourceUrl
                    ? canonicalSourceUrlKey(currentQueueMod.sourceUrl)
                    : '';
                  const isSharedUrl =
                    Boolean(modKey) &&
                    trackedMods.filter(
                      (m) => m.sourceUrl && canonicalSourceUrlKey(m.sourceUrl) === modKey
                    ).length > 1;
                  if (isSharedUrl) {
                    const owned = allFiles.filter((f) => f.trackedModId === currentQueueMod.id);
                    if (owned.length === 1) {
                      return owned[0].fileName.replace(/OFF$/i, '');
                    }
                  }
                  return null;
                })();
                if (!targetLabel) return null;
                return (
                  <span
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-sky-500/20 border border-sky-400/45 text-sky-100 text-[10px] font-mono max-w-[300px]"
                    title={`Target download file to look for on this page: ${targetLabel}`}
                  >
                    <span className="text-sky-300 font-sans font-semibold shrink-0">Target:</span>
                    <span className="truncate">{targetLabel}</span>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard?.writeText(targetLabel);
                        setCopiedTarget(true);
                        setTimeout(() => setCopiedTarget(false), 1500);
                      }}
                      title="Copy target filename to clipboard"
                      className="text-sky-200 hover:text-white cursor-pointer shrink-0 ml-0.5"
                    >
                      {copiedTarget ? (
                        <Check className="w-3 h-3 text-emerald-300" />
                      ) : (
                        <Copy className="w-3 h-3" />
                      )}
                    </button>
                  </span>
                );
              })()}
            </div>

            <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
              {onIgnoreQueueModPaywalled &&
                (currentQueueMod.isPaywalled || currentQueueMod.sourceSite === 'patreon') && (
                  <button
                    type="button"
                    onClick={() => void onIgnoreQueueModPaywalled(currentQueueMod)}
                    title="Hide this locked Patreon post from Updates Available & Browser Queue until you subscribe or it goes public (checks still run automatically)"
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer ${
                      currentQueueMod.isPaywalled
                        ? 'bg-amber-500/20 hover:bg-amber-500/30 border-amber-400/50 text-amber-100'
                        : 'bg-slate-800/90 hover:bg-amber-500/20 border-slate-700 hover:border-amber-500/40 text-slate-300 hover:text-amber-200'
                    }`}
                  >
                    <BellOff className="w-3 h-3" />
                    Ignore Until Subscribed
                  </button>
                )}
              <label
                className="inline-flex items-center gap-1.5 px-2 py-1 rounded bg-slate-950/70 border border-slate-700 text-[11px] text-slate-300 cursor-pointer select-none"
                title="Automatically read the page's version once each queued page finishes loading"
              >
                <input
                  type="checkbox"
                  checked={autoInspectQueue}
                  onChange={(e) => onToggleAutoInspectQueue(e.target.checked)}
                  className="accent-sky-400"
                />
                <span>Auto-Read</span>
              </label>

              <button
                type="button"
                disabled={queueIndex <= 0}
                onClick={() => onQueueNavigate(queueIndex - 1)}
                className="inline-flex items-center gap-0.5 px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 disabled:opacity-35 text-slate-200 text-xs cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                Prev
              </button>

              {queueIndex < queueMods.length - 1 ? (
                <button
                  type="button"
                  onClick={() => onQueueNavigate(queueIndex + 1)}
                  className="inline-flex items-center gap-0.5 px-2.5 py-1 rounded-md bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs cursor-pointer"
                >
                  Next Mod
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onExitQueue}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs cursor-pointer"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Finish Queue
                </button>
              )}

              <button
                type="button"
                onClick={onExitQueue}
                title="Exit Browser Update Queue"
                className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-slate-100 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Non-Intrusive Blocked Popup / Redirect Notice */}
        {lastBlockedPopup && (
          <div
            className={`flex items-center justify-between gap-3 px-3 py-1.5 rounded-lg border text-[11px] ${
              lastBlockedPopup.isKnownAd
                ? 'bg-emerald-950/50 border-emerald-500/30 text-emerald-200'
                : 'bg-amber-950/50 border-amber-500/40 text-amber-200'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              {lastBlockedPopup.isKnownAd ? (
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              ) : (
                <ShieldAlert className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              )}
              <span className="truncate">
                {lastBlockedPopup.isKnownAd ? (
                  <>
                    Blocked ad popup/redirect from{' '}
                    <code className="text-emerald-100">{lastBlockedPopup.host}</code>
                  </>
                ) : (
                  <>
                    Blocked cross-site popup from{' '}
                    <code className="text-amber-100">{lastBlockedPopup.host}</code> — click{' '}
                    <strong>Open Anyway</strong> if you intentionally clicked a download mirror.
                  </>
                )}
              </span>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {!lastBlockedPopup.isKnownAd && (
                <button
                  type="button"
                  onClick={() => void handleOpenBlockedPopup(lastBlockedPopup.url)}
                  className="px-2 py-0.5 rounded bg-amber-500/25 hover:bg-amber-500/40 border border-amber-400/40 text-amber-100 font-semibold cursor-pointer"
                >
                  Open Anyway
                </button>
              )}
              <button
                type="button"
                onClick={() => void onDismissBlockedPopup()}
                className="p-0.5 rounded hover:bg-slate-800/80 text-slate-300 cursor-pointer"
                title="Dismiss"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Passkey Sign-In Helper Banner on OAuth Passkey Challenges */}
        {!passkeyTipDismissed &&
          /accounts\.google\.com\/.*\/challenge\/pk/i.test(addressInput) && (
            <div className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-sky-500/10 border border-sky-500/30 text-[11px] text-sky-100">
              <div className="flex items-center gap-2 min-w-0">
                <KeyRound className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                <span>
                  Using a password manager passkey (like 1Password)? Electron doesn&apos;t bridge
                  browser-extension passkeys yet — click <strong>Try another way</strong> below to
                  sign in with password + 2FA (your session stays logged in afterward).
                </span>
              </div>
              <button
                type="button"
                onClick={() => setPasskeyTipDismissed(true)}
                className="p-0.5 rounded hover:bg-slate-800 text-slate-300 cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

        {/* Active / Recent Intercepted Downloads Bar */}
        {recentDownloads.length > 0 && (
          <div className="flex items-center gap-2 flex-wrap pt-1">
            {recentDownloads.map((dl) => {
              const pct =
                dl.totalBytes > 0 ? Math.round((dl.receivedBytes / dl.totalBytes) * 100) : null;
              return (
                <div
                  key={dl.id}
                  className="inline-flex items-center gap-2 px-2.5 py-1 rounded-md bg-slate-950 border border-slate-700 text-[11px]"
                >
                  {dl.state === 'completed' ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  ) : (
                    <Download className="w-3.5 h-3.5 text-sky-400 animate-bounce shrink-0" />
                  )}
                  <span className="text-slate-200 truncate max-w-[200px]">{dl.fileName}</span>
                  {dl.state === 'progressing' && (
                    <span className="text-sky-300 tabular-nums">
                      {pct !== null ? `${pct}%` : `${Math.round(dl.receivedBytes / 1024)} KB`}
                    </span>
                  )}
                  {dl.state === 'completed' && dl.savePath && (
                    <button
                      type="button"
                      onClick={() => onOpenCompletedDownload(dl)}
                      className="px-2 py-0.5 rounded bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold cursor-pointer"
                    >
                      Review &amp; Apply
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </header>

      {/* Embedded Persistent Webview + Optional Collection Compare Side Drawer */}
      <div className="flex-1 bg-slate-950 relative flex overflow-hidden">
        <div className="flex-1 relative">
          <webview
            ref={webviewRef as React.RefObject<HTMLElement>}
            src={initialMountSrcRef.current}
            partition="persist:mod-browser"
            // React 19 drops boolean `allowpopups={true}` from the DOM element, whereas a string
            // `"true"` attribute is preserved for Electron's `<webview>` while `@types/react` still types it as boolean.
            {...({ allowpopups: 'true' } as Record<string, unknown>)}
            className="w-full h-full"
          />

          {/* Chrome-style Bottom-Left Link Hover URL Preview */}
          {hoverTargetUrl && (
            <div className="pointer-events-none absolute left-0 bottom-0 z-20 max-w-[78%] px-2.5 py-1 rounded-tr-md bg-slate-900/95 border-t border-r border-slate-700/80 text-[11px] font-mono text-slate-200 truncate shadow-lg">
              {hoverTargetUrl}
            </div>
          )}
        </div>

        {compareResult && (() => {
          const lockedTotal = compareResult.entries.filter((e) => e.isLocked).length;
          const visibleEntries = compareResult.entries.filter(
            (e) => e.status === compareFilter && (!hideLockedCompare || !e.isLocked)
          );
          return (
          <aside className="w-96 shrink-0 border-l border-slate-800 bg-slate-900 flex flex-col h-full">
            <div className="px-3.5 py-2.5 border-b border-slate-800 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-violet-200 truncate">
                  Compare with Vault: {compareResult.authorName}
                </div>
                <div className="text-[10px] text-slate-400">
                  {compareResult.totalFound} item{compareResult.totalFound === 1 ? '' : 's'}
                  {comparePagesScanned > 1 ? ` across ${comparePagesScanned} pages (saved)` : ' (saved)'}
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  disabled={comparingCatalog || autoScanningAll}
                  onClick={() => void runCompareCatalogPage(true)}
                  title="Merge items from the currently visible page into this Compare list (great for Page 2, Load More, or another Patreon collection)"
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-violet-500/20 hover:bg-violet-500/30 border border-violet-500/35 text-[10px] text-violet-200 font-medium cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                  Merge
                </button>
                <button
                  type="button"
                  disabled={comparingCatalog || autoScanningAll}
                  onClick={() => {
                    if (comparePagesScanned > 1) {
                      setConfirmResetPages(true);
                    } else {
                      void runCompareCatalogPage(false);
                    }
                  }}
                  title="Start a fresh comparison from only the currently visible page"
                  className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-slate-200 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${comparingCatalog ? 'animate-spin' : ''}`} />
                </button>
                <button
                  type="button"
                  title="Close drawer (your saved multi-page scan stays safely stored in SQLite)"
                  onClick={() => {
                    autoScanAllRef.current = false;
                    setAutoScanningAll(false);
                    pendingAutoMergeRef.current = null;
                    if (spaNextTimerRef.current) {
                      clearTimeout(spaNextTimerRef.current);
                      spaNextTimerRef.current = null;
                    }
                    if (autoMergeTimeoutRef.current) {
                      clearTimeout(autoMergeTimeoutRef.current);
                      autoMergeTimeoutRef.current = null;
                    }
                    setAutoMergingStatus(null);
                    setCompareHasNextButton(false);
                    setCompareResult(null);
                  }}
                  className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-slate-200 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Safe Reset Confirmation Guard for multi-page scans */}
            {confirmResetPages && (
              <div className="px-3 py-2 border-b border-amber-500/30 bg-amber-500/10 flex items-center justify-between gap-2 text-[11px]">
                <span className="text-amber-200">
                  Reset saved <strong>{comparePagesScanned}-page</strong> scan?
                </span>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmResetPages(false);
                      void runCompareCatalogPage(false);
                    }}
                    className="px-2 py-0.5 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-[10px] cursor-pointer"
                  >
                    Fresh Scan
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmResetPages(false)}
                    className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[10px] cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {/* Multi-page Next Page & Merge + Polite Scan All Pages bar */}
            {(compareNextPageUrl || compareHasNextButton || autoMergingStatus || autoScanningAll) && (
              <div className="px-3 py-1.5 border-b border-slate-800 bg-violet-500/10 flex items-center justify-between gap-2 text-[11px] flex-wrap">
                <span className="text-violet-200 truncate">
                  {autoMergingStatus || 'More pages available on this catalog'}
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  {autoScanningAll ? (
                    <button
                      type="button"
                      onClick={() => {
                        autoScanAllRef.current = false;
                        pendingAutoMergeRef.current = null;
                        if (spaNextTimerRef.current) {
                          clearTimeout(spaNextTimerRef.current);
                          spaNextTimerRef.current = null;
                        }
                        if (autoMergeTimeoutRef.current) {
                          clearTimeout(autoMergeTimeoutRef.current);
                          autoMergeTimeoutRef.current = null;
                        }
                        setAutoScanningAll(false);
                        setAutoMergingStatus(null);
                      }}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-500/25 hover:bg-rose-500/40 border border-rose-500/40 text-rose-100 font-semibold text-[10px] cursor-pointer"
                    >
                      <Square className="w-2.5 h-2.5 fill-current" />
                      Stop (Page {comparePagesScanned})
                    </button>
                  ) : (
                    (compareNextPageUrl || compareHasNextButton) && (
                      <>
                        <button
                          type="button"
                          disabled={comparingCatalog || Boolean(autoMergingStatus)}
                          onClick={() => {
                            if (compareNextPageUrl) {
                              triggerNavigateAndAutoMerge(compareNextPageUrl, false);
                            } else {
                              void triggerClickNextButtonAndMerge(false);
                            }
                          }}
                          className="px-2 py-0.5 rounded bg-violet-500 hover:bg-violet-400 disabled:opacity-50 text-slate-950 font-semibold text-[10px] cursor-pointer"
                        >
                          Next Page &amp; Merge →
                        </button>
                        <button
                          type="button"
                          disabled={comparingCatalog || Boolean(autoMergingStatus)}
                          onClick={() => {
                            autoScanAllRef.current = true;
                            setAutoScanningAll(true);
                            if (compareNextPageUrl) {
                              triggerNavigateAndAutoMerge(compareNextPageUrl, true);
                            } else {
                              void triggerClickNextButtonAndMerge(true);
                            }
                          }}
                          title="Politely step through remaining pages (~1.7s delay per page), saving each page automatically"
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-50 border border-violet-500/35 text-violet-200 font-medium text-[10px] cursor-pointer"
                        >
                          <FastForward className="w-2.5 h-2.5" />
                          Scan All
                        </button>
                      </>
                    )
                  )}
                </div>
              </div>
            )}

            {/* Patreon /collections Hub Quick Navigation */}
            {(comparePatreonPostsUrl || comparePatreonCollections.length > 0) && (
              <div className="px-3 py-2 border-b border-slate-800 bg-orange-500/10 space-y-2 text-[11px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-orange-200">Patreon Collections Hub</span>
                  {comparePatreonPostsUrl && (
                    <button
                      type="button"
                      onClick={() => {
                        pendingAutoMergeRef.current = null;
                        navigateTo(comparePatreonPostsUrl);
                      }}
                      className="px-2 py-0.5 rounded bg-orange-500/25 hover:bg-orange-500/40 border border-orange-400/40 text-orange-100 font-semibold text-[10px] cursor-pointer"
                    >
                      Open All Posts (/posts) →
                    </button>
                  )}
                </div>
                {comparePatreonCollections.length > 0 && (
                  <div className="max-h-32 overflow-y-auto space-y-1">
                    {comparePatreonCollections.map((col) => (
                      <div
                        key={col.url}
                        className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-slate-950/70 border border-slate-800"
                      >
                        <span className="inline-flex items-center gap-1.5 text-slate-200 truncate">
                          <FolderOpen className="w-3 h-3 text-orange-300 shrink-0" />
                          <span className="truncate">{col.title}</span>
                          {col.countText && (
                            <span className="text-[10px] text-slate-500">({col.countText})</span>
                          )}
                        </span>
                        <button
                          type="button"
                          onClick={() => triggerNavigateAndAutoMerge(col.url, false)}
                          className="px-1.5 py-0.5 rounded bg-violet-500/25 hover:bg-violet-500/40 text-violet-200 text-[10px] font-medium cursor-pointer shrink-0"
                        >
                          Open &amp; Merge
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="px-3 py-2 border-b border-slate-800 flex items-center gap-1 flex-wrap text-[11px]">
              <button
                type="button"
                onClick={() => setCompareFilter('missing')}
                className={`px-2 py-0.5 rounded-full border cursor-pointer ${
                  compareFilter === 'missing'
                    ? 'bg-amber-500/20 border-amber-500/40 text-amber-200 font-semibold'
                    : 'bg-slate-950 border-slate-700 text-slate-400'
                }`}
              >
                Missing ({compareResult.missingCount})
              </button>
              <button
                type="button"
                onClick={() => setCompareFilter('installed_untracked')}
                className={`px-2 py-0.5 rounded-full border cursor-pointer ${
                  compareFilter === 'installed_untracked'
                    ? 'bg-sky-500/20 border-sky-500/40 text-sky-200 font-semibold'
                    : 'bg-slate-950 border-slate-700 text-slate-400'
                }`}
              >
                On Disk ({compareResult.installedUntrackedCount})
              </button>
              <button
                type="button"
                onClick={() => setCompareFilter('installed_tracked')}
                className={`px-2 py-0.5 rounded-full border cursor-pointer ${
                  compareFilter === 'installed_tracked'
                    ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-200 font-semibold'
                    : 'bg-slate-950 border-slate-700 text-slate-400'
                }`}
              >
                Tracked ({compareResult.installedTrackedCount})
              </button>
              {compareResult.ignoredCount > 0 && (
                <button
                  type="button"
                  onClick={() => setCompareFilter('ignored')}
                  className={`px-2 py-0.5 rounded-full border cursor-pointer ${
                    compareFilter === 'ignored'
                      ? 'bg-slate-700 border-slate-500 text-slate-100 font-semibold'
                      : 'bg-slate-950 border-slate-700 text-slate-400'
                  }`}
                >
                  Ignored ({compareResult.ignoredCount})
                </button>
              )}
              {lockedTotal > 0 && (
                <label className="ml-auto inline-flex items-center gap-1 text-[10px] text-amber-200 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={hideLockedCompare}
                    onChange={(e) => setHideLockedCompare(e.target.checked)}
                    className="accent-amber-500"
                  />
                  Hide Locked ({lockedTotal})
                </label>
              )}
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-2">
              {visibleEntries.map((entry) => (
                <div
                  key={entry.itemKey}
                  className="rounded-lg border border-slate-800 bg-slate-950/70 p-2.5 space-y-1.5 text-xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="font-medium text-slate-100 leading-snug">{entry.title}</div>
                    <div className="flex items-center gap-1 shrink-0">
                      {entry.isLocked && (
                        <span className="text-[9px] px-1.5 py-0.2 rounded bg-amber-500/20 border border-amber-500/35 text-amber-200">
                          Locked
                        </span>
                      )}
                      {entry.qualityVariant && (
                        <span className="text-[9px] px-1.5 py-0.2 rounded bg-violet-500/20 border border-violet-500/30 text-violet-200">
                          {entry.qualityVariant}
                        </span>
                      )}
                    </div>
                  </div>
                  {entry.matchedTrackedModName && (
                    <div className="text-[11px] text-emerald-300">
                      Matched tracked mod: {entry.matchedTrackedModName}
                    </div>
                  )}
                  {entry.status === 'installed_untracked' && entry.matchedRelPaths.length > 0 && (
                    <div className="text-[11px] text-sky-300 truncate">
                      Found on disk: {entry.matchedRelPaths[0]}
                      {entry.matchedRelPaths.length > 1
                        ? ` (+${entry.matchedRelPaths.length - 1} more)`
                        : ''}
                    </div>
                  )}
                  <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                    {entry.url && (
                      <button
                        type="button"
                        onClick={() => navigateTo(entry.url)}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-sky-500/20 hover:bg-sky-500/30 border border-sky-500/35 text-[11px] text-sky-200 cursor-pointer"
                      >
                        <ExternalLink className="w-3 h-3" />
                        Open Post
                      </button>
                    )}
                    {entry.status === 'installed_untracked' && onLinkUntrackedCompareItem && (
                      <button
                        type="button"
                        onClick={() =>
                          onLinkUntrackedCompareItem(entry, compareResult.authorName)
                        }
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-[11px] text-emerald-200 font-medium cursor-pointer"
                      >
                        <Link2 className="w-3 h-3" />
                        1-Click Link
                      </button>
                    )}
                    {entry.status === 'missing' && (
                      <button
                        type="button"
                        onClick={() => void handleToggleIgnoreCompareEntry(entry, true)}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-300 cursor-pointer"
                      >
                        <EyeOff className="w-3 h-3" />
                        Ignore
                      </button>
                    )}
                    {entry.status === 'ignored' && (
                      <button
                        type="button"
                        onClick={() => void handleToggleIgnoreCompareEntry(entry, false)}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-300 cursor-pointer"
                      >
                        Un-Ignore
                      </button>
                    )}
                  </div>
                </div>
              ))}
              {visibleEntries.length === 0 && (
                <div className="text-center py-8 text-xs text-slate-500">
                  {comparePatreonCollections.length > 0
                    ? 'Pick a Patreon collection above (or open All Posts) to compare posts against your vault.'
                    : 'No items in this category on the current page.'}
                </div>
              )}
            </div>
          </aside>
          );
        })()}
      </div>
    </div>
  );
  }
);
BrowserPane.displayName = 'BrowserPane';
